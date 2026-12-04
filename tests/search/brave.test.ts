import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BACKEND_CONFIG, usableSearchProviders } from '../../src/backends/config.js';
import { createBackendSet } from '../../src/backends/factory.js';
import { createBraveSearchTool } from '../../src/search/brave.js';

function response(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...init.headers }
  });
}

describe('brave search', () => {
  it('normalizes Brave web results', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(response({
      web: {
        results: [
          {
            title: 'Playwright browsers',
            url: 'https://playwright.dev/docs/browsers',
            description: 'Browsers docs.'
          },
          {
            title: 'Missing URL',
            description: 'Ignored.'
          }
        ]
      }
    }));

    const search = createBraveSearchTool({ apiKey: 'key', fetchImpl });
    const result = await search({ query: 'playwright browsers' });

    expect(result.status).toBe('ok');
    expect(result.metadata.backend).toBe('brave');
    expect(result.results).toEqual([
      {
        title: 'Playwright browsers',
        url: 'https://playwright.dev/docs/browsers',
        snippet: 'Browsers docs.'
      }
    ]);
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('https://api.search.brave.com/res/v1/web/search?'),
      expect.objectContaining({
        headers: expect.objectContaining({
          Accept: 'application/json',
          'X-Subscription-Token': 'key'
        })
      })
    );
  });

  it('rejects empty queries with brave metadata', async () => {
    const search = createBraveSearchTool({ apiKey: 'key', fetchImpl: vi.fn() });

    const result = await search({ query: '   ' });

    expect(result.status).toBe('error');
    expect(result.metadata.backend).toBe('brave');
    expect(result.error?.code).toBe('INVALID_QUERY');
  });

  it('returns config error when API key is missing', async () => {
    const search = createBraveSearchTool({ apiKey: undefined, fetchImpl: vi.fn() });

    const result = await search({ query: 'playwright' });

    expect(result.status).toBe('error');
    expect(result.metadata.backend).toBe('brave');
    expect(result.error).toEqual({
      code: 'BACKEND_CONFIG_INVALID',
      message: 'Brave search requires PI_WEB_AGENT_BRAVE_API_KEY.',
      failure: { kind: 'not_configured' }
    });
  });

  it('treats a body whose items all fail normalization as bad_response', async () => {
    const search = createBraveSearchTool({
      apiKey: 'key',
      fetchImpl: vi.fn().mockResolvedValue(response({ web: { results: [{ title: 'No URL' }] } }))
    });

    const result = await search({ query: 'empty' });

    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({ code: 'BAD_RESPONSE', failure: { kind: 'bad_response', httpStatus: 200 } });
  });

  it('returns fetch failure for non-ok responses', async () => {
    const search = createBraveSearchTool({
      apiKey: 'key',
      fetchImpl: vi.fn().mockResolvedValue(response({}, { status: 401 }))
    });

    const result = await search({ query: 'playwright' });

    expect(result.status).toBe('error');
    expect(result.error).toEqual({
      code: 'FETCH_FAILED',
      message: 'Brave search request failed: HTTP 401',
      failure: { kind: 'auth_failed', httpStatus: 401 }
    });
  });

  it('returns fetch failure for thrown errors', async () => {
    const search = createBraveSearchTool({
      apiKey: 'key',
      fetchImpl: vi.fn().mockRejectedValue(new Error('network down'))
    });

    const result = await search({ query: 'playwright' });

    expect(result.status).toBe('error');
    expect(result.error).toEqual({
      code: 'FETCH_FAILED',
      message: 'Brave search request failed: network down',
      failure: { kind: 'transient' }
    });
  });

  it('returns ok with an empty list for a valid empty response', async () => {
    const search = createBraveSearchTool({ apiKey: 'key', fetchImpl: vi.fn().mockResolvedValue(response({ web: { results: [] } })) });
    const result = await search({ query: 'q' });
    expect(result).toMatchObject({ status: 'ok', results: [] });
    expect(result.error).toBeUndefined();
  });

  it('treats a malformed body as bad_response', async () => {
    for (const body of ['not json', { web: { results: 'nope' } }]) {
      const search = createBraveSearchTool({ apiKey: 'key', fetchImpl: vi.fn().mockResolvedValue(response(body)) });
      const result = await search({ query: 'q' });
      expect(result.error).toMatchObject({ code: 'BAD_RESPONSE', failure: { kind: 'bad_response' } });
    }
  });

  it('treats a search response without a web block as a valid empty search', async () => {
    const search = createBraveSearchTool({
      apiKey: 'key',
      fetchImpl: vi.fn().mockResolvedValue(response({ type: 'search', query: { original: 'q' } }))
    });
    const result = await search({ query: 'q' });
    expect(result).toMatchObject({ status: 'ok', results: [] });
  });

  it('does not trust an error-shaped or partial 200 as a valid empty search', async () => {
    for (const body of [{}, { type: 'ErrorResponse', error: { code: 'X' } }, { type: 'search', web: null }, { web: 'nope' }]) {
      const search = createBraveSearchTool({ apiKey: 'key', fetchImpl: vi.fn().mockResolvedValue(response(body)) });
      const result = await search({ query: 'q' });
      expect(result.error?.failure?.kind).toBe('bad_response');
    }
  });

  it('classifies a 429 as rate_limited with the retry time, never quota_exhausted', async () => {
    const search = createBraveSearchTool({
      apiKey: 'key',
      fetchImpl: vi.fn().mockResolvedValue(response({}, { status: 429, headers: { 'retry-after': '3', 'x-ratelimit-remaining': '0, 0' } }))
    });
    const result = await search({ query: 'q' });
    expect(result.error).toMatchObject({ code: 'FETCH_FAILED', failure: { kind: 'rate_limited', httpStatus: 429, providerRetryAfterMs: 3000 } });
  });
});

