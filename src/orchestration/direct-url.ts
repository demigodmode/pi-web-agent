import { canonicalizeUrl } from './url.js';
import { extractLocalPdfLinks } from './local-pdf-links.js';

function stripTrailingPunctuation(raw: string): string {
  let next = raw.trim();

  while (/[),.;!?\]]$/.test(next)) {
    const last = next.at(-1);
    if (last === ')' && next.includes('(') && next.lastIndexOf('(') > next.lastIndexOf(')')) break;
    next = next.slice(0, -1);
  }

  return next;
}

function normalizeDirectUrl(raw: string): string | undefined {
  return canonicalizeUrl(stripTrailingPunctuation(raw), { canonicalizeHost: false });
}

/** Links the user typed in the question, in order: http(s) URLs and local PDFs (file:// URLs). */
export function extractDirectUrls(query: string): string[] {
  const matches: Array<{ index: number; url: string }> = [];
  for (const match of query.matchAll(/https?:\/\/\S+/gi)) {
    const normalized = normalizeDirectUrl(match[0]);
    if (normalized) matches.push({ index: match.index ?? 0, url: normalized });
  }
  matches.push(...extractLocalPdfLinks(query));
  matches.sort((a, b) => a.index - b.index);

  const urls = new Set<string>();
  for (const match of matches) urls.add(match.url);
  return [...urls];
}
