import { redditLinkSpans, trimLinkTail } from '../fetch/reddit.js';
import { canonicalizeUrl } from './url.js';
import { extractLocalPdfLinks, stripLocalPdfReferences } from './local-pdf-links.js';

function normalizeDirectUrl(raw: string, opener = ''): string | undefined {
  return canonicalizeUrl(trimLinkTail(raw, opener), { canonicalizeHost: false });
}

type DirectCandidate = { start: number; end: number; url: string };

/** http(s) links anywhere, plus Reddit post links typed without a scheme (#168). Sorted by position. */
function directCandidates(query: string): DirectCandidate[] {
  const found: DirectCandidate[] = [];

  for (const match of query.matchAll(/https?:\/\/\S+/gi)) {
    const start = match.index ?? 0;
    // The markdown run right before the link, e.g. `**` in `**https://…**`, lets the same characters close it.
    const opener = query.slice(0, start).match(/[`*_~]+$/)?.[0] ?? '';
    const url = normalizeDirectUrl(match[0], opener);
    if (url) found.push({ start, end: start + match[0].length, url });
  }

  // Reddit links typed without a scheme are direct too, so they get the same refusal as a pasted link.
  // Only post links: a subreddit or `reddit.com` mention in a search stays search text.
  for (const span of redditLinkSpans(query)) {
    if (!span.bare || !span.threadShaped) continue;
    const url = normalizeDirectUrl(span.url);
    if (url) found.push({ start: span.start, end: span.end, url });
  }

  return found.sort((left, right) => left.start - right.start);
}

/** Links the user typed in the question, in order: http(s) URLs, bare Reddit post links and local PDFs (file:// URLs). */
export function extractDirectUrls(query: string): string[] {
  const ordered = [
    ...directCandidates(query).map((candidate) => ({ index: candidate.start, url: candidate.url })),
    ...extractLocalPdfLinks(query)
  ].sort((left, right) => left.index - right.index);
  return [...new Set(ordered.map((match) => match.url))];
}

/** The query with every direct link and local PDF path blanked out, so only the words around them are left. */
export function stripDirectUrls(query: string): string {
  let rest = query;
  for (const candidate of directCandidates(query).reverse()) {
    rest = `${rest.slice(0, candidate.start)} ${rest.slice(candidate.end)}`;
  }
  return stripLocalPdfReferences(rest);
}
