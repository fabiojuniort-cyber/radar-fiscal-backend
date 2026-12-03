/**
 * Aplicação em lote dos "novos tipos" do filtro de coleta (F3) pelas rotas
 * administrativas existentes. Veja NOVOS-TIPOS-RUNBOOK.md.
 *
 * Uso: npx tsx ops/collection-filter/apply-new-types.ts <plan|phase1> ...
 *
 * Garantias:
 *  - plan é somente leitura (nenhuma escrita no servidor);
 *  - phase1 salva as regras de TODAS as linhas da planilha (os três modos),
 *    somente por preview -> save, em sequência; esta rotina não apaga nada;
 *  - nenhum token/senha é impresso ou gravado; o token fica só em memória;
 *  - não toca taxonomia nem usa "reaplicar filtro ao acervo".
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { normalizeCollectionFilterType } from '../../src/modules/collection/collection-filter.engine.js';

// ---------------------------------------------------------------- tipos

export const KEEP_MODES = ['KEEP_ALWAYS', 'KEEP_IF_TAX_TERM'] as const;
export const EXCLUDE_MODE = 'EXCLUDE_UNLESS_STRONG' as const;
export const ALLOWED_MODES: readonly string[] = [...KEEP_MODES, EXCLUDE_MODE];
export const ALLOWED_SOURCES: readonly string[] = ['dou', 'doe-sp'];
export const EXPECTED_HEADER = ['fonte', 'secao', 'tipo', 'ocorrencias', 'modo', 'grupo'];
const API = '/api/v1/admin/collection-filter';

export interface CsvRow {
  line: number;
  source: string;
  section: string;
  tipo: string;
  occurrences: number;
  mode: string;
  group: string;
  key: string;
}
export interface InvalidRow { line: number; reason: string; raw: string }
export interface LiveItem {
  id: string;
  source_code: string;
  section: string;
  normalized_type: string;
  sample_raw_type: string;
  act_name: string;
  occurrence_count: number;
  requires_review?: boolean;
}
export interface Match { row: CsvRow; item: LiveItem; canonicalType: string }
export interface Divergence { kind: string; source: string; section: string; tipo: string; detail: string }

export interface PreviewResult {
  actName: string; count: number; blockedCompany: number; blockedOtherSource: number;
  samples: Array<{ title?: string }>; token: string; policyRevision: number; confirmationToken: string;
}

export interface ApiClient {
  get(pathAndQuery: string): Promise<unknown>;
  post(pathName: string, body: unknown): Promise<unknown>;
}
export interface Ctx {
  client: ApiClient;
  outDir: string;
  csvPath: string;
  log: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  inventoryRetries: number;
  inventoryDelayMs: number;
  allowDivergences: boolean;
}

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly body: unknown, message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

// ------------------------------------------------------------------ CSV

export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Parser mínimo de CSV com ';' e aspas duplas. Aceita BOM, CRLF/LF. */
export function parseCsvText(text: string): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let quoted = false;
  let touched = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') { quoted = true; touched = true; }
    else if (c === ';') { row.push(field); field = ''; touched = true; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      if (touched || field !== '') { row.push(field); rows.push(row); }
      row = []; field = ''; touched = false;
    } else { field += c; touched = true; }
  }
  if (touched || field !== '') { row.push(field); rows.push(row); }
  return rows;
}

/**
 * Seção como o servidor a trata nas regras (upper(btrim()) em collection_filter_direct_set_rule e
 * toUpperCase em validated()): o DOE-SP grava "Atos Normativos" no acervo e a planilha traz
 * "ATOS NORMATIVOS". Comparar sem caixa (e com espaços colapsados) é a mesma identidade de regra.
 * Seções já maiúsculas (DOU "DO1"/"DO3") ficam iguais, então as chaves de estado não mudam.
 */
export function sectionKey(section: string): string {
  return section.trim().replace(/\s+/gu, ' ').toLocaleUpperCase('pt-BR');
}

export function matchKey(source: string, section: string, type: string): string {
  // Igual ao inventário do servidor: nome que normaliza para vazio vira este rótulo.
  return JSON.stringify([source.trim(), sectionKey(section), normalizeCollectionFilterType(type) || 'NOME NAO IDENTIFICADO']);
}