describe('Brave search through Monid', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const output = { results: [{ title: 'Browsers', url: 'https://playwright.dev/docs/browsers', text: 'Browser docs.', rank: 1 }] };
  const results = [{ title: 'Browsers', url: 'https://playwright.dev/docs/browsers', snippet: 'Browser docs.' }];

  it('routes the configured backend through Monid with only a Monid key', async () => {
    vi.stubEnv('MONID_API_KEY', 'monid-test-key');
    vi.stubEnv('PI_WEB_AGENT_BRAVE_API_KEY', undefined);
    const fetchImpl = vi.fn().mockResolvedValue(response({ status: 'COMPLETED', output }));
    vi.stubGlobal('fetch', fetchImpl);
    const createBraveSearch = vi.fn();
    const config = { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'brave' as const } };
    const backends = createBackendSet(config, { createBraveSearch });

    expect(usableSearchProviders(config.search)).toContain('brave');
    await expect(backends.search({ query: '  browser docs  ' })).resolves.toMatchObject({ status: 'ok', results });
    expect(createBraveSearch).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://api.monid.ai/v1/run');
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer monid-test-key' } });
    expect(JSON.parse(init.body)).toEqual({
      provider: 'everyinfra',
      endpoint: '/web/search',
      input: { body: { keyword: 'browser docs' } }
    });
  });

  it('classifies a completed vendor error like a direct Brave HTTP error', async () => {
    vi.stubEnv('MONID_API_KEY', 'monid-test-key');
    const fetchImpl = vi.fn().mockResolvedValue(response({
      status: 'COMPLETED',
      providerResponse: { httpStatus: 429, error: { message: 'Rate limited' } }
    }));

    const search = createBraveSearchTool({ apiKey: 'brave-test-key', fetchImpl });
    await expect(search({ query: 'browser docs' })).resolves.toMatchObject({
      status: 'error',
      error: {
        code: 'FETCH_FAILED',
        message: 'Brave search request failed: HTTP 429',
        failure: { kind: 'rate_limited', httpStatus: 429 }
      }
    });
  });

  it('polls an accepted run with the original search signal', async () => {
    vi.stubEnv('MONID_API_KEY', 'monid-test-key');
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ runId: 'search/1' }, { status: 202 }))
      .mockResolvedValueOnce(response({ status: 'COMPLETED', output }));
    const signal = new AbortController().signal;

    const search = createBraveSearchTool({ fetchImpl });
    await expect(search({ query: 'browser docs', signal })).resolves.toMatchObject({ status: 'ok', results });
    expect(fetchImpl).toHaveBeenNthCalledWith(2, 'https://api.monid.ai/v1/runs/search%2F1', {
      headers: expect.objectContaining({ Authorization: 'Bearer monid-test-key' }),
      signal
    });
  });
});
