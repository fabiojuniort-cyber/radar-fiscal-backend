/**
 * Levantamento SOMENTE LEITURA para a limpeza do acervo antigo por tipo (F3, grupo 3).
 * Veja NOVOS-TIPOS-LIMPEZA-POR-TIPO-ROTEIRO.md.
 *
 * Uso: npx tsx ops/collection-filter/survey-cleanup.ts --base-url <url> --report <phase1-report.csv> [--report <outro.csv>]
 *        --out <dir> [--top 10] [--candidates 20]
 *
 * O que faz:
 *  1. lê os relatórios locais da phase1 e ordena os tipos EXCLUDE_UNLESS_STRONG pela contagem
 *     registrada no momento do save (sem acessar o site);
 *  2. para os <candidates> primeiros, consulta a prévia ao vivo (POST direct-rule/preview), duas vezes por tipo:
 *     - modo EXCLUDE_UNLESS_STRONG: quantas seriam apagadas, protegidas (empresa / outra origem) e amostras;
 *     - modo EXCLUDE_ALWAYS: total do tipo sem a exceção do termo forte;
 *     a diferença entre os totais = publicações mantidas por termo forte;
 *  3. reordena pela contagem ao vivo e propõe o lote com os <top> maiores.
 *
 * Garantias: só usa /auth/login e direct-rule/preview. A prévia não grava nada (só lê o acervo
 * e a política; não muda regra, revisão nem publicação). Não confirma, não salva, não apaga.
 */
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApiClient, readCredentials, PREVIEW_COLUMN, type ApiClient } from './apply-new-types.js';

const PREVIEW_PATH = '/api/v1/admin/collection-filter/direct-rule/preview';

export interface ReportRow { source: string; section: string; type: string; mode: string; savedCount: number; result: string }
export interface LivePreview {
  count: number; blockedCompany: number; blockedOtherSource: number;
  samples: Array<{ title?: string; protection?: string | null }>;
}
export interface SurveyRow extends ReportRow {
  liveCount: number; protectedCompany: number; protectedOtherSource: number; keptByStrongTerm: number;
  examples: string[];
}

/** CSV ';' com aspas duplas (formato gerado por apply-new-types), com ou sem BOM. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  const s = text.replace(/^﻿/u, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ';') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = ''; if (row.some((x) => x !== '')) out.push(row); row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); if (row.some((x) => x !== '')) out.push(row); }
  return out;
}

export function readReport(text: string): ReportRow[] {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  const idx = (n: string) => { const i = header.indexOf(n); if (i < 0) throw new Error('relatorio_sem_coluna:' + n); return i; };
  const [f, s, t, m, c, r] = ['fonte', 'secao', 'tipo', 'modo', PREVIEW_COLUMN, 'resultado'].map(idx) as number[];
  return rows.map((x) => ({ source: x[f!]!, section: x[s!]!, type: x[t!]!, mode: x[m!]!, savedCount: Number(x[c!] || 0), result: x[r!]! }));
}

/** Tipos do grupo 3 salvos, sem repetição (fonte+seção+tipo), do maior para o menor. */
export function rankGroup3(rows: ReportRow[]): ReportRow[] {
  const by = new Map<string, ReportRow>();
  for (const r of rows) {
    if (r.mode !== 'EXCLUDE_UNLESS_STRONG' || r.result !== 'SAVED') continue;
    const k = JSON.stringify([r.source, r.section.toLocaleUpperCase('pt-BR'), r.type.toLocaleUpperCase('pt-BR')]);
    const prev = by.get(k);
    if (!prev || r.savedCount > prev.savedCount) by.set(k, r);
  }
  return [...by.values()].sort((a, b) => b.savedCount - a.savedCount || a.type.localeCompare(b.type, 'pt-BR'));
}

const total = (p: LivePreview) => p.count + p.blockedCompany + p.blockedOtherSource;

export async function surveyOne(client: ApiClient, r: ReportRow): Promise<SurveyRow> {
  const body = (mode: string) => ({ sourceCode: r.source, section: r.section, canonicalType: r.type, mode });
  const unless = (await client.post(PREVIEW_PATH, body('EXCLUDE_UNLESS_STRONG'))) as LivePreview;
  const always = (await client.post(PREVIEW_PATH, body('EXCLUDE_ALWAYS'))) as LivePreview;
  const examples = (unless.samples ?? []).filter((x) => !x.protection).map((x) => String(x.title ?? '').replace(/\s+/gu, ' ').trim())
    .filter(Boolean).slice(0, 3);
  return { ...r, liveCount: unless.count, protectedCompany: unless.blockedCompany, protectedOtherSource: unless.blockedOtherSource,
    keptByStrongTerm: Math.max(0, total(always) - total(unless)), examples };
}

