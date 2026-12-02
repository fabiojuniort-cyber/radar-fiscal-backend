import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PREVIEW_COLUMN, type ApiClient } from '../ops/collection-filter/apply-new-types.js';
import { parseCsv, rankGroup3, readReport, runSurvey } from '../ops/collection-filter/survey-cleanup.js';

const H = ['fonte', 'secao', 'tipo', 'modo', PREVIEW_COLUMN, 'blockedCompany', 'blockedOtherSource', 'revisao', 'resultado'].join(';');
const report = (lines: string[]) => '﻿' + [H, ...lines].join('\r\n') + '\r\n';

test('lê o relatório da phase1 (BOM, aspas) e ordena só o grupo 3 salvo', () => {
  assert.deepEqual(parseCsv('﻿a;"b;c";"d ""e"""\r\n1;2;3\r\n'), [['a', 'b;c', 'd "e"'], ['1', '2', '3']]);
  const rows = readReport(report([
    'dou;DO3;Extratos de Contratos;EXCLUDE_UNLESS_STRONG;44;0;0;10;SAVED',
    'doe-sp;ATOS NORMATIVOS;Aviso;KEEP_IF_TAX_TERM;90;0;0;11;SAVED',
    'doe-sp;ATOS NORMATIVOS;"Ata; Sessão";EXCLUDE_UNLESS_STRONG;50;1;0;12;SAVED',
    'doe-sp;ATOS NORMATIVOS;96/2026;EXCLUDE_UNLESS_STRONG;;;;;NOME_INVALIDO_PULADO',
  ]));
  assert.deepEqual(rankGroup3(rows).map((r) => [r.type, r.savedCount]), [['Ata; Sessão', 50], ['Extratos de Contratos', 44]]);
});

test('levantamento: só prévias (nunca save/confirm), reordena pelo ao vivo e calcula termo forte', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'survey-'));
  const r1 = path.join(dir, 'r1.csv'); const r2 = path.join(dir, 'r2.csv');
  writeFileSync(r1, report(['dou;DO3;A;EXCLUDE_UNLESS_STRONG;30;0;0;1;SAVED', 'dou;DO3;B;EXCLUDE_UNLESS_STRONG;20;0;0;2;SAVED', 'dou;DO3;Z;EXCLUDE_UNLESS_STRONG;0;0;0;3;SAVED']));
  writeFileSync(r2, report(['doe-sp;ATOS NORMATIVOS;C;EXCLUDE_UNLESS_STRONG;10;0;0;4;SAVED']));
  const live: Record<string, [number, number]> = { A: [5, 9], B: [25, 25], C: [12, 15] }; // [unless, always]
  const paths: string[] = [];
  const client: ApiClient = {
    get: async () => { throw new Error('sem GET'); },
    post: async (p, body) => {
      paths.push(p);
      const b = body as { canonicalType: string; mode: string };
      const [u, a] = live[b.canonicalType]!;
      const n = b.mode === 'EXCLUDE_ALWAYS' ? a : u;
      return { count: n - 1, blockedCompany: 1, blockedOtherSource: 0,
        samples: [{ title: 'Protegida', protection: 'COMPANY' }, { title: b.canonicalType + ' 1' }, { title: b.canonicalType + ' 2' }, { title: b.canonicalType + ' 3' }, { title: b.canonicalType + ' 4' }] };
    },
  };
  const out = path.join(dir, 'out');
  const r = await runSurvey({ client, reports: [r1, r2], outDir: out, top: 2, candidates: 10, log: () => {}, now: () => new Date(0) });
  assert.ok(paths.every((p) => p === '/api/v1/admin/collection-filter/direct-rule/preview'));
  assert.equal(paths.length, 6); // Z (contagem 0) não é consultado
  assert.deepEqual(r.lot.map((x) => [x.type, x.liveCount, x.keptByStrongTerm]), [['B', 24, 0], ['C', 11, 3]]);
  assert.deepEqual(r.lot[0]!.examples, ['B 1', 'B 2', 'B 3']);
  const md = readFileSync(path.join(out, 'lote-proposto.md'), 'utf8');
  assert.ok(md.includes('| 1 | dou | DO3 | B | 24 | 1 / 0 | 0 |') && md.includes('Total do lote: 35'));
});

test('fonte do levantamento não contém save, confirm, reaplicar nem edição', () => {
  const src = readFileSync(new URL('../ops/collection-filter/survey-cleanup.ts', import.meta.url), 'utf8');
  for (const bad of ['/save', '/confirm', 'out-of-scope', 'direct-admin-edit', 'DELETE']) assert.ok(!src.includes(bad), bad);
});
