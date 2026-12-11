import { selectRelevantExcerpt } from '../extract/section-selector.js';
import { matchingTerms } from '../extract/matching-terms.js';

const MAX_PASSAGES = 3;
const MAX_PASSAGE_CHARS = 900;

export type PassageCandidate = {
  text: string;
  order: number;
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

export function splitEvidenceParagraphs(text: string): string[] {
  const paragraphs: string[] = [];
  let lines: string[] = [];
  let fence: { marker: '`' | '~'; length: number } | undefined;
  const flush = () => {
    const paragraph = lines.join('\n').trim();
    if (paragraph && !isMetadataRecord(paragraph)) paragraphs.push(paragraph);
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
  return text.replace(/https?:\/\/\S+/g, ' ');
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

function isLeadIn(paragraph: string): boolean {
  if (isCodeBlock(paragraph) || paragraph.includes('\n')) return false;
  if (ATX_HEADING.test(paragraph)) return true;
  return codePointLength(paragraph) <= LEAD_IN_MAX_CHARS && !SENTENCE_END.test(paragraph.trim().replace(CLOSERS, ''));
}

// Boilerplate is judged on each original paragraph, before any context is added to it.
// If every paragraph is boilerplate, they all stay, as before.
function keptUnits(paragraphs: string[]): string[] {
  const kept = paragraphs.filter((paragraph) => hasFence(paragraph) || !isBoilerplate(paragraph));
  return kept.length ? kept : paragraphs;
}

// Heading context is attached after scoring, so a heading never adds terms to its body.
// A heading takes the paragraph after it, a body takes the heading before it. The result
// must fit the cap, or the context is dropped, so a fence is never split to make room.
function withContext(units: string[], index: number): string {
  const unit = units[index]!;
  const before = index > 0 && !isLeadIn(unit) && isLeadIn(units[index - 1]!) ? units[index - 1]! : undefined;
  const after = isLeadIn(unit) && index + 1 < units.length ? units[index + 1]! : undefined;
  const attached = [before, unit, after].filter((part): part is string => part !== undefined).join('\n');
  return codePointLength(attached) <= MAX_PASSAGE_CHARS ? attached : unit;
}

type Passage = { text: string; score: number; codeBlock: boolean };

function passagesOf(units: string[], scoreOf: (text: string) => number): Passage[] {
  return units.flatMap((unit, index) => {
    const body = withContext(units, index);
    if (body !== unit) return [{ text: body, score: scoreOf(unit), codeBlock: hasFence(body) }];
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

export function rankEvidencePassages(text: string, query: string): PassageCandidate[] {
  const tokens = queryTokens(query);
  const terms = new Set(tokens.map((token) => token.toLowerCase()));
  const numbers = numericTokens(stripUrls(query));
  const properNames = new Set(tokens.filter((token) => /^\p{Lu}/u.test(token) && Array.from(token).length >= 3));
  const scoreOf = (chunk: string) => {
    const chunkTerms = termsOf(chunk);
    const overlap = [...terms].filter((term) => chunkTerms.has(term)).length;
    const numericBonus = [...numbers].filter((number) => numericTokens(chunk).has(number)).length;
    const properNameBonus = [...properNames].filter((name) => new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(chunk)).length;
    return overlap + numericBonus + properNameBonus;
  };
  const units = keptUnits(splitEvidenceParagraphs(text));
  let passages = passagesOf(units, scoreOf);
  if (passages.every((passage) => passage.score === 0)) passages = packedPassages(units, scoreOf);
  return withoutRepeats(passages)
    .map((passage, order) => ({ ...passage, order }))
    .sort((a, b) => b.score - a.score || a.order - b.order);
}

export function selectEvidencePassages(text: string, query: string) {
  const paragraphs = splitEvidenceParagraphs(text);
  const units = keptUnits(paragraphs);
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
  const excerpts = selected.map(({ text: part }) => part.slice(0, MAX_PASSAGE_CHARS));
  return {
    excerpts,
    truncated: ranked.length > MAX_PASSAGES || paragraphs.some((part) => part.length > MAX_PASSAGE_CHARS)
  };
}
