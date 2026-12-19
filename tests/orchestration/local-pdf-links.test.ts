import { describe, expect, it, vi } from 'vitest';
import { createWebExploreTool } from '../../src/tools/web-explore.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractDirectUrls } from '../../src/orchestration/direct-url.js';
import { extractLocalPdfLinks } from '../../src/orchestration/local-pdf-links.js';
import { classifyResearchIntent } from '../../src/orchestration/research-intent.js';
import { createResearchOrchestrator } from '../../src/orchestration/research-orchestrator.js';
import { createResearchWorker } from '../../src/orchestration/research-worker.js';
import { stripLocalPdfReferences } from '../../src/orchestration/local-pdf-links.js';
import { createLocalPdfGrant } from '../../src/orchestration/local-pdf-grant.js';
import { missingComparisonTargets } from '../../src/orchestration/research-intent.js';
import { planSearchQueries } from '../../src/orchestration/query-planner.js';

describe('local PDF links in the question', () => {
  it('takes an absolute path to a PDF', () => {
    expect(extractDirectUrls('summarize /home/me/papers/attention.pdf')).toEqual(['file:///home/me/papers/attention.pdf']);
  });

  it('expands a ~/ path against the home directory', () => {
    expect(extractDirectUrls('what is in ~/Downloads/paper.pdf?')).toEqual([
      pathToFileURL(join(homedir(), 'Downloads/paper.pdf')).href
    ]);
  });

  it('takes a file:// link and keeps percent-encoded spaces', () => {
    expect(extractDirectUrls('read file:///home/me/My%20Papers/a%20b.pdf')).toEqual([
      'file:///home/me/My%20Papers/a%20b.pdf'
    ]);
  });

  it('matches uppercase .PDF', () => {
    expect(extractDirectUrls('/tmp/SCAN-01.PDF')).toEqual(['file:///tmp/SCAN-01.PDF']);
    expect(extractDirectUrls('file:///tmp/SCAN-01.Pdf')).toEqual(['file:///tmp/SCAN-01.Pdf']);
  });

  it('finds a path inside a sentence and drops the punctuation around it', () => {
    expect(extractDirectUrls('Can you check (/tmp/notes.pdf) for the budget?')).toEqual(['file:///tmp/notes.pdf']);
    expect(extractDirectUrls('Read /tmp/a.pdf.')).toEqual(['file:///tmp/a.pdf']);
  });

  it('keeps a mix of web and local links in the order typed', () => {
    expect(extractDirectUrls('compare /tmp/b.pdf with https://example.com/a')).toEqual([
      'file:///tmp/b.pdf',
      'https://example.com/a'
    ]);
  });

  it('does not treat a URL path as a local file', () => {
    expect(extractDirectUrls('https://example.com/papers/a.pdf')).toEqual(['https://example.com/papers/a.pdf']);
  });

  it.each([
    ['a relative path', 'summarize papers/attention.pdf'],
    ['a non-PDF file', 'read /tmp/notes.txt'],
    ['a name that only starts with pdf', 'see /tmp/a.pdfx'],
    ['a Windows path', 'open C:\\Users\\me\\paper.pdf'],
    ['a bare slash', 'is it / or /tmp'],
  ])('ignores %s', (_label, query) => {
    expect(extractDirectUrls(query)).toEqual([]);
  });

  it('a local PDF with a question is research with the PDF as a required source', () => {
    expect(classifyResearchIntent('read /tmp/a.pdf')).toEqual({
      kind: 'read',
      targets: [{ kind: 'url', value: 'file:///tmp/a.pdf' }],
      requiresAlternative: false
    });
  });

  it('reads a typed local PDF through the local reader and never through the page fetcher', async () => {
    const fetchDirect = vi.fn();
    const fetchLocalPdf = vi.fn(async ({ url }: { url: string }) => ({
      status: 'ok' as const,
      url,
      content: { title: 'Notes', text: 'The budget is due in March and the notes say so plainly.' },
      metadata: { method: 'pdf' as const, cacheHit: false }
    }));
    const worker = { run: vi.fn(async () => ({ searchQueries: [], evidence: [], gaps: [], lowValueOutcomes: [], exhaustedBudget: false })) };
    const grant = createLocalPdfGrant();
    grant.recordUserText('Read "/tmp/my notes.pdf"');
    const explore = createResearchOrchestrator({ worker, fetchDirect, fetchLocalPdf, allowLocalPdf: grant.allows, headlessFetch: vi.fn() });
    const read = createWebExploreTool({ explore, prepareQuery: grant.prepareQuery });
    expect((await read({ query: 'read /tmp/other notes.pdf please' })).error?.code).toBe('LOCAL_PDF_UNRESOLVED');
    expect(worker.run).not.toHaveBeenCalled();
    expect(fetchLocalPdf).not.toHaveBeenCalled();
    const result = await read({ query: 'when is the budget due in /tmp/my notes.pdf' });
    expect(fetchLocalPdf).toHaveBeenCalledWith(expect.objectContaining({ url: 'file:///tmp/my%20notes.pdf' }));
    expect(fetchDirect).not.toHaveBeenCalled();
    expect(result.sources).toEqual([expect.objectContaining({ url: 'file:///tmp/my%20notes.pdf' })]);
  });

  it('reports a refused local PDF as a required source failure with the reader message', async () => {
    const fetchLocalPdf = vi.fn(async ({ url }: { url: string }) => ({
      status: 'error' as const,
      url,
      metadata: { method: 'pdf' as const, cacheHit: false },
      error: { code: 'LOCAL_PDF_NOT_FOUND', message: 'No file exists at that path.' }
    }));
    const worker = { run: vi.fn(async () => ({ searchQueries: [], evidence: [], gaps: [], lowValueOutcomes: [], exhaustedBudget: false })) };
    const result = await createResearchOrchestrator({ worker, fetchDirect: vi.fn(), fetchLocalPdf, allowLocalPdf: () => true, headlessFetch: vi.fn() })
      .run({ query: 'read /tmp/missing.pdf' });
    expect(result.requiredSourceFailures).toEqual([
      expect.objectContaining({ url: 'file:///tmp/missing.pdf', code: 'LOCAL_PDF_NOT_FOUND', message: 'No file exists at that path.' })
    ]);
  });

  it('does not read a local PDF the user never typed, and says so', async () => {
    const fetchLocalPdf = vi.fn();
    const worker = { run: vi.fn(async () => ({ searchQueries: [], evidence: [], gaps: [], lowValueOutcomes: [], exhaustedBudget: false })) };
    const result = await createResearchOrchestrator({ worker, fetchDirect: vi.fn(), fetchLocalPdf, headlessFetch: vi.fn() })
      .run({ query: 'summarize /home/alice/secret.pdf' });
    expect(fetchLocalPdf).not.toHaveBeenCalled();
    expect(result.requiredSourceFailures).toEqual([expect.objectContaining({ code: 'LOCAL_PDF_NOT_TYPED' })]);
  });
});

