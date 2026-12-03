import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

assert.equal(process.env.NODE_ENV, 'test');
const databaseUrl = new URL(process.env.DATABASE_URL);
assert.equal(databaseUrl.protocol, 'postgresql:');
assert.equal(databaseUrl.host, 'localhost:5432');
assert.equal(databaseUrl.pathname, '/radar_fiscal_test');
assert.equal(databaseUrl.username, 'radar_worker_runtime');

// Prevent dotenv from loading a project-local .env into the clean process.
const cwd = await mkdtemp(join(tmpdir(), 'worker-startup-smoke-'));
try {
  const worker = spawn(process.execPath, [
    fileURLToPath(new URL('../../dist/worker.js', import.meta.url)),
  ], {
    cwd,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: databaseUrl.href,
      COLLECTION_WORKER_ID: 'ci-worker-startup-smoke',
      COLLECTION_POLL_INTERVAL_MS: '100',
      PUBLICATION_NCM_ENRICHMENT_ENABLED: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let started = false;
  let timedOut = false;
  let output = '';
  worker.stdout.setEncoding('utf8').on('data', (chunk) => {
    output += chunk;
    if (!started && output.includes('Collection worker started')) {
      started = true;
      worker.kill('SIGTERM');
    }
  });
  worker.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });

  const timeout = setTimeout(() => {
    timedOut = true;
    worker.kill('SIGKILL');
  }, 15_000);
  try {
    const [code, signal] = await new Promise((resolve, reject) => {
      worker.once('error', reject);
      worker.once('close', (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
    });
    assert.ok(!timedOut && started && code === 0 && signal === null,
      `Worker did not start and stop cleanly (code=${code}, signal=${signal}):\n${output}`);
    console.log('Compiled Worker started and stopped without API configuration.');
  } finally {
    clearTimeout(timeout);
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
