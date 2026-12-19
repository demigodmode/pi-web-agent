import { captures } from '../cache/page-store.js';
import { createFirecrawlFetcher } from '../fetch/firecrawl-fetch.js';
import { createHttpFetcher } from '../fetch/http-fetch.js';
import { createProxyFetch, resolveProxyCredentials } from '../fetch/proxy-fetch.js';
import { headlessFetch } from '../fetch/headless-fetch.js';
import { isRedditUrl, redditBlockedError } from '../fetch/reddit.js';
import { isBotCheckContent } from '../extract/bot-check.js';
import type { BrowserResolutionResult } from '../fetch/browser-resolution.js';
import { createGuardedFetch } from '../fetch/guarded-fetch.js';
import { startGuardProxy, type GuardProxy, type GuardProxyOptions } from '../fetch/guard-proxy.js';
import { createGuardProxyFetch, type GuardProxyFetch } from '../fetch/guard-proxy-fetch.js';
import { createNetworkGuard, findGuardError, type NetworkGuard } from '../fetch/network-guard.js';
import { createBraveSearchTool } from '../search/brave.js';
import { createYouComSearchTool } from '../search/youcom.js';
import { fetchDuckDuckGoHtml } from '../search/duckduckgo.js';
import { createExaSearchTool } from '../search/exa.js';
import { createParallelSearchTool } from '../search/parallel.js';
import { createKeenableSearchTool } from '../search/keenable.js';
import { createContextSearchTool } from '../search/context.js';
import { createFirecrawlSearchTool } from '../search/firecrawl.js';
import { createTavilySearchTool } from '../search/tavily.js';
import { createSearxngSearchTool } from '../search/searxng.js';
import { createGoogleSerpSearchTool } from '../search/google-serp.js';
import { createDegoogSearchTool } from '../search/degoog.js';
import { createFanoutSearch, FANOUT_PROVIDER_TIMEOUT_MS, withCallTimeout } from '../search/fanout.js';
import { chainSearch, withFetchPolicy, withSearchPolicy, type PolicyDeps } from './fallback-policy.js';
import { createProviderHealth, type ProviderHealth } from './provider-health.js';
import { buildFetchPresentation } from '../presentation/fetch-presentation.js';
import { buildSearchPresentation } from '../presentation/search-presentation.js';
import { createWebFetchHeadlessTool } from '../tools/web-fetch-headless.js';
import { createWebFetchTool } from '../tools/web-fetch.js';
import { createWebSearchTool } from '../tools/web-search.js';
import type { ResearchFetchInput, SearchInput, SearchProviderName, WebFetchHeadlessResponse, WebFetchResponse, WebSearchResponse } from '../types.js';
import { DEFAULT_BACKEND_CONFIG, isValidProxyUrl, resolveSearchBaseUrl, stripProxyCredentials, type BackendConfig, type ProxyConfig, usableSearchProviders } from './config.js';
import { createSpecialContentResolver } from '../readers/resolver.js';
import { throwIfAborted } from '../abort.js';
import { createGithubReader } from '../readers/github-reader.js';
import { createPdfReader } from '../readers/pdf-reader.js';
import { createYoutubeReader } from '../readers/youtube-reader.js';
import { productionGitEnv, proxyUrlForGit, type GitEnv } from '../repo/git-runner.js';
import { resolveGithubToken, type GithubToken } from '../repo/repo-auth.js';
import type { RepoCache } from '../repo/repo-cache.js';
import { researchRepo, type RepoResearchInput, type RepoResearchResult } from '../repo/repo-research.js';

export type BackendSet = {
  search: (input: SearchInput) => Promise<WebSearchResponse>;
  checkStoredUrl?: (url: string) => Promise<void>;
  fetchPage: (input: ResearchFetchInput) => Promise<WebFetchResponse>;
  headlessFetch: (input: ResearchFetchInput) => Promise<WebFetchHeadlessResponse>;
  /** Typed GitHub repo URLs (#72). Only there when the extension handed over its repo cache. */
  researchRepo?: (input: RepoResearchInput) => Promise<RepoResearchResult>;
  /** Releases the guard proxy and its agents. Idempotent; never starts the proxy. */
  close: () => Promise<void>;
};

