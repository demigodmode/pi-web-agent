import { selectRelevantExcerpt } from '../extract/section-selector.js';
import { isQueryProperName, matchingTerms, querySymbols, QUERY_SYMBOL_BONUS } from '../extract/matching-terms.js';

const MAX_PASSAGES = 3;
const MAX_PASSAGE_CHARS = 900;

export type PassageCandidate = {
  text: string;
  order: number;
  matchedTerms?: string[];
  focusStart?: number;
  orderedMatch?: number;
  score: number;
  codeBlock: boolean;
};

// Migrated issue records can be fenced as Python. Require record field names
// and literal values throughout, so ordinary assignments and examples survive.
function isMetadataRecord(paragraph: string): boolean {
  const body = paragraph.replace(/^(`{3,}|~{3,})[^\n]*\n([\s\S]*)\n\s*\1$/, '$2');
  const fields = body.split(/[,\n]\s*(?=[a-z_]\w*\s*=)/i);
  if (fields.length < 2) return false;
  const field = /^([a-z_]\w*)\s*=\s*(?:None|null|true|false|\d+|'[^'\n]*'|"[^"\n]*"|<[^<>\n]+>|\[[^\[\]\n]*\])$/i;
  let recordKeys = 0;
  for (const line of fields) {
    const key = field.exec(line.trim())?.[1];
    if (!key) return false;
    if (/^(?:assignee|status|labels|creator|priority|resolution|\w+_at)$/i.test(key)) recordKeys++;
  }
  return recordKeys >= 2;
}

const ATX_HEADING = /^\s{0,3}#{1,6}\s/;

// Structural HTML left behind by collapsed pages (e.g. "</p></details>"). Only these tags are removed, so
// autolinks and images with alt text still count as content. Each match is anchored on a tag name, so it stays linear.
const STRUCTURAL_TAG = /<\/?(?:p|div|details|summary|br|hr|li|ul|ol|span|sup|sub|table|thead|tbody|tr|td|th|blockquote|pre|center|section|article)(?:\s[^<>]*)?\/?>/gi;

function isTagOnly(paragraph: string): boolean {
  if (/^\s*(?:`{3,}|~{3,})/.test(paragraph)) return false;
  const rest = paragraph.replace(STRUCTURAL_TAG, ' ');
  return rest !== paragraph && !rest.trim();
}

