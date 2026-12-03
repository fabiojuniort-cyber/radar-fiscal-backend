import { Parser } from 'htmlparser2';
import { verifyNormasLegPreparation, type NormasLegBlock, type NormasLegPreparation } from './normas-leg-preparation.js';
import { PORTAL_MAX_NODES, verifyOfficialAct, type OfficialActPreparation } from './official-portal-preparation.js';
import type { AnatomyPart, AnatomyResult } from './contract.js';
import { NfcQuarantineError, NFC_DIAGNOSTICS, decideRecovery, exactToShadow, type RecoveryDecision, type ShadowContext } from './nfc-recovery.js';
import { assertCompiledRules, defaultRules, type CompiledRules } from './profile-rules.js';
import { verifySefazSpPortalProvenance, type SefazSpPortalPreparation } from './sefaz-sp-preparation.js';
import { verifyRfbQuoteResumePlan, type RfbQuoteResumePlan } from './rfb-quote-resume.js';

export class SefazSpProvenanceError extends TypeError {
  readonly code = 'sefaz_sp_portal_provenance_unverified';
  constructor(message: string) { super(message); this.name = 'SefazSpProvenanceError'; }
}

export interface AnatomyReaderInput {
  source: 'NORMAS-LEG' | 'PLANALTO' | 'CONFAZ' | 'DOU' | 'DOE-SP' | 'RFB' | 'SEFAZ-SP-PORTAL';
  representationId: string;
  html?: string | undefined;
  text?: string | undefined;
  missingResources?: string[];
  officialAct?: OfficialActPreparation | undefined;
  normasLeg?: NormasLegPreparation | undefined;
  /** Compiled effective profile for this source; defaults to the shipped DEFAULT_PROFILES. */
  rules?: CompiledRules;
  /**
   * ANAT-L15/L16/L17: out-of-band proof that `html` is the output of prepareSefazSpPortalPage in this process for
   * resource `representationId`. Required (fail-closed) for source SEFAZ-SP-PORTAL; ignored for every other source.
   */
  sefazSpPortal?: SefazSpPortalPreparation | undefined;
  /**
   * ANAT-L20: plan issued by planRfbQuoteResume for this exact HTML and representationId (source RFB only). It can only
   * add the review signal `rfb_quote_unclosed_resume_candidate`; parts, contexts, types and sourceMap never change.
   */
  rfbQuoteResume?: RfbQuoteResumePlan | undefined;
}
export type AnatomyReaderResult = Pick<AnatomyResult, 'canonicalText' | 'parts' | 'sourceMap' | 'coverage' | 'limitations' | 'status'>;
export const ANATOMY_READER_LIMITS = Object.freeze({ maxBytes: 2 * 1024 * 1024, maxDepth: 128, maxNodes: 50_000 });
type Pointer = AnatomyPart['sourcePointers'][number];
type Node = { tag: string; attrs: Record<string, string>; path: string; start: number; end: number;
  children: Node[]; text: string | null; span: { start: number; end: number }; blocked: boolean };
/** ANAT-STRUCT-01: grouping levels nest inside an annex (rank 2) and above articles/clauses (rank 3). */
// ANAT-L11: PARTE (above LIVRO, as LC 95/98 art. 10 VIII and the RFB tiposSegmento hierarchy declare) is reachable only
// through a type declared by the RFB document itself; the free-text grammar (GROUP) does not recognise it.
const GROUP_RANK: Record<string, [string, number]> = {
  PARTE: ['part', 2.05], LIVRO: ['book', 2.1], TITULO: ['title', 2.2], CAPITULO: ['chapter', 2.3], SECAO: ['section', 2.4], SUBSECAO: ['subsection', 2.5],
};
const SOLE_PARAGRAPH = /^par[áa]grafo\s+[úu]nico(?![\p{L}\p{N}_])/iu;
const CONSIDERANDO = /^considerando(?![\p{L}\p{N}_])/iu;
const groupLevel = (word: string) => GROUP_RANK[word.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase()]!;
const GROUP = /^(LIVRO|T[ÍI]TULO|CAP[ÍI]TULO|SE[ÇC][ÃA]O|SUBSE[ÇC][ÃA]O|Livro|T[íi]tulo|Cap[íi]tulo|Se[çc][ãa]o|Subse[çc][ãa]o)\s+(?:[IVXLCDM]+|\d+|[ÚU]NIC[OA]|[ÚU]nic[oa])(?:\s*[-–—:.]|\s*$)/u;
type Descriptor = { type: AnatomyPart['type']; context: AnatomyPart['context']; reason: string; rank: number; itemNumber?: string };
const blocks = new Set(['p', 'div', 'section', 'h1', 'h2', 'h3', 'h4', 'li', 'table', 'tr', 'td', 'th', 'article']);
// Attested headings for the compiled ccivil_03 chapter layout. Standalone matches
// lack proof: the reader also requires a centered paragraph immediately after a chapter.
const planaltoChapterTitles = new Set([
  'DA CONTRIBUIÇÃO PARA O PIS/PASEP E COFINS',
  'DO IMPOSTO SOBRE A RENDA',
  'DO IMPOSTO SOBRE OPERAÇÕES DE CRÉDITO, CÂMBIO E SEGURO, OU RELATIVAS A TÍTULOS OU VALORES MOBILIÁRIOS',
  'DA COBRANÇA NÃO-CUMULATIVA DO PIS E DO PASEP',
  'DA COBRANÇA NÃO-CUMULATIVA DA COFINS',
  'DAS OUTRAS DISPOSIÇÕES RELATIVAS À LEGISLAÇÃO',
  'DAS OUTRAS DISPOSIÇÕES RELATIVAS À LEGISLAÇÃO TRIBUTÁRIA',
  'DAS DISPOSIÇÕES RELATIVAS À LEGISLAÇÃO ADUANEIRA',
  'DISPOSIÇÕES FINAIS',
  'DAS DISPOSIÇÕES FINAIS',
  'DAS DISPOSIÇÕES GERAIS E FINAIS',
]);
const layoutWhitespace = /^[\p{White_Space}]*$/u;

// Only the direct document wrapper of a verified DOU fragment is transparent. Embedded images
// keep the previous path until their role and the completeness of the act can be assessed.
function hasNestedDouBody(node: Node): boolean {
  if (node.tag !== 'div' || node.start !== 0) return false;
  const documents = node.children.filter((child) => child.tag === 'html');
  if (documents.length !== 1 || documents[0]!.children.filter((child) => child.tag === 'body').length !== 1) return false;
  const pending = [...node.children];
  while (pending.length) {
    const child = pending.pop()!;
    if (child.blocked) continue;
    if (child.tag === 'img') return false;
    for (const nested of child.children) pending.push(nested);
  }
  return true;
}

const struckMarkup = (node: Node): boolean => /^(?:s|strike|del)$/u.test(node.tag)
  || /(?:^|;)\s*text-decoration(?:-line)?\s*:\s*line-through\s*(?:;|$)/iu.test(node.attrs.style ?? '');

// Some compiled Planalto pages strike the ordinal glyph itself. That is not evidence
// of an earlier wording. Any other visible struck text retains the existing guard.
function hasSubstantivePlanaltoStrike(node: Node): boolean {
  let previousText = '';
  function visit(current: Node, inherited: boolean): boolean {
    if (current.blocked) return false;
    const struck = inherited || struckMarkup(current);
    if (current.text === null) return current.children.some(child => visit(child, struck));
    const text = current.text;
    const substantive = struck && !layoutWhitespace.test(text)
      && !(/^[º°]$/u.test(text) && /\d$/u.test(previousText));
    previousText = text || previousText;
    return substantive;
  }
  return visit(node, false);
}

function hasPlanaltoAnchor(node: Node, name: string): boolean {
  if (node.blocked) return false;
  return (node.tag === 'a' && node.attrs.name?.toLowerCase() === name)
    || node.children.some(child => hasPlanaltoAnchor(child, name));
}

// A layout block may be treated as struck only when every nonblank text node carries
// the source's strike markup. A live fragment in the same paragraph keeps the block unresolved.
function isEntirelyStruck(node: Node, inherited = false): boolean {
  if (node.blocked) return true;
  const struck = inherited || struckMarkup(node);
  if (node.text !== null) return struck || layoutWhitespace.test(node.text);
  return node.children.every((child) => isEntirelyStruck(child, struck));
}