export type BackendFactoryDeps = {
  createDuckDuckGoSearch?: typeof createWebSearchTool;
  createSearxngSearch?: typeof createSearxngSearchTool;
  createBraveSearch?: typeof createBraveSearchTool;
  createYouComSearch?: typeof createYouComSearchTool;
  createExaSearch?: typeof createExaSearchTool;
  createContextSearch?: typeof createContextSearchTool;
  createParallelSearch?: typeof createParallelSearchTool;
  createTavilySearch?: typeof createTavilySearchTool;
  createKeenableSearch?: typeof createKeenableSearchTool;
  createFirecrawlSearch?: typeof createFirecrawlSearchTool;
  createGoogleSerpSearch?: typeof createGoogleSerpSearchTool;
  createDegoogSearch?: typeof createDegoogSearchTool;
  createHttpFetch?: typeof createWebFetchTool;
  createFirecrawlFetch?: typeof createFirecrawlFetcher;
  createHeadlessFetch?: typeof createWebFetchHeadlessTool;
  createProxyFetch?: (proxy: ProxyConfig) => typeof fetch;
  networkGuard?: NetworkGuard;
  /** Test seam: the fetch used for model-chosen URLs, before redirect handling. */
  createModelFetch?: (guard: NetworkGuard) => typeof fetch;
  createGuardProxy?: (options: GuardProxyOptions) => Promise<GuardProxy>;
  providerHealth?: ProviderHealth;
  /** Test seam for the retry sleep, jitter, and clock. */
  policy?: Omit<PolicyDeps, 'health'>;
  /** Test seam for the per-call fanout provider timeout. */
  fanoutTimeoutMs?: number;
  /** The extension's repo cache (#72). Without it, repo URLs keep going to the README reader. */
  repoCache?: RepoCache;
  resolveGithubToken?: () => Promise<GithubToken>;
  /** Test seam: git settings for repo research (fixture transport). */
  repoGitEnv?: GitEnv;
  /** Test seam: the fetch used for GitHub API metadata. */
  repoApiFetch?: typeof fetch;
  /** Test seams for the headless browser: detection and launch. */
  resolveBrowser?: (options?: { configuredPath?: string }) => Promise<BrowserResolutionResult>;
  launchBrowser?: HeadlessFetchOptions['launchBrowser'];
};

type HeadlessFetchOptions = NonNullable<Parameters<typeof headlessFetch>[1]>;

/** A selected endpoint-backed provider with no endpoint: instead of throwing, it reports the gap once. */
function invalidConfiguredSearch(backend: SearchProviderName, message: string) {
  return async function search() {
    const result: WebSearchResponse = {
      status: 'error',
      results: [],
      metadata: { backend, cacheHit: false },
      error: {
        code: 'BACKEND_CONFIG_INVALID',
        message,
        failure: { kind: 'not_configured' }
      }
    };

    return { ...result, presentation: buildSearchPresentation(result) };
  };
}

function invalidSearxngSearch() {
  return invalidConfiguredSearch('searxng', 'SearXNG search requires backends.search.baseUrl.');
}

function invalidGoogleSerpSearch() {
  return invalidConfiguredSearch('google-serp', 'Google SERP search requires backends.search.baseUrl.');
}

function invalidDegoogSearch() {
  return invalidConfiguredSearch('degoog', 'Degoog search requires backends.search.baseUrl.');
}

function invalidFirecrawlFetch() {
  return async function fetchPage(url: string): Promise<WebFetchResponse> {
    const result: WebFetchResponse = {
      status: 'error',
      url,
      metadata: { method: 'firecrawl', cacheHit: false },
      error: {
        code: 'BACKEND_CONFIG_INVALID',
        message: 'Firecrawl fetch requires backends.fetch.baseUrl.',
        failure: { kind: 'not_configured' }
      }
    };

    return { ...result, presentation: buildFetchPresentation(result) };
  };
}

/**
 * Reddit pages (#149) fail here with the same error on every backend. Nothing is requested
 * and nothing escalates to headless, so the agent doesn't launch a browser for a 403.
 */
function redditBlocked(url: string, method: 'http' | 'firecrawl'): WebFetchResponse {
  const result: WebFetchResponse = {
    status: 'error',
    url,
    metadata: { method, cacheHit: false },
    error: redditBlockedError()
  };
  return { ...result, presentation: buildFetchPresentation(result) };
}

