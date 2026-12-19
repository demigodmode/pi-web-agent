import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { localPdfProblem } from '../readers/local-pdf.js';

const HTTP_URL = /https?:\/\/\S+/gi;
// //cdn.example.com/x.pdf: a protocol-relative URL whose first segment has a dot. Treated as a web URL, not a path.
const DOTTED_PROTO = /(?<![\w:/])\/\/(?=[^\s/]*\.)\S+/g;

// Strict: what counts as a reference the user made. Used for reading and granting. After .pdf (and any ?/# part)
// the next character must end the text, be whitespace, a closing quote/backtick/bracket, or sentence punctuation
// followed by whitespace or end. Anything else (file:///a.pdf,b.pdf) is ambiguous and is not read.
const STRICT_QUOTED = /(?<=^|[\s<[])(["`])((?:file:\/\/|~\/|\/(?!\/))[^"`\n]*?\.pdf(?:[?#][^"`\n]+)?)\1/gi;
const STRICT_BARE = /(?<=^|[\s"'(<[])(?<!\(["'`])(?:file:\/\/|~\/|\/(?!\/))[^\s"'`<>()[\]{},;]*?\.pdf(?:[?#][^\s"'`<>()[\]{},;]+)?(?=$|\s|["'`)\]]|[.!?;:](?:\s|$))/gi;

// Redaction: where a local path can start (a word start), and how far a path can run to its .pdf.
const LOCAL_START = /(?<=^|[\s"'`(<[])(?:file:|~\/|\/)/gi;
const MAX_REDACT_SPAN = 300;

export type LocalPdfSpan = { start: number; end: number; token: string };

export function isLocalPdfLink(url: string): boolean {
  return url.toLowerCase().startsWith('file:');
}

/** Canonical file:// URL for a token, or undefined if it isn't a usable local reference. No symlink resolution. */
export function localPdfUrlFromToken(token: string): string | undefined {
  try {
    if (/^file:/i.test(token)) return new URL(token).href;
    const path = token.startsWith('~/') ? join(homedir(), token.slice(2)) : token;
    return pathToFileURL(resolve(path)).href;
  } catch {
    return undefined;
  }
}

/** Same canonical form as localPdfUrlFromToken, for comparing a stored URL. */
export function normalizeLocalPdfUrl(url: string): string | undefined {
  try {
    return pathToFileURL(resolve(fileURLToPath(new URL(url)))).href;
  } catch {
    return undefined;
  }
}

/**
 * Strict reading matches. http(s) URLs and protocol-relative URLs with a dotted host are masked first. A quoted
 * span is consumed once, and its interior is masked before the bare scan, so "/tmp/draft.pdf final.pdf" is one reference.
 */
function scan(text: string): LocalPdfSpan[] {
  const work = mask(text);
  const spans: LocalPdfSpan[] = [];
  const chars = work.split('');
  for (const match of work.matchAll(STRICT_QUOTED)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    spans.push({ start, end, token: match[2] });
    for (let i = start; i < end; i++) chars[i] = ' ';
  }
  for (const match of chars.join('').matchAll(STRICT_BARE)) {
    const start = match.index ?? 0;
    spans.push({ start, end: start + match[0].length, token: match[0] });
  }
  return spans.sort((x, y) => x.start - y.start);
}

function mask(text: string): string {
  return text
    .replace(HTTP_URL, (match) => ' '.repeat(match.length))
    .replace(DOTTED_PROTO, (match) => ' '.repeat(match.length));
}

/** Local PDF references in the text, in order. `problem` is set when the reference can't be read (e.g. a ? or # part). */
export function extractLocalPdfLinks(text: string): Array<{ index: number; token: string; url: string; problem?: string }> {
  const found: Array<{ index: number; token: string; url: string; problem?: string }> = [];
  for (const span of scan(text)) {
    const url = localPdfUrlFromToken(span.token);
    if (url) found.push({ index: span.start, token: span.token, url, problem: localPdfProblem(url) });
  }
  return found;
}

/** Restore granted spellings before strict parsing, and flag local references left unparsed. */
export function prepareLocalPdfQuery(text: string, granted: ReadonlySet<string> = new Set()) {
  const work = mask(text);
  const quoted = scan(text).filter(span => text[span.start] === '"' || text[span.start] === '`');
  const tokens = [...granted].sort((a, b) => b.length - a.length);
  let cursor = 0;
  let query = '';
  for (const match of work.matchAll(LOCAL_START)) {
    const start = match.index;
    if (start < cursor || quoted.some(span => start >= span.start && start < span.end)) continue;
    const token = tokens.find(value => work.startsWith(value, start)
      && /^(?:$|\s|[)\]]|[.!?;:](?:\s|$))/.test(work.slice(start + value.length)));
    if (!token) continue;
    query += text.slice(cursor, start) + '"' + token + '"';
    cursor = start + token.length;
  }
  query += text.slice(cursor);
  let remaining = query;
  for (const span of scan(query).reverse()) {
    if (localPdfUrlFromToken(span.token)) remaining = remaining.slice(0, span.start) + ' ' + remaining.slice(span.end);
  }
  const unresolved = stripLocalPdfReferences(remaining) !== remaining.replace(/\s+/g, ' ').trim();
  return { query, unresolved };
}

/**
 * Redaction, wider than reading: removes every local path from text that goes to a search backend, whether or
 * not it could be read. A path starts at a word start with /, ~/ or file:, and runs to the nearest .pdf on the
 * same line (within 300 characters), plus any ?/# part and a closing quote or backtick. Apostrophes, spaces
 * and quotes inside the path don't stop it. http(s) URLs and dotted-host //URLs are left intact.
 */
export function stripLocalPdfReferences(text: string): string {
  const work = mask(text);
  let out = '';
  let cursor = 0;
  for (const match of work.matchAll(LOCAL_START)) {
    const start = match.index ?? 0;
    if (start < cursor) continue;
    const lineEnd = work.indexOf('\n', start);
    const limit = Math.min(lineEnd === -1 ? work.length : lineEnd, start + MAX_REDACT_SPAN);
    // A path opened by a quote takes the quote with it.
    const opener = /["'`]/.test(work[start - 1] ?? '') && start - 1 >= cursor ? start - 1 : start;
    let end: number;
    // A quoted path runs to its closing quote on the same line, so "/tmp/a.pdf final.pdf" goes whole.
    const closeAt = opener < start ? work.indexOf(work[opener], start + 1) : -1;
    if (closeAt !== -1 && closeAt < limit && /\.pdf/i.test(work.slice(start, closeAt))) {
      end = closeAt + 1;
    } else {
      // Otherwise: through the nearest .pdf, any ?/# part, a glued ,second.pdf, and one closing quote.
      const pdf = /\.pdf/i.exec(work.slice(start, limit));
      if (!pdf) continue;
      end = start + pdf.index + 4;
      if (work[end] === '?' || work[end] === '#') {
        while (end < work.length && !/[\s"'`]/.test(work[end])) end++;
      }
      const glued = /^[,;][^\s"'`]*?\.pdf(?:[?#][^\s"'`]*)?/i.exec(work.slice(end));
      if (glued) end += glued[0].length;
      if (/["'`]/.test(work[end] ?? '')) end++;
    }
    out += text.slice(cursor, opener) + ' ';
    cursor = end;
  }
  out += text.slice(cursor);
  return out.replace(/\s+/g, ' ').trim();
}