export function splitEvidenceParagraphs(text: string): string[] {
  const paragraphs: string[] = [];
  let lines: string[] = [];
  let fence: { marker: '`' | '~'; length: number } | undefined;
  const flush = () => {
    const paragraph = lines.join('\n').trim();
    if (paragraph && !isMetadataRecord(paragraph) && !isTagOnly(paragraph)) paragraphs.push(paragraph);
    lines = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const opening = line.match(/^\s*(`{3,}|~{3,})/);
    const closesFence = fence && new RegExp(`^\\s*${fence.marker}{${fence.length},}\\s*$`).test(line);
    if (closesFence) {
      lines.push(line);
      fence = undefined;
      flush();
    } else if (!fence && opening) {
      flush();
      lines.push(line);
      fence = { marker: opening[1]![0] as '`' | '~', length: opening[1]!.length };
    } else if (!fence && ATX_HEADING.test(line)) {
      // A heading is its own paragraph, so the record filter never sees it joined to the lines under it.
      flush();
      lines.push(line);
      flush();
    } else if (!line.trim() && !fence) {
      flush();
    } else {
      lines.push(line);
    }
  }
  flush();
  return paragraphs;
}

export function summarizeEvidence(text: string, query: string): string {
  return selectRelevantExcerpt(splitEvidenceParagraphs(text).join('\n\n'), query, 180);
}

function codePointLength(text: string): number {
  return Array.from(text).length;
}

function splitLongCandidate(part: string): string[] {
  const chunks: string[] = [];
  let rest = part;
  while (codePointLength(rest) > MAX_PASSAGE_CHARS) {
    const points = Array.from(rest);
    const head = points.slice(0, MAX_PASSAGE_CHARS).join('');
    const boundary = Math.max(head.lastIndexOf(' '), head.lastIndexOf('\n'));
    const cut = boundary > MAX_PASSAGE_CHARS / 2 ? boundary : head.length;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function termsOf(text: string): Set<string> {
  return new Set(matchingTerms(text.normalize('NFC').toLowerCase(), 'passage'));
}

function stripUrls(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, ' ');
}

function queryTokens(query: string): string[] {
  return matchingTerms(stripUrls(query).normalize('NFC'), 'query');
}

function numericTokens(text: string): Set<string> {
  return new Set(text.match(/(?<![\p{L}\p{N}])\d+(?:\.\d+)*(?![\p{L}\p{N}])/gu) ?? []);
}

function isCodeBlock(paragraph: string): boolean {
  return /^\s*(?:`{3,}|~{3,})/.test(paragraph);
}

function hasFence(paragraph: string): boolean {
  return /^\s*(?:`{3,}|~{3,})/m.test(paragraph);
}

function isBoilerplate(text: string): boolean {
  const words = termsOf(text);
  if (words.size > 0 && words.size <= 8 && [...words].every((word) => /^(?:home|docs?|blog|cookies?|privacy|sign|login|menu|navigation|terms?)$/.test(word))) return true;
  const markers = [
    /\bcookies?\b/i, /\bconsent\b/i, /\baccept all\b/i, /\bpreferences?\b/i,
    /\bsubscribe\b/i, /\bnewsletter\b/i, /\bsign[ -]?in\b/i, /\bprivacy\b/i
  ];
  return markers.filter((marker) => marker.test(text)).length >= 2;
}

// A heading or one-line label means nothing alone, so it is given context when it is selected.
const LEAD_IN_MAX_CHARS = 80;
// Sentence endings across scripts. Closing quotes and brackets are looked past first.
const SENTENCE_END = /[.!?;:…。！？；：।؟։።။॥۔]$/;
const CLOSERS = /[)\]"'”’」』»]+$/;

export function isLeadIn(paragraph: string): boolean {
  if (isCodeBlock(paragraph) || paragraph.includes('\n')) return false;
  if (ATX_HEADING.test(paragraph)) return true;
  return codePointLength(paragraph) <= LEAD_IN_MAX_CHARS && !SENTENCE_END.test(paragraph.trim().replace(CLOSERS, ''));
}

// Oversized prose is cut into passage-sized chunks first, so boilerplate is judged on each chunk
// rather than on a whole paragraph. A fence stays whole, and is cut later only if it is too long.
function evidenceUnits(text: string): string[] {
  return splitEvidenceParagraphs(text).flatMap((paragraph) => (hasFence(paragraph) ? [paragraph] : splitLongCandidate(paragraph)));
}

// Boilerplate is judged on each unit before any context is added to it.
// If every unit is boilerplate, they all stay, as before.
function keptUnits(units: string[]): string[] {
  const kept = units.filter((unit) => hasFence(unit) || !isBoilerplate(unit));
  return kept.length ? kept : units;
}

// Consecutive headings above a body are shown with it. A body with several headings above it
// gets all of them. A body that doesn't fit is cut to a word-bounded prefix, but a fence is not.
const MIN_PREFIX_CHARS = 200;

function wordPrefix(text: string, room: number): string {
  const head = Array.from(text).slice(0, room).join('');
  const lastSpace = head.search(/\s\S*$/);
  return (lastSpace > 0 ? head.slice(0, lastSpace) : head).trimEnd();
}

type Context = { text: string; prefixed: boolean; keptBody?: string };

// Heading context is attached after scoring, so a heading never adds terms to its body.
// A heading takes the headings and first body paragraph after it, a body takes the headings
// before it. Returns undefined when there is nothing to add.
function withContext(units: string[], index: number): Context | undefined {
  const unit = units[index]!;
  let headers: string[];
  let body: string | undefined;
  if (isLeadIn(unit)) {
    let next = index;
    while (next < units.length && isLeadIn(units[next]!)) next++;
    headers = units.slice(index, next);
    body = units[next];
  } else {
    headers = [];
    for (let i = index - 1; i >= 0 && isLeadIn(units[i]!); i--) headers.unshift(units[i]!);
    if (!headers.length) return undefined;
    body = unit;
  }
  if (body === undefined) return headers.length > 1 ? { text: headers.join('\n'), prefixed: false } : undefined;
  const whole = [...headers, body].join('\n');
  if (codePointLength(whole) <= MAX_PASSAGE_CHARS) return { text: whole, prefixed: false };
  if (hasFence(body)) return undefined;
  const headerText = headers.join('\n');
  const room = MAX_PASSAGE_CHARS - codePointLength(headerText) - 1;
  if (room < MIN_PREFIX_CHARS) return undefined;
  const keptBody = wordPrefix(body, room);
  return { text: `${headerText}\n${keptBody}`, prefixed: true, keptBody };
}

type Passage = { text: string; score: number; codeBlock: boolean };

function passagesOf(units: string[], scoreOf: (text: string) => number): Passage[] {
  return units.flatMap((unit, index) => {
    const context = withContext(units, index);
    if (context && context.text !== unit) {
      // A cut body only scores on what the prefix kept, and loses ties to text that wasn't cut,
      // since the cut may have dropped the answer. A matched heading keeps its own score.
      const score = context.prefixed && !isLeadIn(unit) ? Math.max(0, scoreOf(context.keptBody ?? '') - 0.5) : scoreOf(unit);
      const passages: Passage[] = [{ text: context.text, score, codeBlock: hasFence(context.text) }];
      // A cut body is also offered in passage-sized chunks, each scored on its own text, so its tail is not lost.
      if (context.prefixed && !isLeadIn(unit)) {
        passages.push(...splitLongCandidate(unit).map((chunk) => ({ text: chunk, score: scoreOf(chunk), codeBlock: false })));
      }
      return passages;
    }
    return splitLongCandidate(unit).map((chunk) => ({ text: chunk, score: scoreOf(chunk), codeBlock: hasFence(unit) }));
  });
}

// Only when no query term matches: order is all that's left, so consecutive paragraphs are
// packed in document order up to MAX_PASSAGE_CHARS. A paragraph is never split across packs.
function packParagraphs(paragraphs: string[]): string[] {
  const packs: string[] = [];
  let current: string | undefined;
  for (const paragraph of paragraphs) {
    if (current !== undefined && codePointLength(current) + 2 + codePointLength(paragraph) <= MAX_PASSAGE_CHARS) {
      current = `${current}\n\n${paragraph}`;
      continue;
    }
    if (current !== undefined) packs.push(current);
    current = paragraph;
  }
  if (current !== undefined) packs.push(current);
  return packs;
}

function packedPassages(units: string[], scoreOf: (text: string) => number): Passage[] {
  return packParagraphs(units).flatMap((pack) => splitLongCandidate(pack).map((chunk) => ({
    text: chunk, score: scoreOf(chunk), codeBlock: hasFence(pack)
  })));
}

// The same passage can come from a heading and from its body. Keep one copy, with its best score.
function withoutRepeats(passages: Passage[]): Passage[] {
  const best = new Map<string, Passage>();
  for (const passage of passages) {
    const seen = best.get(passage.text);
    if (!seen || passage.score > seen.score) best.set(passage.text, passage);
  }
  return [...best.values()];
}

// Remember the strongest sentence for displays too short to show the passage.
function sentenceFocus(text: string, scoreOf: (text: string, words: Set<string>) => number, positions: Map<string, number>) {
  let start = 0;
  let best = 0;
  let orderedMatch = 0;
  let offset = 0;
  for (const sentence of text.split(/(?<=[.!?])(?=\s)|(?<=[。！？])|(?=\n)/u)) {
    const words = matchingTerms(sentence.normalize('NFC').toLowerCase(), 'passage');
    const score = scoreOf(sentence, new Set(words));
    if (score > best) {
      start = offset;
      best = score;
    }
    if (SENTENCE_END.test(sentence.trimEnd())) {
      let previous = -1;
      let run = 0;
      for (const word of words) {
        const position = positions.get(word);
        if (position === undefined || position === previous) continue;
        run = position > previous ? run + 1 : 1;
        orderedMatch = Math.max(orderedMatch, run);
        previous = position;
      }
    }
    offset += sentence.length;
  }
  return { ...(start ? { focusStart: start } : {}), orderedMatch };
}

export function rankEvidencePassages(text: string, query: string): PassageCandidate[] {
  const tokens = queryTokens(query);
  const terms = new Set(tokens.map((token) => token.toLowerCase()));
  const symbols = querySymbols(query);
  const positions = new Map([...terms].map((term, index) => [term, index]));
  const numbers = numericTokens(stripUrls(query));
  const properNames = new Set(tokens.filter(isQueryProperName));
  const scoreOf = (chunk: string, chunkTerms = termsOf(chunk)) => {
    const overlap = [...terms].filter((term) => chunkTerms.has(term)).length;
    const numericBonus = [...numbers].filter((number) => numericTokens(chunk).has(number)).length;
    const properNameBonus = [...properNames].filter((name) => new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(chunk)).length;
    const symbolMatches = [...symbols].filter((name) => chunkTerms.has(name)).length;
    return overlap + numericBonus + properNameBonus + QUERY_SYMBOL_BONUS * symbolMatches;
  };
  const units = keptUnits(evidenceUnits(text));
  let passages = passagesOf(units, scoreOf);
  if (passages.every((passage) => passage.score === 0)) passages = packedPassages(units, scoreOf);
  return withoutRepeats(passages)
    .map((passage, order) => {
      const focus = passage.codeBlock || !passage.score ? {} : sentenceFocus(passage.text, scoreOf, positions);
      const words = termsOf(passage.text);
      const matchedTerms = [...terms].filter((term) => words.has(term));
      return { ...passage, order, matchedTerms, ...focus };
    })
    .sort((a, b) => b.score - a.score || a.order - b.order);
}

export function selectEvidencePassages(text: string, query: string) {
  const paragraphs = splitEvidenceParagraphs(text);
  const units = keptUnits(evidenceUnits(text));
  const terms = termsOf(stripUrls(query));
  const scoreOf = (chunk: string) => {
    const chunkTerms = termsOf(chunk);
    return [...terms].filter((term) => chunkTerms.has(term)).length;
  };
  let passages = passagesOf(units, scoreOf);
  if (passages.every((passage) => passage.score === 0)) passages = packedPassages(units, scoreOf);
  const ranked = withoutRepeats(passages)
    .map((passage, index) => ({ ...passage, index }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const selected = ranked.slice(0, MAX_PASSAGES).sort((a, b) => a.index - b.index);
  const excerpts = selected.map(({ text: part }) => part);
  return {
    excerpts,
    truncated: ranked.length > MAX_PASSAGES || paragraphs.some((part) => codePointLength(part) > MAX_PASSAGE_CHARS)
  };
}
