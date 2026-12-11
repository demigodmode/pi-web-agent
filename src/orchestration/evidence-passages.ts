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

function splitLongPart(part: string): string[] {
  const chunks: string[] = [];
  let rest = part;
  while (rest.length > MAX_PASSAGE_CHARS) {
    const boundary = Math.max(rest.lastIndexOf(' ', MAX_PASSAGE_CHARS), rest.lastIndexOf('\n', MAX_PASSAGE_CHARS));
    const cut = boundary > MAX_PASSAGE_CHARS / 2 ? boundary : MAX_PASSAGE_CHARS;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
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

function queryTokens(query: string): string[] {
  return matchingTerms(query.replace(/https?:\/\/\S+/g, '').normalize('NFC'), 'query');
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

// A heading or one-line label means nothing alone, so it travels with the paragraph after it.
const LEAD_IN_MAX_CHARS = 80;
const ATX_HEADING = /^\s{0,3}#{1,6}\s/;

// Short lines without sentence punctuation are headings in HTML text, which has no markup left.
function isLeadIn(paragraph: string): boolean {
  if (isCodeBlock(paragraph) || paragraph.includes('\n')) return false;
  if (ATX_HEADING.test(paragraph)) return true;
  return Array.from(paragraph).length <= LEAD_IN_MAX_CHARS && !/[.!?;:。！？；：…]$/.test(paragraph.trim());
}

function attachLeadIns(paragraphs: string[]): string[] {
  const attached: string[] = [];
  let pending: string[] = [];
  for (const paragraph of paragraphs) {
    if (isLeadIn(paragraph)) {
      pending.push(paragraph);
      continue;
    }
    attached.push([...pending, paragraph].join('\n'));
    pending = [];
  }
  if (pending.length) attached.push(pending.join('\n'));
  return attached;
}

// Only when no query term matches: order is all that's left, so consecutive paragraphs are
// packed in document order up to MAX_PASSAGE_CHARS. A paragraph is never split across packs.
// Boilerplate paragraphs are dropped before packing so they never share a pack with real text.
// Fences are kept, as the scored path does. If that leaves nothing, the unfiltered paragraphs stay.
function packInOrder(paragraphs: string[]): string[] {
  const kept = paragraphs.filter((paragraph) => hasFence(paragraph) || !isBoilerplate(paragraph));
  return packParagraphs(kept.length ? kept : paragraphs);
}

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

export function rankEvidencePassages(text: string, query: string): PassageCandidate[] {
  const tokens = queryTokens(query);
  const terms = new Set(tokens.map((token) => token.toLowerCase()));
  const numbers = numericTokens(query);
  const properNames = new Set(tokens.filter((token) => /^\p{Lu}/u.test(token) && Array.from(token).length >= 3));
  const score = (units: string[]) => units.flatMap((paragraph) => {
    // A heading can now lead into a fence, so look for the fence on any line.
    const codeBlock = hasFence(paragraph);
    return splitLongCandidate(paragraph).map((chunk) => {
      const chunkTerms = termsOf(chunk);
      const overlap = [...terms].filter((term) => chunkTerms.has(term)).length;
      const numericBonus = [...numbers].filter((number) => numericTokens(chunk).has(number)).length;
      const properNameBonus = [...properNames].filter((name) => new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(chunk)).length;
      return { text: chunk, order: 0, score: overlap + numericBonus + properNameBonus, codeBlock };
    });
  }).map((candidate, order) => ({ ...candidate, order }));
  const paragraphs = attachLeadIns(splitEvidenceParagraphs(text));
  let candidates = score(paragraphs);
  if (candidates.every((candidate) => candidate.score === 0)) candidates = score(packInOrder(paragraphs));
  const substantive = candidates.filter((candidate) => candidate.codeBlock || !isBoilerplate(candidate.text));
  const kept = substantive.length ? substantive : candidates.filter((candidate) => candidate.text.trim());
  return kept.sort((a, b) => b.score - a.score || a.order - b.order);
}

export function selectEvidencePassages(text: string, query: string) {
  const paragraphs = splitEvidenceParagraphs(text);
  const units = attachLeadIns(paragraphs);
  const terms = termsOf(query.replace(/https?:\/\/\S+/g, ''));
  const rank = (parts: string[]) => parts.map((part, index) => {
    const partTerms = termsOf(part);
    return { part, index, score: [...terms].filter((term) => partTerms.has(term)).length };
  }).sort((a, b) => b.score - a.score || a.index - b.index);
  let ranked = rank(units.flatMap(splitLongPart));
  if (ranked.every((candidate) => candidate.score === 0)) ranked = rank(packInOrder(units).flatMap(splitLongPart));
  const selected = ranked.slice(0, MAX_PASSAGES).sort((a, b) => a.index - b.index);
  const excerpts = selected.map(({ part }) => part.slice(0, MAX_PASSAGE_CHARS));
  return {
    excerpts,
    truncated: ranked.length > MAX_PASSAGES || paragraphs.some((part) => part.length > MAX_PASSAGE_CHARS)
  };
}