export function parseSheet(text: string): { rows: CsvRow[]; invalid: InvalidRow[] } {
  const table = parseCsvText(text);
  const header = (table[0] ?? []).map((h) => h.trim());
  if (EXPECTED_HEADER.some((h, i) => header[i] !== h) || header.length !== EXPECTED_HEADER.length) {
    throw new Error('csv_header_invalid: esperado ' + EXPECTED_HEADER.join(';'));
  }
  const rows: CsvRow[] = [];
  const invalid: InvalidRow[] = [];
  table.slice(1).forEach((cells, idx) => {
    const line = idx + 2;
    const raw = cells.join(';');
    if (cells.length !== EXPECTED_HEADER.length) {
      invalid.push({ line, reason: 'colunas=' + cells.length, raw }); return;
    }
    const [source, section, tipo, occ, mode, group] = cells.map((c) => c.trim()) as [string, string, string, string, string, string];
    if (!ALLOWED_SOURCES.includes(source)) { invalid.push({ line, reason: 'fonte_invalida:' + source, raw }); return; }
    if (!ALLOWED_MODES.includes(mode)) { invalid.push({ line, reason: 'modo_invalido:' + mode, raw }); return; }
    if (!tipo) { invalid.push({ line, reason: 'tipo_vazio', raw }); return; }
    if (!/^\d+$/.test(occ)) { invalid.push({ line, reason: 'ocorrencias_invalidas:' + occ, raw }); return; }
    const key = matchKey(source, section, tipo);
    rows.push({ line, source, section, tipo, occurrences: Number(occ), mode, group, key });
  });
  return { rows, invalid };
}

/** Duplicatas por chave normalizada: mesmo modo = mantém a primeira; modos em conflito = exclui todas. */
export function dedupeRows(rows: CsvRow[]): { effective: CsvRow[]; duplicates: Divergence[] } {
  const byKey = new Map<string, CsvRow[]>();
  for (const r of rows) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);
  const effective: CsvRow[] = [];
  const duplicates: Divergence[] = [];
  for (const group of byKey.values()) {
    const first = group[0]!;
    if (group.length === 1) { effective.push(first); continue; }
    const modes = new Set(group.map((g) => g.mode));
    const lines = group.map((g) => g.line).join(',');
    if (modes.size === 1) {
      effective.push(first);
      duplicates.push({ kind: 'DUPLICATE_KEY', source: first.source, section: first.section, tipo: first.tipo,
        detail: `linhas ${lines}; mesmo modo ${first.mode}; usada a primeira` });
    } else {
      duplicates.push({ kind: 'DUPLICATE_KEY_CONFLICT', source: first.source, section: first.section, tipo: first.tipo,
        detail: `linhas ${lines}; modos em conflito ${[...modes].join('/')}; todas excluídas` });
    }
  }
  return { effective: effective.sort((a, b) => a.line - b.line), duplicates };
}

export function liveKey(item: LiveItem): string {
  const normalized = item.normalized_type || normalizeCollectionFilterType(item.act_name || item.sample_raw_type) || 'NOME NAO IDENTIFICADO';
  return JSON.stringify([item.source_code, sectionKey(item.section ?? ''), normalized]);
}

export function matchRows(effective: CsvRow[], items: LiveItem[]) {
  const live = new Map(items.map((i) => [liveKey(i), i]));
  const matched: Match[] = [];
  const unmatched: CsvRow[] = [];
  for (const row of effective) {
    const item = live.get(row.key);
    const canonicalType = item ? (item.act_name || item.sample_raw_type) : '';
    if (item && canonicalType) matched.push({ row, item, canonicalType });
    else unmatched.push(row);
  }
  return { matched, unmatched, live };
}

// ----------------------------------------------------------------- HTTP

export function assertBaseUrl(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('base_url_invalida'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && local) return url.origin;
  throw new Error('base_url_deve_ser_https (http so para localhost/127.0.0.1)');
}

export interface Credentials { email: string; password: string }

