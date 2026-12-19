import { describe, expect, it, vi } from 'vitest';
import { createJsonSearchProvider } from '../../src/search/json-provider.js';

function provider(fetchImpl: typeof fetch, extra: Partial<Parameters<typeof createJsonSearchProvider>[0]> = {}) {
  return createJsonSearchProvider({
    name: 'exa',
    label: 'Exa',
    apiKey: 'key',
    missingKeyMessage: 'Exa search requires EXA_API_KEY.',
    fetchImpl,
    request: (query) => ({ url: 'https://api.test/search', init: { method: 'POST', body: JSON.stringify({ query }) } }),
    normalize: (json) => {
      const raw = (json as { results?: unknown }).results;
      if (!Array.isArray(raw)) return undefined;
      return {
        rawCount: raw.length,
        results: raw.flatMap((item: any) =>
          typeof item?.title === 'string' && typeof item?.url === 'string'
            ? [{ title: item.title, url: item.url, snippet: '' }]
            : []
        )
      };
    },
    ...extra
  });
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  });

const brokenBody = () =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"results": ['));
        controller.error(new Error('socket hang up'));
      }
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  );

describe('createJsonSearchProvider', () => {
  it('a body that fails mid-read is a transient transport failure, not bad_response', async () => {
    const result = await provider((async () => brokenBody()) as any)({ query: 'q' });
    expect(result).toMatchObject({ status: 'error', error: { code: 'FETCH_FAILED', failure: { kind: 'transient' } } });
  });

  it('rejects an empty query as bad_request without a request', async () => {
    const fetchImpl = vi.fn();
    const result = await provider(fetchImpl as any)({ query: '   ' });
    expect(result).toMatchObject({ status: 'error', error: { code: 'INVALID_QUERY', failure: { kind: 'bad_request' } } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reports a missing key as not_configured without a request', async () => {
    const fetchImpl = vi.fn();
    const result = await provider(fetchImpl as any, { apiKey: ' ' })({ query: 'q' });
    expect(result).toMatchObject({
      status: 'error',
      error: { code: 'BACKEND_CONFIG_INVALID', message: 'Exa search requires EXA_API_KEY.', failure: { kind: 'not_configured' } }
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('returns ok with an empty list for a valid empty response', async () => {
    const result = await provider(vi.fn(async () => json({ results: [] })) as any)({ query: 'q' });
    expect(result).toMatchObject({ status: 'ok', results: [] });
    expect(result.error).toBeUndefined();
  });

  it('treats malformed JSON, a missing documented field, and a failed normalization as bad_response', async () => {
    for (const response of [json('not json'), json({ nope: true }), json({ results: [{ title: 1 }] })]) {
      const result = await provider(vi.fn(async () => response) as any)({ query: 'q' });
      expect(result).toMatchObject({ status: 'error', error: { code: 'BAD_RESPONSE', failure: { kind: 'bad_response' } } });
    }
  });

  it('reads a body that is not plain JSON through decodeBody', async () => {
    const response = () => new Response('data: {"results":[{"title":"T","url":"https://x.test/"}]}\n\n', {
      headers: { 'content-type': 'text/event-stream' }
    });
    const decodeBody = ({ text }: { text: string }) => JSON.parse(text.slice('data: '.length));
    expect(await provider(vi.fn(response) as any)({ query: 'q' })).toMatchObject({ error: { code: 'BAD_RESPONSE' } });
    expect(await provider(vi.fn(response) as any, { decodeBody })({ query: 'q' })).toMatchObject({
      status: 'ok',
      results: [{ title: 'T', url: 'https://x.test/' }]
    });
  });

  it('treats a degraded empty response as bad_response', async () => {
    const result = await provider(vi.fn(async () => json({ results: [], degraded: true })) as any, {
      isDegradedEmpty: (body) => (body as { degraded?: boolean }).degraded === true
    })({ query: 'q' });
    expect(result.error?.failure?.kind).toBe('bad_response');
  });

  it('classifies HTTP failures with the provider rules', async () => {
    const result = await provider(vi.fn(async () => json({ tag: 'NO_MORE_CREDITS' }, 402)) as any)({ query: 'q' });
    expect(result).toMatchObject({
      status: 'error',
      error: {
        code: 'FETCH_FAILED',
        message: 'Exa search request failed: HTTP 402',
        failure: { kind: 'quota_exhausted', httpStatus: 402, providerCode: 'NO_MORE_CREDITS' }
      }
    });
  });

  it('classifies a network error as transient', async () => {
    const result = await provider(vi.fn(async () => { throw new TypeError('fetch failed'); }) as any)({ query: 'q' });
    expect(result).toMatchObject({ status: 'error', error: { code: 'FETCH_FAILED', failure: { kind: 'transient' } } });
  });

  it('returns results with presentation', async () => {
    const result = await provider(vi.fn(async () => json({ results: [{ title: 'T', url: 'https://x.test/' }] })) as any)({ query: 'q' });
    expect(result).toMatchObject({ status: 'ok', results: [{ title: 'T', url: 'https://x.test/' }], metadata: { backend: 'exa', cacheHit: false } });
    expect(result.presentation).toBeDefined();
  });

  it('consults the body failure before normalizing, so an error envelope with results still fails', async () => {
    const bodyFailure = vi.fn((body: unknown) => {
      const status = (body as { status?: unknown }).status;
      return typeof status === 'number' && status !== 0
        ? { failure: { kind: 'auth_failed' as const, httpStatus: 200, providerCode: String(status) }, message: 'Unauthorized' }
        : undefined;
    });

    // Both bodies used to report success: the empty one as a valid empty search, the other one as a
    // search that returned the row inside an error envelope.
    for (const body of [
      { status: 1001, results: [] },
      { status: 1001, results: [{ title: 'T', url: 'https://x.test/' }] }
    ]) {
      const result = await provider(vi.fn(async () => json(body)) as any, { bodyFailure })({ query: 'q' });

      expect(result).toMatchObject({
        status: 'error',
        results: [],
        error: { code: 'FETCH_FAILED', failure: { kind: 'auth_failed', providerCode: '1001' } }
      });
    }
  });
});

describe('json provider cancellation', () => {
  it('hands the caller signal to fetch', async () => {
    const fetchImpl = vi.fn(async () => json({ results: [] }));
    const controller = new AbortController();
    await provider(fetchImpl as unknown as typeof fetch)({ query: 'q', signal: controller.signal });
    expect(fetchImpl).toHaveBeenCalledWith('https://api.test/search', expect.objectContaining({ method: 'POST', signal: controller.signal }));
  });

  it('adds init only for the signal on a plain GET', async () => {
    const fetchImpl = vi.fn(async () => json({ results: [] }));
    const controller = new AbortController();
    const search = provider(fetchImpl as unknown as typeof fetch, { request: () => ({ url: 'https://api.test/get' }) });
    await search({ query: 'q' });
    await search({ query: 'q', signal: controller.signal });
    expect(fetchImpl.mock.calls[0]).toEqual(['https://api.test/get']);
    expect(fetchImpl.mock.calls[1]).toEqual(['https://api.test/get', { signal: controller.signal }]);
  });
});

describe('json provider key safety', () => {
  const SENTINEL = 'SENTINEL-KEY-7f3a\nTAIL-7f3a';

  it('never echoes a key with an embedded newline from the native fetch header error', async () => {
    const search = provider(fetch, {
      apiKey: SENTINEL,
      request: (query) => ({
        url: 'https://api.test/search',
        init: { method: 'POST', headers: { Authorization: `Bearer ${SENTINEL}` }, body: JSON.stringify({ query }) }
      })
    });

    const result = await search({ query: 'q' });

    expect(result).toMatchObject({ status: 'error', error: { code: 'FETCH_FAILED', failure: { kind: 'transient' } } });
    expect(result.error?.message).toContain("can't be sent in a header");
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
    expect(JSON.stringify(result)).not.toContain('TAIL-7f3a');
  });

  it('redacts the configured key from a transport error that does not use the header wording', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError(`connect failed for token ${SENTINEL}`);
    });
    const result = await provider(fetchImpl as unknown as typeof fetch, { apiKey: SENTINEL })({ query: 'q' });

    expect(result.error?.message).toBe('Exa search request failed: connect failed for token [redacted]');
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
  });
});

describe('json provider keyless header errors', () => {
  it('uses the neutral header wording when no key is configured', async () => {
    const search = provider(fetch, {
      apiKey: undefined,
      requiresKey: false,
      request: () => ({ url: 'https://api.test/search', init: { headers: { 'X-Thing': 'bad\nvalue' } } })
    });
    const result = await search({ query: 'q' });

    expect(result.error?.message).toBe("Exa search request failed: a request header has a value that can't be sent (check for a stray newline)");
    expect(result.error?.message).not.toContain('API key');
  });
});
