import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBackendSet } from '../../src/backends/factory.js';
import { createProviderHealth } from '../../src/backends/provider-health.js';
import { DEFAULT_BACKEND_CONFIG } from '../../src/backends/config.js';
import { createNetworkGuard } from '../../src/fetch/network-guard.js';
import { createResearchWorkflow } from '../../src/orchestration/index.js';
import { createWebExploreTool } from '../../src/tools/web-explore.js';
import type { SearchProviderName } from '../../src/types.js';
import { startSilentUpstream } from '../fetch/guard-proxy-fixtures.js';

/**
 * Keeps factory tests offline now that model-chosen fetches go through the
 * network guard (#53): no real DNS, no real guard proxy, and the model fetch defers to whatever
 * global fetch the test stubbed.
 */
function offlineNetworkDeps() {
  return {
    networkGuard: createNetworkGuard({}, { lookup: async () => [{ address: '93.184.216.34', family: 4 }] }),
    createModelFetch: () =>
      ((input: Parameters<typeof fetch>[0], init?: RequestInit) => globalThis.fetch(input, init)) as typeof fetch,
    createGuardProxy: vi.fn(async () => {
      throw new Error('tests must not start a real guard proxy');
    }),
    policy: { sleep: async () => undefined, random: () => 0 }
  };
}