const excluded = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'head']);
const textOf = (node: Node): string => {
  const stack = [node]; let text = '';
  while (stack.length) {
    const next = stack.pop()!;
    if (next.blocked) continue;
    if (next.text !== null) text += next.text;
    else for (let i = next.children.length - 1; i >= 0; i--) stack.push(next.children[i]!);
  }
  return text;
};
const classesOf = (node: Node): string[] => {
  const found: string[] = []; const pending = [node];
  while (pending.length) {
    const current = pending.pop()!;
    found.push(...(current.attrs.class ?? '').split(/\s+/).filter(Boolean));
    pending.push(...current.children);
  }
  return found;
};
function describe(node: Node, rules: CompiledRules, matchText: (node: Node) => string = textOf): Descriptor {
  // Class scope is fixed per source (rules.classScope): CONFAZ looks at the block and its descendants, others at the block.
  const subtree = rules.classScope === 'subtree';
  const text = matchText(node).trim();
  const own = (node.attrs.class ?? '').split(/\s+/);
  const classes = subtree ? classesOf(node) : own;
  const c = rules.classes; const p = rules.reasonPrefix;
  const pick = (list: string[]): string | undefined => list.find((name) => classes.includes(name));
  const hist = classes.some((name) => c.historical.has(name));
  const context = hist ? 'historical' : 'operative_candidate';
  const note = classes.some((name) => c.editorialNote.has(name));
  if (subtree) {
    if (pick(c.epigraph)) return { type: 'epigraph', context: 'prohibited', reason: `${p}_epigraph`, rank: 100 };
    if (pick(c.summary)) return { type: 'summary', context: 'prohibited', reason: `${p}_summary`, rank: 100 };
    if (note) return { type: 'editorial_note', context: hist ? 'historical' : 'prohibited', reason: `${p}_editorial_note`, rank: 100 };
    if (pick(c.signature)) return { type: 'signature', context: 'prohibited', reason: `${p}_signature`, rank: 100 };
  } else {
    // Official classes on the block itself describe position, never legal status; the reason names the class.
    const epigraph = pick(c.epigraph); if (epigraph) return { type: 'epigraph', context: 'prohibited', reason: `${p}_${epigraph}`, rank: 100 };
    const summary = pick(c.summary); if (summary) return { type: 'summary', context: 'prohibited', reason: `${p}_${summary}`, rank: 100 };
    const signature = pick(c.signature); if (signature) return { type: 'signature', context: 'prohibited', reason: `${p}_${signature}`, rank: 100 };
    if (note) return { type: 'editorial_note', context: hist ? 'historical' : 'prohibited', reason: `${p}_editorial_note`, rank: 100 };
  }
  // Rectification wording quotes another act: original and corrected text both stay out of positive selection.
  if (rules.rectificationOriginal.test(text)) return { type: 'quoted_text', context: 'prohibited', reason: `${p}_rectification_original`, rank: 100 };
  if (rules.rectificationCorrected.test(text)) return { type: 'quoted_text', context: 'prohibited', reason: `${p}_rectification_corrected`, rank: 100 };
  if (rules.quoteBlockOpen.test(text)) return { type: 'quoted_text', context: hist ? 'historical' : 'prohibited', reason: 'quoted_block', rank: 100 };
  if (rules.preamble.test(text)) {
    // ANAT-STRUCT-01: a preamble block that is a considerando (the whole word, any case) is typed as such; the
    // preamble matcher itself is unchanged, so context and every non-considerando preamble stay as before.
    const consideration = CONSIDERANDO.test(text);
    return { type: consideration ? 'consideration' : 'preamble', context: hist ? 'historical' : 'prohibited', reason: consideration ? 'consideration_marker' : 'preamble_marker', rank: 100 };
  }
  // Only block-initial markers are recognized. A reference to an annex in prose is not a heading.
  if (rules.annex.test(text)) return { type: 'annex', context, reason: 'annex_heading', rank: 2 };
  // Grouping headings (Livro > Título > Capítulo > Seção > Subseção) are built-in grammar: an upper-case or
  // capitalised heading word, then a roman/arabic number or "Único/Única", alone at the start of the block.
  const g = GROUP.exec(text);
  if (g) { const [level, rank] = groupLevel(g[1]!); return { type: 'group', context, reason: `group_${level}`, rank }; }
  if (rules.clause.test(text)) return { type: 'clause', context, reason: 'clause_marker', rank: 3 };
  if (rules.article.test(text)) return { type: 'article', context, reason: 'article_marker', rank: 3 };
  // ANAT-STRUCT-02: "Parágrafo único" keeps the paragraph type with its own reason (single paragraph of the device).
  if (rules.paragraph.test(text)) return { type: 'paragraph', context, reason: SOLE_PARAGRAPH.test(text) ? 'paragraph_sole' : 'paragraph_marker', rank: 4 };
  // Inciso and alínea numbering is built-in grammar, not a profile label.
  if (/^[IVXLCDM]+\s*[-–—]/u.test(text)) return { type: 'inciso', context, reason: 'inciso_marker', rank: 5 };
  if (/^[a-z]\)\s/u.test(text)) return { type: 'alinea', context, reason: 'alinea_marker', rank: 6 };
  // Items numbered "1." / "1)" / "1.1." under an alínea or a device (ANAT-STRUCT-01).
  // R1-B: the depth (number of dot-separated levels) nests 1.1. under 1. and 1.1.1. under 1.1.; a shallower or equal
  // level closes the deeper ones.
  const item = /^(\d{1,3}(?:\.\d{1,3}){0,5})[.)]\s+\S/u.exec(text);
  if (item) { const depth = item[1]!.split('.').length - 1; return { type: 'item', context, reason: depth ? `item_level_${depth + 1}` : 'item_marker', rank: 7 + depth / 100, itemNumber: item[1]! }; }
  if (classes.some((name) => c.body.has(name))) return { type: 'body', context, reason: hist ? `${p}_historical_wording` : `${p}_text_class`, rank: 100 };
  return { type: 'unidentified', context: 'unknown', reason: 'unrecognized_block', rank: 100 };
}

/**
 * ANAT-UNICODE-01a (containment, issue #116). Text that is not in Unicode NFC (e.g. decomposed accents) is not read
 * reliably by NFC literals and rules: exception markers, citations and ranges can be lost. Until a mapped
 * normalisation exists (UNICODE-01b), such a document is flagged here and its entity extraction is suspended
 * (engine.ts, entities.ts). The NFC copy only serves detection: text, hashes and positions stay the supplied ones.
 */
export const NON_NFC_TEXT = 'non_nfc_text' as const;
/** True when the text is not in NFC; a failure to normalise counts as not NFC (fail closed). */
export function isNonNfcText(text: string): boolean {
  try { return text !== text.normalize('NFC'); } catch { return true; }
}

// Recovery contexts are registered only here, by readAnatomyInput after its own checks (review B2-R1-01): there is no
// exported setter, so no caller can attach a context or map to a result the reader did not accept for recovery.
const recoveryRegistry = new WeakMap<object, ShadowContext>();
/** The recovery context the reader issued for this very result object, or undefined (NFC path or quarantine). */
export function shadowContextOf(result: object): ShadowContext | undefined { return recoveryRegistry.get(result); }

/** Pure snapshot reader. It never fetches resources, infers current legal status, or grants eligibility. */
export function readAnatomyInput(input: AnatomyReaderInput): AnatomyReaderResult {
  // Decoded attributes (e.g. class="Histo&#x301;rica") drive context but are in neither the raw markup nor the text.
  const seen: ReaderSignals = { decodedAttributeNonNfc: false, recovery: undefined };
  const result = readSnapshot(input, seen);
  const raw = input.html ?? input.text ?? '';
  const textNonNfc = isNonNfcText(result.canonicalText);
  // Fallback paths (plain text, limits, parse failure) return before the HTML walk: decide recovery here.
  if (textNonNfc && !seen.recovery) seen.recovery = decideWithExactSourceMap(result, seen.decodedAttributeNonNfc);
  const span = { start: 0, end: result.canonicalText.length };
  if (textNonNfc && seen.recovery?.mode === 'recover') {
    // UNICODE-01b/B2: exact NFC recovery. The result stays partial; the engine may still quarantine extraction.
    recoveryRegistry.set(result, Object.freeze({ map: seen.recovery.context.map }));
    result.limitations.push({ code: NON_NFC_TEXT, partId: null, span,
      message: 'The canonical text is not in Unicode NFC; text, hashes and positions are unchanged.' });
    result.limitations.push({ code: NFC_DIAGNOSTICS.shadowMatching, partId: null, span,
      message: 'Recognition used an NFC shadow with exact position mapping to the original text; the result stays partial and carries no positive selection.' });
    result.status = 'partial';
  } else if (textNonNfc || isNonNfcText(raw) || seen.decodedAttributeNonNfc) {
    const where = seen.decodedAttributeNonNfc ? 'A decoded HTML attribute (e.g. a class name written with character references)'
      : textNonNfc ? 'The canonical text' : 'The supplied representation (markup or attributes)';
    result.limitations.push({ code: NON_NFC_TEXT, partId: null, span: textNonNfc ? span : null,
      message: `${where} is not in Unicode NFC. Entity and relation extraction was not performed for this document (temporary Unicode containment); text and positions are unchanged.` });
    const decision = seen.recovery;
    if (decision?.mode === 'quarantine' && decision.code !== NON_NFC_TEXT) {
      result.limitations.push({ code: decision.code, partId: null, span: textNonNfc ? span : null,
        message: `NFC recovery is not supported for this document: ${decision.detail.replace(/\.+$/u, '')}. The Unicode quarantine stays in force.` });
    }
    result.status = 'partial';
  }
  return result;
}

type ReaderSignals = { decodedAttributeNonNfc: boolean; recovery: RecoveryDecision | undefined };
/** Recovery decision with every sourceMap span checked exact in the shadow (provenance boundaries are forced). */
function decideWithExactSourceMap(result: AnatomyReaderResult, decodedAttributeNonNfc: boolean): RecoveryDecision {
  const decision = decideRecovery(result.canonicalText, result.sourceMap.flatMap((entry) => [entry.span.start, entry.span.end]), decodedAttributeNonNfc);
  if (decision.mode !== 'recover') return decision;
  try {
    for (const entry of result.sourceMap) exactToShadow(decision.context, entry.span, 'sourceMap span');
  } catch (error) {
    if (error instanceof NfcQuarantineError) return { mode: 'quarantine', code: error.code, detail: error.message };
    throw error;
  }
  return decision;
}