export function createApiClient(opts: {
  baseUrl: string;
  credentials: () => Promise<Credentials>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): ApiClient {
  const base = assertBaseUrl(opts.baseUrl);
  const doFetch = opts.fetchImpl ?? fetch;
  let token: string | null = null; // somente em memória

  const raw = async (method: string, p: string, body: unknown, auth: boolean) => {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth && token) headers.authorization = 'Bearer ' + token;
    const res = await doFetch(base + p, {
      method, headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, json };
  };
  const login = async () => {
    const { email, password } = await opts.credentials();
    const r = await raw('POST', '/auth/login', { email, password }, false);
    const t = (r.json as { accessToken?: unknown } | null)?.accessToken;
    if (r.status !== 200 || typeof t !== 'string') throw new ApiError(r.status, null, `login_falhou (HTTP ${r.status})`);
    token = t;
  };
  const call = async (method: string, p: string, body?: unknown) => {
    if (!token) await login();
    let r = await raw(method, p, body, true);
    if (r.status === 401) { token = null; await login(); r = await raw(method, p, body, true); }
    if (r.status < 200 || r.status >= 300) {
      const code = (r.json as { error?: unknown } | null)?.error;
      throw new ApiError(r.status, r.json, `HTTP ${r.status} em ${method} ${p.split('?')[0]}${typeof code === 'string' ? ' (' + code + ')' : ''}`);
    }
    return r.json;
  };
  return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b) };
}

// ------------------------------------------------------------- servidor

export async function fetchReadyInventory(ctx: Ctx): Promise<{ items: LiveItem[]; inventory: { status: string; key: unknown } }> {
  let last = 'sem resposta';
  for (let attempt = 1; attempt <= ctx.inventoryRetries; attempt++) {
    const res = (await ctx.client.get(`${API}/new-types?status=OPEN`)) as
      { inventory?: { status?: string; key?: unknown }; items?: LiveItem[] };
    const status = res.inventory?.status ?? 'DESCONHECIDO';
    if (status === 'READY') {
      ctx.log(`inventário READY: ${res.items?.length ?? 0} tipos abertos`);
      return { items: res.items ?? [], inventory: { status, key: res.inventory?.key ?? null } };
    }
    last = status;
    if (attempt % 5 === 1) ctx.log(`inventário ${status}; aguardando (${attempt}/${ctx.inventoryRetries})`);
    await ctx.sleep(ctx.inventoryDelayMs);
  }
  throw new Error(`inventario_nao_ficou_pronto (ultimo status ${last}); nenhum dado foi alterado`);
}

function ruleBody(m: { row: { source: string; section: string; mode: string }; canonicalType: string }) {
  // Espelha a UI para itens ARCHIVE_ACT_NAME: canonicalType = nome do ato, sem newTypeId.
  return { sourceCode: m.row.source, section: m.row.section, canonicalType: m.canonicalType, mode: m.row.mode };
}
async function preview(ctx: Ctx, m: Parameters<typeof ruleBody>[0]): Promise<PreviewResult> {
  return (await ctx.client.post(`${API}/direct-rule/preview`, ruleBody(m))) as PreviewResult;
}
function previewProof(p: PreviewResult) {
  return { expectedCount: p.count, previewToken: p.token, confirmationToken: p.confirmationToken, policyRevision: p.policyRevision };
}

// ----------------------------------------------------------------- arquivos