describe('backend factory', () => {
  beforeEach(() => {
    delete process.env.PI_WEB_AGENT_DISABLE_KEYLESS_FALLBACK;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it('creates the existing search/fetch/headless tools by default', () => {
    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, offlineNetworkDeps());

    expect(backends.search).toEqual(expect.any(Function));
    expect(backends.fetchPage).toEqual(expect.any(Function));
    expect(backends.headlessFetch).toEqual(expect.any(Function));
  });

  it('rejects search with invalid proxy URL without leaking credentials', async () => {
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, proxy: { url: 'htttp://u:secretpw@proxy' } },
      offlineNetworkDeps()
    );

    const result = await backends.search({ query: 'test' });
    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('BACKEND_CONFIG_INVALID');
    expect(result.error?.message).not.toContain('secretpw');
    expect(result.error?.message).not.toContain('htttp://');
    expect(result.error?.message).toContain('backends.proxy.url is not a valid http or https URL');
    expect(result.error?.message).toContain('set backends.proxy.url to ""');
  });

  it('rejects fetchPage with invalid proxy URL without leaking credentials', async () => {
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, proxy: { url: 'http://u:secretpw@[broken' } },
      offlineNetworkDeps()
    );

    const result = await backends.fetchPage({ url: 'https://example.com' });
    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('BACKEND_CONFIG_INVALID');
    expect(result.error?.message).not.toContain('secretpw');
    expect(result.error?.message).not.toContain('http://u:');
    expect(result.error?.message).toContain('backends.proxy.url is not a valid http or https URL');
    expect(result.error?.message).toContain('set backends.proxy.url to ""');
  });

  it('extracts and sends the google-serp key header in fanout via config file', async () => {
    const { extractBackendConfigOverride, mergeBackendConfigLayers } = await import('../../src/backends/config.js');
    const capturedRequests: Array<{ url: string; headers: Record<string, string> }> = [];

    const fakeGlobalFetch = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : input.url);
      const headers = new Headers(init?.headers);
      const headersObj: Record<string, string> = {};
      headers.forEach((value, key) => {
        headersObj[key] = value;
      });
      capturedRequests.push({ url: urlStr, headers: headersObj });

      if (urlStr.includes('serp.invalid')) {
        return new Response(JSON.stringify({ organic: [{ title: 'Google', link: 'https://example.com' }] }), { status: 200 });
      } else if (urlStr.includes('searx.invalid')) {
        return new Response(JSON.stringify({ results: [{ title: 'SearXNG', url: 'https://example.com' }] }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    vi.stubGlobal('fetch', fakeGlobalFetch);
    vi.stubEnv('PI_WEB_AGENT_GOOGLE_SERP_API_KEY', 'Bearer test-key');

    try {
      // Simulate file config: primary searxng, keyHeader set, google-serp in fanout with baseUrl
      const fileConfig = extractBackendConfigOverride({
        backends: {
          search: {
            provider: 'searxng',
            baseUrl: 'https://searx.invalid/',
            keyHeader: 'Authorization',
            baseUrls: { 'google-serp': 'https://serp.invalid/search' },
            fanout: { mode: 'on', providers: ['searxng', 'google-serp'] }
          }
        }
      });

      const mergedConfig = mergeBackendConfigLayers(DEFAULT_BACKEND_CONFIG, fileConfig);
      const backends = createBackendSet(mergedConfig, offlineNetworkDeps());

      const result = await backends.search({ query: 'test' });
      expect(result.status).toBe('ok');

      // Verify keyHeader was extracted and google-serp got it
      const googleReq = capturedRequests.find(r => r.url.includes('serp.invalid'));
      expect(googleReq).toBeDefined();
      expect(googleReq!.headers['authorization']).toBe('Bearer test-key');
      expect(googleReq!.headers['x-api-key']).toBeUndefined();

      // Verify searxng did not get the google key
      const searxngReq = capturedRequests.find(r => r.url.includes('searx.invalid'));
      expect(searxngReq).toBeDefined();
      expect(searxngReq!.headers['authorization']).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('sends the google serp key header to google only when it is in fanout', async () => {
    const { extractBackendConfigOverride, mergeBackendConfigLayers } = await import('../../src/backends/config.js');
    const capturedRequests: Array<{ url: string; headers: Record<string, string> }> = [];

    const fakeGlobalFetch = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : input.url);
      const headers = new Headers(init?.headers);
      const headersObj: Record<string, string> = {};
      headers.forEach((value, key) => {
        headersObj[key] = value;
      });
      capturedRequests.push({ url: urlStr, headers: headersObj });

      if (urlStr.includes('google')) {
        return new Response(JSON.stringify({ organic: [{ title: 'Google', link: 'https://example.com' }] }), { status: 200 });
      } else if (urlStr.includes('brave')) {
        return new Response(JSON.stringify({ results: [{ title: 'Brave', url: 'https://example.com' }] }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    vi.stubGlobal('fetch', fakeGlobalFetch);
    vi.stubEnv('PI_WEB_AGENT_GOOGLE_SERP_API_KEY', 'Bearer google-key');
    vi.stubEnv('PI_WEB_AGENT_BRAVE_API_KEY', 'Bearer brave-key');

    try {
      // Global config: google-serp as primary with keyHeader and baseUrl set, fanout with brave
      const globalConfig = extractBackendConfigOverride({
        backends: {
          search: {
            provider: 'google-serp',
            baseUrl: 'https://google.invalid/search',
            keyHeader: 'Authorization',
            fanout: { mode: 'on', providers: ['google-serp', 'brave'] }
          }
        }
      });

      // Project config: switch to brave as primary, keep fanout with google-serp
      // The google endpoint should be preserved in baseUrls
      const projectConfig = extractBackendConfigOverride({
        backends: {
          search: {
            provider: 'brave',
            baseUrls: { 'google-serp': 'https://google.invalid/search' },
            fanout: { mode: 'on', providers: ['brave', 'google-serp'] }
          }
        }
      });

      const mergedConfig = mergeBackendConfigLayers(DEFAULT_BACKEND_CONFIG, globalConfig, projectConfig);
      expect(mergedConfig.search.keyHeader).toBe('Authorization');
      expect(mergedConfig.search.baseUrls?.['google-serp']).toBe('https://google.invalid/search');

      const backends = createBackendSet(mergedConfig, offlineNetworkDeps());
      const result = await backends.search({ query: 'test' });
      expect(result.status).toBe('ok');

      // Google SERP should get the Authorization header
      const googleReq = capturedRequests.find(r => r.url.includes('google'));
      expect(googleReq).toBeDefined();
      expect(googleReq!.headers['authorization']).toBe('Bearer google-key');

      // Brave should get its own API key
      const braveReq = capturedRequests.find(r => r.url.includes('brave'));
      expect(braveReq).toBeDefined();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('creates self-hosted search and fetch backends', () => {
    const backends = createBackendSet(
      {
        search: { provider: 'searxng', baseUrl: 'http://localhost:8080' },
        fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002' },
        headless: { provider: 'local-browser' }
      },
      offlineNetworkDeps()
    );

    expect(backends.search).toEqual(expect.any(Function));
    expect(backends.fetchPage).toEqual(expect.any(Function));
  });

  it('returns clear backend config errors instead of silently falling back', async () => {
    const backends = createBackendSet(
      {
        search: { provider: 'searxng' },
        fetch: { provider: 'firecrawl' },
        headless: { provider: 'local-browser' }
      },
      offlineNetworkDeps()
    );

    // #55: a plain chain where every provider failed reports SEARCH_BACKENDS_UNAVAILABLE,
    // with the missing base URL classified as not_configured (no silent DuckDuckGo fallback).
    await expect(backends.search({ query: 'docs' })).resolves.toMatchObject({
      status: 'error',
      metadata: { backend: 'searxng', cacheHit: false },
      error: { code: 'SEARCH_BACKENDS_UNAVAILABLE', failure: { kind: 'not_configured' } }
    });

    await expect(backends.fetchPage({ url: 'https://example.com' })).resolves.toMatchObject({
      status: 'error',
      metadata: { method: 'firecrawl', cacheHit: false },
      error: { code: 'BACKEND_CONFIG_INVALID' }
    });
  });

  it('falls back from SearXNG to DuckDuckGo when configured', async () => {
    const searxng = async () => ({
      status: 'error' as const,
      results: [],
      metadata: { backend: 'searxng' as const, cacheHit: false },
      error: { code: 'FETCH_FAILED', message: 'SearXNG down' }
    });
    const duckduckgo = async () => ({
      status: 'ok' as const,
      results: [{ title: 'Fallback result', url: 'https://example.com', snippet: 'ok' }],
      metadata: { backend: 'duckduckgo' as const, cacheHit: false }
    });

    const backends = createBackendSet(
      { search: { provider: 'searxng', baseUrl: 'http://localhost:8080', fallback: 'duckduckgo' }, fetch: { provider: 'http' }, headless: { provider: 'local-browser' } },
      { ...offlineNetworkDeps(), createSearxngSearch: () => searxng, createDuckDuckGoSearch: () => duckduckgo }
    );

    await expect(backends.search({ query: 'docs' })).resolves.toMatchObject({
      status: 'ok',
      metadata: {
        backend: 'duckduckgo',
        fallbackFrom: 'searxng',
        fallbackReason: 'SearXNG down'
      }
    });
  });

  it('does not fall back from SearXNG when fallback is absent', async () => {
    const searxng = async () => ({
      status: 'error' as const,
      results: [],
      metadata: { backend: 'searxng' as const, cacheHit: false },
      error: { code: 'FETCH_FAILED', message: 'SearXNG down' }
    });

    const backends = createBackendSet(
      { search: { provider: 'searxng', baseUrl: 'http://localhost:8080' }, fetch: { provider: 'http' }, headless: { provider: 'local-browser' } },
      { ...offlineNetworkDeps(), createSearxngSearch: () => searxng }
    );

    await expect(backends.search({ query: 'docs' })).resolves.toMatchObject({
      status: 'error',
      metadata: { backend: 'searxng' }
    });
  });

  it('creates brave search with the environment API key', () => {
    const original = process.env.PI_WEB_AGENT_BRAVE_API_KEY;
    process.env.PI_WEB_AGENT_BRAVE_API_KEY = 'brave-key';
    const createBraveSearch = vi.fn().mockReturnValue(vi.fn());

    try {
      createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'brave' } },
        { ...offlineNetworkDeps(), createBraveSearch }
      );

      expect(createBraveSearch).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'brave-key' }));
    } finally {
      if (original === undefined) delete process.env.PI_WEB_AGENT_BRAVE_API_KEY;
      else process.env.PI_WEB_AGENT_BRAVE_API_KEY = original;
    }
  });

  it('records brave as the search fallback source', async () => {
    const primary = vi.fn().mockResolvedValue({
      status: 'error',
      results: [],
      metadata: { backend: 'brave', cacheHit: false },
      error: { code: 'FETCH_FAILED', message: 'Brave failed' }
    });
    const fallback = vi.fn().mockResolvedValue({
      status: 'ok',
      results: [{ title: 'Fallback', url: 'https://example.com', snippet: 'ok' }],
      metadata: { backend: 'duckduckgo', cacheHit: false }
    });

    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'brave', fallback: 'duckduckgo' } },
      {
        ...offlineNetworkDeps(),
        createBraveSearch: vi.fn().mockReturnValue(primary),
        createDuckDuckGoSearch: vi.fn().mockReturnValue(fallback)
      }
    );

    const result = await backends.search({ query: 'test' });

    expect(result.status).toBe('ok');
    expect(result.metadata.fallbackFrom).toBe('brave');
    expect(result.metadata.fallbackReason).toBe('Brave failed');
  });

  it('creates youcom search with the environment API key', () => {
    const original = process.env.YDC_API_KEY;
    process.env.YDC_API_KEY = 'ydc-key';
    const createYouComSearch = vi.fn().mockReturnValue(vi.fn());

    try {
      createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'youcom' } },
        { ...offlineNetworkDeps(), createYouComSearch }
      );

      expect(createYouComSearch).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'ydc-key' }));
    } finally {
      if (original === undefined) delete process.env.YDC_API_KEY;
      else process.env.YDC_API_KEY = original;
    }
  });

  it('creates google-serp search from the endpoint, header, and environment API key', () => {
    const original = process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY;
    process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY = 'serp-key';
    const createGoogleSerpSearch = vi.fn().mockReturnValue(vi.fn());

    try {
      createBackendSet(
        {
          ...DEFAULT_BACKEND_CONFIG,
          search: {
            provider: 'google-serp',
            baseUrl: 'https://serp.example/search',
            keyHeader: 'Authorization'
          }
        },
        { ...offlineNetworkDeps(), createGoogleSerpSearch }
      );

      expect(createGoogleSerpSearch).toHaveBeenCalledWith(
        expect.objectContaining({
          baseUrl: 'https://serp.example/search',
          apiKey: 'serp-key',
          keyHeader: 'Authorization'
        })
      );
    } finally {
      if (original === undefined) delete process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY;
      else process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY = original;
    }
  });

  it('keeps the Google SERP base URL hint on a later, skipped call', async () => {
    const backends = createBackendSet({ ...DEFAULT_BACKEND_CONFIG, search: { provider: 'google-serp' } }, offlineNetworkDeps());
    const first = await backends.search({ query: 'a' });
    const second = await backends.search({ query: 'b' });
    expect(first.error?.message).toContain('requires backends.search.baseUrl');
    expect(second.metadata.attempts?.[0]).toMatchObject({
      outcome: 'skipped',
      detail: 'Google SERP search requires backends.search.baseUrl.'
    });
    expect(second.error?.message).toContain('requires backends.search.baseUrl');
  });

  it('records youcom as the search fallback source', async () => {
    const primary = vi.fn().mockResolvedValue({
      status: 'error',
      results: [],
      metadata: { backend: 'youcom', cacheHit: false },
      error: { code: 'FETCH_FAILED', message: 'You.com failed' }
    });
    const fallback = vi.fn().mockResolvedValue({
      status: 'ok',
      results: [{ title: 'Fallback', url: 'https://example.com', snippet: 'ok' }],
      metadata: { backend: 'duckduckgo', cacheHit: false }
    });

    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'youcom', fallback: 'duckduckgo' } },
      {
        ...offlineNetworkDeps(),
        createYouComSearch: vi.fn().mockReturnValue(primary),
        createDuckDuckGoSearch: vi.fn().mockReturnValue(fallback)
      }
    );

    const result = await backends.search({ query: 'test' });

    expect(result.status).toBe('ok');
    expect(result.metadata.fallbackFrom).toBe('youcom');
    expect(result.metadata.fallbackReason).toBe('You.com failed');
  });

  it('falls back from Firecrawl weak extraction to HTTP when configured', async () => {
    const firecrawl = vi.fn(async (_url: string, _query?: string) => ({
      status: 'needs_headless' as const,
      url: 'https://example.com',
      metadata: { method: 'firecrawl' as const, cacheHit: false },
      error: { code: 'WEAK_EXTRACTION', message: 'weak' }
    }));
    const httpFetch = vi.fn(async ({ url }: { url: string; query?: string }) => ({
      status: 'ok' as const,
      url,
      content: { text: 'HTTP content' },
      metadata: { method: 'http' as const, cacheHit: false }
    }));
    let createdFetchTools = 0;
    const createHttpFetch = (options?: { fetchPage?: (input: { url: string; query?: string }) => Promise<any> }) => {
      const isHttpFallback = createdFetchTools++ === 0;
      return async ({ url, query }: { url: string; query?: string }) => {
        if (isHttpFallback) return httpFetch({ url, query });
        return options!.fetchPage!({ url, query });
      };
    };

    const backends = createBackendSet(
      { search: { provider: 'duckduckgo' }, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002', fallback: 'http' }, headless: { provider: 'local-browser' } },
      { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl, createHttpFetch: createHttpFetch as never }
    );

    await expect(backends.fetchPage({ url: 'https://example.com', query: 'relevant section' })).resolves.toMatchObject({
      status: 'ok',
      metadata: { method: 'http', fallbackFrom: 'firecrawl', fallbackReason: 'weak' }
    });
    expect(firecrawl).toHaveBeenCalledWith('https://example.com', 'relevant section', undefined);
    expect(httpFetch).toHaveBeenCalledWith({ url: 'https://example.com', query: 'relevant section' });
  });

  it('returns a Firecrawl target HTTP error instead of invoking its configured HTTP fallback', async () => {
    const firecrawl = vi.fn(async (url: string) => ({
      status: 'error' as const, url, metadata: { method: 'firecrawl' as const, cacheHit: false },
      error: { code: 'HTTP_STATUS', message: 'HTTP 404 (not found)', failure: { kind: 'bad_response' as const, httpStatus: 404 } }
    }));
    const httpFallback = vi.fn();
    let created = 0;
    const createHttpFetch = (options?: { fetchPage?: (input: { url: string; query?: string }) => Promise<any> }) => {
      const isFallback = created++ === 0;
      return async (input: { url: string; query?: string }) => isFallback ? httpFallback(input) : options!.fetchPage!(input);
    };
    const backends = createBackendSet(
      { search: { provider: 'duckduckgo' }, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002', fallback: 'http' }, headless: { provider: 'local-browser' } },
      { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl, createHttpFetch: createHttpFetch as never }
    );
    await expect(backends.fetchPage({ url: 'https://example.com/missing' })).resolves.toMatchObject({ status: 'error', error: { code: 'HTTP_STATUS', failure: { httpStatus: 404 } } });
    expect(httpFallback).not.toHaveBeenCalled();
  });

  it('forwards the research query to the headless backend', async () => {
    const headlessTool = vi.fn(async ({ url, query }: { url: string; query?: string }) => ({
      status: 'ok' as const,
      url,
      content: { text: query ?? '' },
      metadata: { method: 'headless' as const, cacheHit: false }
    }));
    const createHeadlessFetch = vi.fn(() => headlessTool);
    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, { ...offlineNetworkDeps(), createHeadlessFetch: createHeadlessFetch as never });

    await expect(backends.headlessFetch({ url: 'https://example.com', query: 'relevant section' })).resolves.toMatchObject({
      status: 'ok'
    });
    expect(headlessTool).toHaveBeenCalledWith({ url: 'https://example.com', query: 'relevant section' });
  });

  it('creates exa search with the environment API key', () => {
    const original = process.env.EXA_API_KEY;
    process.env.EXA_API_KEY = 'exa-key';
    const createExaSearch = vi.fn().mockReturnValue(vi.fn());

    try {
      createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'exa' } },
        { ...offlineNetworkDeps(), createExaSearch }
      );

      expect(createExaSearch).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'exa-key' }));
    } finally {
      if (original === undefined) delete process.env.EXA_API_KEY;
      else process.env.EXA_API_KEY = original;
    }
  });

  it('records exa as the search fallback source', async () => {
    const primary = vi.fn().mockResolvedValue({
      status: 'error',
      results: [],
      metadata: { backend: 'exa', cacheHit: false },
      error: { code: 'FETCH_FAILED', message: 'Exa failed' }
    });
    const fallback = vi.fn().mockResolvedValue({
      status: 'ok',
      results: [{ title: 'Fallback', url: 'https://example.com', snippet: 'ok' }],
      metadata: { backend: 'duckduckgo', cacheHit: false }
    });

    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'exa', fallback: 'duckduckgo' } },
      {
        ...offlineNetworkDeps(),
        createExaSearch: vi.fn().mockReturnValue(primary),
        createDuckDuckGoSearch: vi.fn().mockReturnValue(fallback)
      }
    );

    const result = await backends.search({ query: 'test' });

    expect(result.status).toBe('ok');
    expect(result.metadata.fallbackFrom).toBe('exa');
    expect(result.metadata.fallbackReason).toBe('Exa failed');
  });

  it('creates tavily search with the environment API key', () => {
    const original = process.env.TAVILY_API_KEY;
    process.env.TAVILY_API_KEY = 'tavily-key';
    const createTavilySearch = vi.fn().mockReturnValue(vi.fn());

    try {
      createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'tavily' } },
        { ...offlineNetworkDeps(), createTavilySearch }
      );

      expect(createTavilySearch).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'tavily-key' }));
    } finally {
      if (original === undefined) delete process.env.TAVILY_API_KEY;
      else process.env.TAVILY_API_KEY = original;
    }
  });

  it('creates keenable search with the environment API key', () => {
    vi.stubEnv('KEENABLE_API_KEY', 'kn-key');
    const createKeenableSearch = vi.fn().mockReturnValue(vi.fn());
    try {
      createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'keenable' } },
        { ...offlineNetworkDeps(), createKeenableSearch }
      );
      expect(createKeenableSearch).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'kn-key' }));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('creates firecrawl search with the environment API key', () => {
    vi.stubEnv('PI_WEB_AGENT_FIRECRAWL_API_KEY', 'fc-key');
    const createFirecrawlSearch = vi.fn().mockReturnValue(vi.fn());
    try {
      createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'firecrawl' } },
        { ...offlineNetworkDeps(), createFirecrawlSearch }
      );
      expect(createFirecrawlSearch).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'fc-key' }));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('records tavily as the search fallback source', async () => {
    const primary = vi.fn().mockResolvedValue({
      status: 'error',
      results: [],
      metadata: { backend: 'tavily', cacheHit: false },
      error: { code: 'FETCH_FAILED', message: 'Tavily failed' }
    });
    const fallback = vi.fn().mockResolvedValue({
      status: 'ok',
      results: [{ title: 'Fallback', url: 'https://example.com', snippet: 'ok' }],
      metadata: { backend: 'duckduckgo', cacheHit: false }
    });

    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'tavily', fallback: 'duckduckgo' } },
      {
        ...offlineNetworkDeps(),
        createTavilySearch: vi.fn().mockReturnValue(primary),
        createDuckDuckGoSearch: vi.fn().mockReturnValue(fallback)
      }
    );

    const result = await backends.search({ query: 'test' });

    expect(result.status).toBe('ok');
    expect(result.metadata.fallbackFrom).toBe('tavily');
    expect(result.metadata.fallbackReason).toBe('Tavily failed');
  });

  it('falls back to keyless Tavily when the DuckDuckGo default errors', async () => {
    const failingDdg = vi.fn().mockResolvedValue({
      status: 'error',
      results: [],
      metadata: { backend: 'duckduckgo', cacheHit: false },
      error: { code: 'BLOCKED', message: 'blocked' }
    });
    const tavilyOk = vi.fn().mockResolvedValue({
      status: 'ok',
      results: [{ title: 'T', url: 'https://example.com', snippet: '' }],
      metadata: { backend: 'tavily', cacheHit: false }
    });

    const createTavilySearch = vi.fn().mockReturnValue(tavilyOk);
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'duckduckgo' } },
      { ...offlineNetworkDeps(), createDuckDuckGoSearch: vi.fn().mockReturnValue(failingDdg), createTavilySearch }
    );

    const result = await backends.search({ query: 'anything' });

    expect(createTavilySearch).toHaveBeenCalledWith(expect.objectContaining({ keyless: true }));
    expect(result.status).toBe('ok');
    expect(result.metadata.fallbackFrom).toBe('duckduckgo');
  });

  it('never reaches keyless Tavily after a bad_request inside an all-failed fanout (#55)', async () => {
    const badRequestDdg = vi.fn().mockResolvedValue({
      status: 'error',
      results: [],
      metadata: { backend: 'duckduckgo', cacheHit: false },
      error: { code: 'INVALID_QUERY', message: 'bad', failure: { kind: 'bad_request' } }
    });
    const transientTavily = vi.fn().mockResolvedValue({
      status: 'error',
      results: [],
      metadata: { backend: 'tavily', cacheHit: false },
      error: { code: 'FETCH_FAILED', message: 'down', failure: { kind: 'transient' } }
    });
    const keylessTavily = vi.fn();
    const createTavilySearch = vi.fn((options: { keyless?: boolean }) => (options.keyless ? keylessTavily : transientTavily));

    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'duckduckgo', fanout: { mode: 'on', providers: ['duckduckgo', 'tavily'] } } },
      { ...offlineNetworkDeps(), createDuckDuckGoSearch: vi.fn().mockReturnValue(badRequestDdg), createTavilySearch: createTavilySearch as any }
    );

    const result = await backends.search({ query: 'anything' });

    expect(keylessTavily).not.toHaveBeenCalled();
    expect(result.error?.failure?.kind).toBe('bad_request');
  });

  it('does not fall back to keyless Tavily when the opt-out env var is set', async () => {
    const original = process.env.PI_WEB_AGENT_DISABLE_KEYLESS_FALLBACK;
    process.env.PI_WEB_AGENT_DISABLE_KEYLESS_FALLBACK = '1';

    try {
      const failingDdg = vi.fn().mockResolvedValue({
        status: 'error',
        results: [],
        metadata: { backend: 'duckduckgo', cacheHit: false },
        error: { code: 'BLOCKED', message: 'blocked' }
      });
      const createTavilySearch = vi.fn().mockReturnValue(vi.fn());

      const backends = createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'duckduckgo' } },
        { ...offlineNetworkDeps(), createDuckDuckGoSearch: vi.fn().mockReturnValue(failingDdg), createTavilySearch }
      );

      const result = await backends.search({ query: 'anything' });

      expect(createTavilySearch).not.toHaveBeenCalledWith({ keyless: true });
      expect(result.status).toBe('error');
      expect(result.metadata.backend).toBe('duckduckgo');
      expect(result.metadata.fallbackFrom).toBeUndefined();
    } finally {
      if (original === undefined) delete process.env.PI_WEB_AGENT_DISABLE_KEYLESS_FALLBACK;
      else process.env.PI_WEB_AGENT_DISABLE_KEYLESS_FALLBACK = original;
    }
  });

  it('routes github urls through the github reader, not http', async () => {
    // Stub global fetch so the github reader resolves offline. A 404 makes the reader
    // return a caveated response whose method is still 'github' — proving the resolver wired it.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      text: async () => 'Not Found',
      json: async () => ({}),
      headers: new Headers()
    }));

    const resolveGithubToken = vi.fn(async () => ({ token: 'factory-secret', source: 'env' as const }));
    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, { ...offlineNetworkDeps(), resolveGithubToken });
    const res = await backends.fetchPage({ url: 'https://github.com/owner/repo/blob/main/does-not-exist-xyz.ts' });
    expect(res.metadata.method).toBe('github');
    expect(resolveGithubToken).toHaveBeenCalledTimes(1);
  });

  it.each([
    'https://api.github.com/repos/owner/repo/issues/1',
    'https://raw.githubusercontent.com/owner/repo/main/file.ts'
  ])('strips GitHub reader authorization on a cross-origin redirect from %s', async (source) => {
    const baseFetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://outside.example/final' } }))
      .mockResolvedValueOnce(new Response('content'));
    vi.stubGlobal('fetch', baseFetch);
    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, {
      ...offlineNetworkDeps(),
      resolveGithubToken: async () => ({ token: 'factory-secret', source: 'env' })
    });
    const target = source.includes('/issues/') ? 'https://github.com/owner/repo/issues/1' : 'https://github.com/owner/repo/blob/main/file.ts';
    await backends.fetchPage({ url: target });
    expect(new Headers(baseFetch.mock.calls[0][1].headers).get('authorization')).toBe('Bearer factory-secret');
    expect(new Headers(baseFetch.mock.calls[1][1].headers).get('authorization')).toBeNull();
  });

  it('builds a fanout search when mode is on (offline, injected providers)', async () => {
    const duck = async () => ({
      status: 'ok' as const,
      results: [{ title: 't', url: 'https://a.com/x', snippet: 's' }],
      metadata: { backend: 'duckduckgo' as const, cacheHit: false }
    });
    const backends = createBackendSet(
      { search: { provider: 'duckduckgo', fanout: { mode: 'on', providers: ['duckduckgo'] } }, fetch: { provider: 'http' }, headless: { provider: 'local-browser' } },
      { ...offlineNetworkDeps(), createDuckDuckGoSearch: () => duck }
    );
    const res = await backends.search({ query: 'q' });
    expect(res.status).toBe('ok');
    expect(res.metadata.fanout?.mode).toBe('on');
  });

  it('still falls back to keyless Tavily when a duckduckgo-default fanout comes up empty', async () => {
    const failingDuck = async () => ({
      status: 'error' as const,
      results: [],
      metadata: { backend: 'duckduckgo' as const, cacheHit: false },
      error: { code: 'BLOCKED', message: 'blocked' }
    });
    const tavilyOk = vi.fn().mockResolvedValue({
      status: 'ok',
      results: [{ title: 'T', url: 'https://example.com', snippet: '' }],
      metadata: { backend: 'tavily', cacheHit: false }
    });
    const createTavilySearch = vi.fn().mockReturnValue(tavilyOk);

    const backends = createBackendSet(
      { search: { provider: 'duckduckgo', fanout: { mode: 'on', providers: ['duckduckgo'] } }, fetch: { provider: 'http' }, headless: { provider: 'local-browser' } },
      { ...offlineNetworkDeps(), createDuckDuckGoSearch: () => failingDuck, createTavilySearch }
    );

    const res = await backends.search({ query: 'q' });

    expect(createTavilySearch).toHaveBeenCalledWith(expect.objectContaining({ keyless: true }));
    expect(res.status).toBe('ok');
    expect(res.metadata.fallbackFrom).toBe('duckduckgo');
  });

  it('preserves fanout metadata when falling back from duckduckgo-default fanout to keyless Tavily', async () => {
    const failingDuck = async () => ({
      status: 'error' as const,
      results: [],
      metadata: {
        backend: 'duckduckgo' as const,
        cacheHit: false,
        fanout: { mode: 'on' as const, providers: [] }
      },
      error: { code: 'FANOUT_NO_RESULTS', message: 'no fanout results' }
    });
    const tavilyOk = vi.fn().mockResolvedValue({
      status: 'ok',
      results: [{ title: 'Fallback', url: 'https://example.com', snippet: 'ok' }],
      metadata: { backend: 'tavily', cacheHit: false }
    });
    const createTavilySearch = vi.fn().mockReturnValue(tavilyOk);

    const backends = createBackendSet(
      { search: { provider: 'duckduckgo', fanout: { mode: 'on', providers: ['duckduckgo'] } }, fetch: { provider: 'http' }, headless: { provider: 'local-browser' } },
      { ...offlineNetworkDeps(), createDuckDuckGoSearch: () => failingDuck, createTavilySearch }
    );

    const res = await backends.search({ query: 'q' });

    expect(res.status).toBe('ok');
    expect(res.metadata.fallbackFrom).toBe('duckduckgo');
    expect(res.metadata.fanout?.mode).toBe('on');
  });

  it('keeps duckduckgo in the fanout set when it is the configured fallback', async () => {
    const duck = vi.fn(async () => ({ status: 'ok' as const, results: [{ title: 'd', url: 'https://d.com/1', snippet: 's' }], metadata: { backend: 'duckduckgo' as const, cacheHit: false } }));
    const brave = async () => ({ status: 'ok' as const, results: [{ title: 'b', url: 'https://b.com/1', snippet: 's' }], metadata: { backend: 'brave' as const, cacheHit: false } });
    const backends = createBackendSet(
      { search: { provider: 'brave', fallback: 'duckduckgo', fanout: { mode: 'on', providers: ['brave'] } }, fetch: { provider: 'http' }, headless: { provider: 'local-browser' } },
      { ...offlineNetworkDeps(), createDuckDuckGoSearch: () => duck, createBraveSearch: () => brave }
    );
    await backends.search({ query: 'q' });
    expect(duck).toHaveBeenCalled();
  });

  it('defaults fanout to only usable providers (duckduckgo only when no keys/baseUrl)', async () => {
    const duckMock = vi.fn(async () => ({
      status: 'ok' as const,
      results: [{ title: 'duck result', url: 'https://duck.com/1', snippet: 's' }],
      metadata: { backend: 'duckduckgo' as const, cacheHit: false }
    }));
    const braveMock = vi.fn().mockRejectedValue(new Error('should not be called'));

    const backends = createBackendSet(
      {
        search: {
          provider: 'duckduckgo',
          fanout: { mode: 'on' } // providers: undefined, should default to usable only
        },
        fetch: { provider: 'http' },
        headless: { provider: 'local-browser' }
      },
      {
        ...offlineNetworkDeps(),
        createDuckDuckGoSearch: () => duckMock,
        createBraveSearch: () => braveMock
      }
    );

    const result = await backends.search({ query: 'test' });

    expect(result.status).toBe('ok');
    expect(result.metadata.fanout?.mode).toBe('on');
    // Only duckduckgo should have been called
    expect(duckMock).toHaveBeenCalled();
    expect(braveMock).not.toHaveBeenCalled();
  });

  it('defaults fanout to include searxng when baseUrl is configured', async () => {
    const duckMock = vi.fn(async () => ({
      status: 'ok' as const,
      results: [{ title: 'duck', url: 'https://d.com/1', snippet: 's' }],
      metadata: { backend: 'duckduckgo' as const, cacheHit: false }
    }));
    const searxngMock = vi.fn(async () => ({
      status: 'ok' as const,
      results: [{ title: 'sxng', url: 'https://s.com/1', snippet: 's' }],
      metadata: { backend: 'searxng' as const, cacheHit: false }
    }));

    const backends = createBackendSet(
      {
        search: {
          provider: 'duckduckgo',
          baseUrl: 'http://localhost:8080',
          fanout: { mode: 'on' }
        },
        fetch: { provider: 'http' },
        headless: { provider: 'local-browser' }
      },
      {
        ...offlineNetworkDeps(),
        createDuckDuckGoSearch: () => duckMock,
        createSearxngSearch: () => searxngMock
      }
    );

    const result = await backends.search({ query: 'test' });

    expect(result.status).toBe('ok');
    expect(result.metadata.fanout?.mode).toBe('on');
    expect(duckMock).toHaveBeenCalled();
    expect(searxngMock).toHaveBeenCalled();
  });
});