function readSnapshot(input: AnatomyReaderInput, seen: ReaderSignals): AnatomyReaderResult {
  const rules = input.rules ?? defaultRules(input.source);
  assertCompiledRules(rules);
  if (rules.source !== input.source) throw new TypeError(`Rules compiled for ${rules.source} cannot read ${input.source}`);
  // ANAT-L17 (fail-closed): the typed portal source is never accepted on the caller's word or the document's own
  // marking; it needs the issued preparation for this exact HTML and resource id (R1-SP-03).
  if (input.source === 'SEFAZ-SP-PORTAL' && (input.html === undefined
    || !verifySefazSpPortalProvenance(input.sefazSpPortal, input.html, input.representationId))) {
    throw new SefazSpProvenanceError('SEFAZ-SP-PORTAL requires the preparation issued by prepareSefazSpPortalPage for this exact HTML and representationId');
  }
  if (input.source === 'NORMAS-LEG' && (input.html === undefined
    || !verifyNormasLegPreparation(input.normasLeg, input.html, input.representationId))) {
    throw new TypeError('NORMAS-LEG requires the preparation issued by prepareNormasLegPage for this exact HTML and representationId');
  }
  const result: AnatomyReaderResult = { canonicalText: '', parts: [], sourceMap: [],
    coverage: { unit: 'UTF-16', textLength: 0, accountedLength: 0, recognizedLength: 0, segments: [], missingResources: [...(input.missingResources ?? [])] },
    limitations: [], status: 'complete' };
  const representation = input.html !== undefined ? 'html' : 'text';
  const full = input.html ?? input.text ?? '';
  const portal = input.officialAct;
  if (portal && (!input.html || !verifyOfficialAct(portal, input.source, input.representationId, input.html))) {
    throw new TypeError('Official act preparation must be issued for this source, representation and HTML');
  }
  if (input.source === 'PLANALTO' && !portal) throw new TypeError('PLANALTO requires issued official act preparation');
  const raw = portal ? full.slice(portal.start, portal.end) : full;
  const originOffset = portal?.start ?? 0;
  const portalLayout = portal?.source === 'DOU' || portal?.source === 'CONFAZ' || portal?.source === 'PLANALTO';
  const maxNodes = portal ? PORTAL_MAX_NODES : ANATOMY_READER_LIMITS.maxNodes;
  const childOrders = new Map<string | null, number>();
  const pointer = (locator: string, start: number | null = null, end: number | null = null): Pointer => ({
    resourceId: input.representationId, representation, locator,
    sourceSpan: start !== null && end !== null ? { start: start + originOffset, end: end + originOffset } : null,
  });
  const limitation = (code: string, message: string, span: { start: number; end: number } | null = null): void => {
    result.limitations.push({ code, message, partId: null, span }); result.status = 'partial';
  };
  // Sequential ids exclude derived caput parts (ANAT-STRUCT-02), so adding a caput never renumbers other parts.
  let partSeq = 0;
  // ANAT-D02 (decided by Fábio: fix now): unmarked continuation blocks right after the caput block belong to the caput,
  // until the article/clause receives any other child (§, inciso, table, note...); R2-08: any
  // new child created through newPart (tables included) closes it, so the rule does not depend on the attach path. Keyed by the article/clause id.
  const openCaput = new Map<string, AnatomyPart>();
  const newPart = (type: AnatomyPart['type'], start: number, end: number, parentId: string | null,
    context: AnatomyPart['context'], reason: string, origin: Pointer, label = ''): AnatomyPart => {
    const part: AnatomyPart = { id: `part-${partSeq++}`, parentId,
      order: childOrders.get(parentId) ?? 0, type, label,
      span: { start, end }, sourcePointers: [origin], recognition: type === 'unidentified' ? 'unidentified' : 'explicit',
      ruleId: `reader/v1/${reason}`, confidence: type === 'unidentified' ? 0 : 1,
      coverage: type === 'unidentified' ? 'unidentified' : 'complete', context, contextReasons: [reason], legalStatus: 'unknown', table: null };
    if (parentId !== null) openCaput.delete(parentId);
    childOrders.set(parentId, part.order + 1); result.parts.push(part); return part;
  };
  const fallback = (code: string, message: string): AnatomyReaderResult => {
    // Preserve every original unit as unknown rather than silently truncate hostile/unsupported input.
    result.canonicalText = raw;
    const root = newPart('document', 0, raw.length, null, 'unknown', 'document', pointer('/'));
    const child = newPart('unidentified', 0, raw.length, root.id, 'unknown', 'raw_fallback', pointer('/', 0, raw.length));
    if (raw.length) {
      result.sourceMap.push({ span: { ...child.span }, pointer: pointer('/', 0, raw.length) });
      result.coverage.segments.push({ span: { ...child.span }, partId: child.id, classification: 'unidentified' });
    }
    result.coverage.textLength = raw.length; result.coverage.accountedLength = raw.length;
    limitation(code, message); return result;
  };
  if (Buffer.byteLength(raw, 'utf8') > ANATOMY_READER_LIMITS.maxBytes) return fallback('input_size_limit', 'Input exceeds the reader size limit; original representation retained as unidentified raw text.');
  if (!raw) return fallback('missing_body', 'No readable body supplied.');
  if (representation === 'text') return fallback('plain_text_unidentified', 'Plain text is accounted for without inventing structural markup.');

  // L-LEG-01: the verified plan, keyed by the raw start of each planned block; elements are found by raw offset.
  const llegPlan = input.source === 'NORMAS-LEG' ? new Map(input.normasLeg!.plan.blocks.map((b) => [b.htmlSpan.start, b])) : null;
  const nodeAt = new Map<number, Node>();
  const llegSeen = new Set<NormasLegBlock>();
  const dom: Node = { tag: 'root', attrs: {}, path: '', start: 0, end: raw.length, children: [], text: null, span: { start: 0, end: 0 }, blocked: false };
  const stack = [dom]; let nodeCount = 0; let exceeded = false;
  const childCounts = new Map<Node, Map<string, number>>();
  const childIndex = (parent: Node, name: string): number => {
    const counts = childCounts.get(parent) ?? new Map<string, number>();
    const index = (counts.get(name) ?? 0) + 1;
    counts.set(name, index); childCounts.set(parent, counts); return index;
  };
  const parser = new Parser({
    onopentag(tag, attrs) {
      if (++nodeCount > maxNodes || stack.length > ANATOMY_READER_LIMITS.maxDepth) { exceeded = true; parser.pause(); return; }
      const parent = stack[stack.length - 1]!;
      // Every decoded attribute name/value is checked (a superset of the class attributes the reader consumes).
      if (!seen.decodedAttributeNonNfc && Object.entries(attrs).some(([k, v]) => isNonNfcText(k) || isNonNfcText(v))) seen.decodedAttributeNonNfc = true;
      const index = childIndex(parent, tag);
      if (parent.path.length + tag.length + 16 > 4096) { exceeded = true; parser.pause(); return; }
      const node: Node = { tag, attrs, path: `${parent.path}/${tag}[${index}]`, start: parser.startIndex,
        end: parser.endIndex + 1, children: [], text: null, span: { start: 0, end: 0 }, blocked: parent.blocked || excluded.has(tag) };
      if (llegPlan && tag === 'a') nodeAt.set(node.start, node);
      parent.children.push(node); stack.push(node);
    },
    ontext(text) {
      if (++nodeCount > maxNodes) { exceeded = true; parser.pause(); return; }
      const parent = stack[stack.length - 1]!;
      parent.children.push({ tag: '#text', attrs: {}, path: `${parent.path}/text()[${childIndex(parent, '#text')}]`,
        start: parser.startIndex, end: parser.endIndex + 1, children: [], text, span: { start: 0, end: 0 }, blocked: parent.blocked });
    },
    onclosetag() { if (stack.length > 1) stack.pop()!.end = parser.endIndex + 1; },
  }, { decodeEntities: true, lowerCaseTags: true });
  try { parser.end(raw); } catch { return fallback('html_parse_failure', 'HTML parse failed; original representation retained as unidentified.'); }
  if (exceeded) return fallback('html_complexity_limit', 'HTML exceeds the depth/node limit; original representation retained as unidentified.');

  const append = (text: string, origin: Pointer): void => {
    if (!text) return;
    const start = result.canonicalText.length; result.canonicalText += text;
    result.sourceMap.push({ span: { start, end: result.canonicalText.length }, pointer: origin });
  };
  const render = (node: Node): void => {
    node.span.start = result.canonicalText.length;
    if (node.blocked) {
      if (!excluded.has(node.tag) || node.tag === 'head') return;
      limitation('excluded_executable_content', `Excluded non-readable HTML element ${node.tag}; original representation remains the source.`);
    } else if (node.text !== null) append(node.text, pointer(node.path, node.start, node.end));
    else {
      if (node.tag === 'img') limitation('image_without_ocr', 'Image content was not read; OCR is outside this reader.');
      for (const child of node.children) render(child);
      if (node.tag === 'br' || blocks.has(node.tag)) append('\n', pointer(`${node.path}/separator`));
    }
    node.span.end = result.canonicalText.length;
  };
  render(dom);
  const length = result.canonicalText.length;
  // UNICODE-01b/B2: for a non-NFC canonical text, decide recovery before any matcher runs. Matchers then read each
  // block through the shadow (text nodes mapped exactly); structure, spans, labels and attributes stay original.
  let matchText: (node: Node) => string = textOf;
  if (isNonNfcText(result.canonicalText)) {
    seen.recovery = decideWithExactSourceMap(result, seen.decodedAttributeNonNfc);
    if (seen.recovery.mode === 'recover') {
      const context = seen.recovery.context;
      matchText = (node: Node): string => {
        const stack = [node]; let text = '';
        while (stack.length) {
          const next = stack.pop()!;
          if (next.blocked) continue;
          if (next.text !== null) { const s = exactToShadow(context, next.span, 'text node'); text += context.map.shadow.slice(s.start, s.end); }
          else for (let i = next.children.length - 1; i >= 0; i--) stack.push(next.children[i]!);
        }
        return text;
      };
    }
  }
  if (!result.canonicalText.trim()) limitation('missing_readable_body', 'The supplied representation contains no readable body.');
  const root = newPart('document', 0, length, null, 'operative_candidate', 'document', pointer('/'));
  const logical: { part: AnatomyPart; rank: number }[] = [{ part: root, rank: 0 }];
  let annexHistorical = false;
  const ownership: { start: number; end: number; part: AnatomyPart }[] = [];
  const addOwnership = (part: AnatomyPart): void => { if (part.span.end > part.span.start) ownership.push({ ...part.span, part }); };
  // ANAT-STRUCT-01 R1-A / R2-01: the highest grouping level used in the body (outside any annex). A grouping heading of
  // that level or above, met while an annex is open, is a CANDIDATE return to the body. The level alone is not proof:
  // the annex closes only on structural evidence — (a) the annex heading sits inside its own DOM container and the new
  // heading is outside it, or (b) the annex is a historical zone (by class) and the new heading is not. Without evidence
  // the heading stays inside the annex and the ambiguity is recorded (`annex_return_ambiguous`), never resolved silently.
  let bodyTopGroupRank: number | null = null;
  const itemNumbers = new Map<string, string>();
  let annexContainer: string | null = null;
  const containerOf = (path: string): string | null => {
    const parentPath = path.slice(0, path.lastIndexOf('/'));
    // The annex container is its DOM parent unless that parent is the document root, <html> or <body> (no own container).
    return parentPath === '' || /\/(?:body|html)\[\d+\]$/u.test(parentPath) ? null : parentPath;
  };
  const insideAnnex = () => logical.some((entry) => entry.part.type === 'annex');
  const attach = (node: Node, desc: Descriptor): AnatomyPart => {
    if (desc.type === 'group' && insideAnnex() && bodyTopGroupRank !== null && desc.rank <= bodyTopGroupRank) {
      const leftContainer = annexContainer !== null && !node.path.startsWith(`${annexContainer}/`);
      const leftHistorical = annexHistorical && desc.context !== 'historical';
      if (leftContainer || leftHistorical) {
        while (logical.length > 1) logical.pop()!.part.span.end = node.span.start;
        annexHistorical = false; annexContainer = null;
      } else {
        limitation('annex_return_ambiguous', 'A grouping heading at the body top level appears inside an open annex with no structural evidence of a return to the body; it was kept inside the annex.', { ...node.span });
      }
    }
    if (desc.type === 'group' && !insideAnnex()) bodyTopGroupRank = Math.min(bodyTopGroupRank ?? desc.rank, desc.rank);
    if (desc.rank < 100) {
      while (logical.length > 1 && logical[logical.length - 1]!.rank >= desc.rank) logical.pop()!.part.span.end = node.span.start;
    }
    // R2-02: a sub-item (1.1., 2.1.1.) nests only under the item whose number is its exact prefix. Depth alone is not
    // proof: with no matching parent the open items are closed, the sub-item attaches to the enclosing device and the
    // missing parent is recorded (`item_parent_missing`); the text is never lost or given an incompatible parent.
    let itemParentMissing = false;
    if (desc.type === 'item' && desc.itemNumber?.includes('.')) {
      const expected = desc.itemNumber.slice(0, desc.itemNumber.lastIndexOf('.'));
      const top = logical[logical.length - 1]!.part;
      if (top.type !== 'item' || itemNumbers.get(top.id) !== expected) {
        while (logical.length > 1 && logical[logical.length - 1]!.part.type === 'item') logical.pop()!.part.span.end = node.span.start;
        itemParentMissing = true;
        limitation('item_parent_missing', `Item ${desc.itemNumber} has no open parent item ${expected}; attached to the enclosing device.`, { ...node.span });
      }
    }
    // A new inciso I with the explicit artNNi. anchor resumes the operative article
    // after its superseded sole paragraph (the following incisos then use normal ranks).
    const top = logical[logical.length - 1]!.part;
    if (portal?.source === 'PLANALTO' && desc.type === 'inciso' && desc.context === 'operative_candidate'
      && top.type === 'paragraph' && top.context === 'prohibited' && top.contextReasons.includes('planalto_historical_markup')
      && /^Parágrafo\s+único\b/iu.test(top.label) && /^I\s*[-–—]/u.test(textOf(node).trim())
      && !hasSubstantivePlanaltoStrike(node)) {
      const article = logical[logical.length - 2]?.part;
      const number = /^Art\.\s*(\d+)\./iu.exec(article?.label ?? '')?.[1];
      if (article?.type === 'article' && article.context === 'operative_candidate' && number
        && hasPlanaltoAnchor(node, 'art' + number + 'i.')) {
        logical.pop()!.part.span.end = node.span.start;
      }
    }
    const parent = logical[logical.length - 1]!.part;
    if (desc.type === 'annex') { annexHistorical = desc.context === 'historical'; annexContainer = containerOf(node.path); }
    let context = desc.context;
    const reasons = [desc.reason];
    if (annexHistorical || parent.context === 'historical') {
      reasons.push('historical_ancestor');
      if (context === 'operative_candidate') context = 'historical';
    }
    const caputOpen = openCaput.get(parent.id);
    const continuesCaput = caputOpen !== undefined && desc.rank >= 100 && (desc.type === 'unidentified' || desc.type === 'body')
      && desc.context !== 'prohibited' && node.span.end > node.span.start;
    if (continuesCaput) {
      caputOpen.span.end = node.span.end;
      caputOpen.sourcePointers.push(pointer(node.path, node.start, node.end));
      if (!caputOpen.contextReasons.includes('caput_continuation')) caputOpen.contextReasons.push('caput_continuation');
    }
    const part = newPart(desc.type, node.span.start, desc.rank < 100 ? length : node.span.end, continuesCaput ? caputOpen.id : parent.id,
      context, desc.reason, pointer(node.path, node.start, node.end), textOf(node).trim().slice(0, 256));
    if (itemParentMissing) reasons.push('item_parent_missing');
    part.contextReasons = reasons;
    if (desc.itemNumber) itemNumbers.set(part.id, desc.itemNumber);
    if (desc.rank < 100) logical.push({ part, rank: desc.rank });
    // ANAT-STRUCT-02: the opening block of an article or clause is its caput, a structural child over exactly that
    // block. Ownership (entities, selections) stays with the article/clause, so their partIds do not change.
    if ((desc.type === 'article' || desc.type === 'clause') && node.span.end > node.span.start) {
      const caput: AnatomyPart = { ...part, id: `${part.id}-caput`, parentId: part.id, order: childOrders.get(part.id) ?? 0, type: 'caput',
        span: { ...node.span }, sourcePointers: [pointer(node.path, node.start, node.end)], ruleId: 'reader/v1/caput_block',
        contextReasons: [...reasons.filter((r) => r !== desc.reason), 'caput_block'], table: null };
      childOrders.set(part.id, caput.order + 1); result.parts.push(caput); openCaput.set(part.id, caput);
    }
    // The marker owns only its own text, not the whole future logical container.
    if (node.span.end > node.span.start) ownership.push({ ...node.span, part });
    return part;
  };
  type DomContext = 'operative_candidate' | 'historical' | 'prohibited';
  // DOM zones inherited from editorial classes are a fixed CONFAZ behaviour (subtree class scope).
  const zones = rules.classScope === 'subtree';
  const domContext = (node: Node, inherited: DomContext): DomContext => {
    const ownClasses = (node.attrs.class ?? '').split(/\s+/);
    if (inherited === 'prohibited' || node.tag === 'blockquote' || node.tag === 'q'
      || (zones && ownClasses.some((name) => rules.classes.epigraph.includes(name) || rules.classes.summary.includes(name)))) return 'prohibited';
    if (inherited === 'historical' || (zones && ownClasses.some((name) => rules.classes.historical.has(name)))) return 'historical';
    if (zones && ownClasses.some((name) => rules.classes.editorialNote.has(name))) return 'prohibited';
    return 'operative_candidate';
  };
  const hasInlineQuote = (node: Node): boolean => {
    const pending = [...node.children];
    while (pending.length) {
      const current = pending.pop()!;
      if (current.tag === 'q' || current.tag === 'blockquote') return true;
      // Nested tables are handled independently; do not taint an outer cell for a distinct inner table.
      if (current.tag !== 'table') pending.push(...current.children);
    }
    return false;
  };
  const table = (node: Node, suppliedParent?: AnatomyPart, inheritedContext: DomContext = 'operative_candidate'): void => {
    const parent = suppliedParent ?? logical[logical.length - 1]!.part;
    const structuralContext = domContext(node, inheritedContext);
    const tableContext = structuralContext === 'prohibited' || parent.context === 'prohibited' || openQuotation ? 'prohibited'
      : structuralContext === 'historical' || annexHistorical || parent.context === 'historical' ? 'historical' : 'operative_candidate';
    const tablePart = newPart('table', node.span.start, node.span.end, parent.id,
      tableContext, 'table', pointer(node.path, node.start, node.end));
    if (tableContext !== 'operative_candidate') tablePart.contextReasons.push('inherited_dom_zone');
    addOwnership(tablePart);
    const rowNodes: { node: Node; context: DomContext }[] = [];
    const visitRows = (current: Node, inherited: DomContext): void => {
      for (const child of current.children) {
        const context = domContext(child, inherited);
        if (child.tag === 'tr') rowNodes.push({ node: child, context });
        else if (child.tag !== 'table') visitRows(child, context);
      }
    };
    visitRows(node, tableContext);
    const occupied = new Map<number, number>();
    rowNodes.forEach(({ node: row, context: rowContext }, rowIndex) => {
      const rp = newPart('row', row.span.start, row.span.end, tablePart.id, rowContext, 'table_row', pointer(row.path, row.start, row.end));
      if (rowContext !== 'operative_candidate') rp.contextReasons.push('inherited_dom_zone');
      addOwnership(rp); let column = 0;
      for (const cell of row.children.filter((child) => child.tag === 'td' || child.tag === 'th')) {
        while ((occupied.get(column) ?? 0) > rowIndex) column++;
        const parseSpan = (value: string | undefined): number | null => value === undefined ? 1 : /^[1-9]\d{0,3}$/.test(value) ? Number(value) : null;
        const rowSpan = parseSpan(cell.attrs.rowspan); const columnSpan = parseSpan(cell.attrs.colspan);
        const inlineQuote = hasInlineQuote(cell);
        const ownCellContext = domContext(cell, rowContext);
        const cellHistorical = zones && classesOf(cell).some((name) => rules.classes.historical.has(name));
        const cellContext = inlineQuote || ownCellContext === 'prohibited' ? 'prohibited' : cellHistorical ? 'historical' : ownCellContext;
        const cp = newPart('cell', cell.span.start, cell.span.end, rp.id, cellContext, 'table_cell', pointer(cell.path, cell.start, cell.end));
        if (cellContext !== 'operative_candidate') cp.contextReasons.push('inherited_dom_zone');
        if (inlineQuote) { cp.contextReasons.push('inline_quote_conservative_exclusion'); limitation('inline_quote_conservative_exclusion', 'Inline quoted content excludes its entire containing cell; no operative selection is inferred.', cp.span); }
        const collision = Array.from({ length: columnSpan ?? 1 }, (_, i) => column + i).some((c) => (occupied.get(c) ?? 0) > rowIndex);
        const unknown = rowSpan === null || columnSpan === null || collision;
        cp.table = { row: rowIndex, column, rowSpan: rowSpan ?? 1, columnSpan: columnSpan ?? 1, geometry: unknown ? 'unknown' : 'original' };
        if (unknown) { cp.coverage = 'partial'; limitation('table_geometry_unknown', 'Invalid or conflicting table geometry preserved without guessing.', cp.span); }
        for (let c = column; c < column + (columnSpan ?? 1); c++) occupied.set(c, rowIndex + (rowSpan ?? 1));
        column += columnSpan ?? 1; addOwnership(cp);
        const nestedTables: { node: Node; context: DomContext }[] = [];
        const findNested = (current: Node, inherited: DomContext): void => {
          for (const child of current.children) {
            const context = domContext(child, inherited);
            if (child.tag === 'table') nestedTables.push({ node: child, context });
            else findNested(child, context);
          }
        };
        findNested(cell, cellContext);
        for (const nested of nestedTables) table(nested.node, cp, nested.context);
      }
    });
  };
  let openQuotation = false;
  const quoteOpened: { at: { start: number; end: number; span: { start: number; end: number } } | null } = { at: null };
  // ANAT-D04: RFB segment types declared by the source document (`data-rfb-*` written by prepareRfbRepresentation from
  // its own tiposSegmento table). The text grammar stays first; a declared type only fills a block the grammar left
  // unidentified. A declared type that contradicts the grammar, a missing/unknown/conflicting type, or the source's own
  // "não identificado" type is recorded as a limitation, never guessed. tachado → context historical
  // (rfb_tachado_source); legalStatus is never touched.
  type RfbSeg = { type: string | null; issue: string | null; tachado: boolean; pointer: string | null; section: Node };
  const RFB_TYPE: Record<string, Descriptor['type']> = { artigo: 'article', paragrafo: 'paragraph', inciso: 'inciso', alinea: 'alinea',
    item: 'item', ementa: 'summary', fecho: 'signature', capitulo: 'group', secao: 'group', subsecao: 'group', titulo: 'group', livro: 'group', parte: 'group', anexo: 'annex' };
  const RFB_GROUP_WORD: Record<string, string> = { parte: 'PARTE', capitulo: 'CAPITULO', secao: 'SECAO', subsecao: 'SUBSECAO', titulo: 'TITULO', livro: 'LIVRO' };
  const RFB_RANK: Partial<Record<Descriptor['type'], number>> = { article: 3, paragraph: 4, inciso: 5, alinea: 6, item: 7, summary: 100, signature: 100 };
  const rfbSibling = (seg: RfbSeg, step: 1 | -1): string => {
    let index = dom.children.indexOf(seg.section);
    if (index < 0) return '';
    for (index += step; index >= 0 && index < dom.children.length; index += step) {
      const sibling = dom.children[index]!;
      if (sibling.attrs['data-rfb-segment'] === undefined || sibling.attrs['data-rfb-tachado'] === 'true') return '';
      const text = matchText(sibling).trim();
      if (text) return text;
    }
    return '';
  };
  const roman = (word: string): number => {
    if (!/^(?=[IVXLCDM]+$)M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/u.test(word)) return 0;
    const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
    return [...word].reduce((total, letter, index) => {
      const value = values[letter]!;
      return total + (value < (values[word[index + 1] ?? ''] ?? 0) ? -value : value);
    }, 0);
  };
  const rfbContent = (seg: RfbSeg, word: string, text: string): Descriptor | null => {
    if (seg.tachado) return null;
    const hasDevice = logical.some(({ part }) => ['article', 'paragraph', 'clause'].includes(part.type));
    if (word === 'assinatura' && hasDevice && /^(?:[\p{Lu}][\p{Lu}\p{M}.'’-]*\s+){1,12}[\p{Lu}][\p{Lu}\p{M}.'’-]*$/u.test(text)) {
      const next = rfbSibling(seg, 1);
      if (!next || /^(?:ANEXO|Este texto não substitui)\b/iu.test(next)) return { type: 'signature', context: 'prohibited', reason: 'rfb_declared_final_signature', rank: 100 };
    }
    if (!word.startsWith('nao identific')) return null;
    if (!hasDevice && /^(?:O|A)\s+(?:(?:COMITÊ|COORDENADOR(?:A)?(?:-GERAL)?|SECRETÁRI[OA]|PRESIDENTE)(?![\p{L}-]))[\s\S]{0,350},\s+(?:no uso d[ae]s?|no exercício d[ae]s?)/iu.test(text)) {
      return { type: 'preamble', context: 'prohibited', reason: 'rfb_authority_formula', rank: 100 };
    }
    if (!hasDevice && /^(?:DECLARA|RESOLVE)\s*:\s*$/u.test(text) && rules.article.test(rfbSibling(seg, 1))) {
      return { type: 'preamble', context: 'prohibited', reason: 'rfb_promulgation_before_article', rank: 100 };
    }
    const position = /^([IVXLCDM]+)\s+\p{Ll}/u.exec(text)?.[1];
    if (position && hasDevice) {
      const before = /^([IVXLCDM]+)(?:\s*[-–—]\s*|\s+)\p{L}/u.exec(rfbSibling(seg, -1))?.[1];
      const after = /^([IVXLCDM]+)(?:\s*[-–—]\s*|\s+)\p{L}/u.exec(rfbSibling(seg, 1))?.[1];
      const current = roman(position);
      if (current > 0 && ((current === 1 && after && roman(after) === 2) || (before && roman(before) === current - 1))) {
        return { type: 'inciso', context: 'operative_candidate', reason: 'rfb_roman_sequence_under_device', rank: 5 };
      }
    }
    return null;
  };
  const rfbListPeer = (seg: RfbSeg, step: 1 | -1): number => {
    const start = dom.children.indexOf(seg.section);
    if (start < 0) return 0;
    for (let i = start + step; i >= 0 && i < dom.children.length; i += step) {
      const sibling = dom.children[i]!;
      if (sibling.attrs['data-rfb-segment'] === undefined || sibling.attrs['data-rfb-type-issue']) return 0;
      const type = (sibling.attrs['data-rfb-type'] ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      if (type === 'alinea' || type === 'item') continue;
      if (type !== 'inciso' && !type.startsWith('nao identific')) return 0;
      const text = matchText(sibling).trim();
      if (!text) continue;
      // The current list skips superseded versions; a historical inciso can use a
      // corroborating adjacent replacement at the same ordinal or a prior peer.
      if (!seg.tachado && sibling.attrs['data-rfb-tachado'] === 'true') continue;
      return roman(/^([IVXLCDM]+)(?:\s*[-–—]\s*|\s+)[\p{L}\d]/u.exec(text)?.[1] ?? '');
    }
    return 0;
  };
  const rfbListIntroductions = new Set<string>();
  const rfbCorroborateListItem = (seg: RfbSeg, type: string, text: string): Descriptor | null => {
    if (!type.startsWith('nao identific')) return null;
    const ordinal = roman(/^([IVXLCDM]+)\s+[\p{L}\d]/u.exec(text)?.[1] ?? '');
    const device = logical.findLast(({ part }) => part.type === 'article' || part.type === 'paragraph' || part.type === 'clause');
    if (!ordinal || !device || device.part.context === 'prohibited') return null;
    const next = rfbListPeer(seg, 1);
    const previous = rfbListPeer(seg, -1);
    const introduced = rfbListIntroductions.has(device.part.id);
    const first = ordinal === 1 && next === 2 && introduced;
    const continuation = ordinal > 1 && previous === ordinal - 1 && (!seg.tachado || introduced);
    const replacement = seg.tachado && next === ordinal;
    if (!first && !continuation && !replacement) return null;
    return { type: 'inciso', context: seg.tachado ? 'historical' : 'operative_candidate', reason: 'rfb_corroborated_inciso_list', rank: 5 };
  };
  const rfbDeclared = (seg: RfbSeg, current: Descriptor, span: { start: number; end: number }, text: string): Descriptor => {
    if (seg.issue) { limitation(`rfb_segment_${seg.issue}`, `RFB segment ${seg.pointer ?? '?'}: declared type ${seg.issue.replace(/_/gu, ' ')}; no type was guessed.`, span); return current; }
    const sig = (seg.type ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
    if (!sig) return current;
    if (current.type === 'unidentified') {
      const corroborated = rfbContent(seg, sig, text) ?? rfbCorroborateListItem(seg, sig, text);
      if (corroborated) return corroborated;
    }
    if (sig.startsWith('nao identific')) { if (current.type === 'unidentified') limitation('rfb_segment_type_unidentified_by_source', `RFB segment ${seg.pointer ?? '?'}: the source itself declares the type as not identified.`, span); return current; }
    const mapped = RFB_TYPE[sig];
    if (!mapped) { if (current.type === 'unidentified') limitation('rfb_segment_type_unmapped', `RFB segment ${seg.pointer ?? '?'}: declared type "${seg.type}" has no structural mapping.`, span); return current; }
    if (current.type === 'unidentified') {
      // ANAT-L22 (decisão do Fábio, #116 c.6671833324): `anexo` declared by THIS document's tiposSegmento fills a block the
      // grammar left unidentified as an annex heading (rank 2, like the grammar's annex_heading); never overrides grammar.
      if (mapped === 'annex') return { type: 'annex', context: current.context === 'unknown' ? 'operative_candidate' : current.context, reason: 'rfb_declared_anexo', rank: 2 };
      if (mapped === 'group') { const [level, rank] = groupLevel(RFB_GROUP_WORD[sig]!); return { type: 'group', context: current.context === 'unknown' ? 'operative_candidate' : current.context, reason: `rfb_declared_group_${level}`, rank }; }
      const ctx = mapped === 'summary' || mapped === 'signature' ? 'prohibited' as const : 'operative_candidate' as const;
      return { type: mapped, context: ctx, reason: `rfb_declared_${sig}`, rank: RFB_RANK[mapped]! };
    }
    if (current.type !== mapped && !(current.type === 'preamble' && mapped === 'summary')) limitation('rfb_segment_type_conflict', `RFB segment ${seg.pointer ?? '?'}: text grammar found ${current.type}, source declares "${seg.type}"; the text grammar result is kept.`, span);
    return current;
  };
  // ANAT-L15/L16: inside the region prepared from the Sefaz-SP consolidated legislation portal (sefaz-sp-preparation.ts
  // writes a top-level `<div data-sefaz-sp-portal>`), the portal's own block classes are evidence: `nota` (and a block
  // that starts "NOTA - V.") is an editorial/remissive note, never operative; `revogado` / `sefazElement-TextoRevogado`
  // marks an earlier wording kept by the portal → context historical with the class as evidence. legalStatus is never
  // touched; an unidentified block stays unknown; quotation/prohibited precedence is unchanged. Outside the wrapper
  // (plain DOE-SP gazette HTML) nothing changes.
  const SP_NOTE_CLASS = 'nota'; const SP_HISTORICAL_CLASSES = ['revogado', 'sefazElement-TextoRevogado'];
  const SP_NOTE_TEXT = /^NOTA\s*[-–—]\s*V\./u;
  // R2-SP-01/L17: the attribute alone proves nothing; the wrapper counts only for the typed source with a verified
  // preparation for this exact HTML and resource (checked fail-closed at the top of readAnatomyInput).
  const spProven = input.source === 'SEFAZ-SP-PORTAL';
  const spPortalWrapper = (node: Node) => spProven && node.attrs['data-sefaz-sp-portal'] === 'legislacao-consolidada'
    && dom.children.length === 1 && dom.children[0] === node;
  const confazVisibleChildren = portal?.source === 'CONFAZ'
    ? dom.children.find(node => node.start === 0 && node.attrs.id === 'parent-fieldname-text')
      ?.children.filter(node => !node.blocked && matchText(node).trim()) ?? []
    : [];
  const confazSignatureCorrection = new Map<Node, Descriptor>();
  if (confazVisibleChildren.length >= 6) {
    const blocks = confazVisibleChildren.slice(-6);
    if (blocks.every(node => node.tag === 'p' && !node.children.some(child => child.tag === 'img'))) {
      const [title, publication, intro, earlier, replacement, signature] = blocks as [Node, Node, Node, Node, Node, Node];
      const ownClass = (node: Node, cls: string) => (node.attrs.class ?? '').split(/\s+/u).includes(cls);
      if (ownClass(title, 'Subtitulo') && /^RETIFICAÇÃO$/iu.test(matchText(title).trim())
        && ownClass(publication, 'DataPublicao') && /^Publicada no DOU de \d{2}\.\d{2}\.\d{2}\.$/iu.test(matchText(publication).trim())
        && [intro, earlier, replacement, signature].every(node => ownClass(node, 'TextoAcordo'))
        && /^Na lista de assinatura do Protocolo ICMS\s+\d+\/\d{2},\s+de\b/iu.test(matchText(intro).trim())
        && /^onde se lê:\s*“.+”\s*[,.;]?$/isu.test(matchText(earlier).trim())
        && /^leia-se:\s*“.+”\s*[,.;]?$/isu.test(matchText(replacement).trim())
        && /^(?:\p{Lu}[\p{Lu}\p{M}]+\s+){2,}\p{Lu}[\p{Lu}\p{M}]+$/u.test(matchText(signature).trim())) {
        for (const node of [title, intro]) confazSignatureCorrection.set(node,
          { type: 'editorial_note', context: 'prohibited', reason: 'confaz_plone_signature_rectification', rank: 100 });
        for (const node of [earlier, replacement]) confazSignatureCorrection.set(node,
          { type: 'quoted_text', context: 'prohibited', reason: 'confaz_plone_signature_rectification_quote', rank: 100 });
        confazSignatureCorrection.set(signature,
          { type: 'signature', context: 'prohibited', reason: 'confaz_plone_signature_rectification_signature', rank: 100 });
      }
    }
  }
  let planaltoPrevious: { node: Node; reason: string; rank: number } | undefined;
  const walk = (node: Node, inheritedContext: DomContext = 'operative_candidate', quotedAncestor = false, rfbSeg: RfbSeg | null = null, spPortal = false): void => {
    if (node.blocked || node.text !== null) return;
    if (!spPortal && spPortalWrapper(node)) spPortal = true;
    if (input.source === 'RFB' && node.attrs['data-rfb-segment'] !== undefined) rfbSeg = { type: node.attrs['data-rfb-type'] ?? null, issue: node.attrs['data-rfb-type-issue'] ?? null,
      tachado: node.attrs['data-rfb-tachado'] === 'true', section: node, pointer: `ordemSegmentoAto ${node.attrs['data-rfb-segment']}` };
    let context = domContext(node, inheritedContext);
    // D04-R1-01: tables of a tachado segment take the historical zone like any block (prohibited stays prohibited).
    if (node.tag === 'table') {
      const struckTable = rfbSeg?.tachado === true && context === 'operative_candidate';
      if (struckTable) context = 'historical';
      const before = result.parts.length;
      table(node, undefined, context);
      if (rfbSeg?.tachado) for (const x of result.parts.slice(before)) if (x.context === 'historical' && !x.contextReasons.includes('rfb_tachado_source')) x.contextReasons.push('rfb_tachado_source');
      return;
    }
    const hasBlock = node.children.some((child) => blocks.has(child.tag))
      || (portal?.source === 'DOU' && hasNestedDouBody(node));
    const quotedDom = quotedAncestor || node.tag === 'blockquote' || node.tag === 'q';
    const spPageTitle = spPortal && node.tag === 'title' && dom.children[0]?.children.includes(node)
      && /^(?:LIVRO|T[IÍ]TULO|CAP[IÍ]TULO|SE[ÇC][ÃA]O|SUBSE[ÇC][ÃA]O|ANEXO)\s+(?:[IVXLCDM]+|\d+)\s*[-–—]\s*\p{L}/iu.test(matchText(node).trim());
    if ((blocks.has(node.tag) || spPageTitle) && !hasBlock && node.span.end > node.span.start) {
      const text = matchText(node).trim();
      const inlineQuote = hasInlineQuote(node);
      const wasQuoted = openQuotation || inlineQuote || quotedDom;
      if (rules.quoteOpen.test(text)) { if (!openQuotation) quoteOpened.at = { start: node.start, end: node.end, span: { ...node.span } }; openQuotation = true; }
      // ANAT-L21 (decisão do Fábio, #116 c.6671833324): in the proven Sefaz-SP portal only, a run of U+200B (zero-width
      // space) at the very START of a block is ignored when recognising the block's marker. It is a matching view only:
      // the canonical text, spans and hashes keep every character. U+200B elsewhere, other invisible characters and
      // other sources are unchanged; quotation detection is unchanged.
      const leadingZwsp = spPortal && /^[\s\u200B]*\u200B/u.test(matchText(node));
      const markerText = leadingZwsp ? (n: Node) => matchText(n).replace(/^[\s\u200B]+/u, '') : matchText;
      let descriptor: Descriptor = wasQuoted || openQuotation
        ? { type: 'quoted_text' as const, context: 'prohibited' as const, reason: 'quoted_block', rank: 100 }
        : describe(node, rules, markerText);
      if (rfbSeg && !wasQuoted && !openQuotation) descriptor = rfbDeclared(rfbSeg, descriptor, node.span, text);
      const ownClasses = (node.attrs.class ?? '').split(/\s+/u);
      if (portal?.source === 'DOU' && descriptor.type === 'unidentified' && !wasQuoted && !openQuotation) {
        if (node.tag === 'p' && ownClasses.includes('assinaPr') && /^\p{L}[\p{L}\p{M}.'’-]*(?:\s+\p{L}[\p{L}\p{M}.'’-]*)+$/u.test(text)
          && text === text.toUpperCase()) {
          descriptor = { type: 'signature', context: 'prohibited', reason: 'dou_portal_assinaPr', rank: 100 };
        } else if (node.tag === 'p' && ownClasses.includes('titulo') && /^COMITÊ\s+GESTOR\s+DO\s+SIMPLES\s+NACIONAL$/iu.test(text)
          && layoutWhitespace.test(result.canonicalText.slice(0, node.span.start))) {
          descriptor = { type: 'publication_header', context: 'prohibited', reason: 'dou_portal_cgsn_header', rank: 100 };
        } else if ((/^ANEXO\s+(?:ÚNICO|UNICO|[IVXLCDM]+|\d+)(?:\s|$)/iu.test(text) || /^ANEXO$/iu.test(text)) && ownClasses.includes('anexo')) {
          descriptor = { type: 'annex', context: 'operative_candidate', reason: 'dou_portal_annex', rank: 2 };
        } else if (ownClasses.includes('dou-paragraph') || ownClasses.includes('subtitulo')) {
          const heading = ownClasses.includes('subtitulo') && /^(LIVRO|T[ÍI]TULO|CAP[ÍI]TULO|SE[ÇC][ÃA]O|SUBSE[ÇC][ÃA]O)\s+[IVXLCDM0-9]+\b/iu.exec(text);
          if (heading) {
            const [level, rank] = groupLevel(heading[1]!);
            descriptor = { type: 'group', context: 'operative_candidate', reason: 'dou_portal_' + level, rank };
          } else {
            descriptor = { type: 'body', context: 'unknown', reason: 'dou_portal_text_block', rank: 100 };
          }
        }
      }
      if (portal?.source === 'CONFAZ' && !wasQuoted && !openQuotation) {
        const classes = classesOf(node);
        const correction = confazSignatureCorrection.get(node);
        // A terminal link to a separate earlier wording is an editorial reference. A
        // heading preceding further text would require an independent scope proof.
        const earlierLink = node === confazVisibleChildren.at(-1) && ownClasses.includes('TabelaSubtitulo')
          && /^REDAÇÃO ANTERIOR DO AJUSTE SINIEF\s+0*(\d+)\/(\d{2})$/iu.exec(text);
        if (correction) {
          descriptor = correction;
        } else if (classes.includes('A1-1TituloAcordo')) {
          descriptor = { type: 'epigraph', context: 'prohibited', reason: 'confaz_plone_epigraph', rank: 100 };
        } else if (classes.includes('A3Ementa')) {
          descriptor = { type: 'summary', context: 'prohibited', reason: 'confaz_plone_summary', rank: 100 };
        } else if (classes.includes('A5-2NovaRedacao')) {
          descriptor = { type: 'quoted_text', context: 'prohibited', reason: 'confaz_plone_cited_wording', rank: 100 };
        } else if ((classes.includes('A4AcordoTipo') || ownClasses.includes('AcordoTipo')) && /^(CONVÊNIO|AJUSTE|PROTOCOLO)(?:SINIEF|ICMS)?$/iu.test(text.replace(/\s/gu, ''))) {
          descriptor = { type: 'epigraph', context: 'prohibited', reason: 'confaz_plone_act_kind', rank: 100 };
        } else if (descriptor.type === 'unidentified' && node.tag === 'p' && earlierLink
          && node.children.some(child => child.tag === 'a' && child.attrs.href
            === 'https://www.confaz.fazenda.gov.br/legislacao/ajustes/20' + earlierLink[2]
              + '/AJ' + earlierLink[1]!.padStart(3, '0') + '_' + earlierLink[2] + '_anterior')) {
          descriptor = { type: 'editorial_note', context: 'prohibited', reason: 'confaz_plone_earlier_wording_title', rank: 100 };
        } else if (descriptor.type === 'unidentified' && node.tag === 'p' && insideAnnex()
          && ((ownClasses.includes('A6-2SubtituloDP') && /^OBRIGATORIEDADE DE REGISTRO DE EVENTOS$/iu.test(text))
            || (ownClasses.includes('A7-3Tabelaesquerda') && /^BEBIDAS NÃO ALCOÓLICAS CONSTANTES DOS ANEXOS IV E XVII$/iu.test(text)))) {
          descriptor = { type: 'body', context: 'unknown', reason: 'confaz_plone_annex_subheading', rank: 100 };
        } else if (descriptor.type === 'unidentified' && /^ANEXO\s+(?:ÚNICO|UNICO)$/iu.test(text)) {
          descriptor = { type: 'annex', context: 'operative_candidate', reason: 'confaz_plone_sole_annex', rank: 2 };
        } else if (descriptor.type === 'unidentified' && classes.some((c) => c === 'A6-1Subtitulo' || c === 'A7-1TabelaSubtitulo' || c === 'A9-1TabelaSubtituloverde')) {
          descriptor = { type: 'body', context: 'unknown', reason: 'confaz_plone_subheading', rank: 100 };
        } else if (descriptor.type === 'unidentified' && node.tag === 'p' && insideAnnex()
          && ownClasses.includes('A7-2Tabelajustificado')
          && /^(?:RELAÇÃO DOS ATOS NORMATIVOS\b|Orientaç(?:ões|ão) para Preenchimento do ANEXO ÚNICO:|\(\d{1,2}\)\s+[^:\n]+:\s+\S)/iu.test(text)) {
          descriptor = { type: 'body', context: 'unknown', reason: 'confaz_plone_appendix_text', rank: 100 };
        }
      }
      if (portal?.source === 'PLANALTO' && !wasQuoted && !openQuotation) {
        if (node.start === 0 && /^LEI\s+N/iu.test(text)) descriptor = { type: 'epigraph', context: 'prohibited', reason: 'planalto_epigraph', rank: 100 };
        else if (/^(?:Este texto não substitui|Mensagem de Veto|Conversão da MPv|Produção de efeitos?|Vigência|Vide\b|Regulamento\s*$)/iu.test(text)) {
          descriptor = { type: 'editorial_note', context: 'prohibited', reason: 'planalto_notice', rank: 100 };
        } else if (descriptor.type === 'unidentified' && node.tag === 'p') {
          const centered = /^center$/iu.test(node.attrs.align ?? '');
          const previous = planaltoPrevious?.node;
          const adjacent = previous && previous.span.end <= node.span.start && containerOf(previous.path) === containerOf(node.path)
            && layoutWhitespace.test(result.canonicalText.slice(previous.span.end, node.span.start));
          const chapter = centered && /^CAP[IÍ]TULO\s+[IVXLCDM]+$/iu.test(text);
          const titleText = text.replace(/\s+/gu, ' ');
          const title = centered && planaltoChapterTitles.has(titleText.toUpperCase());
          if (chapter) {
            descriptor = { type: 'group', context: 'operative_candidate', reason: 'planalto_chapter', rank: groupLevel('CAPITULO')[1] };
          } else if (adjacent && centered && ((planaltoPrevious?.rank === groupLevel('CAPITULO')[1] && title)
            || (planaltoPrevious?.reason === 'planalto_chapter_title'
              && /^DAS OUTRAS DISPOSIÇÕES RELATIVAS À LEGISLAÇÃO$/iu.test(matchText(previous!).trim().replace(/\s+/gu, ' '))
              && titleText === 'TRIBUTÁRIA E ADUANEIRA'))) {
            descriptor = { type: 'body', context: 'prohibited', reason: 'planalto_chapter_title', rank: 100 };
          } else if (/^Brasília,\s+\d{1,2}\s+de\s+\p{L}+\s+de\s+\d{4};\s+\d{1,3}\s*[oº°]\s+da\s+Independência\s+e\s+\d{1,3}\s*[oº°]\s+da\s+República\.$/iu.test(text)) {
            descriptor = { type: 'signature', context: 'prohibited', reason: 'planalto_signature_date', rank: 100 };
          } else if (adjacent && planaltoPrevious?.reason === 'planalto_signature_date'
            && /<br\b[^>]*>[\s\S]*<em\b/iu.test(raw.slice(node.start, node.end))
            && /^(?:\p{Lu}[\p{Lu}\p{M}]+[ \t]+){2,}\p{Lu}[\p{Lu}\p{M}]+(?:\s+[\p{L}\p{M}.-]+)+$/u.test(result.canonicalText.slice(node.span.start, node.span.end).trim())) {
            descriptor = { type: 'signature', context: 'prohibited', reason: 'planalto_signatories', rank: 100 };
          } else if (adjacent && planaltoPrevious?.reason === 'planalto_notice' && centered && text === '*'
            && /\bcolor\s*=\s*["']#ff0000["']/iu.test(raw.slice(node.start, node.end))) {
            descriptor = { type: 'editorial_note', context: 'prohibited', reason: 'planalto_notice_marker', rank: 100 };
          } else if (/^[IVXLCDM]+\s+\p{L}/u.test(text) && isEntirelyStruck(node)) {
            descriptor = { type: 'body', context: 'prohibited', reason: 'planalto_struck_block', rank: 100 };
          }
        } else if (descriptor.type !== 'unidentified' && node.tag === 'p') {
          if (/<(?:strike|s|del)\b/iu.test(raw.slice(node.start, node.end)) && hasSubstantivePlanaltoStrike(node)) {
            descriptor = { ...descriptor, context: 'prohibited', reason: 'planalto_historical_markup' };
          } else if ((descriptor.type === 'paragraph' || descriptor.type === 'inciso')
            && /^(?:§\s*\d+(?:\s*[º°o])?(?:-[A-Z])?\s*\.?|[IVXLCDM]+\s*[-–—])\s*\(\s*Revogad[oa](?:\s+pel[ao]\s+[^()]+)?\s*\)\s*[.;]?(?:\s*(?:\(Vigência\)|\(Redação dada pel[ao]\s+[^()]+\)|Produção de efeitos))?\s*\.?$/iu.test(text.replace(/\s+/gu, ' '))) {
            descriptor = { ...descriptor, context: 'prohibited', reason: 'planalto_repealed_placeholder' };
          }
        }
        if (descriptor.type === 'unidentified' && /^ANEXO\s+(?:ÚNICO|UNICO)$/iu.test(text)) {
          descriptor = { type: 'annex', context: 'operative_candidate', reason: 'planalto_sole_annex', rank: 2 };
        }
      }
      if (spPageTitle && !wasQuoted && !openQuotation) {
        descriptor = { type: 'publication_header', context: 'prohibited', reason: 'sefaz_sp_portal_page_title', rank: 100 };
      }
      if (spPortal && !markerText(node).trim()) return;
      const spNote = spPortal && !wasQuoted && !openQuotation && (ownClasses.includes(SP_NOTE_CLASS) || SP_NOTE_TEXT.test(leadingZwsp ? markerText(node).trim() : text));
      if (spNote) descriptor = { type: 'editorial_note', context: 'prohibited', reason: ownClasses.includes(SP_NOTE_CLASS) ? 'sefaz_sp_portal_nota' : 'sefaz_sp_portal_nota_text', rank: 100 };
      const spEarlier = spPortal && !spNote && ownClasses.some((c) => SP_HISTORICAL_CLASSES.includes(c));
      if (spPortal && !wasQuoted && !openQuotation && descriptor.type === 'unidentified') {
        const heading = /^(LIVRO|T[ÍI]TULO|CAP[ÍI]TULO|SE[ÇC][ÃA]O|SUBSE[ÇC][ÃA]O)\s+(?:[IVXLCDM]+|\d+|ÚNIC[OA])(?:\s|$)/iu.exec(text.replace(/^[\s\u200B]+/u, ''));
        if (heading && !spEarlier) {
          const [level, rank] = groupLevel(heading[1]!);
          descriptor = { type: 'group', context: 'prohibited', reason: 'sefaz_sp_portal_context_' + level, rank };
        } else if (spEarlier && /^(?:\(\s*)?revogad[oa]s?\s*[).]?$/iu.test(text)) {
          descriptor = { type: 'editorial_note', context: 'historical', reason: 'sefaz_sp_portal_revoked_placeholder', rank: 100 };
        } else if (spEarlier && /^(?:Art\.|§|Parágrafo|NOTA|Redação)\s/iu.test(text)) {
          descriptor = { type: 'body', context: 'historical', reason: 'sefaz_sp_portal_earlier_wording', rank: 100 };
        } else if (!spEarlier && logical.at(-1)?.part.type === 'annex'
          && (ownClasses.includes('centro') && /^\((?:Relação|isenções) a que se refere o artigo \d/iu.test(text)
          || /^[\p{Lu}\p{M}0-9 ()/,–—-]{4,220}$/u.test(text) && /\p{Lu}{3}/u.test(text))) {
          descriptor = { type: 'body', context: 'prohibited', reason: 'sefaz_sp_portal_annex_subtitle', rank: 100 };
        }
      }
      if (spEarlier && descriptor.context === 'operative_candidate') descriptor = { ...descriptor, context: 'historical' };
      const rfbStruck = rfbSeg?.tachado === true;
      // ANAT-D05: a struck block becomes historical; an unidentified struck block keeps its type (no guess) and becomes
      // historical too, backed by an rfb_tachado_evidence record tied to the part (contract.ts). Prohibited stays.
      const struckUnidentified = rfbStruck && descriptor.type === 'unidentified' && descriptor.context === 'unknown';
      if (rfbStruck && (descriptor.context === 'operative_candidate' || struckUnidentified)) descriptor = { ...descriptor, context: 'historical' };
      if (descriptor.type !== 'unidentified' && context !== 'operative_candidate') descriptor.context = context;
      if (wasQuoted || openQuotation) descriptor.context = 'prohibited';
      // L-LEG-01 (design §3, §11): only through the verified plan, only for this exact block. Never promotes.
      const lleg = llegPlan?.get(node.start);
      let llegNotes: { note: NormasLegBlock['notes'][number]; nodes: Node[] }[] = [];
      let llegAmbiguous: string | null = null; let llegPlaceholder = false;
      if (lleg) {
        llegSeen.add(lleg);
        if (lleg.htmlSpan.end !== node.end) llegAmbiguous = 'the planned block does not coincide with the element read';
        else if (lleg.ambiguous) llegAmbiguous = `${lleg.ambiguous.code}: ${lleg.ambiguous.detail}`;
        else {
          llegNotes = lleg.notes.map((note) => ({ note, nodes: note.anchors.map((a) => nodeAt.get(a.htmlSpan.start)).filter((n): n is Node => !!n && n.tag === 'a') }));
          if (llegNotes.some((x, i) => x.nodes.length !== lleg.notes[i]!.anchors.length || x.nodes.some((n, k) => n.end !== lleg.notes[i]!.anchors[k]!.htmlSpan.end))) {
            llegNotes = []; llegAmbiguous = 'a planned note does not coincide with the anchors read';
          } else if (lleg.placeholder) {
            if (['article', 'paragraph', 'inciso', 'alinea', 'item'].includes(descriptor.type)) { llegPlaceholder = true; descriptor = { ...descriptor, context: 'prohibited' }; }
            else llegAmbiguous = `revoked placeholder on a block read as ${descriptor.type}, not as a device`;
          }
        }
        if (llegAmbiguous && descriptor.context === 'operative_candidate') descriptor = { ...descriptor, context: 'unknown' };
      }
      if (portalLayout && descriptor.type === 'unidentified'
          && layoutWhitespace.test(result.canonicalText.slice(node.span.start, node.span.end))) return;
      if (portal?.source === 'PLANALTO') planaltoPrevious = { node, reason: descriptor.reason, rank: descriptor.rank };
      const part = attach(node, descriptor);
      if (rfbSeg && (part.type === 'article' || part.type === 'paragraph' || part.type === 'clause')
        && /:\s*$/u.test(text)) rfbListIntroductions.add(part.id);
      if (llegPlaceholder) for (const x of [part, result.parts.find((y) => y.id === `${part.id}-caput`)]) x?.contextReasons.push('normas_leg_revoked_placeholder');
      if (llegAmbiguous) {
        for (const x of [part, result.parts.find((y) => y.id === `${part.id}-caput`)]) x?.contextReasons.push('normas_leg_note_ambiguous');
        limitation('normas_leg_note_ambiguous', `normas.leg.br compilation note not proven (${llegAmbiguous}); the block is kept out of operative_candidate and nothing was cut.`, { ...node.span });
      }
      // §11.3/§11.5: one editorial_note per planned region, child of the part that IS the block (the caput, for an article
      // or clause opening block, so siblings never overlap); creating it does not close the caput continuation.
      const blockPart = result.parts.find((y) => y.id === `${part.id}-caput`) ?? part;
      for (const { note, nodes } of llegNotes) {
        const caput = openCaput.get(part.id);
        const first = nodes[0]!; const last = nodes[nodes.length - 1]!;
        const np = newPart('editorial_note', first.span.start, last.span.end, blockPart.id, 'prohibited', note.kind === 'vide' ? 'normas_leg_vide' : 'normas_leg_editorial_note',
          pointer(first.path, first.start, first.end), note.text.slice(0, 256));
        np.sourcePointers = nodes.map((n) => pointer(n.path, n.start, n.end));
        if (caput) openCaput.set(part.id, caput);
        addOwnership(np);
      }
      if (context !== 'operative_candidate') part.contextReasons.push('inherited_dom_zone');
      if (rfbStruck) part.contextReasons.push('rfb_tachado_source');
      if (spEarlier && part.context === 'historical') part.contextReasons.push('sefaz_sp_portal_revogado');
      if (leadingZwsp && part.type !== 'unidentified' && !(wasQuoted || openQuotation)) part.contextReasons.push('sefaz_sp_portal_leading_zwsp_tolerated');
      if (spEarlier && part.type === 'unidentified') limitation('sefaz_sp_revogado_unidentified', 'Sefaz-SP portal marks an earlier wording on a block that was not identified; context stays unknown, nothing is guessed.', node.span);
      if (struckUnidentified) result.limitations.push({ code: 'rfb_tachado_evidence', partId: part.id, span: { ...part.span },
        message: `RFB ${rfbSeg!.pointer}: the source marks this unidentified block as struck-through (tachado); context historical, type and legalStatus unchanged.` });
      if (inlineQuote) { part.contextReasons.push('inline_quote_conservative_exclusion'); limitation('inline_quote_conservative_exclusion', 'Inline quoted content excludes its entire containing block; no operative selection is inferred.', node.span); }
      if (rules.quoteClose.test(text) && !rules.quoteOnly.test(text)) openQuotation = false;
      return;
    }
    for (const child of node.children) walk(child, context, quotedDom, rfbSeg, spPortal);
  };
  walk(dom);
  if (portal?.source === 'PLANALTO') {
    // Parts are emitted parent first. Propagate the selection guard through the logical tree,
    // including descendants of older struck devices and nested table parts.
    const prohibited = new Set<string>();
    for (const part of result.parts) {
      if (part.parentId !== null && prohibited.has(part.parentId)) {
        if (part.context === 'operative_candidate') {
          part.context = 'prohibited';
          part.contextReasons.push('planalto_prohibited_ancestor');
        }
        prohibited.add(part.id);
      } else if (part.context === 'prohibited') {
        prohibited.add(part.id);
      }
    }
  }
  // ANAT-L20 (#293 §17): review signal only. With a verified plan whose candidate opening is the segment where the
  // reader's quotation opened and stayed open to the end, record the candidate and its evidence. No part is touched.
  const resume = input.source === 'RFB' && input.html !== undefined
    && verifyRfbQuoteResumePlan(input.rfbQuoteResume, input.html, input.representationId) ? input.rfbQuoteResume!.candidate : null;
  const openedAt = quoteOpened.at;
  if (resume && openQuotation && openedAt && openedAt.end > resume.opening.htmlSpan.start && openedAt.start < resume.opening.htmlSpan.end) {
    const e = resume.evidence;
    limitation('rfb_quote_unclosed_resume_candidate', `RFB quotation opened at ordemSegmentoAto ${resume.opening.order} ("Art. ${resume.opening.article}") is never closed; `
      + `article ${resume.successor.article} (ordemSegmentoAto ${resume.successor.order}) is a resume candidate for HUMAN REVIEW ONLY. Evidence: `
      + `E1 struck article ${resume.opening.article} at ${e.E1.struckArticleOrder}; E2 no amending formula in [${e.E2.checkedOrders.join(', ')}]; `
      + `E6 pairs ${e.E6.pairs.map((x) => `${x.struckOrder}/${x.currentOrder} ${x.label}`).join('; ')}; `
      + `E7 ${e.E7.kind === 'declared_grouping' ? `declared ${e.E7.type} at ${e.E7.order}` : `struck successor pair at ${e.E7.order}`}. `
      + 'Every part after the opening stays quoted/prohibited; nothing is resumed.', { ...openedAt.span });
  }
  // Logical containers extend until their next sibling marker; all open containers end with the document.
  for (const open of logical) open.part.span.end = length;
  // Exclusive ownership uses the smallest structural span; uncovered raw text stays explicitly unknown.
  const boundaries = [...new Set([0, length, ...ownership.flatMap((item) => [item.start, item.end])])].sort((a, b) => a - b);
  const starts = new Map<number, typeof ownership>(); const ends = new Map<number, typeof ownership>();
  for (const item of ownership) {
    starts.set(item.start, [...(starts.get(item.start) ?? []), item]);
    ends.set(item.end, [...(ends.get(item.end) ?? []), item]);
  }
  const active = new Map<string, (typeof ownership)[number]>();
  let unidentified: AnatomyPart | null = null;
  for (let i = 1; i < boundaries.length; i++) {
    const start = boundaries[i - 1]!; const end = boundaries[i]!;
    if (end === start) continue;
    for (const item of ends.get(start) ?? []) active.delete(item.part.id);
    for (const item of starts.get(start) ?? []) active.set(item.part.id, item);
    const owners = [...active.values()];
    const owner = owners.sort((a, b) => (a.end - a.start) - (b.end - b.start) || Number(b.part.id.slice(5)) - Number(a.part.id.slice(5)))[0]?.part;
    if (!owner) {
      // Avoid overlapping siblings: uncovered pieces belong to the root, whose recognition is only structural.
      const text = result.canonicalText.slice(start, end);
      const structural = (portalLayout || spProven) && layoutWhitespace.test(text)
        || spProven && start === 0 && /^[\p{White_Space}\u200B]*$/u.test(text);
      result.coverage.segments.push({ span: { start, end }, partId: root.id, classification: structural ? 'recognized' : 'unidentified' });
      if (structural) result.coverage.recognizedLength += end - start;
    } else {
      if (owner.type === 'unidentified') unidentified = owner;
      const classification = owner.type === 'unidentified' ? 'unidentified' : 'recognized';
      result.coverage.segments.push({ span: { start, end }, partId: owner.id, classification });
      if (classification === 'recognized') result.coverage.recognizedLength += end - start;
    }
  }
  result.coverage.textLength = length; result.coverage.accountedLength = length;
  // R1-SP-03: the proof is local (preparation ↔ HTML ↔ resource), not a verification of the official collection.
  if (llegPlan) {
    const unmatched = [...llegPlan.values()].filter((b) => !llegSeen.has(b)).length;
    if (unmatched) limitation('normas_leg_plan_block_unmatched', `${unmatched} planned normas.leg.br block(s) were not read as leaf blocks; no rule was applied to them.`);
    limitation('normas_leg_local_preparation_only', 'normas.leg.br provenance is a local preparation proof (bytes, URL, URN, version, plan); the official collection of these bytes is not verified here.');
  }
  if (input.source === 'SEFAZ-SP-PORTAL') limitation('sefaz_sp_portal_local_preparation_only', 'Sefaz-SP portal provenance is a local preparation proof (bytes, URL, hash, region); the official collection of these bytes is not verified here.');
  if (unidentified || result.coverage.segments.some((segment) => segment.classification === 'unidentified')) limitation('unidentified_content', 'Unrecognized text is fully accounted for and is not a successful identification.');
  if (result.coverage.missingResources.length) limitation('missing_resources', 'Referenced resources were not supplied; no fetch was attempted.');
  return result;
}

/** Explicit NCM header columns only (profile `ncm.columnHeaders`); blockers (`ncm.columnBlockers`) close a column. */
export function identifyNcmPartIds(result: Pick<AnatomyReaderResult, 'parts' | 'canonicalText'>, rules: CompiledRules = defaultRules('DOE-SP')): string[] {
  assertCompiledRules(rules);
  // UNICODE-01b/B2: for a recovered result, header cells are read through the reader's own NFC shadow (exact spans).
  const context = shadowContextOf(result);
  const headerText = (span: { start: number; end: number }): string => {
    if (!context) return result.canonicalText.slice(span.start, span.end);
    const s = exactToShadow(context, span, 'header cell');
    return context.map.shadow.slice(s.start, s.end);
  };
  const ids: string[] = [];
  const children = new Map<string, AnatomyPart[]>();
  for (const part of result.parts) if (part.parentId !== null) {
    const group = children.get(part.parentId) ?? []; group.push(part); children.set(part.parentId, group);
  }
  for (const table of result.parts.filter((part) => part.type === 'table')) {
    const columns = new Set<number>();
    for (const row of (children.get(table.id) ?? []).filter((part) => part.type === 'row')) {
      for (const cell of (children.get(row.id) ?? []).filter((part) => part.type === 'cell')) {
        if (!cell.table || cell.table.geometry === 'unknown' || cell.table.columnSpan !== 1) continue;
        const text = headerText(cell.span).trim();
        if (rules.ncmHeader.test(text)) columns.add(cell.table.column);
        else if (rules.ncmBlocker.test(text)) columns.delete(cell.table.column);
        else if (columns.has(cell.table.column)) ids.push(cell.id);
      }
    }
  }
  return ids;
}
