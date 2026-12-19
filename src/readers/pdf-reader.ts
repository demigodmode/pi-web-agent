import { extractText, getDocumentProxy, getMeta } from 'unpdf';
import type { WebFetchResponse } from '../types.js';
import type { SpecialContentReader } from './types.js';
import { READER_TEXT_CAP } from './limits.js';
import { RefusedUrlError } from '../fetch/guarded-fetch.js';
import { PDF_FETCH_TIMEOUT_MS, requestSignal } from '../abort.js';
import { detectAgentDirectedParagraphs } from '../safety/agent-directed.js';

type PdfReaderDeps = {
  fetchImpl?: typeof fetch;
  /** Injectable for tests; defaults to unpdf. */
  extractPdfText?: (bytes: Uint8Array) => Promise<{ text: string; title?: string }>;
};

export async function defaultExtract(bytes: Uint8Array): Promise<{ text: string; title?: string }> {
  const pdf = await getDocumentProxy(bytes);
  const [{ text }, meta] = await Promise.all([
    extractText(pdf, { mergePages: true }),
    getMeta(pdf).catch(() => ({ info: undefined }))
  ]);
  const info = (meta as { info?: { Title?: string } }).info;
  const rawTitle = info?.Title?.trim();
  return { text, title: rawTitle ? rawTitle : undefined };
}

function isPdfUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol !== 'file:' && parsed.pathname.toLowerCase().endsWith('.pdf');
  } catch {
    return false;
  }
}

function filenameFromUrl(url: string): string {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() ?? 'PDF';
    return decodeURIComponent(last);
  } catch {
    return 'PDF';
  }
}

/** Turns the bytes of a PDF into a normal WebFetchResponse. Shared by remote and local-file reads. */
export async function pdfResponseFromBytes(url: string, bytes: Uint8Array, extractPdfText: PdfReaderDeps['extractPdfText'] = defaultExtract): Promise<WebFetchResponse> {
  const extracted = await extractPdfText(bytes);
  const text = extracted.text.trim();
  if (text.length === 0) {
    return {
      status: 'unsupported',
      url,
      metadata: { method: 'pdf', cacheHit: false, contentType: 'application/pdf' },
      error: { code: 'PDF_NO_TEXT', message: 'This looks like a scanned PDF with no extractable text.' }
    };
  }

  return {
    status: 'ok',
    url,
    content: { title: extracted.title ?? filenameFromUrl(url), text: text.slice(0, READER_TEXT_CAP), sourceSafety: { flaggedParagraphs: detectAgentDirectedParagraphs(text, 'text'), agentNotes: [] } },
    metadata: {
      method: 'pdf', cacheHit: false, contentType: 'application/pdf',
      retrievalCut: text.length > READER_TEXT_CAP,
      selectionOmitted: false,
      truncated: text.length >= READER_TEXT_CAP
    }
  };
}

export function createPdfReader({ fetchImpl = fetch, extractPdfText = defaultExtract }: PdfReaderDeps = {}): SpecialContentReader {
  return {
    name: 'pdf',
    canHandle: isPdfUrl,
    canHandleContentType(contentType: string): boolean {
      return contentType.toLowerCase().includes('application/pdf');
    },
    async read(url: string, signal?: AbortSignal): Promise<WebFetchResponse> {
      try {
        const response = await fetchImpl(url, { signal: requestSignal(signal, PDF_FETCH_TIMEOUT_MS) });
        if (!('ok' in response) || !response.ok) {
          return {
            status: 'error',
            url,
            metadata: { method: 'pdf', cacheHit: false },
            error: { code: 'PDF_READ_FAILED', message: `Fetching the PDF failed.` }
          };
        }
        return await pdfResponseFromBytes(url, new Uint8Array(await response.arrayBuffer()), extractPdfText);
      } catch (err) {
        if (err instanceof RefusedUrlError) {
          return { status: 'error', url, metadata: { method: 'pdf', cacheHit: false }, error: err.refusal };
        }
        return {
          status: 'error',
          url,
          metadata: { method: 'pdf', cacheHit: false },
          error: { code: 'PDF_READ_FAILED', message: err instanceof Error ? err.message : 'PDF read failed.' }
        };
      }
    }
  };
}