/**
 * The two endpoint-backed providers both read their URL from config, so a fanout set has to keep
 * them apart. These tests capture the real requests (stub global fetch, real provider code) rather
 * than the constructor calls, because the bug was about what went over the wire.
 */
describe('backend factory endpoint-backed fanout providers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const responseJson = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

  function captureRequests() {
    const requests: Array<{ url: string; headers: Record<string, string> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, headers: { ...((init?.headers as Record<string, string>) ?? {}) } });
        return url.startsWith('http://localhost:8080')
          ? responseJson({ results: [{ title: 'searxng result', url: 'https://s.test/1', content: 's' }] })
          : responseJson({ status: 0, organic: [{ title: 'google result', link: 'https://g.test/1', snippet: 's' }] });
      })
    );
    return requests;
  }

  const duck = async () => ({
    status: 'ok' as const,
    results: [{ title: 'duck', url: 'https://d.test/1', snippet: 's' }],
    metadata: { backend: 'duckduckgo' as const, cacheHit: false }
  });

  async function withGoogleKey(run: () => Promise<void>) {
    const original = process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY;
    process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY = 'serp-key';
    try {
      await run();
    } finally {
      if (original === undefined) delete process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY;
      else process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY = original;
    }
  }

  it('never posts the Google key to SearXNG when only one baseUrl is configured', async () => {
    await withGoogleKey(async () => {
      const requests = captureRequests();
      const backends = createBackendSet(
        {
          search: { provider: 'searxng', baseUrl: 'http://localhost:8080', fanout: { mode: 'on' } },
          fetch: { provider: 'http' },
          headless: { provider: 'local-browser' }
        },
        { ...offlineNetworkDeps(), createDuckDuckGoSearch: () => duck }
      );

      const result = await backends.search({ query: 'q' });

      expect(result.status).toBe('ok');
      // SearXNG queried the endpoint the user gave it, and nothing else was called: google-serp has
      // no endpoint of its own here, so the fanout set leaves it out instead of handing it this URL.
      expect(requests.map((r) => r.url)).toEqual(['http://localhost:8080/search?q=q&format=json']);
      expect(JSON.stringify(requests.map((r) => r.headers))).not.toContain('serp-key');
    });
  });

  it('sends each endpoint-backed fanout provider to its own url, key included on the Google one only', async () => {
    await withGoogleKey(async () => {
      const requests = captureRequests();
      const backends = createBackendSet(
        {
          search: {
            provider: 'searxng',
            baseUrl: 'http://localhost:8080',
            baseUrls: { 'google-serp': 'https://serp.example/search' },
            fanout: { mode: 'on' }
          },
          fetch: { provider: 'http' },
          headless: { provider: 'local-browser' }
        },
        { ...offlineNetworkDeps(), createDuckDuckGoSearch: () => duck }
      );

      const result = await backends.search({ query: 'q' });

      expect(result.status).toBe('ok');
      expect(requests.map((r) => r.url).sort()).toEqual([
        'http://localhost:8080/search?q=q&format=json',
        'https://serp.example/search'
      ]);
      expect(requests.find((r) => r.url === 'https://serp.example/search')?.headers['X-API-Key']).toBe('serp-key');
      expect(JSON.stringify(requests.find((r) => r.url.startsWith('http://localhost:8080'))?.headers ?? {})).not.toContain('serp-key');
    });
  });

  it('does not send a SearXNG request to the Google endpoint when google-serp is selected', async () => {
    await withGoogleKey(async () => {
      const requests = captureRequests();
      const backends = createBackendSet(
        {
          search: { provider: 'google-serp', baseUrl: 'https://serp.example/search', fanout: { mode: 'on' } },
          fetch: { provider: 'http' },
          headless: { provider: 'local-browser' }
        },
        { ...offlineNetworkDeps(), createDuckDuckGoSearch: () => duck }
      );

      const result = await backends.search({ query: 'q' });

      expect(result.status).toBe('ok');
      // The reverse configuration: no SearXNG query at all, and the one request that went out is
      // the Google SERP profile carrying the key.
      expect(requests.map((r) => r.url)).toEqual(['https://serp.example/search']);
      expect(requests[0].headers['X-API-Key']).toBe('serp-key');
    });
  });
});

