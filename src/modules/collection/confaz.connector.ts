import { Agent, get } from 'node:https';

import type {
  CollectionConnector,
  ConnectorExecutionContext,
  ConnectorFile,
  ConnectorPublication,
  ConnectorResult,
} from './connector.contract.js';
import { ConnectorError } from './connector.error.js';

const CONFAZ_BASE_URL = 'https://www.confaz.fazenda.gov.br';
const CONFAZ_TIMEZONE = 'America/Sao_Paulo';
const DEFAULT_REQUEST_SPACING_MS = 250;
const DEFAULT_REFRESH_KNOWN_PER_FAMILY = 1;
const DEFAULT_BOOTSTRAP_WINDOW_PER_FAMILY = 3;

export const CONFAZ_CONNECTOR_KEY = 'confaz';

type ConfazRoute = 'DIRECT' | 'HTTP_PROXY';

function createProxyAgent(proxyUrl: string): Agent {
  try {
    const url = new URL(proxyUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('Invalid HTTP proxy endpoint');
    }
    const options = { keepAlive: true, proxyEnv: { HTTPS_PROXY: url.href, NO_PROXY: '' } };
    return new Agent(options);
  } catch {
    throw new ConnectorError('Invalid CONFAZ proxy configuration', {
      code: 'CONFAZ_INVALID_PROXY_CONFIG',
      kind: 'FETCH_ERROR',
      retryable: false,
      metadata: { route: 'HTTP_PROXY' },
    });
  }
}

function fetchViaProxy(url: string, signal: AbortSignal, headers: Record<string, string>, agent: Agent): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = get(url, { agent, signal, headers }, (incoming) => {
      const status = Math.max(200, incoming.statusCode ?? 502);
      const responseHeaders = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) responseHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
      }
      const options = { status, statusText: incoming.statusMessage ?? '', headers: responseHeaders };
      incoming.once('error', reject);
      if (status >= 300 || status === 204 || status === 205) {
        incoming.resume();
        resolve(new Response(null, options));
        return;
      }
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.once('end', () => resolve(new Response(Uint8Array.from(Buffer.concat(chunks)), options)));
    });
    request.once('error', reject);
  });
}

export type ConfazFamilyKey =
  | 'convenios'
  | 'ajustes'
  | 'atos'
  | 'protocolos';

interface ConfazFamilyDefinition {
  key: ConfazFamilyKey;
  path: string;
  actType: string;
  labelPattern: RegExp;
}

const FAMILIES: readonly ConfazFamilyDefinition[] = [
  {
    key: 'convenios',
    path: 'convenios',
    actType: 'CONVÊNIO ICMS',
    labelPattern: /CONV[ÊE]NIO\s+ICMS/i,
  },
  {
    key: 'ajustes',
    path: 'ajustes',
    actType: 'AJUSTE SINIEF',
    labelPattern: /AJUSTE\s+SINIEF/i,
  },
  {
    key: 'atos',
    path: 'atos',
    actType: 'ATO COTEPE/ICMS',
    labelPattern: /ATO\s+COTEPE(?:\s*\/\s*ICMS|\s+ICMS)?/i,
  },
  {
    key: 'protocolos',
    path: 'protocolos',
    actType: 'PROTOCOLO ICMS',
    labelPattern: /PROTOCOLO\s+ICMS/i,
  },
] as const;

const MONTHS: Readonly<Record<string, number>> = {
  janeiro: 0,
  fevereiro: 1,
  março: 2,
  marco: 2,
  abril: 3,
  maio: 4,
  junho: 5,
  julho: 6,
  agosto: 7,
  setembro: 8,
  outubro: 9,
  novembro: 10,
  dezembro: 11,
};

const STATE_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['Acre', 'AC'],
  ['Alagoas', 'AL'],
  ['Amapá', 'AP'],
  ['Amazonas', 'AM'],
  ['Bahia', 'BA'],
  ['Ceará', 'CE'],
  ['Distrito Federal', 'DF'],
  ['Espírito Santo', 'ES'],
  ['Goiás', 'GO'],
  ['Maranhão', 'MA'],
  ['Mato Grosso do Sul', 'MS'],
  ['Mato Grosso', 'MT'],
  ['Minas Gerais', 'MG'],
  ['Pará', 'PA'],
  ['Paraíba', 'PB'],
  ['Paraná', 'PR'],
  ['Pernambuco', 'PE'],
  ['Piauí', 'PI'],
  ['Rio de Janeiro', 'RJ'],
  ['Rio Grande do Norte', 'RN'],
  ['Rio Grande do Sul', 'RS'],
  ['Rondônia', 'RO'],
  ['Roraima', 'RR'],
  ['Santa Catarina', 'SC'],
  ['São Paulo', 'SP'],
  ['Sergipe', 'SE'],
  ['Tocantins', 'TO'],
];

export interface ConfazKnownOrigin {
  officialUrl: string;
  lastSeenAt: Date;
}

export interface ConfazSourceState {
  connectorConfig: Record<string, unknown>;
  knownOrigins: ConfazKnownOrigin[];
}

export type ConfazSourceStateReader = (
  sourceId: string,
) => Promise<ConfazSourceState>;

export interface ConfazConnectorOptions {
  fetchImpl?: typeof fetch;
  proxyUrl?: string;
  readSourceState?: ConfazSourceStateReader;
  now?: () => Date;
  requestSpacingMs?: number;
  refreshKnownPerFamily?: number;
  bootstrapWindowPerFamily?: number;
}

export interface ConfazIndexLink {
  family: ConfazFamilyKey;
  year: number;
  actNumber: number;
  label: string;
  url: string;
  variant: 'NORMAL' | 'RETIFICACAO' | 'REPUBLICACAO' | 'ORIGINAL';
}

interface Anchor {
  text: string;
  url: string;
}

interface FetchHtmlResult {
  html: string;
  finalUrl: string;
  contentType?: string;
  etag?: string;
  lastModified?: string;
}

interface ParsedSourceConfig {
  baselines: Partial<Record<ConfazFamilyKey, Partial<Record<string, number>>>>;
  incrementalYears?: number[];
}

function normalizeSpaces(value: string): string {
  return value.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function stripDiacritics(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
    ordm: 'º',
    ordf: 'ª',
    deg: '°',
    aacute: 'á',
    Aacute: 'Á',
    atilde: 'ã',
    Atilde: 'Ã',
    acirc: 'â',
    Acirc: 'Â',
    ccedil: 'ç',
    Ccedil: 'Ç',
    eacute: 'é',
    Eacute: 'É',
    ecirc: 'ê',
    Ecirc: 'Ê',
    iacute: 'í',
    Iacute: 'Í',
    oacute: 'ó',
    Oacute: 'Ó',
    ocirc: 'ô',
    Ocirc: 'Ô',
    otilde: 'õ',
    Otilde: 'Õ',
    uacute: 'ú',
    Uacute: 'Ú',
  };

  return value.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi,
    (entity, token: string) => {
      if (token.startsWith('#x') || token.startsWith('#X')) {
        const codePoint = Number.parseInt(token.slice(2), 16);
        return Number.isFinite(codePoint)
          ? String.fromCodePoint(codePoint)
          : entity;
      }

      if (token.startsWith('#')) {
        const codePoint = Number.parseInt(token.slice(1), 10);
        return Number.isFinite(codePoint)
          ? String.fromCodePoint(codePoint)
          : entity;
      }

      return named[token] ?? named[token.toLowerCase()] ?? entity;
    },
  );
}