async function writeAtomic(file: string, content: string) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await writeFile(tmp, content, 'utf8');
  await rename(tmp, file);
}
async function readJsonIfExists<T>(file: string): Promise<T | null> {
  if (!existsSync(file)) return null;
  return JSON.parse(await readFile(file, 'utf8')) as T;
}
const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return /[;"\n\r]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};
const toCsv = (header: string[], rows: unknown[][]) =>
  '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';

async function loadSheet(ctx: Ctx) {
  const bytes = await readFile(ctx.csvPath);
  const sheet = parseSheet(bytes.toString('utf8'));
  const { effective, duplicates } = dedupeRows(sheet.rows);
  return { csvSha256: sha256Hex(bytes), ...sheet, effective, duplicates };
}

// -------------------------------------------------------------------- plan

export async function runPlan(ctx: Ctx) {
  const sheet = await loadSheet(ctx);
  const { items, inventory } = await fetchReadyInventory(ctx);
  const { matched, unmatched, live } = matchRows(sheet.effective, items);
  const csvKeys = new Set(sheet.rows.map((r) => r.key));
  const divergences: Divergence[] = [];
  for (const i of sheet.invalid) divergences.push({ kind: 'INVALID_ROW', source: '', section: '', tipo: '', detail: `linha ${i.line}: ${i.reason}` });
  divergences.push(...sheet.duplicates);
  for (const r of unmatched) divergences.push({ kind: 'CSV_WITHOUT_LIVE_ITEM', source: r.source, section: r.section, tipo: r.tipo, detail: `linha ${r.line}; modo ${r.mode}` });
  for (const [k, item] of live) if (!csvKeys.has(k)) divergences.push({ kind: 'LIVE_NOT_IN_CSV', source: item.source_code, section: item.section, tipo: item.act_name || item.sample_raw_type, detail: `ocorrencias ${item.occurrence_count}` });
  for (const m of matched) if (Number(m.item.occurrence_count) !== m.row.occurrences) divergences.push({ kind: 'COUNT_DIFFERENCE', source: m.row.source, section: m.row.section, tipo: m.row.tipo, detail: `csv ${m.row.occurrences} vs vivo ${m.item.occurrence_count}` });

  const blocking = sheet.invalid.length + unmatched.length + sheet.duplicates.filter((d) => d.kind === 'DUPLICATE_KEY_CONFLICT').length;
  const plan = {
    version: 1, generatedAt: ctx.now().toISOString(), csvSha256: sheet.csvSha256, inventory,
    totals: {
      csvRows: sheet.rows.length + sheet.invalid.length, validRows: sheet.rows.length, invalidRows: sheet.invalid.length,
      effectiveRows: sheet.effective.length, matched: matched.length, unmatchedCsv: unmatched.length,
      liveNotInCsv: divergences.filter((d) => d.kind === 'LIVE_NOT_IN_CSV').length,
      countDifferences: divergences.filter((d) => d.kind === 'COUNT_DIFFERENCE').length,
      duplicates: sheet.duplicates.length, blocking,
      byMode: Object.fromEntries(ALLOWED_MODES.map((m) => [m, matched.filter((x) => x.row.mode === m).length])),
    },
    matches: matched.map((m) => ({ key: m.row.key, line: m.row.line, source: m.row.source, section: m.row.section, mode: m.row.mode,
      canonicalType: m.canonicalType, liveItemId: m.item.id, csvOccurrences: m.row.occurrences, liveOccurrences: m.item.occurrence_count })),
    divergences,
  };
  await writeAtomic(path.join(ctx.outDir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  await writeAtomic(path.join(ctx.outDir, 'divergences.csv'),
    toCsv(['tipo_divergencia', 'fonte', 'secao', 'tipo', 'detalhe'], divergences.map((d) => [d.kind, d.source, d.section, d.tipo, d.detail])));
  const md = ['# Divergências — plano de novos tipos', '', `Gerado em ${plan.generatedAt}. Combinados: ${matched.length}/${sheet.effective.length}.`, ''];
  for (const kind of ['INVALID_ROW', 'CSV_WITHOUT_LIVE_ITEM', 'DUPLICATE_KEY_CONFLICT', 'DUPLICATE_KEY', 'LIVE_NOT_IN_CSV', 'COUNT_DIFFERENCE']) {
    const list = divergences.filter((d) => d.kind === kind);
    md.push(`## ${kind} (${list.length})`, '', ...(list.length ? list.map((d) => `- ${d.source} / ${d.section} / ${d.tipo} — ${d.detail}`) : ['Nenhuma.']), '');
  }
  await writeAtomic(path.join(ctx.outDir, 'divergences.md'), md.join('\n'));
  ctx.log(`plan: ${matched.length} combinados, ${unmatched.length} sem item vivo, ${sheet.invalid.length} inválidas, ${plan.totals.liveNotInCsv} vivos fora da planilha, ${plan.totals.countDifferences} diferenças de contagem`);
  const exitCode = blocking > 0 && !ctx.allowDivergences ? 2 : 0;
  if (exitCode) ctx.log('plan: divergências bloqueantes; revise divergences.md (ou use --allow-divergences)');
  return { plan, exitCode };
}

// ------------------------------------------------------------------ phase1

/** Rótulo da coluna informativa do relatório da fase 1. */
export const PREVIEW_COLUMN = 'publicacoes_ja_guardadas_que_este_modo_descartaria_numa_limpeza_futura_NAO_sao_apagadas_por_esta_rotina';

interface Phase1Record {
  key: string; source: string; section: string; canonicalType: string; mode: string;
  previewCount: number; blockedCompany: number; blockedOtherSource: number;
  revision: number | null; result: 'SAVED'; savedAt: string;
}
interface Phase1State { version: 1; saved: Record<string, Phase1Record> }

/** Erro do servidor para nome de ato sem conteúdo nominal (ex.: "96/2026"). */
export const INVALID_NAME_ERROR = 'invalid_direct_rule_name';
export function isInvalidNameError(e: unknown): boolean {
  return e instanceof ApiError && e.status === 400
    && (e.body as { error?: unknown } | null)?.error === INVALID_NAME_ERROR;
}

export async function runPhase1(ctx: Ctx, opts: { dryRun: boolean }) {
  const sheet = await loadSheet(ctx);
  const statePath = path.join(ctx.outDir, 'phase1.state.json');
  const state: Phase1State = (await readJsonIfExists<Phase1State>(statePath)) ?? { version: 1, saved: {} };
  const { items } = await fetchReadyInventory(ctx);
  const { matched, unmatched } = matchRows(sheet.effective, items);
  const pendingUnmatched = unmatched.filter((r) => !state.saved[r.key]);
  const dry: Array<Record<string, unknown>> = [];
  let saved = 0, skipped = 0, failed: string | null = null;
  // Nomes recusados pelo servidor (invalid_direct_rule_name) são pulados e anotados;
  // não entram no estado, então uma retomada tenta de novo (barato: um preview 400).
  const invalidNames: Array<{ source: string; section: string; canonicalType: string; mode: string }> = [];
  // Um tipo salvo sai da fila aberta do servidor (requires_review=false) assim que o
  // inventário é recalculado; numa retomada ele aparece como "sem item vivo". O estado
  // local é a fonte para "já salvo", com ou sem item vivo.
  for (const r of unmatched) {
    if (state.saved[r.key]) { skipped++; ctx.log(`[skip] ${r.source}/${state.saved[r.key]!.canonicalType} já salvo (fora da fila aberta)`); }
  }
  // Estritamente sequencial: cada save incrementa a revisão da política, então
  // um preview novo precede cada save.
  for (const m of matched) {
    if (state.saved[m.row.key]) { skipped++; ctx.log(`[skip] ${m.row.source}/${m.canonicalType} já salvo`); continue; }
    const t0 = Date.now();
    try {
      const p = await preview(ctx, m);
      if (opts.dryRun) {
        dry.push({ source: m.row.source, section: m.row.section, canonicalType: m.canonicalType, mode: m.row.mode,
          previewCount: p.count, blockedCompany: p.blockedCompany, blockedOtherSource: p.blockedOtherSource });
        ctx.log(`[dry-run] ${m.row.source}/${m.canonicalType} ${m.row.mode} preview count=${p.count} (informativo; nada é apagado) ${Date.now() - t0}ms`);
        continue;
      }
      const res = (await ctx.client.post(`${API}/direct-rule/save`, { ...ruleBody(m), ...previewProof(p) })) as { revision?: number };
      state.saved[m.row.key] = { key: m.row.key, source: m.row.source, section: m.row.section, canonicalType: m.canonicalType, mode: m.row.mode,
        previewCount: p.count, blockedCompany: p.blockedCompany, blockedOtherSource: p.blockedOtherSource,
        revision: typeof res.revision === 'number' ? res.revision : null, result: 'SAVED', savedAt: ctx.now().toISOString() };
      await writeAtomic(statePath, JSON.stringify(state, null, 2) + '\n');
      saved++;
      ctx.log(`[saved] ${m.row.source}/${m.canonicalType} ${m.row.mode} rev=${res.revision} preview=${p.count} ${Date.now() - t0}ms`);
    } catch (e) {
      if (isInvalidNameError(e)) {
        invalidNames.push({ source: m.row.source, section: m.row.section, canonicalType: m.canonicalType, mode: m.row.mode });
        ctx.log(`[pulado] ${m.row.source}/${m.canonicalType}: nome inválido para regra (${INVALID_NAME_ERROR}); nada foi salvo para este tipo`);
        continue;
      }
      failed = `${m.row.source}/${m.canonicalType}: ${(e as Error).message}`;
      ctx.log(`[ERRO] ${failed} — interrompido; nada além disso foi enviado`);
      break;
    }
  }
  if (opts.dryRun) await writeAtomic(path.join(ctx.outDir, 'phase1-dry-run.json'), JSON.stringify({ generatedAt: ctx.now().toISOString(), items: dry }, null, 2) + '\n');
  else {
    const records = Object.values(state.saved);
    await writeAtomic(path.join(ctx.outDir, 'phase1-report.csv'), toCsv(
      ['fonte', 'secao', 'tipo', 'modo', PREVIEW_COLUMN, 'blockedCompany', 'blockedOtherSource', 'revisao', 'resultado'],
      [...records.map((r) => [r.source, r.section, r.canonicalType, r.mode, r.previewCount, r.blockedCompany, r.blockedOtherSource, r.revision, r.result]),
        ...invalidNames.map((r) => [r.source, r.section, r.canonicalType, r.mode, '', '', '', '', 'NOME_INVALIDO_PULADO'])]));
  }
  await writeAtomic(path.join(ctx.outDir, 'phase1-invalid-names.csv'), toCsv(['fonte', 'secao', 'tipo', 'modo', 'motivo'],
    invalidNames.map((r) => [r.source, r.section, r.canonicalType, r.mode, INVALID_NAME_ERROR])));
  ctx.log(`phase1 resumo: salvos=${saved} ja_salvos=${skipped} nomes_invalidos=${invalidNames.length} sem_item_vivo=${pendingUnmatched.length} erro=${failed ? 'sim' : 'nao'} dry_run=${opts.dryRun}`);
  ctx.log('nenhuma publicação foi apagada (rotina só usa /save)');
  let exitCode = 0;
  if (failed) exitCode = 1;
  else if (pendingUnmatched.length && !ctx.allowDivergences) { exitCode = 2; ctx.log('phase1: há linhas sem item vivo; rode plan e revise (ou --allow-divergences)'); }
  return { saved, skipped, invalidNames, unmatched: pendingUnmatched.length, failed, dry, exitCode };
}

// --------------------------------------------------------------------- CLI

function parseArgs(argv: string[]) {
  const [cmd, ...rest] = argv;
  const flags = new Map<string, string | true>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) throw new Error('argumento inesperado: ' + a);
    const name = a.slice(2);
    if (['dry-run', 'allow-divergences'].includes(name)) { flags.set(name, true); continue; }
    const v = rest[++i];
    if (v === undefined) throw new Error('falta valor para --' + name);
    flags.set(name, v);
  }
  return { cmd, flags };
}

async function promptHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) throw new Error('senha: defina ADMIN_PASSWORD ou execute em terminal interativo');
  process.stdout.write(question);
  stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === '\u0003') { cleanup(); reject(new Error('cancelado')); return; }
        if (c === '\r' || c === '\n') { cleanup(); process.stdout.write('\n'); resolve(buf); return; }
        if (c === '\u007f' || c === '\b') buf = buf.slice(0, -1); else buf += c;
      }
    };
    const cleanup = () => { stdin.off('data', onData); stdin.setRawMode(false); stdin.pause(); };
    stdin.on('data', onData);
  });
}