describe('backend factory proxy support', () => {
  it('routes search through the configured proxy fetch and model-chosen pages through the model fetch', async () => {
    const proxiedUrls: string[] = [];
    const proxyFetchMock = vi.fn((input: string | URL | Request) => {
      proxiedUrls.push(String(input));
      return Promise.resolve(
        new Response(
          '<html><head><title>Proxied</title></head><body><article>' +
            '<h1>Proxied page</h1>' +
            '<p>This proxied page carries enough readable content for the http fetcher to extract it cleanly.</p>' +
            '</article></body></html>',
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
        )
      );
    });
    const searchUrls: string[] = [];
    const searchFetchMock = vi.fn(async (input: string | URL | Request) => {
      searchUrls.push(String(input));
      return new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    });

    const createProxyFetch = vi.fn(() => searchFetchMock as typeof fetch);

    let capturedSearchHtml: ((query: string) => Promise<string>) | undefined;

    const backends = createBackendSet(
      {
        search: { provider: 'duckduckgo' },
        fetch: { provider: 'http' },
        headless: { provider: 'local-browser' },
        proxy: { url: 'http://127.0.0.1:7890', username: 'user', password: 'secret' }
      },
      {
        ...offlineNetworkDeps(),
        // Model-chosen urls go through the guard proxy, which chains to the upstream itself.
        createModelFetch: () => proxyFetchMock as typeof fetch,
        createProxyFetch,
        createDuckDuckGoSearch: (options) => {
          capturedSearchHtml = options?.searchHtml;
          return vi.fn();
        }
      }
    );

    expect(createProxyFetch).toHaveBeenCalledWith({ url: 'http://127.0.0.1:7890', username: 'user', password: 'secret' });

    const page = await backends.fetchPage({ url: 'https://example.com/page' });
    expect(page.status).toBe('ok');
    expect(proxiedUrls).toContain('https://example.com/page');
    expect(searchUrls).not.toContain('https://example.com/page');

    expect(capturedSearchHtml).toEqual(expect.any(Function));
    await capturedSearchHtml!('docs');
    expect(searchUrls).toContain('https://html.duckduckgo.com/html/?q=docs');
    expect(proxiedUrls).not.toContain('https://html.duckduckgo.com/html/?q=docs');
  });

  it('does not build a proxy fetch when no proxy is configured', () => {
    const createProxyFetch = vi.fn();

    createBackendSet(DEFAULT_BACKEND_CONFIG, { ...offlineNetworkDeps(), createProxyFetch });

    expect(createProxyFetch).not.toHaveBeenCalled();
  });

  it('routes YouTube reader traffic through the model fetch, not the direct proxy fetch', async () => {
    const proxiedUrls: string[] = [];
    const INNERTUBE = 'https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false';
    const proxyFetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      proxiedUrls.push(url);
      if (url === INNERTUBE) {
        return new Response(
          JSON.stringify({
            playabilityStatus: { status: 'OK' },
            videoDetails: { title: 'My Talk', shortDescription: 'desc' },
            captions: {
              playerCaptionsTracklistRenderer: {
                captionTracks: [
                  { baseUrl: 'https://www.youtube.com/api/timedtext?v=abc123&lang=en', vssId: '.en', languageCode: 'en' }
                ]
              }
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      // Caption track (json3).
      return new Response(
        JSON.stringify({
          events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'hello ' }, { utf8: 'world' }] }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    const directProxyFetch = vi.fn();
    const createProxyFetch = vi.fn(() => directProxyFetch as unknown as typeof fetch);

    const backends = createBackendSet(
      {
        search: { provider: 'duckduckgo' },
        fetch: { provider: 'http' },
        headless: { provider: 'local-browser' },
        proxy: { url: 'http://127.0.0.1:7890', username: 'user', password: 'secret' }
      },
      { ...offlineNetworkDeps(), createProxyFetch, createModelFetch: () => proxyFetchMock as typeof fetch }
    );

    const page = await backends.fetchPage({ url: 'https://youtu.be/abc123' });
    expect(page.status).toBe('ok');
    expect(page.metadata.method).toBe('youtube');
    expect(page.content?.title).toBe('My Talk');
    expect(page.content?.text).toContain('hello world');

    // Both the InnerTube player call and the caption track call went through the model fetch (guard proxy).
    expect(directProxyFetch).not.toHaveBeenCalled();
    expect(proxiedUrls).toContain(INNERTUBE);
    expect(proxiedUrls.some((u) => u.startsWith('https://www.youtube.com/api/timedtext'))).toBe(true);
  });

  it('blocks all web requests with a config error when the proxy url is invalid', async () => {
    const createProxyFetch = vi.fn();
    const directFetch = vi.fn(async () => new Response('direct', { status: 200 }));
    vi.stubGlobal('fetch', directFetch);

    const backends = createBackendSet(
      {
        search: { provider: 'duckduckgo' },
        fetch: { provider: 'http' },
        headless: { provider: 'local-browser' },
        proxy: { url: 'htttp://proxy:8080' }
      },
      { ...offlineNetworkDeps(), createProxyFetch }
    );

    const search = await backends.search({ query: 'docs' });
    expect(search.status).toBe('error');
    expect(search.error?.code).toBe('BACKEND_CONFIG_INVALID');
    expect(search.error?.message).not.toContain('htttp://');
    expect(search.error?.message).toContain('backends.proxy.url is not a valid http or https URL');

    const page = await backends.fetchPage({ url: 'https://example.com/page' });
    expect(page.status).toBe('error');
    expect(page.error?.code).toBe('BACKEND_CONFIG_INVALID');
    expect(page.error?.message).not.toContain('htttp://');

    const headless = await backends.headlessFetch({ url: 'https://example.com/page' });
    expect(headless.status).toBe('error');
    expect(headless.error?.code).toBe('BACKEND_CONFIG_INVALID');
    expect(headless.error?.message).not.toContain('htttp://');

    // Neither a proxy agent nor a direct fetch was ever built or used.
    expect(createProxyFetch).not.toHaveBeenCalled();
    expect(directFetch).not.toHaveBeenCalled();
  });

  it('treats a blank proxy url as no proxy (disable marker)', async () => {
    const createProxyFetch = vi.fn(() => vi.fn() as typeof fetch);
    const directFetch = vi.fn(async () =>
      new Response(
        '<html><head><title>Direct</title></head><body><article>' +
          '<h1>Direct page</h1>' +
          '<p>This direct page carries enough readable content for the http fetcher to extract it cleanly.</p>' +
          '</article></body></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }
      )
    );
    vi.stubGlobal('fetch', directFetch);

    const backends = createBackendSet(
      {
        search: { provider: 'duckduckgo' },
        fetch: { provider: 'http' },
        headless: { provider: 'local-browser' },
        proxy: { url: '' }
      },
      { ...offlineNetworkDeps(), createProxyFetch }
    );

    expect(createProxyFetch).not.toHaveBeenCalled();
    const page = await backends.fetchPage({ url: 'https://example.com/page' });
    expect(page.status).toBe('ok');
    expect(directFetch).toHaveBeenCalled();
  });
});

describe('backend factory private address guard', () => {
  it('blocks a private page url before any fetch happens', async () => {
    const directFetch = vi.fn();
    vi.stubGlobal('fetch', directFetch);

    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, offlineNetworkDeps());
    const result = await backends.fetchPage({ url: 'http://169.254.169.254/latest/meta-data/' });

    expect(result).toMatchObject({ status: 'error', error: { code: 'BLOCKED_PRIVATE_ADDRESS' } });
    expect(result.presentation).toBeDefined();
    expect(directFetch).not.toHaveBeenCalled();
  });

  describe('Reddit pages (#149)', () => {
    const redditUrl = 'https://www.reddit.com/r/selfhosted/comments/abc/dash/';
    const redditMessage = "Reddit blocks automated reads, so this page can't be read.";

    it('refuses a Reddit page on plain HTTP without any network call or headless escalation', async () => {
      const modelFetch = vi.fn();
      const globalFetch = vi.fn();
      vi.stubGlobal('fetch', globalFetch);
      const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, {
        ...offlineNetworkDeps(),
        createModelFetch: () => modelFetch as never
      });

      const result = await backends.fetchPage({ url: redditUrl });

      expect(result.status).toBe('error');
      expect(result.error).toMatchObject({ code: 'SITE_BLOCKS_AUTOMATION', message: redditMessage, failure: { kind: 'site_blocks_automation' } });
      expect(modelFetch).not.toHaveBeenCalled();
      expect(globalFetch).not.toHaveBeenCalled();
    });

    it('sends a Reddit page to Firecrawl once and returns the Reddit error on a 410 without HTTP fallback', async () => {
      const firecrawl = vi.fn(async (url: string) => ({
        status: 'error' as const, url, metadata: { method: 'firecrawl' as const, cacheHit: false },
        error: { code: 'HTTP_STATUS', message: 'HTTP 410 (gone)', failure: { kind: 'bad_response' as const, httpStatus: 410 } }
      }));
      const httpFallback = vi.fn();
      let created = 0;
      const createHttpFetch = (options?: { fetchPage?: (input: { url: string; query?: string }) => Promise<any> }) => {
        const isFallback = created++ === 0;
        return async (input: { url: string; query?: string }) => isFallback ? httpFallback(input) : options!.fetchPage!(input);
      };
      const backends = createBackendSet(
        { search: { provider: 'duckduckgo' }, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002', fallback: 'http' }, headless: { provider: 'local-browser' } },
        { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl, createHttpFetch: createHttpFetch as never }
      );

      const result = await backends.fetchPage({ url: redditUrl });

      expect(firecrawl).toHaveBeenCalledTimes(1);
      expect(httpFallback).not.toHaveBeenCalled();
      expect(result.status).toBe('error');
      expect(result.status).not.toBe('needs_headless');
      expect(result.error).toMatchObject({ code: 'SITE_BLOCKS_AUTOMATION', message: redditMessage });
    });

    it('does not penalize Firecrawl after it refuses a Reddit page', async () => {
      const firecrawl = vi.fn(async (url: string, _query?: string) => ({
        status: 'error' as const, url, metadata: { method: 'firecrawl' as const, cacheHit: false },
        error: { code: 'HTTP_STATUS', message: 'HTTP 410 (gone)', failure: { kind: 'bad_response' as const, httpStatus: 410 } }
      }));
      const backends = createBackendSet(
        { search: { provider: 'duckduckgo' }, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002' }, headless: { provider: 'local-browser' } },
        { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl }
      );

      await backends.fetchPage({ url: redditUrl });
      await backends.fetchPage({ url: 'https://example.com/page' });

      expect(firecrawl).toHaveBeenCalledTimes(2);
      expect(firecrawl).toHaveBeenLastCalledWith('https://example.com/page', undefined, undefined);
    });

    it('turns a Firecrawl needs_headless answer for a Reddit page into the Reddit error', async () => {
      const firecrawl = vi.fn(async (url: string) => ({
        status: 'needs_headless' as const, url, metadata: { method: 'firecrawl' as const, cacheHit: false },
        error: { code: 'WEAK_EXTRACTION', message: 'Firecrawl did not return useful page text.' }
      }));
      const backends = createBackendSet(
        { search: { provider: 'duckduckgo' }, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002', fallback: 'http' }, headless: { provider: 'local-browser' } },
        { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl }
      );

      const result = await backends.fetchPage({ url: redditUrl });

      expect(result.status).toBe('error');
      expect(result.error?.code).toBe('SITE_BLOCKS_AUTOMATION');
    });

    it('returns a Firecrawl page for Reddit when Firecrawl can read it', async () => {
      const firecrawl = vi.fn(async (url: string) => ({
        status: 'ok' as const, url, content: { text: 'Thread text from Firecrawl.' },
        metadata: { method: 'firecrawl' as const, cacheHit: false }
      }));
      const backends = createBackendSet(
        { search: { provider: 'duckduckgo' }, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002' }, headless: { provider: 'local-browser' } },
        { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl }
      );

      const result = await backends.fetchPage({ url: redditUrl });

      expect(result).toMatchObject({ status: 'ok', metadata: { method: 'firecrawl' } });
    });
    it('makes one Firecrawl request for a Reddit page on a 503 and returns the Reddit error', async () => {
      const firecrawl = vi.fn(async (url: string) => ({
        status: 'error' as const, url, metadata: { method: 'firecrawl' as const, cacheHit: false },
        error: { code: 'FETCH_FAILED', message: 'Firecrawl scrape failed: HTTP 503', failure: { kind: 'transient' as const, httpStatus: 503 } }
      }));
      const backends = createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002' } },
        { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl }
      );

      const result = await backends.fetchPage({ url: redditUrl });

      expect(firecrawl).toHaveBeenCalledTimes(1);
      expect(result.error).toMatchObject({ code: 'SITE_BLOCKS_AUTOMATION', message: redditMessage });
    });

    it('leaves Firecrawl usable after a 429 on a Reddit page', async () => {
      const firecrawl = vi.fn(async (url: string) => url.includes('reddit')
        ? {
            status: 'error' as const, url, metadata: { method: 'firecrawl' as const, cacheHit: false },
            error: { code: 'FETCH_FAILED', message: 'Firecrawl scrape failed: HTTP 429', failure: { kind: 'rate_limited' as const, httpStatus: 429 } }
          }
        : { status: 'ok' as const, url, content: { text: 'Plain docs text.' }, metadata: { method: 'firecrawl' as const, cacheHit: false } });
      const backends = createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002' } },
        { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl }
      );

      const reddit = await backends.fetchPage({ url: redditUrl });
      const docs = await backends.fetchPage({ url: 'https://docs.example.org/page' });

      expect(reddit.error?.code).toBe('SITE_BLOCKS_AUTOMATION');
      expect(docs).toMatchObject({ status: 'ok', metadata: { method: 'firecrawl' } });
      expect(firecrawl).toHaveBeenCalledTimes(2);
    });

    it('makes no Firecrawl request for a Reddit page while Firecrawl is cooling down', async () => {
      const firecrawl = vi.fn();
      const providerHealth = createProviderHealth();
      providerHealth.record('firecrawl', { kind: 'rate_limited', providerRetryAfterMs: 60_000 });
      const backends = createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002' } },
        { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl, providerHealth }
      );

      const result = await backends.fetchPage({ url: redditUrl });

      expect(firecrawl).not.toHaveBeenCalled();
      expect(result.error).toMatchObject({ code: 'SITE_BLOCKS_AUTOMATION', message: redditMessage });
    });

    it('turns a Firecrawl 200 bot-check page for a Reddit URL into the Reddit error', async () => {
      const firecrawl = vi.fn(async (url: string) => ({
        status: 'ok' as const, url,
        content: { text: 'Just a moment... Checking your browser before accessing reddit.com.', botCheck: true },
        metadata: { method: 'firecrawl' as const, cacheHit: false }
      }));
      const backends = createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002' } },
        { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl }
      );

      const result = await backends.fetchPage({ url: redditUrl });

      expect(result.status).toBe('error');
      expect(result.error).toMatchObject({ code: 'SITE_BLOCKS_AUTOMATION', message: redditMessage });
    });

    it('refuses a normal URL that redirects to Reddit without requesting Reddit', async () => {
      const requested: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        requested.push(url);
        return new Response(null, { status: 302, headers: { location: 'https://www.reddit.com/r/selfhosted/comments/abc/dash/' } });
      }));
      const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, offlineNetworkDeps());

      const result = await backends.fetchPage({ url: 'https://example.com/short' });

      expect(result.status).toBe('error');
      expect(result.error).toMatchObject({ code: 'SITE_BLOCKS_AUTOMATION', message: redditMessage });
      expect(requested).toEqual(['https://example.com/short']);
    });
  });
  it('refuses a PDF link that redirects to Reddit without requesting Reddit (#149)', async () => {
    const requested: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requested.push(url);
      return new Response(null, { status: 302, headers: { location: 'https://www.reddit.com/r/selfhosted/comments/abc/dash/' } });
    }));
    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, offlineNetworkDeps());

    const result = await backends.fetchPage({ url: 'https://example.com/report.pdf' });

    expect(result.error).toMatchObject({ code: 'SITE_BLOCKS_AUTOMATION', message: "Reddit blocks automated reads, so this page can't be read." });
    expect(requested).toEqual(['https://example.com/report.pdf']);
  });

  it('never hands a private url to Firecrawl or its http fallback', async () => {
    const firecrawlFetch = vi.fn();
    const backends = createBackendSet(
      {
        ...DEFAULT_BACKEND_CONFIG,
        fetch: { provider: 'firecrawl', baseUrl: 'http://127.0.0.1:3002', fallback: 'http' }
      },
      { ...offlineNetworkDeps(), createFirecrawlFetch: vi.fn(() => firecrawlFetch) }
    );

    const result = await backends.fetchPage({ url: 'http://10.0.0.8/admin' });

    expect(result.error?.code).toBe('BLOCKED_PRIVATE_ADDRESS');
    expect(result.metadata.method).toBe('firecrawl');
    expect(firecrawlFetch).not.toHaveBeenCalled();
  });

  it('still reaches a SearXNG instance configured on localhost', async () => {
    const searxngFetch = vi.fn(async (_input: Parameters<typeof fetch>[0]) =>
      new Response(JSON.stringify({ results: [{ title: 'Docs', url: 'https://example.com/docs', content: 'hi' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    );
    vi.stubGlobal('fetch', searxngFetch);

    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'searxng', baseUrl: 'http://127.0.0.1:8080' } },
      offlineNetworkDeps()
    );
    const result = await backends.search({ query: 'docs' });

    expect(result.status).toBe('ok');
    expect(String(searxngFetch.mock.calls[0][0])).toContain('127.0.0.1:8080');
  });

  it('builds the degoog provider from baseUrl and the env key', async () => {
    const createDegoogSearch = vi.fn(() => async () => ({
      status: 'ok' as const,
      results: [],
      metadata: { backend: 'degoog' as const, cacheHit: false }
    }));
    const previous = process.env.PI_WEB_AGENT_DEGOOG_API_KEY;
    process.env.PI_WEB_AGENT_DEGOOG_API_KEY = 'e'.repeat(64);
    try {
      const backends = createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'degoog', baseUrl: 'http://localhost:4444' } },
        { ...offlineNetworkDeps(), createDegoogSearch }
      );
      await backends.search({ query: 'docs' });
      expect(createDegoogSearch).toHaveBeenCalledWith(expect.objectContaining({
        baseUrl: 'http://localhost:4444',
        apiKey: 'e'.repeat(64)
      }));
    } finally {
      if (previous === undefined) delete process.env.PI_WEB_AGENT_DEGOOG_API_KEY;
      else process.env.PI_WEB_AGENT_DEGOOG_API_KEY = previous;
    }
  });

  it('reports a degoog provider without a base URL as not configured', async () => {
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'degoog' } },
      offlineNetworkDeps()
    );
    await expect(backends.search({ query: 'docs' })).resolves.toMatchObject({
      status: 'error',
      metadata: { backend: 'degoog' },
      error: { failure: { kind: 'not_configured' } }
    });
  });

  it('builds the guard from the configured allow list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('<html><body><article><p>' + 'Internal docs page with enough readable text. '.repeat(5) + '</p></article></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' }
        })
      )
    );

    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, network: { allowRanges: ['10.0.0.0/8'] } },
      { createModelFetch: offlineNetworkDeps().createModelFetch }
    );
    const result = await backends.fetchPage({ url: 'http://10.0.0.8/docs' });

    expect(result.error?.code).not.toBe('BLOCKED_PRIVATE_ADDRESS');
  });
});

