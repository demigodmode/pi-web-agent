import { extractLocalPdfLinks, normalizeLocalPdfUrl } from './local-pdf-links.js';

/**
 * Local PDF paths the user typed in their own messages. The model writes the query, so a path from a page
 * could reach it; only paths recorded here can be read. Lives on the Pi session and is dropped with it.
 */
export function createLocalPdfGrant() {
  const allowed = new Set<string>();
  return {
    recordUserText(text: string): void {
      for (const { url, problem } of extractLocalPdfLinks(text)) {
        if (problem) continue;
        const normalized = normalizeLocalPdfUrl(url);
        if (normalized) allowed.add(normalized);
      }
    },
    allows(url: string): boolean {
      const normalized = normalizeLocalPdfUrl(url);
      return normalized !== undefined && allowed.has(normalized);
    }
  };
}

export type LocalPdfGrant = ReturnType<typeof createLocalPdfGrant>;
