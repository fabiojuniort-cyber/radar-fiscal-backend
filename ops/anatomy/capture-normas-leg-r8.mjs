import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const directory = process.argv[2];
if (!directory) throw new Error('Usage: node ops/anatomy/capture-normas-leg-r8.mjs <new-directory>');
await mkdir(directory);
const origin = 'https://normas.leg.br';
const acts = [
  ['14859-2024', 'urn:lex:br:federal:lei:2024-05-22;14859'],
  ['14789-2023', 'urn:lex:br:federal:lei:2023-12-29;14789'],
];

async function capture(url, type) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok || !contentType.toLowerCase().startsWith(type)) {
    throw new Error(`${url}: HTTP ${response.status}, ${contentType}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error(`${url}: empty response`);
  return { bytes, evidence: { url: response.url, status: response.status, contentType,
    receivedAt: new Date().toISOString(), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } };
}

for (const [id, urn] of acts) {
  try {
    const url = new URL('/api/public/normas', origin);
    url.search = new URLSearchParams({ urn, tipo_documento: 'maior-detalhe' }).toString();
    const metadata = await capture(url, 'application/');
    const data = JSON.parse(metadata.bytes.toString('utf8'));
    if (data.legislationIdentifier !== urn) throw new Error('URN mismatch in official metadata');
    await writeFile(join(directory, id + '.normas-metadata.json'), metadata.bytes, { flag: 'wx' });
    const matches = (data.encoding ?? []).filter(entry => entry.version === 'Current' && entry.encodingFormat?.endsWith('/text/html'));
    if (matches.length !== 1) throw new Error('Current HTML version missing or ambiguous');
    const version = matches[0];
    const declared = new URL(version.contentUrl, origin);
    const binary = /^\/api\/(?:public\/)?binario\/([a-f0-9-]{36})\/texto$/iu.exec(declared.pathname);
    if (declared.origin !== origin || !binary || declared.search || declared.hash) throw new Error('Unexpected binary URL');
    const html = await capture(new URL(`/api/public/binario/${binary[1]}/texto`, origin), 'text/html');
    await writeFile(join(directory, id + '-atualizada.html'), html.bytes, { flag: 'wx' });
    await writeFile(join(directory, id + '.manifest.json'), JSON.stringify({
      urn, version: version.version, versionId: version['@id'], metadata: metadata.evidence, text: html.evidence,
    }, null, 2) + '\n', { flag: 'wx' });
  } catch (error) {
    console.error(id, error);
    process.exitCode = 1;
  }
}