describe('backend factory guard proxy wiring', () => {
  it('does not start the guard proxy until a model-chosen connection needs it', () => {
    const deps = offlineNetworkDeps();
    createBackendSet(DEFAULT_BACKEND_CONFIG, deps);
    expect(deps.createGuardProxy).not.toHaveBeenCalled();
  });

  it('hands the configured browser path to the headless launcher', async () => {
    const proxy = {
      url: 'http://127.0.0.1:9',
      client: vi.fn(() => ({ server: 'http://127.0.0.1:9', username: 'u', password: 'p' })),
      sequence: () => 0,
      refusalsSince: () => [],
      close: async () => undefined
    };
    const resolveBrowser = vi.fn(async () => ({
      ok: true as const,
      executablePath: '/opt/configured/chrome',
      browser: 'configured' as const,
      source: 'config' as const
    }));
    const launchBrowser = vi.fn(async () => {
      throw new Error('launch stub');
    });

    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, headless: { provider: 'local-browser', executablePath: '/opt/configured/chrome' } },
      {
        ...offlineNetworkDeps(),
        createGuardProxy: vi.fn(async () => proxy),
        resolveBrowser,
        launchBrowser: launchBrowser as never
      }
    );

    await backends.headlessFetch({ url: 'https://example.com/page' });

    expect(resolveBrowser).toHaveBeenCalledWith({ configuredPath: '/opt/configured/chrome' });
    expect(launchBrowser).toHaveBeenCalledWith(expect.objectContaining({ executablePath: '/opt/configured/chrome' }));
  });

  it('reports a missing configured browser path without launching a browser', async () => {
    const launchBrowser = vi.fn();
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, headless: { provider: 'local-browser', executablePath: '/opt/missing/chrome' } },
      {
        ...offlineNetworkDeps(),
        resolveBrowser: async () => ({
          ok: false as const,
          error: {
            code: 'CONFIGURED_BROWSER_NOT_FOUND' as const,
            message: 'Configured browser path was not found: /opt/missing/chrome (from backends.headless.executablePath)'
          }
        }),
        launchBrowser: launchBrowser as never
      }
    );

    const result = await backends.headlessFetch({ url: 'https://example.com/page' });

    expect(result).toMatchObject({ status: 'error', error: { code: 'CONFIGURED_BROWSER_NOT_FOUND' } });
    expect(launchBrowser).not.toHaveBeenCalled();
  });

  it('starts one guard proxy, once, with the upstream proxy and trust setting', async () => {
    const proxy = {
      url: 'http://127.0.0.1:9',
      client: vi.fn(() => ({ server: 'http://127.0.0.1:9', username: 'u', password: 'p' })),
      sequence: () => 0,
      refusalsSince: () => [],
      close: async () => undefined
    };
    const createGuardProxy = vi.fn(async () => proxy);

    const backends = createBackendSet(
      {
        ...DEFAULT_BACKEND_CONFIG,
        proxy: { url: 'http://upstream.example:3128', username: 'user', password: 'secret' },
        network: { trustProxyDns: true }
      },
      { networkGuard: offlineNetworkDeps().networkGuard, createGuardProxy }
    );

    // The fake proxy url refuses connections, so these fetches fail; only the proxy start matters here.
    // Headless use of the same proxy is covered by the headless and real-browser tests.
    await backends.fetchPage({ url: 'https://example.com/a' }).catch(() => undefined);
    await backends.fetchPage({ url: 'https://example.com/b' }).catch(() => undefined);

    expect(createGuardProxy).toHaveBeenCalledTimes(1);
    expect(createGuardProxy).toHaveBeenCalledWith(
      expect.objectContaining({
        upstream: { url: 'http://upstream.example:3128', username: 'user', password: 'secret' },
        trustProxyDns: true
      })
    );
  });

  it('does not hang page fetch on a DNS pre-check that never settles', async () => {
    const createGuardProxy = vi.fn(async () => {
      throw new Error('fake guard proxy: not started');
    });
    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, {
      networkGuard: createNetworkGuard({}, { lookup: () => new Promise(() => undefined), lookupTimeoutMs: 50 }),
      createGuardProxy
    });

    const outcome = await Promise.race([
      backends.fetchPage({ url: 'https://slow-dns.example/' }).then(
        () => 'settled',
        () => 'settled'
      ),
      new Promise((resolve) => setTimeout(() => resolve('still pending'), 2000))
    ]);

    expect(outcome).toBe('settled');
    expect(createGuardProxy).toHaveBeenCalled();
  });

  it('closing a set that never used the guard proxy does not start it', async () => {
    const deps = offlineNetworkDeps();
    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, deps);

    await backends.close();

    expect(deps.createGuardProxy).not.toHaveBeenCalled();
  });

  it('closes the guard proxy it started exactly once, even if it was still starting', async () => {
    const close = vi.fn(async () => undefined);
    const proxy = {
      url: 'http://127.0.0.1:9',
      client: () => ({ server: 'http://127.0.0.1:9', username: 'u', password: 'p' }),
      sequence: () => 0,
      refusalsSince: () => [],
      close
    };
    let finishStart!: (value: typeof proxy) => void;
    const createGuardProxy = vi.fn(() => new Promise<typeof proxy>((resolve) => (finishStart = resolve)));
    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, {
      networkGuard: offlineNetworkDeps().networkGuard,
      createGuardProxy
    });

    const pendingFetch = backends.fetchPage({ url: 'https://example.com/' }).catch(() => undefined);
    await vi.waitFor(() => expect(createGuardProxy).toHaveBeenCalledTimes(1));
    const closing = backends.close();
    finishStart(proxy);
    await closing;
    await backends.close();
    await pendingFetch;

    expect(close).toHaveBeenCalledTimes(1);
  });

  it('retries starting the guard proxy after a failed attempt instead of caching the rejection', async () => {
    const proxy = {
      url: 'http://127.0.0.1:9',
      client: vi.fn(() => ({ server: 'http://127.0.0.1:9', username: 'u', password: 'p' })),
      sequence: () => 0,
      refusalsSince: () => [],
      close: vi.fn(async () => undefined)
    };
    const createGuardProxy = vi
      .fn()
      .mockRejectedValueOnce(new Error('listen EADDRINUSE'))
      .mockResolvedValueOnce(proxy);

    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, {
      networkGuard: offlineNetworkDeps().networkGuard,
      createGuardProxy
    });

    // The page isn't fetched; since #76 that's a failed page, not a thrown run.
    const first = await backends.fetchPage({ url: 'https://example.com/a' });
    expect(first).toMatchObject({ status: 'error', error: { code: 'FETCH_FAILED' } });
    expect(first.error?.message).toContain('listen EADDRINUSE');
    expect(createGuardProxy).toHaveBeenCalledTimes(1);

    await backends.fetchPage({ url: 'https://example.com/b' }).catch(() => undefined);
    expect(createGuardProxy).toHaveBeenCalledTimes(2);

    await backends.close();
    expect(createGuardProxy).toHaveBeenCalledTimes(2);
  });

  it('refuses to start a guard proxy after close', async () => {
    const createGuardProxy = vi.fn();
    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, {
      networkGuard: offlineNetworkDeps().networkGuard,
      createGuardProxy
    });

    await backends.close();
    await backends.fetchPage({ url: 'https://example.com/' }).catch(() => undefined);

    expect(createGuardProxy).not.toHaveBeenCalled();
  });
});