function textFromHtml(value: string): string {
  return normalizeSpaces(
    decodeHtmlEntities(
      value
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' '),
    ),
  );
}

function blockTextFromHtml(value: string): string {
  const cleaned = value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  return decodeHtmlEntities(cleaned)
    .split(/\r?\n/)
    .map((line) => normalizeSpaces(line))
    .filter(Boolean)
    .join('\n');
}

function extractMainHtml(html: string): string {
  const startPatterns = [
    /<div\b[^>]*\bid=["']content-core["'][^>]*>/i,
    /<main\b[^>]*>/i,
  ];

  for (const pattern of startPatterns) {
    const match = pattern.exec(html);
    if (!match || match.index === undefined) {
      continue;
    }

    const start = match.index + match[0].length;
    const footerIndex = html.search(/<footer\b/i);
    const end = footerIndex > start ? footerIndex : html.length;
    return html.slice(start, end);
  }

  const h1 = /<h1\b[^>]*>/i.exec(html);
  if (h1?.index !== undefined) {
    const footerIndex = html.search(/<footer\b/i);
    const end = footerIndex > h1.index ? footerIndex : html.length;
    return html.slice(h1.index, end);
  }

  return html;
}

/**
 * The act text block (Plone field "text"), without the portal's footer,
 * "Voltar para o topo" or "Desenvolvido com o CMS" links. Undefined when the
 * page has no such block, so callers keep the previous behavior.
 */
export function extractActBodyHtml(html: string): string | undefined {
  const start = /<div\b[^>]*\bid=["']parent-fieldname-text["'][^>]*>/i.exec(html);
  if (!start || start.index === undefined) return undefined;
  const tag = /<(\/?)div\b[^>]*>/gi;
  tag.lastIndex = start.index + start[0].length;
  let depth = 1;
  for (let match = tag.exec(html); match; match = tag.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) {
      const body = html.slice(start.index + start[0].length, match.index).trim();
      return body || undefined;
    }
  }
  return undefined;
}

function extractH1(html: string): string | undefined {
  const match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  return match?.[1] ? textFromHtml(match[1]) : undefined;
}

function extractH1s(html: string): string[] {
  return [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)]
    .map((match) => (match[1] ? textFromHtml(match[1]) : ''))
    .filter(Boolean);
}

function extractAnchors(html: string, baseUrl: string): Anchor[] {
  const anchors: Anchor[] = [];
  const pattern = /<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi;

  for (const match of html.matchAll(pattern)) {
    const href = decodeHtmlEntities(match[2] ?? '').trim();
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) {
      continue;
    }

    let url: string;
    try {
      url = new URL(href, baseUrl).toString();
    } catch {
      continue;
    }

    const text = textFromHtml(match[3] ?? '');
    if (!text) {
      continue;
    }

    anchors.push({ text, url });
  }

  return anchors;
}

/**
 * The portal writes years with two digits ("100/97", "DOU de 29.07.26").
 * CONFAZ acts exist since the 1970s, so 70–99 are 19xx and 00–69 are 20xx
 * (same pivot as the DOE-SP rules).
 */
function expandTwoDigitYear(rawYear: number): number {
  if (rawYear >= 100) return rawYear;
  return rawYear >= 70 ? 1900 + rawYear : 2000 + rawYear;
}

function parseActReference(
  value: string,
): { number: number; year: number } | undefined {
  const match = /(?:N[º°.]?\s*)?(\d{1,3})\s*\/\s*(\d{2,4})/i.exec(value);
  if (!match?.[1] || !match[2]) {
    return undefined;
  }

  const number = Number.parseInt(match[1], 10);
  const rawYear = Number.parseInt(match[2], 10);
  const year = expandTwoDigitYear(rawYear);

  if (!Number.isSafeInteger(number) || number < 1 || year < 1900 || year > 2200) {
    return undefined;
  }

  return { number, year };
}

function variantFromLabel(label: string): ConfazIndexLink['variant'] {
  const normalized = stripDiacritics(label).toUpperCase();
  if (normalized.includes('RETIFICACAO')) {
    return 'RETIFICACAO';
  }
  if (normalized.includes('REPUBLICACAO')) {
    return 'REPUBLICACAO';
  }
  if (normalized.includes('ORIGINAL')) {
    return 'ORIGINAL';
  }
  return 'NORMAL';
}

function familyForKey(key: ConfazFamilyKey): ConfazFamilyDefinition {
  const family = FAMILIES.find((candidate) => candidate.key === key);
  if (!family) {
    throw new Error(`Unsupported CONFAZ family: ${key}`);
  }
  return family;
}

export function extractConfazIndexLinks(
  html: string,
  indexUrl: string,
  familyKey: ConfazFamilyKey,
  expectedYear: number,
): ConfazIndexLink[] {
  const family = familyForKey(familyKey);
  const prefix = `/legislacao/${family.path}/${expectedYear}/`;
  const byUrl = new Map<string, ConfazIndexLink>();

  for (const anchor of extractAnchors(html, indexUrl)) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(anchor.url);
    } catch {
      continue;
    }

    if (
      parsedUrl.hostname !== 'www.confaz.fazenda.gov.br' ||
      !parsedUrl.pathname.startsWith(prefix) ||
      parsedUrl.pathname === `${prefix}${expectedYear}` ||
      !family.labelPattern.test(anchor.text)
    ) {
      continue;
    }

    const reference = parseActReference(anchor.text);
    if (!reference || reference.year !== expectedYear) {
      continue;
    }

    const cleanUrl = `${parsedUrl.origin}${parsedUrl.pathname}`;
    const candidate: ConfazIndexLink = {
      family: family.key,
      year: expectedYear,
      actNumber: reference.number,
      label: normalizeSpaces(anchor.text),
      url: cleanUrl,
      variant: variantFromLabel(anchor.text),
    };

    const existing = byUrl.get(cleanUrl);
    if (!existing || existing.label.length < candidate.label.length) {
      byUrl.set(cleanUrl, candidate);
    }
  }

  return [...byUrl.values()].sort((a, b) => {
    if (a.actNumber !== b.actNumber) {
      return b.actNumber - a.actNumber;
    }
    return a.url.localeCompare(b.url);
  });
}