describe('matcher edge cases', () => {
  it('does not rescan a path inside an http(s) URL', () => {
    expect(extractLocalPdfLinks('see https://example.org/(/tmp/a.pdf)')).toEqual([]);
  });

  it('does not treat a protocol-relative //server/share path as local', () => {
    expect(extractDirectUrls('open //server/share/a.pdf')).toEqual([]);
  });

  it('skips a path right after an opening paren and quote, which looks like code', () => {
    expect(extractDirectUrls('run open("/tmp/a.pdf")')).toEqual([]);
    expect(extractDirectUrls("load('/tmp/a.pdf')")).toEqual([]);
  });

  it('accepts a path in backticks', () => {
    expect(extractDirectUrls('summarize `/tmp/a.pdf`')).toEqual(['file:///tmp/a.pdf']);
  });

  it('accepts a double-quoted absolute path with spaces', () => {
    expect(extractDirectUrls('summarize "/home/me/My Docs/a.pdf" today')).toEqual(['file:///home/me/My%20Docs/a.pdf']);
  });

  it('checks .pdf on the decoded path, so a #fragment never counts as the suffix', () => {
    expect(extractLocalPdfLinks('read file:///tmp/report#note.pdf')).toEqual([
      expect.objectContaining({ url: 'file:///tmp/report#note.pdf', problem: expect.any(String) })
    ]);
  });

  it('flags a file link with a query or fragment as unreadable and never grants it', () => {
    for (const text of ['read file:///tmp/report.pdf?version=2', 'read file:///tmp/report.pdf#page=2']) {
      const [found] = extractLocalPdfLinks(text);
      expect(found.problem).toMatch(/\? or # part/);
      const grant = createLocalPdfGrant();
      grant.recordUserText(text);
      expect(grant.allows('file:///tmp/report.pdf')).toBe(false);
      expect(grant.allows(found.url)).toBe(false);
    }
  });

  it('reads a quoted path with spaces as one target, not a second file inside it', () => {
    expect(extractDirectUrls('summarize "/tmp/draft.pdf final.pdf"')).toEqual(['file:///tmp/draft.pdf%20final.pdf']);
    expect(extractLocalPdfLinks('summarize "/tmp/draft.pdf final.pdf"')).toHaveLength(1);
  });
});

describe('comparing local PDFs', () => {
  it('counts both typed PDFs as covered when they were read', () => {
    const intent = classifyResearchIntent('Compare /tmp/a.pdf with /tmp/b.pdf');
    const evidence = [
      { title: 'a', url: 'file:///tmp/a.pdf', requestedUrl: 'file:///tmp/a.pdf', method: 'pdf', text: 'x' },
      { title: 'b', url: 'file:///tmp/b.pdf', requestedUrl: 'file:///tmp/b.pdf', method: 'pdf', text: 'y' }
    ] as never;
    expect(missingComparisonTargets(intent, evidence)).toEqual([]);
  });
});

describe('round 3: ambiguous endings, quotes and protocol-relative URLs', () => {
  it('does not read or grant a file link with a comma before a second name', () => {
    expect(extractDirectUrls('read file:///tmp/draft.pdf,final.pdf')).toEqual([]);
    expect(extractDirectUrls('read /tmp/draft.pdf,final.pdf')).toEqual([]);
    const grant = createLocalPdfGrant();
    grant.recordUserText('read file:///tmp/draft.pdf,final.pdf');
    expect(grant.allows('file:///tmp/draft.pdf')).toBe(false);
  });

  it('still strips an ambiguous comma form from search text', () => {
    expect(stripLocalPdfReferences('read file:///tmp/draft.pdf,final.pdf')).toBe('read');
    expect(stripLocalPdfReferences('read /tmp/draft.pdf,final.pdf')).toBe('read');
  });

  it('keeps reading a path followed by a closing bracket or sentence end', () => {
    expect(extractDirectUrls('read (/tmp/a.pdf). Then /tmp/b.pdf!')).toEqual(['file:///tmp/a.pdf', 'file:///tmp/b.pdf']);
  });

  it('strips a double-quoted path with an apostrophe inside', () => {
    const out = stripLocalPdfReferences('Find related papers for "/home/alice/O\'Brien Budget.pdf"');
    expect(out).toBe('Find related papers for');
    expect(out).not.toMatch(/alice|Brien|Budget/);
  });

  it('keeps a dotted-host protocol-relative URL in search text', () => {
    expect(stripLocalPdfReferences('see //cdn.example.com/x.pdf')).toBe('see //cdn.example.com/x.pdf');
    expect(extractDirectUrls('see //cdn.example.com/x.pdf')).toEqual([]);
  });

  it('strips a protocol-relative path with no dot in the first segment', () => {
    expect(stripLocalPdfReferences('open //server/share/a.pdf now')).toBe('open now');
  });
});

describe('one broad redaction rule', () => {
  it('strips a single-quoted path with a space', () => {
    const out = stripLocalPdfReferences("Find papers related to '/home/alice/Private Budget.pdf'");
    expect(out).toBe('Find papers related to');
  });

  it('strips an unquoted path with spaces through its .pdf', () => {
    expect(stripLocalPdfReferences('find notes in /home/me/My Notes.pdf today')).toBe('find notes in today');
  });

  it('strips a path with an apostrophe inside single quotes', () => {
    const out = stripLocalPdfReferences("summarize '/home/alice/O'Brien.pdf' please");
    expect(out).toBe('summarize please');
    expect(out).not.toMatch(/alice|Brien/);
  });

  it('keeps an https URL ending in .pdf intact', () => {
    expect(stripLocalPdfReferences('summarize https://example.com/papers/attention.pdf now')).toBe('summarize https://example.com/papers/attention.pdf now');
  });

  it('does not stretch a path without its own .pdf over an https .pdf URL after it', () => {
    expect(stripLocalPdfReferences('/tmp/notes https://example.com/a.pdf')).toBe('/tmp/notes https://example.com/a.pdf');
  });
});

describe('outbound search redaction is wider than reading', () => {
  it('strips a path inside open("...") that is never read', () => {
    expect(stripLocalPdfReferences('When is the budget due in open("/home/alice/budget.pdf")?')).toBe('When is the budget due in open( )?');
    expect(extractDirectUrls('When is the budget due in open("/home/alice/budget.pdf")?')).toEqual([]);
  });

  it('strips ?query and #fragment file links whole', () => {
    expect(stripLocalPdfReferences('budget file:///tmp/report.pdf?version=2 and file:///tmp/report.pdf#page=2 now')).toBe('budget and now');
  });

  it('strips a quoted path with spaces whole', () => {
    expect(stripLocalPdfReferences('summarize "/tmp/draft.pdf final.pdf" please')).toBe('summarize please');
  });

  it('never sends a path inside open("...") to search through the worker', async () => {
    const search = vi.fn().mockResolvedValue({ status: 'ok', results: [], metadata: { backend: 'duckduckgo', cacheHit: false } });
    const worker = createResearchWorker({ search, fetchPage: vi.fn() });
    await worker.run({ query: 'When is the budget due in open("/home/alice/budget.pdf")?', maxSearchRounds: 1, maxFetches: 1 } as never);
    expect(search).toHaveBeenCalled();
    for (const [input] of search.mock.calls) expect(JSON.stringify(input)).not.toMatch(/alice|budget\.pdf/);
  });

  it('sanitizes a gap that names a local PDF before it becomes a planned query', () => {
    const queries = planSearchQueries({
      originalQuery: 'compare two notes',
      passIndex: 1,
      previousQueries: [],
      gaps: ['comparison evidence for target: file:///home/alice/b.pdf']
    });
    expect(JSON.stringify(queries)).not.toMatch(/alice|b\.pdf/);
  });
});

describe('outbound search privacy', () => {
  it('strips a local path from a search query and keeps the words', () => {
    expect(stripLocalPdfReferences('When is the budget due in /home/alice/notes.pdf?')).toBe('When is the budget due in');
  });

  it('keeps http links in a query', () => {
    expect(stripLocalPdfReferences('compare https://example.com/a with /tmp/b.pdf')).toBe('compare https://example.com/a with');
  });

  it('never sends a local path to search through the planner', () => {
    const queries = planSearchQueries({ originalQuery: 'budget due in /home/alice/notes.pdf', passIndex: 0, previousQueries: [], gaps: [] });
    expect(JSON.stringify(queries)).not.toMatch(/alice|notes\.pdf/);
  });
});

describe('session grant', () => {
  it('allows only paths the user typed, by normalized path', () => {
    const grant = createLocalPdfGrant();
    grant.recordUserText('read /tmp/a/../b.pdf please');
    expect(grant.allows('file:///tmp/b.pdf')).toBe(true);
    expect(grant.allows('file:///tmp/c.pdf')).toBe(false);
  });

  it('a fresh grant has nothing in it', () => {
    expect(createLocalPdfGrant().allows('file:///tmp/b.pdf')).toBe(false);
  });
});

describe('local paths next to the #168 link handling', () => {
  it('keeps typed order across https, bare reddit and local pdf links', async () => {
    const { extractDirectUrls } = await import('../../src/orchestration/direct-url.js');
    expect(extractDirectUrls('read /tmp/a.pdf then redd.it/abc123 and https://example.com/b')).toEqual([
      'file:///tmp/a.pdf',
      'https://redd.it/abc123',
      'https://example.com/b'
    ]);
  });

  it("doesn't read intent words out of a local path", async () => {
    const { classifyResearchIntent } = await import('../../src/orchestration/research-intent.js');
    expect(classifyResearchIntent('read /tmp/compare-vendors.pdf').kind).toBe(classifyResearchIntent('read /tmp/vendors.pdf').kind);
  });
});