/**
 * Checks the target URL before dispatching to the http fetcher, a content
 * reader, or Firecrawl. Doing it here means a private URL is refused once, in
 * one place, and never reaches Firecrawl or its http fallback (#53).
 */
function withTargetGuard(
  fetchPage: BackendSet['fetchPage'],
  guard: NetworkGuard,
  method: 'http' | 'firecrawl'
): BackendSet['fetchPage'] {
  return async (input) => {
    try {
      await guard.assertUrlAllowed(input.url);
    } catch (error) {
      const blocked = findGuardError(error);
      if (!blocked) throw error;
      const result: WebFetchResponse = {
        status: 'error',
        url: input.url,
        metadata: { method, cacheHit: false },
        error: { code: blocked.code, message: blocked.message, failure: { kind: 'guard_refused' } }
      };
      return { ...result, presentation: buildFetchPresentation(result) };
    }
    // The address lookup can take a while; don't start the fetch if the run was cancelled meanwhile.
    throwIfAborted(input.signal);
    const response = await fetchPage(input);
    const capture = response.content && captures.get(response.content);
    if (capture) capture.checkedUrl = input.url;
    return response;
  };
}

export function createBackendSet(
  config: BackendConfig = DEFAULT_BACKEND_CONFIG,
  deps: BackendFactoryDeps = {}
): BackendSet {
  const createDuckDuckGoSearch = deps.createDuckDuckGoSearch ?? createWebSearchTool;
  const createSearxngSearch = deps.createSearxngSearch ?? createSearxngSearchTool;
  const createBraveSearch = deps.createBraveSearch ?? createBraveSearchTool;
  const createYouComSearch = deps.createYouComSearch ?? createYouComSearchTool;
  const createExaSearch = deps.createExaSearch ?? createExaSearchTool;
  const createContextSearch = deps.createContextSearch ?? createContextSearchTool;
  const createParallelSearch = deps.createParallelSearch ?? createParallelSearchTool;
  const createTavilySearch = deps.createTavilySearch ?? createTavilySearchTool;
  const createKeenableSearch = deps.createKeenableSearch ?? createKeenableSearchTool;
  const createFirecrawlSearch = deps.createFirecrawlSearch ?? createFirecrawlSearchTool;
  const createGoogleSerpSearch = deps.createGoogleSerpSearch ?? createGoogleSerpSearchTool;
  const createDegoogSearch = deps.createDegoogSearch ?? createDegoogSearchTool;
  const createHttpFetch = deps.createHttpFetch ?? createWebFetchTool;
  const createFirecrawlFetch = deps.createFirecrawlFetch ?? createFirecrawlFetcher;
  const createHeadlessFetch = deps.createHeadlessFetch ?? createWebFetchHeadlessTool;
  const makeProxyFetch = deps.createProxyFetch ?? createProxyFetch;

  // A blank url is the "disable proxy" marker: treat it as no proxy at all.
  const proxy = config.proxy && config.proxy.url.trim() !== '' ? config.proxy : undefined;

  // A configured proxy whose url fails validation must not be silently ignored
  // — that would send traffic direct to the websites. Every request errors out
  // instead. No connectivity check is needed: the url itself is the problem.
  if (proxy && !isValidProxyUrl(proxy.url)) {
    const message =
      'backends.proxy.url is not a valid http or https URL. ' +
      'Web requests are blocked until it is fixed; set backends.proxy.url to "" to disable the proxy.';
    return {
      search: async () => {
        const result: WebSearchResponse = {
          status: 'error',
          results: [],
          metadata: { backend: config.search.provider, cacheHit: false },
          error: { code: 'BACKEND_CONFIG_INVALID', message, failure: { kind: 'config_global' } }
        };
        return { ...result, presentation: buildSearchPresentation(result) };
      },
      fetchPage: async ({ url }) => {
        const result: WebFetchResponse = {
          status: 'error',
          url,
          metadata: { method: 'http', cacheHit: false },
          error: { code: 'BACKEND_CONFIG_INVALID', message, failure: { kind: 'config_global' } }
        };
        return { ...result, presentation: buildFetchPresentation(result) };
      },
      headlessFetch: async ({ url }) => {
        const result: WebFetchHeadlessResponse = {
          status: 'error',
          url,
          metadata: { method: 'headless', cacheHit: false },
          error: { code: 'BACKEND_CONFIG_INVALID', message, failure: { kind: 'config_global' } }
        };
        return { ...result, presentation: buildFetchPresentation(result) };
      },
      ...(deps.repoCache
        ? {
            researchRepo: async (): Promise<RepoResearchResult> => ({
              ok: false,
              error: { code: 'BACKEND_CONFIG_INVALID', message, failure: { kind: 'config_global' } }
            })
          }
        : {}),
      close: async () => undefined
    };
  }

  // When a proxy is configured, every outbound HTTP request goes through it.
  // User-configured endpoints use fetchImpl directly; model-chosen fetches and
  // the headless browser reach it through the guard proxy below.
  const fetchImpl: typeof fetch = proxy ? makeProxyFetch(proxy) : fetch;
  const proxyCredentials = proxy ? resolveProxyCredentials(proxy) : undefined;

  // Model-chosen URLs only. Search APIs and the configured SearXNG/Firecrawl
  // endpoints keep using fetchImpl: the user typed those (#53).
  const networkGuard = deps.networkGuard ?? createNetworkGuard({ allowRanges: config.network?.allowRanges ?? [] });

  // One guard proxy per backend set, started on first use. It is the single
  // place the address policy is enforced, for Node fetches and the browser,
  // and it chains to the user's upstream proxy itself.
  let guardProxy: Promise<GuardProxy> | undefined;
  let isClosed = false;
  const getGuardProxy = () => {
    if (isClosed) return Promise.reject(new Error('Backend set is closed.'));
    if (guardProxy) return guardProxy;
    const started = (deps.createGuardProxy ?? startGuardProxy)({
      guard: networkGuard,
      ...(proxy
        ? {
            upstream: {
              url: stripProxyCredentials(proxy.url),
              ...(proxyCredentials?.username !== undefined ? { username: proxyCredentials.username } : {}),
              ...(proxyCredentials?.password !== undefined ? { password: proxyCredentials.password } : {})
            }
          }
        : {}),
      trustProxyDns: config.network?.trustProxyDns === true
    });
    guardProxy = started;
    // A failed start should not stick around for the rest of the backend
    // set's life: clear it so the next call tries again, unless a newer
    // attempt has already replaced it.
    started.catch(() => {
      if (guardProxy === started) guardProxy = undefined;
    });
    return started;
  };

  const modelFetch: typeof fetch | GuardProxyFetch = deps.createModelFetch
    ? deps.createModelFetch(networkGuard)
    : createGuardProxyFetch(getGuardProxy);
  // Every model-chosen request (pages, readers) refuses a hop into Reddit before it is sent (#149).
  const targetFetch = createGuardedFetch(modelFetch, networkGuard, { refuse: (url) => (isRedditUrl(url) ? redditBlockedError() : undefined) });

  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      isClosed = true;
      if ('close' in modelFetch) await (modelFetch as GuardProxyFetch).close();
      if (guardProxy) {
        const started = await guardProxy.catch(() => undefined);
        await started?.close().catch(() => undefined);
      }
    })());

  // One health state per backend set: a rebuilt set (config change) starts fresh.
  const policyDeps: PolicyDeps = { health: deps.providerHealth ?? createProviderHealth(deps.policy?.now ? { now: deps.policy.now } : {}), ...deps.policy };
  const guarded = (name: SearchProviderName, search: BackendSet['search'], healthKey?: string) =>
    withSearchPolicy(name, search, policyDeps, healthKey ?? (name === 'firecrawl' ? 'firecrawl-search' : name));

  const createDuckDuckGo = () =>
    createDuckDuckGoSearch({ searchHtml: (query, signal) => fetchDuckDuckGoHtml(query, { fetchImpl, signal }) });

  function buildProviderSearch(name: SearchProviderName): BackendSet['search'] {
    switch (name) {
      case 'searxng': {
        const baseUrl = resolveSearchBaseUrl(config.search, 'searxng');
        return baseUrl
          ? createSearxngSearch({ baseUrl, options: config.search.options, fetchImpl })
          : invalidSearxngSearch();
      }
      case 'brave':
        return createBraveSearch({ apiKey: process.env.PI_WEB_AGENT_BRAVE_API_KEY, fetchImpl });
      case 'youcom':
        return createYouComSearch({ apiKey: process.env.YDC_API_KEY, fetchImpl });
      case 'exa':
        return createExaSearch({ apiKey: process.env.EXA_API_KEY, fetchImpl });
      case 'context':
        return createContextSearch({ apiKey: process.env.CONTEXT_DEV_API_KEY, fetchImpl });
      case 'parallel':
        return createParallelSearch({ fetchImpl });
      case 'tavily':
        return createTavilySearch({ apiKey: process.env.TAVILY_API_KEY, fetchImpl });
      case 'keenable':
        return createKeenableSearch({ apiKey: process.env.KEENABLE_API_KEY, fetchImpl });
      case 'firecrawl':
        return createFirecrawlSearch({ apiKey: process.env.PI_WEB_AGENT_FIRECRAWL_API_KEY, fetchImpl });
      case 'google-serp': {
        // Each endpoint-backed provider resolves its own URL, so a fanout set can never
        // point one provider at another's endpoint (or send it the other's key).
        const baseUrl = resolveSearchBaseUrl(config.search, 'google-serp');
        return baseUrl
          ? createGoogleSerpSearch({
              baseUrl,
              apiKey: process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY,
              ...(config.search.keyHeader !== undefined ? { keyHeader: config.search.keyHeader } : {}),
              fetchImpl
            })
          : invalidGoogleSerpSearch();
      }
      case 'degoog': {
        const baseUrl = resolveSearchBaseUrl(config.search, 'degoog');
        return baseUrl
          ? createDegoogSearch({ baseUrl, apiKey: process.env.PI_WEB_AGENT_DEGOOG_API_KEY, fetchImpl })
          : invalidDegoogSearch();
      }
      case 'duckduckgo':
      default:
        return createDuckDuckGo();
    }
  }

  const primarySearch = guarded(config.search.provider, buildProviderSearch(config.search.provider));
  const chain: BackendSet['search'][] = [primarySearch];
  if (config.search.provider !== 'duckduckgo' && config.search.fallback === 'duckduckgo') {
    chain.push(guarded('duckduckgo', createDuckDuckGo()));
  }
  let search: BackendSet['search'] = chainSearch(chain, policyDeps);

  const fanoutConfig = config.search.fanout;
  if (fanoutConfig && fanoutConfig.mode !== 'off') {
    const baseNames =
      fanoutConfig.providers && fanoutConfig.providers.length > 0
        ? fanoutConfig.providers
        : usableSearchProviders(config.search);
    // A configured DuckDuckGo fallback must still be honored under fanout: fold it into the set.
    const providerNames =
      config.search.fallback === 'duckduckgo' && !baseNames.includes('duckduckgo')
        ? [...baseNames, 'duckduckgo' as SearchProviderName]
        : baseNames;
    const ordered = [config.search.provider, ...providerNames.filter((n) => n !== config.search.provider)].filter(
      (n, i, arr) => arr.indexOf(n) === i
    );
    const timeoutMs = deps.fanoutTimeoutMs ?? FANOUT_PROVIDER_TIMEOUT_MS;
    search = createFanoutSearch({
      // The timeout sits inside the policy so a stalled provider gets its one transient retry.
      providers: ordered.map((name) => ({ name, search: guarded(name, withCallTimeout(buildProviderSearch(name), timeoutMs, name)) })),
      mode: fanoutConfig.mode,
      timeoutMs
    });
  }

  // Keep the keyless Tavily safety net for the no-key DuckDuckGo default, even under fanout —
  // it wraps whatever search ended up being (plain DDG or the fanout set) so a total failure
  // still has somewhere to go. Opt out with PI_WEB_AGENT_DISABLE_KEYLESS_FALLBACK=1.
  const keylessFallbackDisabled = process.env.PI_WEB_AGENT_DISABLE_KEYLESS_FALLBACK === '1';
  const usingDuckDuckGoDefault =
    config.search.provider === 'duckduckgo' || !config.search.provider;
  if (usingDuckDuckGoDefault && !keylessFallbackDisabled) {
    // chainSearch only falls back on non-terminal failures, so a terminal result or bad_request never reaches keyless Tavily.
    search = chainSearch([search, guarded('tavily', createTavilySearch({ keyless: true, fetchImpl }), 'tavily-keyless')], policyDeps);
  }

  const httpFetcher = createHttpFetcher({ fetchImpl: targetFetch });
  const httpFetch = createHttpFetch({ fetchPage: ({ url, query, signal }) => httpFetcher(url, query, signal) });
  const firecrawlFetcher = config.fetch.baseUrl
    ? createFirecrawlFetch({
        baseUrl: config.fetch.baseUrl,
        apiKey: config.fetch.apiKey ?? process.env.PI_WEB_AGENT_FIRECRAWL_API_KEY,
        options: config.fetch.options,
        fetchImpl
      })
    : invalidFirecrawlFetch();
  const firecrawlPage = config.fetch.provider === 'firecrawl'
    ? createHttpFetch({ fetchPage: ({ url, query, signal }) => firecrawlFetcher(url, query, signal) })
    : undefined;
  const fetchPage: BackendSet['fetchPage'] = firecrawlPage
    ? withFetchPolicy(firecrawlPage, config.fetch.fallback === 'http' ? httpFetch : undefined, policyDeps)
    : httpFetch;
  // Reddit (#149): Firecrawl gets one request, with no retry, no HTTP fallback and no headless,
  // and nothing is recorded in its health. A Firecrawl that is already cooling down or disabled
  // isn't called. Anything other than a real page becomes the Reddit error. Plain HTTP refuses
  // without a request.
  const redditPage: BackendSet['fetchPage'] = firecrawlPage
    ? withTargetGuard(async (input) => {
        if (policyDeps.health.get('firecrawl').state !== 'available') return redditBlocked(input.url, 'firecrawl');
        const result = await firecrawlPage(input);
        if (result.status !== 'ok' || !result.content || isBotCheckContent(result.content)) {
          return redditBlocked(input.url, 'firecrawl');
        }
        return result;
      }, networkGuard, 'firecrawl')
    : async ({ url }) => redditBlocked(url, 'http');

  const fetchPageWithReaders = createSpecialContentResolver({
    readers: [
      createGithubReader({ fetchImpl: targetFetch, resolveToken: deps.resolveGithubToken ?? (() => resolveGithubToken()) }),
      createPdfReader({ fetchImpl: targetFetch }),
      createYoutubeReader({ fetchImpl: targetFetch })
    ],
    fallback: fetchPage
  });

  const headlessPage = ({ url, query, signal }: ResearchFetchInput) =>
    headlessFetch(url, {
      query,
      signal,
      guard: networkGuard,
      guardProxy: getGuardProxy,
      configuredPath: config.headless.executablePath,
      ...(deps.resolveBrowser ? { resolveBrowser: deps.resolveBrowser } : {}),
      ...(deps.launchBrowser ? { launchBrowser: deps.launchBrowser } : {})
    });

  const repoCache = deps.repoCache;
  const repoResearch = repoCache
    ? ({ url, query, signal }: RepoResearchInput) =>
        researchRepo(url, { query, signal }, {
          fetchImpl: deps.repoApiFetch ?? targetFetch,
          cache: repoCache,
          git: deps.repoGitEnv ?? productionGitEnv({ proxyUrl: proxy ? proxyUrlForGit(proxy) : undefined }),
          resolveToken: deps.resolveGithubToken ?? (() => resolveGithubToken())
        })
    : undefined;

  const guardedPage = withTargetGuard(fetchPageWithReaders, networkGuard, config.fetch.provider === 'firecrawl' ? 'firecrawl' : 'http');
  return {
    search,
    checkStoredUrl: url => networkGuard.assertUrlAllowed(url),
    // Reddit is checked before the guard so a refused page costs no DNS lookup either.
    fetchPage: async (input) => (isRedditUrl(input.url) ? redditPage(input) : guardedPage(input)),
    headlessFetch: createHeadlessFetch({ fetchPage: headlessPage }),
    ...(repoResearch ? { researchRepo: repoResearch } : {}),
    close
  };
}