function parseDotDate(value: string): Date | undefined {
  const match = /(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/.exec(value);
  if (!match?.[1] || !match[2] || !match[3]) {
    return undefined;
  }

  const day = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10) - 1;
  const rawYear = Number.parseInt(match[3], 10);
  const year = expandTwoDigitYear(rawYear);
  const date = new Date(Date.UTC(year, month, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month ||
    date.getUTCDate() !== day
  ) {
    return undefined;
  }

  return date;
}

function parseLongDate(value: string): Date | undefined {
  const normalized = stripDiacritics(value).toLowerCase();
  const match = /(\d{1,2})(?:º|°)?\s+de\s+([a-z]+)\s+de\s+(\d{4})/.exec(normalized);
  if (!match?.[1] || !match[2] || !match[3]) {
    return undefined;
  }

  const day = Number.parseInt(match[1], 10);
  const month = MONTHS[match[2]];
  const year = Number.parseInt(match[3], 10);
  if (month === undefined) {
    return undefined;
  }

  const date = new Date(Date.UTC(year, month, day));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function isoDate(date: Date | undefined): string | undefined {
  return date?.toISOString().slice(0, 10);
}

function extractPublishedAt(text: string): Date | undefined {
  const match = /Publica(?:do|ç(?:ã|a)o)(?:\s+no)?\s+DOU\s+de\s+((?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4})|(?:\d{1,2}(?:º|°)?\s+de\s+[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ]+\s+de\s+\d{4}))/i.exec(text);
  if (!match?.[1]) {
    return undefined;
  }
  return parseDotDate(match[1]) ?? parseLongDate(match[1]);
}

function extractActDate(
  text: string,
  reference: { number: number; year: number },
): Date | undefined {
  const lines = text.split('\n').slice(0, 25);

  for (const line of lines) {
    const match =
      /(?:N[º°.]?\s*)?(\d{1,3})\s*,\s*DE\s+(\d{1,2}(?:º|°)?\s+DE\s+[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ]+\s+DE\s+\d{4})/i.exec(
        line,
      );

    if (!match?.[1] || !match[2]) {
      continue;
    }

    const number = Number.parseInt(match[1], 10);
    const parsed = parseLongDate(match[2]);

    if (
      number === reference.number &&
      parsed?.getUTCFullYear() === reference.year
    ) {
      return parsed;
    }
  }

  return undefined;
}

function extractRatification(text: string): {
  date?: Date;
  reference?: string;
} | undefined {
  const match = /Ratifica(?:ç|c)[aã]o\s+Nacional\s+no\s+DOU\s+de\s+((?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4})|(?:\d{1,2}(?:º|°)?\s+de\s+[A-ZÁÀÂÃÉÊÍÓÔÕÚÇ]+\s+de\s+\d{4}))(?:,\s*pelo\s+Ato\s+Declarat[oó]rio\s+([^\n.]+))?/i.exec(text);
  if (!match) {
    return undefined;
  }

  const date = match[1]
    ? parseDotDate(match[1]) ?? parseLongDate(match[1])
    : undefined;
  const reference = match[2] ? normalizeSpaces(match[2]) : undefined;

  return {
    ...(date ? { date } : {}),
    ...(reference ? { reference } : {}),
  };
}

function extractDouReference(text: string): string | undefined {
  const match = /Publicado\s+no\s+DOU[^\n]*?pelo\s+([^\n.]+)/i.exec(text);
  return match?.[1] ? normalizeSpaces(match[1]) : undefined;
}

function extractEffectiveDate(
  text: string,
  publishedAt: Date | undefined,
  ratification: ReturnType<typeof extractRatification>,
): { date?: Date; basis?: string; text?: string } {
  const effectMatch = /(?:produz(?:indo)?\s+efeitos?|efeitos?)\s+(?:a\s+partir\s+de|em)\s+([^\n.;]+)/i.exec(text);
  if (effectMatch?.[1]) {
    const date = parseDotDate(effectMatch[1]) ?? parseLongDate(effectMatch[1]);
    if (date) {
      return {
        date,
        basis: 'EXPLICIT_EFFECTS_DATE',
        text: normalizeSpaces(effectMatch[0]),
      };
    }
  }

  const ratificationPhrase = /entra\s+em\s+vigor\s+na\s+data\s+da\s+publica(?:ç|c)[aã]o\s+no\s+Di[aá]rio\s+Oficial\s+da\s+Uni[aã]o\s+de\s+sua\s+ratifica(?:ç|c)[aã]o\s+nacional/i.exec(text);
  if (ratificationPhrase && ratification?.date) {
    return {
      date: ratification.date,
      basis: 'RATIFICATION_DOU_PUBLICATION',
      text: normalizeSpaces(ratificationPhrase[0]),
    };
  }

  const publicationPhrase = /entra\s+em\s+vigor\s+na\s+data\s+(?:da(?:\s+sua)?|de\s+sua)\s+publica(?:ç|c)[aã]o\s+(?:no\s+Di[aá]rio\s+Oficial\s+da\s+Uni[aã]o|no\s+DOU)?/i.exec(text);
  if (publicationPhrase && publishedAt) {
    return {
      date: publishedAt,
      basis: 'DOU_PUBLICATION',
      text: normalizeSpaces(publicationPhrase[0]),
    };
  }

  return {};
}

type EffectiveUntil = {
  date: Date;
  basis: 'CURRENT_VALIDITY_CLAUSE' | 'EXTENSION_NOTE';
  text: string;
  amendedBy?: string;
};

// Previous wordings ("Redação anterior/original") the portal keeps below the
// current text; their dates no longer apply.
const PREVIOUS_WORDING_CLASS = /\b(?:RedaoAnt|A8-3RedacaoAnt|RemissoAnt|A8-2RemissaoAnt)\b/;
const PREVIOUS_WORDING_NOTE = /^Reda[çc][ãa]o\s+(?:original|anterior)\b/i;
const DATE_TEXT = String.raw`(\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{1,2}º?\s+de\s+[A-Za-zçÇ]+\s+de\s+\d{4})`;
// "Este convênio entra em vigor …, vigendo até 31 de dezembro de 2027."
const VALIDITY_CLAUSE = new RegExp(
  String.raw`\bEst[ea]\s+(?:conv[eê]nio|ajuste|protocolo|ato)\b[\s\S]{0,400}?\b(?:vigendo|vigorando|vigorar[aá]|vigora|produzir[aá]\s+efeitos|produzindo\s+efeitos)\s+at[eé]\s+(?:o\s+dia\s+)?` + DATE_TEXT,
  'i',
);
// Whole-act extension notes: "Prorrogado, até 31.12.27, pelo Conv. ICMS 79/25."
const EXTENSION_NOTE = new RegExp(
  String.raw`^Prorrogad[oa]s?\s*,?\s+at[eé]\s+` + DATE_TEXT + String.raw`\s*,?\s+pel[oa]\s+(.+?)\.?$`,
  'i',
);
const AMENDED_BY = /\bpel[oa]\s+((?:Conv(?:[eê]nio|\.)|Ajuste|Protocolo)\s*(?:ICMS|SINIEF|ECF)?\s*n?º?\s*\d{1,3}\/\d{2,4})/i;

function parseAnyDate(value: string): Date | undefined {
  return /^\d{1,2}[./]/.test(value.trim()) ? parseDotDate(value) : parseLongDate(value);
}

/**
 * Last day the act is in force, read from its CURRENT wording: the validity
 * clause ("vigendo até …") and the whole-act extension notes ("Prorrogado,
 * até …"). Previous wordings are ignored; the latest date wins.
 */
