import { finalUrlAgentFileNote } from '../safety/agent-directed.js';
import type { ResearchEvidence } from '../orchestration/research-types.js';
import { normalizeParagraph } from '../safety/paragraphs.js';
import type { SourceSafety } from '../safety/types.js';
import { isRedditUrl } from '../fetch/reddit.js';

import { flaggedPassageSpans } from '../safety/passage-matching.js';

export type More = { url: string; find?: string };
export type PageBlock = { text: string; code?: boolean; quoted?: boolean };
type Capture = { checkedUrl?: string; flaggedParagraphs?: readonly string[]; destination: string; blocks: PageBlock[] | (() => PageBlock[]); cut: boolean };
export const captures = new WeakMap<object, Capture>();

export function chunkBlock(block: PageBlock): string[] {
  const points = Array.from(block.text);
  const chunks: string[] = [];
  for (let start = 0; start < points.length;) {
    let end = Math.min(start + 900, points.length);
    if (end < points.length) {
      const window = points.slice(start, end).join('');
      const boundary = block.code ? /\n/g : /[.!?](?=\s)/g;
      const match = [...window.matchAll(boundary)].at(-1) ??
        (!block.code ? [...window.matchAll(/\s/g)].at(-1) : undefined);
      if (match) end = start + Array.from(window.slice(0, match.index + 1)).length;
    }
    chunks.push(points.slice(start, end).join(''));
    start = end;
  }
  return chunks;
}

export type StoredPage = {
  version: number;
  requested: string; destination: string; url: string; title: string; method: ResearchEvidence['method'];
  retrievedAt: string; retrievalCut: boolean; seen: Set<number>;
  passages: { text: string; safety: SourceSafety }[];
};
export const bindings = new WeakMap<ResearchEvidence, { store: PageStore; page: StoredPage }>();
export class PageStore {
  private pages = new Map<string, { page: StoredPage; bytes: number }>();
  private bytes = 0;
  private version = 0;
  private disposed = false;
  constructor(private check: (url: string) => Promise<void>, private now = Date.now) {}
  dispose() {
    this.disposed = true;
    this.pages.clear();
    this.bytes = 0;
  }
  current(page: StoredPage) { return this.pages.get(page.requested)?.page === page; }
  recordExcerpts(page: StoredPage, excerpts: { text: string }[]) {
    if (!this.current(page)) return;
    const shown = excerpts.map(excerpt => normalizeParagraph(excerpt.text));
    page.passages.forEach((passage, i) => {
      const needle = normalizeParagraph(passage.text);
      const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const boundary = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'u');
      if (shown.some(text => boundary.test(text))) page.seen.add(i);
    });
  }
  storedVersion(key: string) { return this.pages.get(key)?.page.version; }
  remove(key: string) {
    this.bytes -= this.pages.get(key)?.bytes ?? 0;
    this.pages.delete(key);
  }
  private async allowed(requested: string, destination: string, refused?: (error: unknown) => void, checkedUrl?: string) {
    try {
      for (const url of new Set([requested, destination])) {
        if (!/^https?:\/\//i.test(url) || isRedditUrl(url)) return false;
        if (url !== checkedUrl) await this.check(url);
      }
      return true;
    } catch (error) { refused?.(error); return false; }
  }
  async lookup(key: string, refused?: (error: unknown) => void) {
    const entry = this.pages.get(key);
    if (!entry) return;
    if (this.now() - Date.parse(entry.page.retrievedAt) >= 1800000) { this.remove(key); return; }
    if (!await this.allowed(key, entry.page.destination, refused) || !this.current(entry.page)) return;
    this.pages.delete(key);
    this.pages.set(key, entry);
    return entry.page;
  }
  async publish(requested: string, content: object, evidence: ResearchEvidence) {
    const capture = captures.get(content);
    if (!capture || this.disposed || !await this.allowed(requested, capture.destination, undefined, capture.checkedUrl) || this.disposed) return;
    const note = finalUrlAgentFileNote(capture.destination);
    let remaining = 200000;
    let retrievalCut = capture.cut;
    const passages: StoredPage['passages'] = [];
    const blocks = typeof capture.blocks === 'function' ? capture.blocks() : capture.blocks;
    for (const block of blocks) {
      if (!remaining) { retrievalCut = true; break; }
      const points = Array.from(block.text.slice(0, remaining * 2 + 1));
      retrievalCut ||= points.length > remaining;
      const text = points.slice(0, remaining).join('');
      remaining -= Math.min(points.length, remaining);
      const spans = note || block.code || block.quoted ? [] : flaggedPassageSpans(text, capture.flaggedParagraphs ?? []);
      let offset = 0;
      for (const chunk of chunkBlock({ ...block, text })) {
        const end = offset + chunk.length;
        const labels = spans.filter(span => span.start < end && span.end > offset)
          .map(span => normalizeParagraph(text.slice(Math.max(offset, span.start), Math.min(end, span.end))))
          .filter(Boolean);
        offset = end;
        if (chunk.trim()) passages.push({ text: chunk, safety: {
          flaggedParagraphs: [...new Set(labels)], agentNotes: note ? [note] : []
        } });
      }
    }
    if (!passages.length) return;
    const page: StoredPage = { version: ++this.version, requested, destination: capture.destination, url: evidence.url, title: evidence.title,
      method: evidence.method, retrievedAt: evidence.retrievedAt ?? new Date(this.now()).toISOString(), retrievalCut, passages, seen: new Set() };
    const chars = page.requested.length + page.destination.length + page.url.length + page.title.length +
      page.method.length + page.retrievedAt.length + passages.reduce((sum, passage) =>
        sum + passage.text.length + [...passage.safety.agentNotes, ...passage.safety.flaggedParagraphs]
          .reduce((length, value) => length + value.length, 0), 0);
    const bytes = chars * 2 + passages.length * 8; // Reserve space for every seen index.
    if (bytes > 32 * 1024 * 1024) return;
    this.remove(requested);
    this.pages.set(requested, { page, bytes });
    this.bytes += bytes;
    while (this.pages.size > 64 || this.bytes > 32 * 1024 * 1024) this.remove(this.pages.keys().next().value!);
    bindings.set(evidence, { page, store: this });
    return page;
  }
}
