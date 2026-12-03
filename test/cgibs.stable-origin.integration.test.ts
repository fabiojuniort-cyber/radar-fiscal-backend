import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';

import type { DB } from '../src/infrastructure/database/database.types.js';
import { acquireNextCollectionRun, createCollectionRun } from '../src/modules/collection/collection-run.repository.js';
import { processAcquiredCollectionRun } from '../src/modules/collection/collection.engine.js';
import { CgibsConnector } from '../src/modules/collection/cgibs.connector.js';
import {
  readCgibsPersistedIdentityKeys,
  readCgibsSourceState,
} from '../src/modules/collection/cgibs-source-state.repository.js';
import { ConnectorRegistry } from '../src/modules/collection/connector.registry.js';
import { CGIBS, dereHtml, emptyContainer, pdf, resolutionsHtml, zip } from './cgibs.fixtures.js';

const LAYOUT_PATH = '/upload/arquivos/202609/02-leiautes-dere-eventos-v-1-2-0.pdf';
const ORIGINAL_TITLE = '02-Leiautes da DeRE - Eventos (v.1.2.0)';
const REWRITTEN_TITLE = 'Leiautes DeRE: eventos, edição revisada 1.2.0';

test('a persisted CGIBS origin keeps its identity when the title is rewritten and becomes a new version', async () => {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  assert.ok(adminUrl, 'DATABASE_ADMIN_URL is required for CGIBS integration tests.');

  const pool = new Pool({ connectionString: adminUrl, max: 3 });
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  const sourceId = randomUUID();
  let sequence = 0;
  let rewritten = false;
  let resolutionPublicationDate = '15/09/2026';
  let reuseResolutionUrl = false;
  let includeForeignDate = false;
  let persistedReads = 0;

  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input.toString(), CGIBS);
    if (url.pathname === '/resolucoes') {
      let html = resolutionsHtml.replace('15/09/2026', resolutionPublicationDate);
      if (reuseResolutionUrl) html = html.replace(/CGIBS nº 18/g, 'CGIBS nº 19');
      if (includeForeignDate) {
        html = html.replace('</main>', `<h2>Resolução CGIBS nº 98, de 12 de novembro de 2026</h2>
          <a href="/upload/arquivos/202611/resolucao-cgibs-98-2026.pdf">Resolução CGIBS nº 98/2026</a>
          <p>Publicada e disponibilizada no site do CGIBS em 25/02/2026.</p></main>`);
      }
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (url.pathname === '/declaracao-de-regimes-especificos-dere') {
      const html = rewritten ? dereHtml.replace(ORIGINAL_TITLE, REWRITTEN_TITLE) : dereHtml;
      return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (!/\/upload\/arquivos\//.test(url.pathname)) {
      return new Response(emptyContainer, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    const versionTag = rewritten && url.pathname === LAYOUT_PATH ? 'v2' : 'v1';
    const etag = `"${url.pathname}-${versionTag}"`;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (headers['if-none-match'] === etag) return new Response(null, { status: 304, headers: { etag } });
    const isZip = url.pathname.endsWith('.zip');
    return new Response(isZip ? zip(url.pathname + '-' + versionTag) : pdf(url.pathname + '-' + versionTag), {
      status: 200,
      headers: { 'content-type': isZip ? 'application/zip' : 'application/pdf', etag },
    });
  }) as typeof fetch;

  function registryFor(dropCheckpoint: boolean): ConnectorRegistry {
    const registry = new ConnectorRegistry();
    registry.register(new CgibsConnector({
      fetch: fetchImpl,
      // Second run: no checkpoint, so only the identity persisted in PostgreSQL can keep the origin stable.
      readState: dropCheckpoint ? async () => ({ items: {} }) : (source) => readCgibsSourceState(db, source),
      readPersistedIdentityKeys: async (source) => {
        persistedReads += 1;
        return readCgibsPersistedIdentityKeys(db, source);
      },
      revisitAfterMs: 0,
      maxRechecksPerRun: 100,
      now: () => new Date('2026-09-23T16:00:00Z'),
    }));
    return registry;
  }

  async function run(registry: ConnectorRegistry) {
    const runId = await createCollectionRun(db, {
      sourceId,
      scheduledFor: new Date(Date.now() - 60_000 + sequence++),
      triggerType: 'MANUAL',
    });
    const acquired = await acquireNextCollectionRun(db, `cgibs-worker-${sourceId}`);
    assert.ok(acquired);
    assert.equal(acquired.id, runId);
    const result = await processAcquiredCollectionRun(db, registry, acquired, { timeoutMs: 10_000, heartbeatIntervalMs: 0 });
    return { runId, result };
  }

  async function layoutRow() {
    return db.selectFrom('publication_origins as po')
      .innerJoin('publications as p', 'p.id', 'po.publication_id')
      .select(['p.id', 'po.external_id', 'p.identity_basis'])
      .where('po.source_id', '=', sourceId)
      .where('po.external_id', 'like', `%${LAYOUT_PATH}`)
      .executeTakeFirstOrThrow();
  }

  try {
    await db.insertInto('sources').values({
      id: sourceId,
      code: `cgibs-${sourceId}`,
      name: 'CGIBS stable origin fixture',
      jurisdiction_level: 'FEDERAL',
      agency: 'CGIBS',
      base_url: 'https://www.cgibs.gov.br/',
      connector_key: 'cgibs',
      max_attempts: 1,
    }).execute();

    const first = await run(registryFor(false));
    assert.equal(first.result.status, 'SUCCESS');
    const before = await layoutRow();
    const persisted = await readCgibsPersistedIdentityKeys(db, sourceId);
    const persistedKey = persisted[before.external_id!];
    assert.ok(persistedKey?.startsWith('CGIBS|'), 'the first run must persist the origin identity');
    assert.equal((before.identity_basis as { sourceKey?: string }).sourceKey, persistedKey);
    const publicationsAfterFirst = first.result.metrics.newPublications;

    rewritten = true;
    persistedReads = 0;
    const second = await run(registryFor(true));
    assert.equal(second.result.status, 'SUCCESS', 'the rewritten title must not conflict with the persisted origin');
    assert.ok(persistedReads >= 1, 'the connector must read persisted identities from PostgreSQL');
    assert.equal(second.result.metrics.newPublications, 0);
    assert.equal(second.result.metrics.newVersions, 1);

    const after = await layoutRow();
    assert.equal(after.id, before.id, 'the origin stays linked to the same publication');
    assert.equal((after.identity_basis as { sourceKey?: string }).sourceKey, persistedKey);

    const versions = await db.selectFrom('publication_versions')
      .select(['version_no', 'is_current', 'content_hash'])
      .where('publication_id', '=', before.id)
      .orderBy('version_no')
      .execute();
    assert.equal(versions.length, 2);
    assert.equal(versions.filter((row) => row.is_current).length, 1);
    assert.equal(new Set(versions.map((row) => row.content_hash)).size, 2);

    const attempt = await db.selectFrom('collection_attempts')
      .select('metadata')
      .where('collection_run_id', '=', second.runId)
      .where('status', '=', 'SUCCESS')
      .executeTakeFirstOrThrow();
    const kept = (attempt.metadata as { cgibs?: { keptIdentityCount?: number } }).cgibs?.keptIdentityCount;
    assert.ok((kept ?? 0) >= 1, `keptIdentityCount must be >= 1, got ${kept}`);

    const totalPublications = await db.selectFrom('publication_origins')
      .select(({ fn }) => fn.count<string>('publication_id').distinct().as('n'))
      .where('source_id', '=', sourceId)
      .executeTakeFirstOrThrow();
    assert.equal(Number(totalPublications.n), publicationsAfterFirst);

    const resolution = () => db.selectFrom('publication_origins as o')
      .innerJoin('publications as p', 'p.id', 'o.publication_id')
      .select(['p.id', 'p.identity_hash', 'p.identity_basis', 'p.published_on'])
      .where('o.source_id', '=', sourceId)
      .where('o.official_url', 'like', '%/resolucao-cgibs-18-2026.pdf')
      .executeTakeFirstOrThrow();
    const originalResolution = await resolution();
    assert.equal((originalResolution.identity_basis as { publishedOn: string }).publishedOn, '2026-09-15');

    resolutionPublicationDate = '16/09/2026';
    const corrected = await run(registryFor(true));
    assert.equal(corrected.result.status, 'SUCCESS');
    assert.equal(corrected.result.metrics.newPublications, 0);
    assert.equal(corrected.result.metrics.newVersions, 1);
    assert.deepEqual(await resolution(), originalResolution);
    const observed = await db.selectFrom('publication_versions')
      .select('source_metadata').where('publication_id', '=', originalResolution.id)
      .where('is_current', '=', true).executeTakeFirstOrThrow();
    assert.equal((observed.source_metadata as { cgibsObservedPublishedOn?: string }).cgibsObservedPublishedOn, '2026-09-16');

    const replay = await run(registryFor(true));
    assert.equal(replay.result.status, 'SUCCESS');
    assert.equal(replay.result.metrics.newVersions, 0);

    reuseResolutionUrl = true;
    const conflict = await run(registryFor(true));
    assert.equal(conflict.result.status, 'PARTIAL_SUCCESS');
    assert.equal(conflict.result.metrics.itemErrors, 1);
    assert.equal(conflict.result.metrics.newPublications, 0);
    assert.deepEqual(await resolution(), originalResolution);

    reuseResolutionUrl = false;
    includeForeignDate = true;
    const foreign = await run(registryFor(true));
    assert.equal(foreign.result.status, 'SUCCESS');
    const parsed = await db.selectFrom('publication_origins as o')
      .innerJoin('publications as p', 'p.id', 'o.publication_id')
      .select('p.published_on').where('o.source_id', '=', sourceId)
      .where('o.official_url', 'like', '%/resolucao-cgibs-98-2026.pdf')
      .executeTakeFirstOrThrow();
    assert.equal(parsed.published_on, null);
  } finally {
    const publicationIds = [...new Set(
      (await db.selectFrom('publication_origins').select('publication_id').where('source_id', '=', sourceId).execute())
        .map((row) => row.publication_id),
    )];
    await db.deleteFrom('collection_runs').where('source_id', '=', sourceId).execute();
    await db.deleteFrom('publication_origins').where('source_id', '=', sourceId).execute();
    if (publicationIds.length) await db.deleteFrom('publications').where('id', 'in', publicationIds).execute();
    await db.deleteFrom('sources').where('id', '=', sourceId).execute();
    await db.destroy();
  }
});