export function extractEffectiveUntil(bodyHtml: string): EffectiveUntil | undefined {
  const paragraphs = [...bodyHtml.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi)].map((match) => ({
    className: /\bclass=["']([^"']*)["']/i.exec(match[1] ?? '')?.[1] ?? '',
    text: textFromHtml(match[2] ?? ''),
  }));
  const hasClasses = paragraphs.some((paragraph) => paragraph.className !== '');
  const candidates: EffectiveUntil[] = [];
  let previousNote = '';
  let afterPreviousWordingNote = false;

  for (const paragraph of paragraphs) {
    if (!paragraph.text) continue;
    const isPreviousWording = hasClasses
      ? PREVIOUS_WORDING_CLASS.test(paragraph.className)
      : afterPreviousWordingNote || PREVIOUS_WORDING_NOTE.test(paragraph.text);
    afterPreviousWordingNote = !hasClasses && PREVIOUS_WORDING_NOTE.test(paragraph.text);
    if (isPreviousWording) continue;

    const extension = EXTENSION_NOTE.exec(paragraph.text);
    const extensionDate = extension?.[1] ? parseAnyDate(extension[1]) : undefined;
    if (extension && extensionDate) {
      const amendedBy = AMENDED_BY.exec(paragraph.text)?.[1];
      candidates.push({
        date: extensionDate,
        basis: 'EXTENSION_NOTE',
        text: paragraph.text,
        ...(amendedBy ? { amendedBy: normalizeSpaces(amendedBy) } : {}),
      });
    }

    const clause = VALIDITY_CLAUSE.exec(paragraph.text);
    const clauseDate = clause?.[1] ? parseAnyDate(clause[1]) : undefined;
    if (clause && clauseDate) {
      const amendedBy = /^Nova\s+reda[çc][ãa]o\b/i.test(previousNote)
        ? AMENDED_BY.exec(previousNote)?.[1]
        : undefined;
      candidates.push({
        date: clauseDate,
        basis: 'CURRENT_VALIDITY_CLAUSE',
        text: normalizeSpaces(clause[0]),
        ...(amendedBy ? { amendedBy: normalizeSpaces(amendedBy) } : {}),
      });
    }
    previousNote = paragraph.text;
  }

  // Latest date wins; on a tie the clause itself is the stronger basis.
  let best: EffectiveUntil | undefined;
  for (const candidate of candidates) {
    const diff = best ? candidate.date.getTime() - best.date.getTime() : 1;
    if (diff > 0 || (diff === 0 && candidate.basis === 'CURRENT_VALIDITY_CLAUSE')) {
      const amendedBy = candidate.amendedBy ?? (diff === 0 ? best?.amendedBy : undefined);
      best = { ...candidate, ...(amendedBy ? { amendedBy } : {}) };
    }
  }
  return best;
}

// "Publicado no DOU de …" and, on older acts, "Publicação DOU de …".
const PUBLICATION_NOTE = /^Publica(?:do|ç[ãa]o)(?:\s+no)?\s+DOU\b/i;
// Amendment history notes that older acts list before the ementa.
const AMENDMENT_NOTE = /^(Alterad[oa]s?|Revogad[oa]s?|Prorrogad[oa]s?|Acrescentad[oa]s?|Retifica[çc][ãa]o|Republica[çc][ãa]o|Vide|Nova\s+reda[çc][ãa]o|Reda[çc][ãa]o\s+dada)\b/i;

