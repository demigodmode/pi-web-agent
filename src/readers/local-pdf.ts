import { constants, promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { WebFetchResponse } from '../types.js';
import { PDF_MAX_BYTES } from './limits.js';
import { defaultExtract, pdfResponseFromBytes } from './pdf-reader.js';

type LocalPdfDeps = {
  extractPdfText?: (bytes: Uint8Array) => Promise<{ text: string; title?: string }>;
  /** Injectable for tests; defaults to PDF_MAX_BYTES. */
  maxBytes?: number;
};

const MAGIC = Buffer.from('%PDF-');
// The spec allows a little junk before the header, so look in the first KB rather than only byte 0.
const HEADER_WINDOW = 1024;
const CHUNK_BYTES = 64 * 1024;

function fail(url: string, code: string, message: string): WebFetchResponse {
  return { status: 'error', url, metadata: { method: 'pdf', cacheHit: false }, error: { code, message } };
}

function mb(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/** Reads at most maxBytes + 1 from an open descriptor. Returns undefined if the file is longer than maxBytes. */
async function readBounded(handle: fs.FileHandle, maxBytes: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let total = 0;
  while (total <= maxBytes) {
    const want = Math.min(CHUNK_BYTES, maxBytes + 1 - total);
    const chunk = Buffer.alloc(want);
    const { bytesRead } = await handle.read(chunk, 0, want, null);
    if (bytesRead === 0) break;
    chunks.push(chunk.subarray(0, bytesRead));
    total += bytesRead;
  }
  return total > maxBytes ? undefined : Buffer.concat(chunks, total);
}

/**
 * Reads a PDF the user typed as a local path or file:// link. Only called for references the grant
 * (local-pdf-grant.ts) recorded from the user's messages, never for links from a page, search result or redirect.
 * One descriptor is used for the whole read: O_NONBLOCK so a FIFO can't hang the open, fstat for the type,
 * and a bounded read so a file that grows or is swapped can't pass the cap. Never throws.
 */
export function localPdfProblem(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
    if (parsed.protocol !== 'file:' || (parsed.hostname !== '' && parsed.hostname !== 'localhost')) {
      return 'Only files on this machine can be read this way. A file:// link to another host is not read.';
    }
    if (parsed.search || parsed.hash) return 'Local PDF links can\'t have a ? or # part. Paste the plain path.';
    if (!decodeURIComponent(parsed.pathname).toLowerCase().endsWith('.pdf')) return 'That local path does not end in .pdf.';
  } catch {
    return 'That file link is not a valid local path.';
  }
  return undefined;
}

export async function readLocalPdf(url: string, { extractPdfText = defaultExtract, maxBytes = PDF_MAX_BYTES }: LocalPdfDeps = {}): Promise<WebFetchResponse> {
  const problem = localPdfProblem(url);
  if (problem) return fail(url, 'LOCAL_PDF_REFUSED', problem);
  let filePath: string;
  try {
    filePath = fileURLToPath(url);
  } catch {
    return fail(url, 'LOCAL_PDF_REFUSED', 'That file link is not a valid local path.');
  }

  let realPath: string;
  try {
    realPath = await fs.realpath(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return fail(url, 'LOCAL_PDF_NOT_FOUND', 'No file exists at that path.');
    return fail(url, 'LOCAL_PDF_UNREADABLE', 'That file could not be opened.');
  }

  let bytes: Buffer | undefined;
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(realPath, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) return fail(url, 'LOCAL_PDF_NOT_A_FILE', 'That path is a folder or a special file, not a PDF.');
    if (stat.size > maxBytes) return fail(url, 'LOCAL_PDF_TOO_LARGE', `That PDF is over the ${mb(maxBytes)} limit.`);
    bytes = await readBounded(handle, maxBytes);
  } catch {
    return fail(url, 'LOCAL_PDF_UNREADABLE', 'That file could not be opened.');
  } finally {
    await handle?.close().catch(() => undefined);
  }
  if (!bytes) return fail(url, 'LOCAL_PDF_TOO_LARGE', `That PDF is over the ${mb(maxBytes)} limit.`);

  // Checked before anything is parsed, so a non-PDF with a .pdf name is never handed to the parser.
  if (bytes.subarray(0, HEADER_WINDOW).indexOf(MAGIC) === -1) {
    return fail(url, 'LOCAL_PDF_NOT_PDF', 'That file is not a PDF (no %PDF- header).');
  }

  try {
    return await pdfResponseFromBytes(url, new Uint8Array(bytes), extractPdfText);
  } catch {
    return fail(url, 'PDF_READ_FAILED', 'That file has a PDF header but could not be read as a PDF.');
  }
}