describe('backend factory failure-aware fallback (#55)', () => {
  const ok = (backend: string) => async () => ({ status: 'ok' as const, results: [{ title: 't', url: 'https://r.test/', snippet: '' }], metadata: { backend, cacheHit: false } });
  const failing = (backend: string, kind: string) =>
    vi.fn(async () => ({ status: 'error' as const, results: [], metadata: { backend, cacheHit: false }, error: { code: 'X', message: `${backend} ${kind}`, failure: { kind } } }));

  it('cools a rate-limited primary down across calls and uses the fallback meanwhile', async () => {
    const brave = failing('brave', 'rate_limited');
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'brave', fallback: 'duckduckgo' } },
      { ...offlineNetworkDeps(), createBraveSearch: () => brave as any, createDuckDuckGoSearch: () => ok('duckduckgo') as any }
    );

    await backends.search({ query: 'a' });
    const second = await backends.search({ query: 'b' });

    expect(brave).toHaveBeenCalledTimes(1);
    expect(second.status).toBe('ok');
    expect(second.metadata.attempts?.[0]).toMatchObject({ backend: 'brave', outcome: 'skipped', skipReason: 'cooling_down', failure: { kind: 'rate_limited' } });
  });

  it('a new backend set starts with fresh provider health', async () => {
    const make = () =>
      createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'brave', fallback: 'duckduckgo' } },
        { ...offlineNetworkDeps(), createBraveSearch: () => failing('brave', 'auth_failed') as any, createDuckDuckGoSearch: () => ok('duckduckgo') as any }
      );
    await make().search({ query: 'a' });
    const fresh = await make().search({ query: 'a' });
    expect(fresh.metadata.attempts?.[0]).toMatchObject({ backend: 'brave', outcome: 'failed' });
  });

  it('gives keyless Tavily its own health key', async () => {
    const tavilyCalls: string[] = [];
    const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, {
      ...offlineNetworkDeps(),
      createDuckDuckGoSearch: () => failing('duckduckgo', 'blocked') as any,
      createTavilySearch: (options: any) => {
        tavilyCalls.push(options.keyless ? 'keyless' : 'keyed');
        return ok('tavily') as any;
      }
    });
    const result = await backends.search({ query: 'q' });
    expect(tavilyCalls).toEqual(['keyless']);
    expect(result.metadata.coverage?.partial).toBe(true);
  });

  it('keeps Firecrawl search health apart from Firecrawl fetch health', async () => {
    const firecrawlPage = vi.fn(async (url: string) => ({
      status: 'ok' as const, url, title: 'Example', content: 'page text', metadata: { method: 'firecrawl' as const, cacheHit: false }
    }));
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'firecrawl' }, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002' } },
      { ...offlineNetworkDeps(), createFirecrawlSearch: () => failing('firecrawl', 'auth_failed') as any, createFirecrawlFetch: () => firecrawlPage as any }
    );
    await backends.search({ query: 'a' });
    await backends.fetchPage({ url: 'https://example.com/' });
    expect(firecrawlPage).toHaveBeenCalledTimes(1);
  });

  it('never falls back or retries when the shared proxy config is invalid (config_global)', async () => {
    const backends = createBackendSet({ ...DEFAULT_BACKEND_CONFIG, proxy: { url: 'htttp://bad' } }, offlineNetworkDeps());
    const search = await backends.search({ query: 'q' });
    const page = await backends.fetchPage({ url: 'https://example.com/' });
    const headless = await backends.headlessFetch({ url: 'https://example.com/' });
    for (const result of [search, page, headless]) {
      expect(result.error?.failure?.kind).toBe('config_global');
    }
  });

  it('marks a missing SearXNG base URL and Firecrawl base URL as not_configured', async () => {
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'searxng' }, fetch: { provider: 'firecrawl' } },
      offlineNetworkDeps()
    );
    const search = await backends.search({ query: 'q' });
    expect(search.metadata.attempts?.[0]?.failure?.kind).toBe('not_configured');
  });

  it('never hands a guard-refused page to Firecrawl or the http fallback', async () => {
    const firecrawl = vi.fn();
    const httpPage = vi.fn();
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, fetch: { provider: 'firecrawl', baseUrl: 'http://127.0.0.1:3002', fallback: 'http' } },
      {
        ...offlineNetworkDeps(),
        createFirecrawlFetch: vi.fn(() => firecrawl) as any,
        createHttpFetch: vi.fn(() => httpPage) as any
      }
    );
    const result = await backends.fetchPage({ url: 'http://169.254.169.254/' });
    expect(result.error?.failure?.kind).toBe('guard_refused');
    expect(firecrawl).not.toHaveBeenCalled();
    expect(httpPage).not.toHaveBeenCalled();
  });
  it('retries a 200 whose body connection drops mid-read exactly once (Brave)', async () => {
    const original = process.env.PI_WEB_AGENT_BRAVE_API_KEY;
    process.env.PI_WEB_AGENT_BRAVE_API_KEY = 'brave-key';
    try {
      const fetchImpl = vi.fn(async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"type":"search","web":{"res'));
              controller.error(new Error('ECONNRESET'));
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
      vi.stubGlobal('fetch', fetchImpl);
      const backends = createBackendSet({ ...DEFAULT_BACKEND_CONFIG, search: { provider: 'brave' } }, offlineNetworkDeps());
      const result = await backends.search({ query: 'q' });
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(result.metadata.attempts?.map((a) => a.outcome)).toEqual(['retried', 'failed']);
      expect(result.metadata.attempts?.[0]?.failure?.kind).toBe('transient');
    } finally {
      if (original === undefined) delete process.env.PI_WEB_AGENT_BRAVE_API_KEY;
      else process.env.PI_WEB_AGENT_BRAVE_API_KEY = original;
    }
  });

  it('retries a stalled fanout provider once through the policy', async () => {
    const stalled = vi.fn(() => new Promise<any>(() => undefined));
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'brave', fanout: { mode: 'on', providers: ['brave', 'exa'] } } },
      {
        ...offlineNetworkDeps(),
        fanoutTimeoutMs: 20,
        createBraveSearch: () => ok('brave') as any,
        createExaSearch: () => stalled as any
      }
    );
    const result = await backends.search({ query: 'q' });
    expect(stalled).toHaveBeenCalledTimes(2);
    expect(result.status).toBe('ok');
    expect(result.results).toHaveLength(1);
    expect(result.metadata.fanout?.outcomes?.[1]).toMatchObject({ provider: 'exa', outcome: 'failed', failure: { kind: 'transient' } });
  });

  it('carries search attempts into web_explore metadata and the verbose view only', async () => {
    const brave = failing('brave', 'rate_limited');
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'brave', fallback: 'duckduckgo' } },
      { ...offlineNetworkDeps(), createBraveSearch: () => brave as any, createDuckDuckGoSearch: () => ok('duckduckgo') as any }
    );
    await backends.search({ query: 'warm up the cooldown' });

    const workflow = createResearchWorkflow({
      search: backends.search,
      fetchPage: async ({ url }) => ({
        status: 'ok',
        url,
        content: { title: 'Docs', text: 'Useful documentation text about the topic. '.repeat(20) },
        metadata: { method: 'http', cacheHit: false }
      }),
      headlessFetch: async ({ url }) => ({ status: 'error', url, metadata: { method: 'headless', cacheHit: false } })
    });
    const result = await createWebExploreTool({ explore: workflow })({ query: 'topic docs' });

    expect(result.metadata?.attempts).toEqual(
      expect.arrayContaining([expect.objectContaining({ backend: 'brave', outcome: 'skipped', skipReason: 'cooling_down' })])
    );
    expect(result.presentation.views.verbose).toContain('brave: skipped [cooling_down] (rate_limited)');
    expect(result.presentation.views.compact).not.toContain('cooling_down');
    expect(result.presentation.views.preview ?? '').not.toContain('cooling_down');
    const modelFacing = JSON.stringify({ findings: result.findings, sources: result.sources, caveat: result.caveat, error: result.error });
    expect(modelFacing).not.toContain('cooling_down');
    expect(modelFacing).not.toContain('skipped');
  });

  it('carries fetch attempts from search results and direct URLs into web_explore verbose only', async () => {
    const page = '<html><head><title>Docs</title></head><body><article><p>' + 'Useful documentation text about the topic. '.repeat(20) + '</p></article></body></html>';
    const firecrawl = vi.fn(async (url: string) => ({
      status: 'error' as const,
      url,
      metadata: { method: 'firecrawl' as const, cacheHit: false },
      error: { code: 'FETCH_FAILED', message: 'Firecrawl scrape failed: HTTP 503', failure: { kind: 'transient' as const, httpStatus: 503 } }
    }));
    const make = () =>
      createBackendSet(
        { ...DEFAULT_BACKEND_CONFIG, fetch: { provider: 'firecrawl', baseUrl: 'http://127.0.0.1:3002', fallback: 'http' } },
        {
          ...offlineNetworkDeps(),
          createModelFetch: () =>
            (async () => new Response(page, { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch,
          createFirecrawlFetch: vi.fn(() => firecrawl) as any,
          createDuckDuckGoSearch: () => ok('duckduckgo') as any
        }
      );

    for (const query of ['topic docs', 'read https://docs.example.test/page']) {
      const backends = make();
      const workflow = createResearchWorkflow({
        search: backends.search,
        fetchPage: backends.fetchPage,
        headlessFetch: async ({ url }) => ({ status: 'error', url, metadata: { method: 'headless', cacheHit: false } })
      });
      const result = await createWebExploreTool({ explore: workflow })({ query });

      expect(result.metadata?.attempts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ backend: 'firecrawl', outcome: 'retried' }),
          expect.objectContaining({ backend: 'firecrawl', outcome: 'failed' }),
          expect.objectContaining({ backend: 'http', outcome: 'results' })
        ])
      );
      expect(result.presentation.views.verbose).toContain('firecrawl: retried (transient)');
      const modelFacing = JSON.stringify({ findings: result.findings, sources: result.sources, caveat: result.caveat, error: result.error });
      expect(modelFacing).not.toContain('retried');
      expect(modelFacing).not.toContain('transient');
    }
  });

  it('credits each failed fanout provider with its own kind when keyless Tavily answers', async () => {
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, search: { provider: 'duckduckgo', fanout: { mode: 'on', providers: ['duckduckgo', 'brave', 'exa'] } } },
      {
        ...offlineNetworkDeps(),
        createDuckDuckGoSearch: () => failing('duckduckgo', 'blocked') as any,
        createBraveSearch: () => failing('brave', 'rate_limited') as any,
        createExaSearch: () => failing('exa', 'auth_failed') as any,
        createTavilySearch: () => ok('tavily') as any
      }
    );
    const result = await backends.search({ query: 'q' });
    expect(result.status).toBe('ok');
    expect(result.metadata.backend).toBe('tavily');
    expect(result.metadata.coverage?.unavailable).toEqual(
      expect.arrayContaining([
        { provider: 'duckduckgo', kind: 'blocked' },
        { provider: 'brave', kind: 'rate_limited' },
        { provider: 'exa', kind: 'auth_failed' }
      ])
    );
    expect(result.metadata.coverage?.unavailable).toHaveLength(3);
  });

  it('keeps the SearXNG base URL hint on a later, skipped call', async () => {
    const backends = createBackendSet({ ...DEFAULT_BACKEND_CONFIG, search: { provider: 'searxng' } }, offlineNetworkDeps());
    const first = await backends.search({ query: 'a' });
    const second = await backends.search({ query: 'b' });
    expect(first.error?.message).toContain('requires backends.search.baseUrl');
    expect(second.metadata.attempts?.[0]).toMatchObject({ outcome: 'skipped', detail: 'SearXNG search requires backends.search.baseUrl.' });
    expect(second.error?.message).toContain('requires backends.search.baseUrl');
  });

  // #59: Pi's AbortSignal has to make it all the way down to the fetch that
  // actually hits the network, through every wiring path in this file.
  describe('signal wiring (#59)', () => {
    it('hands the caller signal to DuckDuckGo html fetch', async () => {
      const controller = new AbortController();
      let capturedSignal: AbortSignal | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          capturedSignal = init?.signal ?? undefined;
          return new Promise<Response>(() => undefined);
        })
      );

      const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, offlineNetworkDeps());
      void backends.search({ query: 'docs', signal: controller.signal });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(capturedSignal).toBeDefined();
      expect(capturedSignal?.aborted).toBe(false);
      controller.abort();
      expect(capturedSignal?.aborted).toBe(true);
    });

    it('hands the caller signal to each provider under fanout', async () => {
      let sawSignal: AbortSignal | undefined;
      const duck = vi.fn(async ({ signal }: { signal?: AbortSignal }) => {
        sawSignal = signal;
        expect(signal?.aborted).toBe(false);
        return {
          status: 'ok' as const,
          results: [{ title: 't', url: 'https://a.com/x', snippet: 's' }],
          metadata: { backend: 'duckduckgo' as const, cacheHit: false }
        };
      });
      const backends = createBackendSet(
        { search: { provider: 'duckduckgo', fanout: { mode: 'on', providers: ['duckduckgo'] } }, fetch: { provider: 'http' }, headless: { provider: 'local-browser' } },
        { ...offlineNetworkDeps(), createDuckDuckGoSearch: () => duck }
      );

      const controller = new AbortController();
      const res = await backends.search({ query: 'q', signal: controller.signal });

      expect(res.status).toBe('ok');
      expect(duck).toHaveBeenCalledWith(expect.objectContaining({ query: 'q' }));
      // Fanout wraps the caller signal with its own per-provider timeout (AbortSignal.any),
      // so the provider doesn't get the exact same object, but it must still see the abort.
      expect(sawSignal?.aborted).toBe(false);
      controller.abort();
      expect(sawSignal?.aborted).toBe(true);
    });

    it('rejects search with an already-aborted signal', async () => {
      const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, offlineNetworkDeps());
      const controller = new AbortController();
      controller.abort();

      await expect(backends.search({ query: 'docs', signal: controller.signal })).rejects.toThrow('Operation aborted');
    });

    it('hands the caller signal to the http fetch', async () => {
      const controller = new AbortController();
      let capturedSignal: AbortSignal | undefined;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          capturedSignal = init?.signal ?? undefined;
          return new Promise<Response>(() => undefined);
        })
      );

      const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, offlineNetworkDeps());
      void backends.fetchPage({ url: 'https://example.com', signal: controller.signal });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(capturedSignal).toBeDefined();
      expect(capturedSignal?.aborted).toBe(false);
      controller.abort();
      expect(capturedSignal?.aborted).toBe(true);
    });

    it('hands the caller signal to firecrawl, and to the http fallback on weak extraction', async () => {
      const controller = new AbortController();
      const firecrawl = vi.fn(async (_url: string, _query?: string, signal?: AbortSignal) => {
        expect(signal).toBe(controller.signal);
        return {
          status: 'needs_headless' as const,
          url: 'https://example.com',
          metadata: { method: 'firecrawl' as const, cacheHit: false },
          error: { code: 'WEAK_EXTRACTION', message: 'weak' }
        };
      });
      const httpFallback = vi.fn(async ({ signal }: { url: string; query?: string; signal?: AbortSignal }) => {
        expect(signal).toBe(controller.signal);
        return {
          status: 'ok' as const,
          url: 'https://example.com',
          content: { text: 'HTTP content' },
          metadata: { method: 'http' as const, cacheHit: false }
        };
      });
      let createdFetchTools = 0;
      const createHttpFetch = (options?: { fetchPage?: (input: { url: string; query?: string; signal?: AbortSignal }) => Promise<any> }) => {
        const isHttpFallback = createdFetchTools++ === 0;
        return async ({ url, query, signal }: { url: string; query?: string; signal?: AbortSignal }) => {
          if (isHttpFallback) return httpFallback({ url, query, signal });
          return options!.fetchPage!({ url, query, signal });
        };
      };

      const backends = createBackendSet(
        { search: { provider: 'duckduckgo' }, fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002', fallback: 'http' }, headless: { provider: 'local-browser' } },
        { ...offlineNetworkDeps(), createFirecrawlFetch: () => firecrawl, createHttpFetch: createHttpFetch as never }
      );

      const result = await backends.fetchPage({ url: 'https://example.com', signal: controller.signal });
      expect(result.status).toBe('ok');
      expect(firecrawl).toHaveBeenCalledWith('https://example.com', undefined, controller.signal);
      expect(httpFallback).toHaveBeenCalledWith(expect.objectContaining({ signal: controller.signal }));
    });

    it('hands the caller signal to the headless fetcher', async () => {
      const controller = new AbortController();
      const headlessTool = vi.fn(async ({ url, signal }: { url: string; query?: string; signal?: AbortSignal }) => {
        expect(signal).toBe(controller.signal);
        return {
          status: 'ok' as const,
          url,
          content: { text: '' },
          metadata: { method: 'headless' as const, cacheHit: false }
        };
      });
      const createHeadlessFetch = vi.fn(() => headlessTool);
      const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, { ...offlineNetworkDeps(), createHeadlessFetch: createHeadlessFetch as never });

      await backends.headlessFetch({ url: 'https://example.com', signal: controller.signal });

      expect(headlessTool).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://example.com', signal: controller.signal }));
    });

    it('rejects fetchPage with an already-aborted signal (withTargetGuard)', async () => {
      const backends = createBackendSet(DEFAULT_BACKEND_CONFIG, offlineNetworkDeps());
      const controller = new AbortController();
      controller.abort();

      await expect(backends.fetchPage({ url: 'https://example.com', signal: controller.signal })).rejects.toThrow('Operation aborted');
    });
  });
});