/** The portal's own description of the act (meta og:description / documentDescription). */
function extractOfficialDescription(html: string): string | undefined {
  const patterns = [
    /<meta\b[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["']/i,
    /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i,
    /<[a-z]+\b[^>]*class=["'][^"']*\bdocumentDescription\b[^"']*["'][^>]*>([\s\S]*?)<\/[a-z]+>/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    const value = match?.[1] ? normalizeSpaces(textFromHtml(decodeHtmlEntities(match[1]))) : '';
    if (value.length >= 20) return value;
  }
  return undefined;
}

function extractEmenta(mainHtml: string, text: string, heading: string, fullHtml?: string): string {
  const ementa = extractEmentaCandidate(mainHtml, text, heading);
  if (!AMENDMENT_NOTE.test(ementa)) return ementa;
  // Older acts open with "Alterado pelos Convs. …": use the next real
  // paragraph, or the portal's own description of the act.
  const paragraphs = [...mainHtml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((match) => textFromHtml(match[1] ?? ''))
    .filter(Boolean);
  const official = fullHtml ? extractOfficialDescription(fullHtml) : undefined;
  if (official && !AMENDMENT_NOTE.test(official)) return official;
  return (
    paragraphs.find(
      (paragraph) =>
        paragraph.length >= 20 &&
        !AMENDMENT_NOTE.test(paragraph) &&
        !PUBLICATION_NOTE.test(paragraph) &&
        !/^Ratifica/i.test(paragraph) &&
        !paragraph.toUpperCase().startsWith(heading.toUpperCase()),
    ) ?? ementa
  );
}

function extractEmentaCandidate(mainHtml: string, text: string, heading: string): string {
  const paragraphs = [...mainHtml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((match) => textFromHtml(match[1] ?? ''))
    .filter(Boolean);

  for (const paragraph of paragraphs) {
    if (
      paragraph.length >= 20 &&
      !PUBLICATION_NOTE.test(paragraph) &&
      !/^Ratifica/i.test(paragraph) &&
      !/^Imprimir$/i.test(paragraph) &&
      !paragraph.toUpperCase().startsWith(heading.toUpperCase())
    ) {
      return paragraph;
    }
  }

  const lines = text.split('\n');
  const headingIndex = lines.findIndex((line) => normalizeSpaces(line) === normalizeSpaces(heading));
  const candidates = headingIndex >= 0 ? lines.slice(headingIndex + 1) : lines;
  for (const line of candidates) {
    const normalized = normalizeSpaces(line);
    if (
      normalized.length >= 20 &&
      !PUBLICATION_NOTE.test(normalized) &&
      !/^Ratifica/i.test(normalized) &&
      !/^Imprimir$/i.test(normalized) &&
      !/^(CONV[ÊE]NIO|AJUSTE|ATO|PROTOCOLO)\b/i.test(normalized)
    ) {
      return normalized;
    }
  }

  return heading;
}

function inferVariantFromPage(heading: string, indexVariant?: ConfazIndexLink['variant']): ConfazIndexLink['variant'] {
  const headingVariant = variantFromLabel(heading);
  return headingVariant !== 'NORMAL' ? headingVariant : (indexVariant ?? 'NORMAL');
}

function canonicalActType(baseActType: string, variant: ConfazIndexLink['variant']): string {
  switch (variant) {
    case 'RETIFICACAO':
      return `RETIFICAÇÃO DE ${baseActType}`;
    case 'REPUBLICACAO':
      return `REPUBLICAÇÃO DE ${baseActType}`;
    case 'ORIGINAL':
      return `ORIGINAL DE ${baseActType}`;
    case 'NORMAL':
      return baseActType;
  }
}

function extractFileLinks(mainHtml: string, officialUrl: string): ConnectorFile[] {
  const fileExtensions = /\.(pdf|zip|xlsx?|csv|xml|docx?|ods|odt)(?:$|[?#])/i;
  const seen = new Set<string>();
  const files: ConnectorFile[] = [];

  for (const anchor of extractAnchors(mainHtml, officialUrl)) {
    let url: URL;
    try {
      url = new URL(anchor.url);
    } catch {
      continue;
    }

    if (
      url.hostname !== 'www.confaz.fazenda.gov.br' ||
      (!fileExtensions.test(url.pathname) && !url.pathname.includes('@@download/file'))
    ) {
      continue;
    }

    const cleanUrl = url.toString();
    if (seen.has(cleanUrl)) {
      continue;
    }
    seen.add(cleanUrl);

    const extensionMatch = /\.([a-z0-9]+)(?:$|[?#])/i.exec(url.pathname);
    const extension = extensionMatch?.[1]?.toLowerCase();
    const mimeType = extension === 'pdf'
      ? 'application/pdf'
      : extension === 'zip'
        ? 'application/zip'
        : undefined;

    files.push({
      url: cleanUrl,
      ...(anchor.text ? { name: anchor.text } : {}),
      ...(mimeType ? { mimeType } : {}),
      metadata: {
        discoveredOnOfficialPage: officialUrl,
      },
    });
  }

  return files;
}

function extractRelatedLinks(mainHtml: string, officialUrl: string): Array<{ label: string; url: string }> {
  const seen = new Set<string>();
  const related: Array<{ label: string; url: string }> = [];
  const fileExtensions = /\.(pdf|zip|xlsx?|csv|xml|docx?|ods|odt)(?:$|[?#])/i;

  for (const anchor of extractAnchors(mainHtml, officialUrl)) {
    let url: URL;
    try {
      url = new URL(anchor.url);
    } catch {
      continue;
    }

    if (
      url.hostname !== 'www.confaz.fazenda.gov.br' ||
      url.toString() === officialUrl ||
      fileExtensions.test(url.pathname) ||
      url.pathname.includes('@@download/file') ||
      /Voltar para o topo|Tweet|Imprimir/i.test(anchor.text)
    ) {
      continue;
    }

    const cleanUrl = `${url.origin}${url.pathname}${url.search}`;
    const key = `${anchor.text}\u0000${cleanUrl}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    related.push({ label: anchor.text, url: cleanUrl });
  }

  return related.slice(0, 50);
}

function explicitUfMentions(ementa: string): string[] {
  let remaining = stripDiacritics(ementa).toLowerCase();
  const ufs: string[] = [];
  const states = [...STATE_NAMES].sort((a, b) => b[0].length - a[0].length);

  for (const [name, uf] of states) {
    const token = stripDiacritics(name).toLowerCase();
    const pattern = new RegExp(`\\b${token.replace(/\s+/g, '\\s+')}\\b`, 'gi');
    if (pattern.test(remaining)) {
      ufs.push(uf);
      remaining = remaining.replace(pattern, ' '.repeat(token.length));
    }
  }

  return [...new Set(ufs)].sort();
}

function extractContentText(mainHtml: string, heading: string): string {
  const text = blockTextFromHtml(mainHtml);
  const lines = text.split('\n');
  const startIndex = lines.findIndex((line) => normalizeSpaces(line) === normalizeSpaces(heading));
  const useful = startIndex >= 0 ? lines.slice(startIndex) : lines;
  const endIndex = useful.findIndex((line) => /^(Voltar para o topo|Desenvolvido com o CMS)/i.test(line));
  const sliced = endIndex >= 0 ? useful.slice(0, endIndex) : useful;
  const body = sliced
    .filter((line) => !/^Tweet$/i.test(line) && !/^Imprimir$/i.test(line))
    .join('\n')
    .trim();

  return normalizeSpaces(body.split('\n')[0] ?? '') === normalizeSpaces(heading)
    ? body
    : `${heading}\n${body}`.trim();
}

function metadataDate(date: Date | undefined): string | undefined {
  return date ? isoDate(date) : undefined;
}

export function parseConfazPublicationHtml(
  html: string,
  officialUrl: string,
  familyKey: ConfazFamilyKey,
  indexVariant?: ConfazIndexLink['variant'],
): ConnectorPublication {
  const family = familyForKey(familyKey);
  const mainHtml = extractMainHtml(html);
  // Prefer the act heading (documentFirstHeading); some page versions also
  // render the portal title ("CONFAZ") as an earlier <h1>.
  const heading =
    extractH1s(html).find((text) => family.labelPattern.test(text)) ??
    extractH1(html) ??
    extractH1(mainHtml);

  if (!heading || !family.labelPattern.test(heading)) {
    throw new ConnectorError(
      `CONFAZ page does not contain the expected ${family.actType} heading`,
      {
        kind: 'PROCESSING_ERROR',
        code: 'CONFAZ_ACT_HEADING_NOT_FOUND',
        retryable: false,
        metadata: { officialUrl, family: familyKey },
      },
    );
  }

  const reference = parseActReference(heading);
  if (!reference) {
    throw new ConnectorError(
      'CONFAZ act number/year could not be parsed from the official heading',
      {
        kind: 'PROCESSING_ERROR',
        code: 'CONFAZ_ACT_REFERENCE_NOT_FOUND',
        retryable: false,
        metadata: { officialUrl, heading },
      },
    );
  }

  const content = extractContentText(mainHtml, heading);
  const ementa = extractEmenta(mainHtml, content, heading, html);
  const publishedAt = extractPublishedAt(content);
  const actDate = extractActDate(content, reference);
  const ratification = extractRatification(content);
  const effective = extractEffectiveDate(content, publishedAt, ratification);
  const bodyHtml = extractActBodyHtml(html) ?? mainHtml;
  const effectiveUntil = extractEffectiveUntil(bodyHtml);
  const variant = inferVariantFromPage(heading, indexVariant);
  const files = extractFileLinks(mainHtml, officialUrl);
  const relatedLinks = extractRelatedLinks(mainHtml, officialUrl);
  // Signatory blocks list nearly every state and must not be interpreted
  // as normative applicability/mention. Only inspect the normative body.
  const normativeContent = content.split(
    /\nPresidente\s+do\s+CONFAZ\b/i,
  )[0] ?? content;
  const ufMentions = explicitUfMentions(normativeContent);
  const parsedUrl = new URL(officialUrl);
  const sourcePath = parsedUrl.pathname;

  const douReference = extractDouReference(content);

  const metadata: Record<string, unknown> = {
    source: 'CONFAZ',
    sourceRole: 'ENRICHMENT',
    ingestionChannel: 'CONFAZ_PORTAL',
    officialUrlGranularity: 'DOCUMENT',
    sourcePath,
    family: familyKey,
    year: reference.year,
    actNumberNumeric: reference.number,
    officialHeading: heading,
    officialActNumber: `${reference.number}/${String(reference.year).slice(-2)}`,
    variant,
    ...(actDate ? { actDate: metadataDate(actDate) } : {}),
    ...(publishedAt
      ? {
          dou: {
            publicationDate: metadataDate(publishedAt),
            ...(douReference ? { reference: douReference } : {}),
          },
        }
      : {}),
    ...(ratification
      ? {
          ratification: {
            ...(ratification.date ? { publicationDate: metadataDate(ratification.date) } : {}),
            ...(ratification.reference ? { reference: ratification.reference } : {}),
          },
        }
      : {}),
    ...(effective.basis || effective.text
      ? {
          effectiveDateBasis: effective.basis,
          effectiveText: effective.text,
        }
      : {}),
    ...(effectiveUntil
      ? {
          effectiveUntil: metadataDate(effectiveUntil.date),
          effectiveUntilBasis: effectiveUntil.basis,
          effectiveUntilText: effectiveUntil.text,
          ...(effectiveUntil.amendedBy ? { effectiveUntilAmendedBy: effectiveUntil.amendedBy } : {}),
        }
      : {}),
    ...(ufMentions.length > 0
      ? { explicitUfMentions: ufMentions, explicitUfMentionsSource: 'NORMATIVE_TEXT_MENTIONS' }
      : {}),
    ...(relatedLinks.length > 0 ? { relatedLinks } : {}),
  };

  return {
    title: ementa,
    agency: 'CONFAZ',
    sphere: 'FEDERAL',
    actType: canonicalActType(family.actType, variant),
    actNumber: `${reference.number}/${reference.year}`,
    ...(publishedAt ? { publishedAt } : {}),
    ...(effective.date ? { effectiveAt: effective.date } : {}),
    content,
    presentationHtml: bodyHtml,
    officialUrl,
    externalId: sourcePath,
    ...(files.length > 0 ? { files } : {}),
    metadata,
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function parseSourceConfig(config: Record<string, unknown>): ParsedSourceConfig {
  const confaz = asRecord(config.confaz) ?? config;
  const baselinesRaw = asRecord(confaz.incrementalBaselines);
  const baselines: ParsedSourceConfig['baselines'] = {};

  if (baselinesRaw) {
    for (const family of FAMILIES) {
      const familyRaw = asRecord(baselinesRaw[family.key]);
      if (!familyRaw) {
        continue;
      }
      const parsed: Record<string, number> = {};
      for (const [year, value] of Object.entries(familyRaw)) {
        if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
          parsed[year] = value;
        }
      }
      baselines[family.key] = parsed;
    }
  }

  const incrementalYears = Array.isArray(confaz.incrementalYears)
    ? confaz.incrementalYears.filter(
        (value): value is number =>
          typeof value === 'number' &&
          Number.isSafeInteger(value) &&
          value >= 1900 &&
          value <= 2200,
      )
    : undefined;

  return {
    baselines,
    ...(incrementalYears && incrementalYears.length > 0
      ? { incrementalYears: [...new Set(incrementalYears)] }
      : {}),
  };
}

function currentYearAndMonth(now: Date): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CONFAZ_TIMEZONE,
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(now);

  const year = Number(parts.find((part) => part.type === 'year')?.value);
  const month = Number(parts.find((part) => part.type === 'month')?.value);

  if (!Number.isSafeInteger(year) || !Number.isSafeInteger(month)) {
    throw new Error('Could not resolve current date for CONFAZ collection');
  }

  return { year, month };
}

function yearsForIncrementalCollection(now: Date, config: ParsedSourceConfig): number[] {
  if (config.incrementalYears) {
    return [...config.incrementalYears].sort((a, b) => b - a);
  }

  const current = currentYearAndMonth(now);
  return current.month <= 2
    ? [current.year, current.year - 1]
    : [current.year];
}

function baselineFor(
  config: ParsedSourceConfig,
  family: ConfazFamilyKey,
  year: number,
): number | undefined {
  return config.baselines[family]?.[String(year)];
}

function officialPath(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function originMatchesFamilyYear(
  origin: ConfazKnownOrigin,
  family: ConfazFamilyDefinition,
  year: number,
): boolean {
  try {
    const parsed = new URL(origin.officialUrl);
    return parsed.pathname.startsWith(`/legislacao/${family.path}/${year}/`);
  } catch {
    return false;
  }
}

function chooseLinksToFetch(
  links: ConfazIndexLink[],
  family: ConfazFamilyDefinition,
  year: number,
  config: ParsedSourceConfig,
  knownOrigins: ConfazKnownOrigin[],
  refreshKnownPerFamily: number,
  bootstrapWindowPerFamily: number,
): {
  links: ConfazIndexLink[];
  skippedPreBaseline: number;
  bootstrapLimited: boolean;
} {
  const knownByUrl = new Map(
    knownOrigins.map((origin) => [officialPath(origin.officialUrl), origin]),
  );
  const familyKnown = knownOrigins
    .filter((origin) => originMatchesFamilyYear(origin, family, year))
    .sort((a, b) => a.lastSeenAt.getTime() - b.lastSeenAt.getTime());
  const baseline = baselineFor(config, family.key, year);

  const selected = new Map<string, ConfazIndexLink>();
  let skippedPreBaseline = 0;
  let bootstrapLimited = false;

  const knownIndexedActs = links.filter((link) =>
    knownByUrl.has(officialPath(link.url)),
  );
  const highestKnownActNumber = knownIndexedActs.reduce<number | undefined>(
    (highest, link) =>
      highest === undefined || link.actNumber > highest
        ? link.actNumber
        : highest,
    undefined,
  );
  const recentDiscoveryUrls = new Set(
    links
      .slice(0, bootstrapWindowPerFamily)
      .map((link) => officialPath(link.url)),
  );

  for (const link of links) {
    const key = officialPath(link.url);
    const known = knownByUrl.has(key);
    const special = link.variant !== 'NORMAL';

    if (known) {
      continue;
    }

    const aboveConfiguredBaseline =
      baseline !== undefined && link.actNumber > baseline;
    const aboveObservedHighWater =
      baseline === undefined &&
      highestKnownActNumber !== undefined &&
      link.actNumber > highestKnownActNumber;
    const inRecentDiscoveryWindow =
      baseline === undefined &&
      familyKnown.length > 0 &&
      recentDiscoveryUrls.has(key);

    if (
      special ||
      aboveConfiguredBaseline ||
      aboveObservedHighWater ||
      inRecentDiscoveryWindow
    ) {
      selected.set(key, link);
      continue;
    }

    if (baseline !== undefined && link.actNumber <= baseline) {
      skippedPreBaseline += 1;
    }
  }

  if (baseline === undefined && familyKnown.length === 0) {
    bootstrapLimited = true;
    for (const link of links.slice(0, bootstrapWindowPerFamily)) {
      selected.set(officialPath(link.url), link);
    }
    for (const link of links.filter((candidate) => candidate.variant !== 'NORMAL')) {
      selected.set(officialPath(link.url), link);
    }
  }

  if (refreshKnownPerFamily > 0 && familyKnown.length > 0) {
    const oldest = familyKnown.slice(0, refreshKnownPerFamily);
    const byUrl = new Map(links.map((link) => [officialPath(link.url), link]));
    for (const origin of oldest) {
      const link = byUrl.get(officialPath(origin.officialUrl));
      if (link) {
        selected.set(officialPath(link.url), link);
      }
    }

    const latestKnown = links.find((link) => knownByUrl.has(officialPath(link.url)));
    if (latestKnown) {
      selected.set(officialPath(latestKnown.url), latestKnown);
    }
  }

  return {
    links: [...selected.values()].sort((a, b) => b.actNumber - a.actNumber),
    skippedPreBaseline,
    bootstrapLimited,
  };
}

function retryAfterSeconds(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (!value) {
    return undefined;
  }

  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }

  const date = new Date(value);
  if (!Number.isNaN(date.getTime())) {
    return Math.max(0, Math.ceil((date.getTime() - Date.now()) / 1000));
  }

  return undefined;
}

function decodeResponseBody(buffer: ArrayBuffer, contentType: string | null): string {
  const charset = /charset\s*=\s*([^;\s]+)/i.exec(contentType ?? '')?.[1]
    ?.replace(/["']/g, '')
    .toLowerCase();

  const label = charset === 'iso-8859-1' || charset === 'latin1'
    ? 'windows-1252'
    : charset === 'windows-1252'
      ? 'windows-1252'
      : 'utf-8';

  try {
    return new TextDecoder(label).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

function networkFailureDetail(error: unknown): string | undefined {
  if (!(error instanceof Error)) {
    return typeof error === 'string' ? error : undefined;
  }

  const details: string[] = [`${error.name}: ${error.message}`];
  const cause = (error as Error & { cause?: unknown }).cause;

  if (cause instanceof Error) {
    const code = (cause as Error & { code?: unknown }).code;
    details.push(
      `${cause.name}: ${cause.message}${typeof code === 'string' ? ` [${code}]` : ''}`,
    );
  } else if (cause !== undefined) {
    details.push(String(cause));
  }

  return details.filter(Boolean).join(' <- ');
}

/**
 * Transport failure classes. Only the first group happens before any byte is
 * exchanged with the host (no DNS answer, no TCP handshake); those prove the
 * route is unusable for this attempt and justify skipping the remaining
 * indexes. TLS, reset and response timeouts reached the host and keep the
 * normal per-index behaviour.
 */
export type ConfazNetworkFailureClass =
  | 'DNS_FAILURE'
  | 'TCP_CONNECT_TIMEOUT'
  | 'CONNECTION_REFUSED'
  | 'NETWORK_UNREACHABLE'
  | 'TLS_FAILURE'
  | 'CONNECTION_RESET'
  | 'RESPONSE_TIMEOUT'
  | 'UNKNOWN_NETWORK_ERROR';

const UNREACHABLE_FAILURE_CLASSES: ReadonlySet<ConfazNetworkFailureClass> = new Set([
  'DNS_FAILURE',
  'TCP_CONNECT_TIMEOUT',
  'CONNECTION_REFUSED',
  'NETWORK_UNREACHABLE',
]);

function errorCodes(error: unknown): string[] {
  const codes: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const code = (current as Error & { code?: unknown }).code;
    if (typeof code === 'string') {
      codes.push(code);
    }
    current = (current as Error & { cause?: unknown }).cause;
  }
  return codes;
}

export function classifyConfazNetworkFailure(error: unknown): ConfazNetworkFailureClass {
  const codes = errorCodes(error);
  const has = (...candidates: string[]) => codes.some((code) => candidates.includes(code));

  if (has('ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NONAME')) return 'DNS_FAILURE';
  if (has('UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT')) return 'TCP_CONNECT_TIMEOUT';
  if (has('ECONNREFUSED')) return 'CONNECTION_REFUSED';
  if (has('ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL')) return 'NETWORK_UNREACHABLE';
  if (codes.some((code) => code.startsWith('ERR_TLS') || code.startsWith('ERR_SSL') || code.includes('CERT') || code === 'EPROTO')) {
    return 'TLS_FAILURE';
  }
  if (has('ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE')) return 'CONNECTION_RESET';
  if (has('UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT')) return 'RESPONSE_TIMEOUT';
  return 'UNKNOWN_NETWORK_ERROR';
}

function networkConnectorError(error: unknown, url: string, route: ConfazRoute): ConnectorError {
  if (error instanceof ConnectorError) {
    return error;
  }

  const detail = route === 'DIRECT' ? networkFailureDetail(error) : undefined;
  const failureClass = classifyConfazNetworkFailure(error);

  return new ConnectorError(
    `CONFAZ network request failed for ${url} [${failureClass}]${detail ? `: ${detail}` : ''}`,
    {
      kind: 'NETWORK_ERROR',
      code: 'CONFAZ_NETWORK_ERROR',
      retryable: true,
      metadata: {
        url,
        route,
        failureClass,
        ...(detail ? { networkFailureDetail: detail } : {}),
      },
      ...(route === 'DIRECT' ? { cause: error } : {}),
    },
  );
}

class RequestGate {
  private lastStartedAt = 0;

  constructor(
    private readonly spacingMs: number,
  ) {}

  async wait(signal: AbortSignal): Promise<void> {
    const remaining = this.spacingMs - (Date.now() - this.lastStartedAt);
    if (remaining > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, remaining);
        const abort = () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        if (signal.aborted) {
          abort();
          return;
        }
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    this.lastStartedAt = Date.now();
  }
}

export class ConfazConnector implements CollectionConnector {
  readonly key = CONFAZ_CONNECTOR_KEY;
  readonly version = 'confaz-1.1.0';

  private readonly fetchImpl: typeof fetch;
  private readonly route: ConfazRoute;
  private readonly proxyUrl: string | undefined;
  private proxyAgent?: Agent;
  private readonly readSourceState: ConfazSourceStateReader | undefined;
  private readonly now: () => Date;
  private readonly refreshKnownPerFamily: number;
  private readonly bootstrapWindowPerFamily: number;
  private readonly requestGate: RequestGate;

  constructor(options: ConfazConnectorOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.proxyUrl = options.proxyUrl;
    this.route = this.proxyUrl === undefined ? 'DIRECT' : 'HTTP_PROXY';
    this.readSourceState = options.readSourceState;
    this.now = options.now ?? (() => new Date());
    this.refreshKnownPerFamily =
      options.refreshKnownPerFamily ?? DEFAULT_REFRESH_KNOWN_PER_FAMILY;
    this.bootstrapWindowPerFamily =
      options.bootstrapWindowPerFamily ?? DEFAULT_BOOTSTRAP_WINDOW_PER_FAMILY;
    this.requestGate = new RequestGate(
      options.requestSpacingMs ?? DEFAULT_REQUEST_SPACING_MS,
    );
  }

  private async fetchHtml(url: string, signal: AbortSignal): Promise<FetchHtmlResult> {
    await this.requestGate.wait(signal);

    let response: Response;
    try {
      const headers = {
        'User-Agent': 'RadarFiscal/0.1 (+https://github.com/fabiojuniort-cyber/radar-fiscal-backend; CONFAZ connector)',
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        'Accept-Language': 'pt-BR,pt;q=0.9',
      };
      if (this.proxyUrl !== undefined) {
        this.proxyAgent ??= createProxyAgent(this.proxyUrl);
        response = await fetchViaProxy(url, signal, { ...headers, 'Accept-Encoding': 'identity' }, this.proxyAgent);
      } else {
        response = await this.fetchImpl(url, { method: 'GET', redirect: 'follow', signal, headers });
      }
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      throw networkConnectorError(error, url, this.route);
    }

    if (!response.ok) {
      const retryAfter = retryAfterSeconds(response);
      const retryable = response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500;
      const kind = response.status === 429
        ? 'RATE_LIMITED' as const
        : response.status >= 500
          ? 'SOURCE_UNAVAILABLE' as const
          : 'HTTP_ERROR' as const;

      throw new ConnectorError(
        `CONFAZ returned HTTP ${response.status} for ${url}`,
        {
          kind,
          code: response.status === 429 ? 'CONFAZ_RATE_LIMITED' : 'CONFAZ_HTTP_ERROR',
          retryable,
          httpStatus: response.status,
          ...(retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}),
          metadata: { url, statusText: response.statusText },
        },
      );
    }

    const contentType = response.headers.get('content-type');
    if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) {
      throw new ConnectorError(
        `CONFAZ returned unexpected content type ${contentType}`,
        {
          kind: 'PROCESSING_ERROR',
          code: 'CONFAZ_UNEXPECTED_CONTENT_TYPE',
          retryable: false,
          metadata: { url, contentType },
        },
      );
    }

    const buffer = await response.arrayBuffer();
    return {
      html: decodeResponseBody(buffer, contentType),
      finalUrl: response.url || url,
      ...(contentType ? { contentType } : {}),
      ...(response.headers.get('etag') ? { etag: response.headers.get('etag')! } : {}),
      ...(response.headers.get('last-modified')
        ? { lastModified: response.headers.get('last-modified')! }
        : {}),
    };
  }

  async collect(context: ConnectorExecutionContext): Promise<ConnectorResult> {
    const state = this.readSourceState
      ? await this.readSourceState(context.sourceId)
      : { connectorConfig: {}, knownOrigins: [] };
    const config = parseSourceConfig(state.connectorConfig);
    const years = yearsForIncrementalCollection(this.now(), config);
    const publications: ConnectorPublication[] = [];
    const partialFailures: NonNullable<ConnectorResult['partialFailures']> = [];

    let indexesAttempted = 0;
    let indexesSucceeded = 0;
    let detailPagesAttempted = 0;
    let skippedPreBaseline = 0;
    let bootstrapLimited = false;

    for (const year of years) {
      for (const family of FAMILIES) {
        const indexUrl = `${CONFAZ_BASE_URL}/legislacao/${family.path}/${year}/${year}`;
        indexesAttempted += 1;

        let index: FetchHtmlResult;
        try {
          index = await this.fetchHtml(indexUrl, context.signal);
          indexesSucceeded += 1;
        } catch (error) {
          if (context.signal.aborted) {
            throw error;
          }
          const connectorError = networkConnectorError(error, indexUrl, this.route);
          partialFailures.push({
            code: connectorError.code,
            message: connectorError.message,
            itemReference: indexUrl,
          });

          // The host was never reached in this attempt: repeating the same
          // connect against the remaining indexes only burns the run budget
          // (4 x 10 s per attempt observed in production). Fail the attempt
          // now; the engine still applies the normal retry policy.
          const failureClass = connectorError.metadata?.failureClass as
            | ConfazNetworkFailureClass
            | undefined;
          if (
            indexesSucceeded === 0 &&
            failureClass !== undefined &&
            UNREACHABLE_FAILURE_CLASSES.has(failureClass)
          ) {
            throw new ConnectorError(
              `CONFAZ host unreachable via ${this.route} route (${failureClass}); remaining indexes skipped in this attempt. ${connectorError.message}`,
              {
                kind: 'SOURCE_UNAVAILABLE',
                code: 'CONFAZ_HOST_UNREACHABLE',
                retryable: true,
                metadata: {
                  route: this.route,
                  failureClass,
                  sourceConsulted: false,
                  years,
                  indexesAttempted,
                  indexesPlanned: years.length * FAMILIES.length,
                  failedUrl: indexUrl,
                  ...(connectorError.metadata?.networkFailureDetail
                    ? { networkFailureDetail: connectorError.metadata.networkFailureDetail }
                    : {}),
                },
                cause: error,
              },
            );
          }
          continue;
        }

        const links = extractConfazIndexLinks(index.html, index.finalUrl, family.key, year);
        const selected = chooseLinksToFetch(
          links,
          family,
          year,
          config,
          state.knownOrigins,
          this.refreshKnownPerFamily,
          this.bootstrapWindowPerFamily,
        );
        skippedPreBaseline += selected.skippedPreBaseline;
        bootstrapLimited ||= selected.bootstrapLimited;

        for (const link of selected.links) {
          detailPagesAttempted += 1;
          try {
            const detail = await this.fetchHtml(link.url, context.signal);
            const publication = parseConfazPublicationHtml(
              detail.html,
              detail.finalUrl,
              family.key,
              link.variant,
            );
            publication.metadata = {
              ...(publication.metadata ?? {}),
              indexUrl,
              indexLabel: link.label,
              sourceEtag: detail.etag,
              sourceLastModified: detail.lastModified,
            };
            publications.push(publication);
          } catch (error) {
            if (context.signal.aborted) {
              throw error;
            }
            const connectorError = networkConnectorError(error, link.url, this.route);
            partialFailures.push({
              code: connectorError.code,
              message: connectorError.message,
              itemReference: link.url,
            });
          }
        }
      }
    }

    if (indexesAttempted > 0 && indexesSucceeded === 0) {
      const failureSamples = partialFailures.slice(0, 4);
      const firstFailure = failureSamples[0];
      throw new ConnectorError(
        firstFailure
          ? `All CONFAZ annual indexes failed in this attempt. First failure: ${firstFailure.message}`
          : 'All CONFAZ annual indexes failed in this attempt',
        {
          kind: 'SOURCE_UNAVAILABLE',
          code: 'CONFAZ_ALL_INDEXES_FAILED',
          retryable: true,
          metadata: {
            route: this.route,
            sourceConsulted: false,
            years,
            indexFailureCount: partialFailures.length,
            failureSamples,
          },
        },
      );
    }

    return {
      publications,
      ...(partialFailures.length > 0 ? { partialFailures } : {}),
      metadata: {
        source: 'CONFAZ',
        connectorVersion: this.version,
        route: this.route,
        sourceConsulted: true,
        years,
        indexesAttempted,
        indexesSucceeded,
        detailPagesAttempted,
        publicationCount: publications.length,
        skippedPreBaseline,
        knownOriginCount: state.knownOrigins.length,
        bootstrapLimited,
        requestSpacingMs: DEFAULT_REQUEST_SPACING_MS,
      },
    };
  }
}