export async function readCredentials(): Promise<Credentials> {
  let email = process.env.ADMIN_EMAIL?.trim();
  if (!email) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { email = (await rl.question('E-mail do administrador: ')).trim(); } finally { rl.close(); }
  }
  const password = process.env.ADMIN_PASSWORD ?? (await promptHidden('Senha (oculta): '));
  if (!email || !password) throw new Error('credenciais ausentes');
  return { email, password };
}

const USAGE = `Uso: npx tsx ops/collection-filter/apply-new-types.ts <comando> --base-url <url> --csv <arquivo> --out <dir>
  plan [--allow-divergences]
  phase1 [--dry-run] [--allow-divergences]
Credenciais: ADMIN_EMAIL / ADMIN_PASSWORD (ou prompt; senha oculta).`;

export async function main(argv: string[]): Promise<number> {
  const { cmd, flags } = parseArgs(argv);
  if (!cmd || cmd === '--help' || cmd === 'help') { console.log(USAGE); return cmd ? 0 : 1; }
  const need = (n: string) => { const v = flags.get(n); if (typeof v !== 'string') throw new Error(`falta --${n}\n${USAGE}`); return v; };
  const ctx: Ctx = {
    client: createApiClient({ baseUrl: need('base-url'), credentials: readCredentials }),
    outDir: path.resolve(need('out')), csvPath: path.resolve(need('csv')),
    log: (l) => console.log(`${new Date().toISOString()} ${l}`),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => new Date(),
    inventoryRetries: Number(flags.get('inventory-retries') ?? 180), inventoryDelayMs: Number(flags.get('inventory-delay-ms') ?? 2000),
    allowDivergences: flags.get('allow-divergences') === true,
  };
  switch (cmd) {
    case 'plan': return (await runPlan(ctx)).exitCode;
    case 'phase1': return (await runPhase1(ctx, { dryRun: flags.get('dry-run') === true })).exitCode;
    default: console.error(USAGE); return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e: Error) => {
    console.error('ERRO: ' + e.message); process.exitCode = 1;
  });
}