describe('cancelling through the real guard proxy (#59)', () => {
  it('closes the upstream tunnel when a page fetch is cancelled mid-CONNECT', async () => {
    // Real guard proxy and real undici, chained to an upstream proxy that takes
    // the CONNECT and never answers. The fake lookup keeps DNS offline.
    const upstream = await startSilentUpstream();
    const backends = createBackendSet(
      { ...DEFAULT_BACKEND_CONFIG, proxy: { url: `http://127.0.0.1:${upstream.port}` } },
      { networkGuard: offlineNetworkDeps().networkGuard, policy: { sleep: async () => undefined, random: () => 0 } }
    );
    try {
      const controller = new AbortController();
      const pending = backends.fetchPage({ url: 'https://ok.test:9443/', signal: controller.signal });
      pending.catch(() => undefined);

      await upstream.sawConnect;
      controller.abort();

      await expect(pending).rejects.toThrow('Operation aborted');
      await Promise.race([
        upstream.closed,
        new Promise((_, reject) => setTimeout(() => reject(new Error('upstream socket did not close within 1s')), 1000))
      ]);
    } finally {
      await backends.close();
      await upstream.close();
    }
  });
});

it('uses the live target verdict for an unresolved stored destination', async () => {
  const networkGuard = createNetworkGuard({}, { lookup: async () => { throw Error('DNS timeout'); } });
  const backend = createBackendSet(DEFAULT_BACKEND_CONFIG, { ...offlineNetworkDeps(), networkGuard });
  try {
    await expect(backend.checkStoredUrl!('https://example.org/a')).resolves.toBeUndefined();
  } finally { await backend.close?.(); }
});
