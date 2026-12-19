import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readLocalPdf } from '../../src/readers/local-pdf.js';
import { createSpecialContentResolver } from '../../src/readers/resolver.js';

const FIXTURE = resolve(__dirname, '../fixtures/pdf/local-note.pdf');
const fixtureUrl = pathToFileURL(FIXTURE).href;

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'local-pdf-173-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe('readLocalPdf', () => {
  it('reads a real PDF through unpdf and returns it like a pasted PDF link', async () => {
    const res = await readLocalPdf(fixtureUrl);
    expect(res.status).toBe('ok');
    expect(res.metadata.method).toBe('pdf');
    expect(res.metadata.contentType).toBe('application/pdf');
    expect(res.content?.text).toContain('Local PDF fixture for pi-web-agent.');
    expect(res.content?.text).toContain('quick brown fox');
    expect(res.content?.title).toBe('Local PDF fixture');
    expect(res.content?.sourceSafety?.flaggedParagraphs).toEqual([]);
  });

  it('reads a PDF through a symlink by its real path', async () => {
    const link = join(dir, 'linked.pdf');
    await symlink(FIXTURE, link);
    const res = await readLocalPdf(pathToFileURL(link).href);
    expect(res.status).toBe('ok');
  });

  it('reads a file whose path has spaces when the link encodes them', async () => {
    const spaced = join(dir, 'My Papers');
    await mkdir(spaced);
    await writeFile(join(spaced, 'a b.pdf'), await readFile(FIXTURE));
    const res = await readLocalPdf(pathToFileURL(join(spaced, 'a b.pdf')).href);
    expect(res.status).toBe('ok');
    expect(res.content?.title).toBe('Local PDF fixture');
  });

  it('says when the file is missing', async () => {
    const res = await readLocalPdf(pathToFileURL(join(dir, 'nope.pdf')).href);
    expect(res.status).toBe('error');
    expect(res.error?.code).toBe('LOCAL_PDF_NOT_FOUND');
  });

  it('refuses a directory named like a PDF', async () => {
    const folder = join(dir, 'folder.pdf');
    await mkdir(folder);
    const res = await readLocalPdf(pathToFileURL(folder).href);
    expect(res.error?.code).toBe('LOCAL_PDF_NOT_A_FILE');
  });

  it('refuses a device behind a .pdf name', async () => {
    const link = join(dir, 'device.pdf');
    await symlink('/dev/null', link);
    const res = await readLocalPdf(pathToFileURL(link).href);
    expect(res.error?.code).toBe('LOCAL_PDF_NOT_A_FILE');
  });

  it('checks the magic bytes and never parses a non-PDF', async () => {
    const fake = join(dir, 'notes.pdf');
    await writeFile(fake, 'just some text, not a PDF');
    const extractPdfText = vi.fn();
    const res = await readLocalPdf(pathToFileURL(fake).href, { extractPdfText });
    expect(res.error?.code).toBe('LOCAL_PDF_NOT_PDF');
    expect(extractPdfText).not.toHaveBeenCalled();
  });

  it('refuses a symlink named .pdf that points at a non-PDF', async () => {
    const target = join(dir, 'secret.txt');
    await writeFile(target, 'not a pdf');
    const link = join(dir, 'looks.pdf');
    await symlink(target, link);
    const res = await readLocalPdf(pathToFileURL(link).href);
    expect(res.error?.code).toBe('LOCAL_PDF_NOT_PDF');
  });

  it('refuses a file over the size cap before reading it', async () => {
    const res = await readLocalPdf(fixtureUrl, { maxBytes: 100 });
    expect(res.error?.code).toBe('LOCAL_PDF_TOO_LARGE');
  });

  it.skipIf(process.platform === 'win32')('refuses a FIFO without hanging on it', async () => {
    const fifo = join(dir, 'pipe.pdf');
    execFileSync('mkfifo', [fifo]);
    const res = await readLocalPdf(pathToFileURL(fifo).href);
    expect(res.error?.code).toBe('LOCAL_PDF_NOT_A_FILE');
  });

  it('refuses a link with a query or fragment', async () => {
    expect((await readLocalPdf(`${fixtureUrl}?x=1`)).error?.code).toBe('LOCAL_PDF_REFUSED');
    expect((await readLocalPdf(`file://${dir}/report#note.pdf`)).error?.code).toBe('LOCAL_PDF_REFUSED');
  });

  it('refuses a link whose decoded path does not end in .pdf', async () => {
    const res = await readLocalPdf('file:///tmp/report%2Epdf.txt');
    expect(res.error?.code).toBe('LOCAL_PDF_REFUSED');
  });

  it('refuses a file:// link to another host', async () => {
    const res = await readLocalPdf('file://otherhost/share/paper.pdf');
    expect(res.error?.code).toBe('LOCAL_PDF_REFUSED');
  });

  it('refuses anything that is not a file link', async () => {
    const res = await readLocalPdf('https://example.com/paper.pdf');
    expect(res.error?.code).toBe('LOCAL_PDF_REFUSED');
  });

  it('reports a PDF with no text layer as unsupported', async () => {
    const res = await readLocalPdf(fixtureUrl, { extractPdfText: async () => ({ text: '   ' }) });
    expect(res.status).toBe('unsupported');
    expect(res.error?.code).toBe('PDF_NO_TEXT');
  });

  it('reports a damaged PDF as unreadable', async () => {
    const res = await readLocalPdf(fixtureUrl, { extractPdfText: async () => { throw new Error('bad xref'); } });
    expect(res.status).toBe('error');
    expect(res.error?.code).toBe('PDF_READ_FAILED');
  });
});

describe('special content resolver and file links', () => {
  it('never hands a file link to a reader or to the page fetcher', async () => {
    const reader = { name: 'pdf', canHandle: vi.fn(() => true), read: vi.fn() };
    const fallback = vi.fn();
    const resolve = createSpecialContentResolver({ readers: [reader], fallback });
    const res = await resolve({ url: 'file:///etc/paper.pdf' });
    expect(res.status).toBe('error');
    expect(res.error?.code).toBe('LOCAL_FILE_REFUSED');
    expect(reader.canHandle).not.toHaveBeenCalled();
    expect(reader.read).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
  });
});