const cell = (v: unknown) => { const s = String(v ?? ''); return /[;"\n\r]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s; };
const mdCell = (v: unknown) => String(v ?? '').replaceAll('|', '\\|');
async function writeAtomic(file: string, content: string) {
  await mkdir(path.dirname(file), { recursive: true }); await writeFile(file + '.tmp', content, 'utf8'); await rename(file + '.tmp', file);
}

export async function runSurvey(opts: { client: ApiClient; reports: string[]; outDir: string; top: number; candidates: number;
  log: (l: string) => void; now: () => Date }) {
  const rows: ReportRow[] = [];
  for (const f of opts.reports) rows.push(...readReport(await readFile(f, 'utf8')));
  const ranked = rankGroup3(rows);
  await writeAtomic(path.join(opts.outDir, 'grupo3-ordenado-pelo-save.csv'), '﻿' + [['fonte', 'secao', 'tipo', 'contagem_no_save'],
    ...ranked.map((r) => [r.source, r.section, r.type, r.savedCount])].map((x) => x.map(cell).join(';')).join('\r\n') + '\r\n');
  opts.log(`grupo 3: ${ranked.length} tipos salvos; ${ranked.filter((r) => r.savedCount > 0).length} com contagem > 0 no save`);
  const pick = ranked.filter((r) => r.savedCount > 0).slice(0, opts.candidates);
  const live: SurveyRow[] = [];
  for (const r of pick) {
    const t0 = Date.now();
    const s = await surveyOne(opts.client, r);
    live.push(s);
    opts.log(`[previa] ${r.source}/${r.type}: apagaria=${s.liveCount} protegidas=${s.protectedCompany}+${s.protectedOtherSource} termo_forte=${s.keptByStrongTerm} ${Date.now() - t0}ms (somente leitura)`);
  }
  live.sort((a, b) => b.liveCount - a.liveCount || a.type.localeCompare(b.type, 'pt-BR'));
  const lot = live.filter((r) => r.liveCount > 0).slice(0, opts.top);
  await writeAtomic(path.join(opts.outDir, 'previas-ao-vivo.csv'), '﻿' + [['fonte', 'secao', 'tipo', 'apagaria', 'protegidas_empresa',
    'protegidas_outra_origem', 'mantidas_por_termo_forte', 'contagem_no_save', 'exemplo_1', 'exemplo_2', 'exemplo_3'],
  ...live.map((r) => [r.source, r.section, r.type, r.liveCount, r.protectedCompany, r.protectedOtherSource, r.keptByStrongTerm, r.savedCount,
    ...[0, 1, 2].map((i) => r.examples[i] ?? '')])].map((x) => x.map(cell).join(';')).join('\r\n') + '\r\n');
  const md = [`# Lote proposto — limpeza do acervo por tipo (grupo 3)`, '',
    `Gerado em ${opts.now().toISOString()} por consulta de prévia **somente leitura**. Nada foi confirmado nem apagado.`, '',
    `| # | Fonte | Seção | Tipo | Seriam apagadas | Protegidas (empresa / outra origem) | Mantidas por termo forte | Exemplos de título |`,
    `|---:|---|---|---|---:|---|---:|---|`,
    ...lot.map((r, i) => `| ${i + 1} | ${r.source} | ${mdCell(r.section)} | ${mdCell(r.type)} | ${r.liveCount} | ${r.protectedCompany} / ${r.protectedOtherSource} | ${r.keptByStrongTerm} | ${r.examples.map(mdCell).join('<br>')} |`),
    '', `Total do lote: ${lot.reduce((a, r) => a + r.liveCount, 0)} publicações.`,
    'A contagem vale para o momento da consulta. Na tela, a prévia é refeita e precisa bater antes de confirmar.', ''].join('\n');
  await writeAtomic(path.join(opts.outDir, 'lote-proposto.md'), md);
  opts.log(`lote proposto: ${lot.length} tipos, ${lot.reduce((a, r) => a + r.liveCount, 0)} publicações; nada foi apagado (somente prévia)`);
  return { ranked, live, lot };
}

function arg(argv: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--' + name && argv[i + 1] !== undefined) out.push(argv[++i]!);
  return out;
}

export async function main(argv: string[]): Promise<number> {
  const base = arg(argv, 'base-url')[0]; const reports = arg(argv, 'report'); const out = arg(argv, 'out')[0];
  if (!base || !reports.length || !out) {
    console.error('Uso: npx tsx ops/collection-filter/survey-cleanup.ts --base-url <url> --report <phase1-report.csv> [--report ...] --out <dir> [--top 10] [--candidates 20]');
    return 1;
  }
  await runSurvey({ client: createApiClient({ baseUrl: base, credentials: readCredentials }), reports: reports.map((r) => path.resolve(r)),
    outDir: path.resolve(out), top: Number(arg(argv, 'top')[0] ?? 10), candidates: Number(arg(argv, 'candidates')[0] ?? 20),
    log: (l) => console.log(`${new Date().toISOString()} ${l}`), now: () => new Date() });
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e: Error) => { console.error('ERRO: ' + e.message); process.exitCode = 1; });
}
