import { resolveSearchBaseUrl, type BackendConfig, type FirecrawlOptions, type SearxngOptions } from './config.js';
import { BROWSER_PATH_CONFIG_KEY, BROWSER_PATH_ENV, type BrowserResolutionResult } from '../fetch/browser-resolution.js';
import { classifyEnvelopeFailure } from './provider-failure.js';
import { credentialEnvValues, describeTransportError, redactSecrets } from './transport-error.js';
import { createParallelSearchTool } from '../search/parallel.js';
import { createKeenableSearchTool } from '../search/keenable.js';
import { createContextSearchTool } from '../search/context.js';
import { createFirecrawlSearchTool } from '../search/firecrawl.js';
import { normalizeYouComResults, YOUCOM_SEARCH_URL } from '../search/youcom.js';
import { allEnginesFailed, DEGOOG_API_KEY_ENV, degoogApiUrl, degoogHeaders, describeEngineFailures, engineTimingsOf } from '../search/degoog.js';

function withTimeout(timeoutMs: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  return { signal: controller.signal, done: () => clearTimeout(timeout) };
}

function message(error: unknown, extraSecrets: readonly (string | undefined)[] = []) {
  return describeTransportError(error, [...credentialEnvValues(), ...extraSecrets]);
}

function braveDoctorUrl() {
  const url = new URL('https://api.search.brave.com/res/v1/web/search');
  url.searchParams.set('q', 'pi-web-agent-doctor');
  url.searchParams.set('count', '1');
  return url.toString();
}

function youcomDoctorBody() {
  return JSON.stringify({ query: 'pi-web-agent-doctor', count: 1 });
}

function exaDoctorBody() {
  return JSON.stringify({ query: 'pi-web-agent-doctor', numResults: 1 });
}

function tavilyDoctorBody() {
  return JSON.stringify({ query: 'pi-web-agent-doctor', max_results: 1 });
}

function googleSerpDoctorBody() {
  return JSON.stringify({ q: 'pi-web-agent-doctor', num: 1 });
}

function searxngDoctorUrl(baseUrl: string, options: SearxngOptions = {}) {
  const url = new URL('search', baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  url.searchParams.set('q', 'pi-web-agent-doctor');
  url.searchParams.set('format', 'json');
  if (options.categories?.length) url.searchParams.set('categories', options.categories.join(','));
  if (options.language) url.searchParams.set('language', options.language);
  if (options.safesearch !== undefined) url.searchParams.set('safesearch', String(options.safesearch));
  return url.toString();
}

type DegoogEngine = { id?: unknown; searchTypes?: unknown; origin?: { kind?: unknown } | null };

/** Installed engines that search the web, leaving out the builtin core engine. */
function isWebEngine(engine: unknown): boolean {
  const e = engine as DegoogEngine | null;
  return !!e && e.origin?.kind !== 'core' && Array.isArray(e.searchTypes) && e.searchTypes.includes('web');
}

/** Engine checks first, then one probe search. A failed engines request skips the probe. */
async function degoogDoctorLines(baseUrl: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<string[]> {
  const headers = degoogHeaders(process.env[DEGOOG_API_KEY_ENV]);
  const lines: string[] = [];

  let engines: unknown[] = [];
  let defaults: Record<string, unknown> = {};
  const enginesTimeout = withTimeout(timeoutMs);
  try {
    const response = await fetchImpl(degoogApiUrl(baseUrl, 'api/engines'), { headers, signal: enginesTimeout.signal });
    const json = (await response.json().catch(() => undefined)) as { engines?: unknown; defaults?: unknown } | undefined;
    if (!response.ok) {
      lines.push(`search backend: degoog warning (HTTP ${response.status} from /api/engines, check the base URL)`);
      return lines;
    }
    if (!Array.isArray(json?.engines)) {
      lines.push('search backend: degoog warning (unexpected response from /api/engines, check the base URL)');
      return lines;
    }
    engines = json.engines;
    defaults = json.defaults && typeof json.defaults === 'object' ? (json.defaults as Record<string, unknown>) : {};
  } catch (error) {
    lines.push(`search backend: degoog warning (${message(error)})`);
    return lines;
  } finally {
    enginesTimeout.done();
  }

  const webEngines = engines.filter(isWebEngine);
  // Only engine warnings can be in `lines` at this point, and the probe must not say "ok" over them.
  if (webEngines.length === 0) {
    lines.push("search backend: degoog warning (no search engines installed; install some in degoog's settings, searches will come back empty until then)");
  } else if (!webEngines.some((engine) => defaults[String((engine as DegoogEngine).id)] === true)) {
    lines.push("search backend: degoog warning (no web search engines are enabled; enable some in degoog's settings)");
  }

  const probeTimeout = withTimeout(timeoutMs);
  try {
    const response = await fetchImpl(degoogApiUrl(baseUrl, 'api/search', { q: 'pi-web-agent-doctor' }), { headers, signal: probeTimeout.signal });
    if (response.status === 401) {
      lines.push(`search backend: degoog warning (HTTP 401, check ${DEGOOG_API_KEY_ENV})`);
    } else if (!response.ok) {
      lines.push(`search backend: degoog warning (HTTP ${response.status})`);
    } else {
      const json = (await response.json().catch(() => undefined)) as { results?: unknown } | undefined;
      const timings = engineTimingsOf(json);
      if (!Array.isArray(json?.results) || !timings) {
        lines.push('search backend: degoog warning (unexpected response)');
      } else if (allEnginesFailed(timings)) {
        lines.push(`search backend: degoog warning (every engine failed: ${redactSecrets(describeEngineFailures(timings), credentialEnvValues())})`);
      } else if (lines.length === 0) {
        lines.push('search backend: degoog ok');
      }
    }
  } catch (error) {
    lines.push(`search backend: degoog warning (${message(error)})`);
  } finally {
    probeTimeout.done();
  }

  return lines;
}

function firecrawlDoctorBody(options: FirecrawlOptions = {}) {
  return {
    url: 'https://example.com',
    formats: options.formats ?? ['markdown'],
    ...(options.onlyMainContent !== undefined ? { onlyMainContent: options.onlyMainContent } : {})
  };
}

/** The `browser:` doctor line(s) for a resolution result. */
export function browserDoctorLines(browser: BrowserResolutionResult): string[] {
  if (!browser.ok) {
    if (browser.error.code === 'CONFIGURED_BROWSER_NOT_FOUND') {
      return [`browser: warning, ${browser.error.message}`];
    }
    return [
      `browser: missing (${browser.error.code}). Set ${BROWSER_PATH_CONFIG_KEY} or ${BROWSER_PATH_ENV}, or install Playwright's Chromium.`
    ];
  }

  if (browser.source === 'config') return [`browser: configured ${browser.executablePath} (config)`];
  if (browser.source === 'env') return [`browser: configured ${browser.executablePath} (${BROWSER_PATH_ENV})`];
  if (browser.source === 'managed') return [`browser: Playwright's managed Chromium (headless shell) ${browser.executablePath} (used when no other browser is found)`];

  const sandbox = browser.sandboxed
    ? `, sandboxed; may not start under Playwright, set ${BROWSER_PATH_CONFIG_KEY} if headless fails`
    : '';
  return [`browser: ${browser.browser} ${browser.executablePath} (auto${sandbox})`];
}

export async function checkBackendHealth(
  config: BackendConfig,
  {
    fetchImpl = fetch,
    timeoutMs = 3_000
  }: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {}
): Promise<string[]> {
  const lines: string[] = [];

  if (config.search.provider === 'brave') {
    const apiKey = process.env.PI_WEB_AGENT_BRAVE_API_KEY;
    if (!apiKey?.trim()) {
      lines.push('search backend: brave warning (missing PI_WEB_AGENT_BRAVE_API_KEY)');
    } else {
      const timeout = withTimeout(timeoutMs);
      try {
        const response = await fetchImpl(braveDoctorUrl(), {
          headers: {
            Accept: 'application/json',
            'X-Subscription-Token': apiKey
          },
          signal: timeout.signal
        });
        if (!response.ok) {
          lines.push(`search backend: brave warning (HTTP ${response.status})`);
        } else {
          const json = (await response.json()) as { web?: { results?: unknown } };
          lines.push(Array.isArray(json.web?.results)
            ? 'search backend: brave ok'
            : 'search backend: brave warning (unexpected response)');
        }
      } catch (error) {
        lines.push(`search backend: brave warning (${message(error)})`);
      } finally {
        timeout.done();
      }
    }
  } else if (config.search.provider === 'youcom') {
    const apiKey = process.env.YDC_API_KEY;
    if (!apiKey?.trim()) {
      lines.push('search backend: youcom warning (missing YDC_API_KEY)');
    } else {
      const timeout = withTimeout(timeoutMs);
      try {
        const response = await fetchImpl(YOUCOM_SEARCH_URL, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-API-Key': apiKey
          },
          body: youcomDoctorBody(),
          signal: timeout.signal
        });
        if (!response.ok) {
          lines.push(`search backend: youcom warning (HTTP ${response.status})`);
        } else {
          const normalized = normalizeYouComResults(await response.json());
          lines.push(normalized && (normalized.rawCount === 0 || normalized.results.length > 0)
            ? 'search backend: youcom ok'
            : 'search backend: youcom warning (unexpected response)');
        }
      } catch (error) {
        lines.push(`search backend: youcom warning (${message(error)})`);
      } finally {
        timeout.done();
      }
    }
  } else if (config.search.provider === 'exa') {
    const apiKey = process.env.EXA_API_KEY;
    if (!apiKey?.trim()) {
      lines.push('search backend: exa warning (missing EXA_API_KEY)');
    } else {
      const timeout = withTimeout(timeoutMs);
      try {
        const response = await fetchImpl('https://api.exa.ai/search', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'x-api-key': apiKey
          },
          body: exaDoctorBody(),
          signal: timeout.signal
        });
        if (!response.ok) {
          lines.push(`search backend: exa warning (HTTP ${response.status})`);
        } else {
          const json = (await response.json()) as { results?: unknown };
          lines.push(Array.isArray(json.results)
            ? 'search backend: exa ok'
            : 'search backend: exa warning (unexpected response)');
        }
      } catch (error) {
        lines.push(`search backend: exa warning (${message(error)})`);
      } finally {
        timeout.done();
      }
    }
  } else if (config.search.provider === 'parallel') {
    const timeout = withTimeout(timeoutMs);
    try {
      const result = await createParallelSearchTool({ fetchImpl })({ query: 'pi-web-agent web research', signal: timeout.signal });
      lines.push(result.status === 'ok' ? 'search backend: parallel ok' :
        `search backend: parallel warning (${result.error?.message ?? 'unexpected response'})`);
    } finally {
      timeout.done();
    }
  } else if (config.search.provider === 'context') {
    if (!process.env.CONTEXT_DEV_API_KEY?.trim()) {
      lines.push('search backend: context warning (missing CONTEXT_DEV_API_KEY)');
    } else {
      const timeout = withTimeout(timeoutMs);
      try {
        const result = await createContextSearchTool({ apiKey: process.env.CONTEXT_DEV_API_KEY, fetchImpl })({ query: 'pi-web-agent web research', signal: timeout.signal });
        lines.push(result.status === 'ok' ? 'search backend: context ok' :
          `search backend: context warning (${result.error?.message ?? 'unexpected response'})`);
      } finally {
        timeout.done();
      }
    }
  } else if (config.search.provider === 'keenable') {
    if (!process.env.KEENABLE_API_KEY?.trim()) {
      lines.push('search backend: keenable warning (missing KEENABLE_API_KEY)');
    } else {
      const timeout = withTimeout(timeoutMs);
      try {
        const result = await createKeenableSearchTool({ apiKey: process.env.KEENABLE_API_KEY, fetchImpl })({ query: 'pi-web-agent web research', signal: timeout.signal });
        lines.push(result.status === 'ok' ? 'search backend: keenable ok' :
          `search backend: keenable warning (${result.error?.message ?? 'unexpected response'})`);
      } finally {
        timeout.done();
      }
    }
  } else if (config.search.provider === 'firecrawl') {
    if (!process.env.PI_WEB_AGENT_FIRECRAWL_API_KEY?.trim()) {
      lines.push('search backend: firecrawl warning (missing PI_WEB_AGENT_FIRECRAWL_API_KEY)');
    } else {
      const timeout = withTimeout(timeoutMs);
      try {
        const result = await createFirecrawlSearchTool({ apiKey: process.env.PI_WEB_AGENT_FIRECRAWL_API_KEY, fetchImpl })({ query: 'pi-web-agent web research', signal: timeout.signal });
        lines.push(result.status === 'ok' ? 'search backend: firecrawl ok' :
          `search backend: firecrawl warning (${result.error?.message ?? 'unexpected response'})`);
      } finally {
        timeout.done();
      }
    }
  } else if (config.search.provider === 'tavily') {
    const apiKey = process.env.TAVILY_API_KEY;
    if (!apiKey?.trim()) {
      lines.push('search backend: tavily warning (missing TAVILY_API_KEY)');
    } else {
      const timeout = withTimeout(timeoutMs);
      try {
        const response = await fetchImpl('https://api.tavily.com/search', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`
          },
          body: tavilyDoctorBody(),
          signal: timeout.signal
        });
        if (!response.ok) {
          lines.push(`search backend: tavily warning (HTTP ${response.status})`);
        } else {
          const json = (await response.json()) as { results?: unknown };
          lines.push(Array.isArray(json.results)
            ? 'search backend: tavily ok'
            : 'search backend: tavily warning (unexpected response)');
        }
      } catch (error) {
        lines.push(`search backend: tavily warning (${message(error)})`);
      } finally {
        timeout.done();
      }
    }
  } else if (config.search.provider === 'google-serp') {
    const apiKey = process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY;
    const baseUrl = resolveSearchBaseUrl(config.search, 'google-serp');
    if (!baseUrl) {
      lines.push('search backend: google-serp warning (missing baseUrl)');
    } else if (!apiKey?.trim()) {
      lines.push('search backend: google-serp warning (missing PI_WEB_AGENT_GOOGLE_SERP_API_KEY)');
    } else {
      const timeout = withTimeout(timeoutMs);
      try {
        const response = await fetchImpl(baseUrl, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            [config.search.keyHeader ?? 'X-API-Key']: apiKey
          },
          body: googleSerpDoctorBody(),
          signal: timeout.signal
        });
        if (!response.ok) {
          lines.push(`search backend: google-serp warning (HTTP ${response.status})`);
        } else {
          const json = (await response.json()) as { organic?: unknown };
          // A 200 body carrying an error envelope is not healthy, even when it also has
          // an (empty) organic array — that is the shape a rejected key comes back in.
          const envelope = classifyEnvelopeFailure(json);
          if (envelope) {
            lines.push(`search backend: google-serp warning (${redactSecrets(envelope.message, [apiKey, ...credentialEnvValues()])})`);
          } else {
            lines.push(Array.isArray(json.organic)
              ? 'search backend: google-serp ok'
              : 'search backend: google-serp warning (unexpected response)');
          }
        }
      } catch (error) {
        lines.push(`search backend: google-serp warning (${message(error)})`);
      } finally {
        timeout.done();
      }
    }
  } else if (config.search.provider === 'degoog') {
    const baseUrl = resolveSearchBaseUrl(config.search, 'degoog');
    if (!baseUrl) {
      lines.push('search backend: degoog warning (missing baseUrl)');
    } else {
      lines.push(...(await degoogDoctorLines(baseUrl, fetchImpl, timeoutMs)));
    }
  } else if (config.search.provider === 'searxng') {
    const baseUrl = resolveSearchBaseUrl(config.search, 'searxng');
    if (!baseUrl) {
      lines.push('search backend: searxng warning (missing baseUrl)');
    } else {
      const timeout = withTimeout(timeoutMs);
      try {
        const response = await fetchImpl(searxngDoctorUrl(baseUrl, config.search.options), { signal: timeout.signal });
        const json = (await response.json()) as { results?: unknown };
        lines.push(response.ok && Array.isArray(json.results)
          ? 'search backend: searxng ok'
          : 'search backend: searxng warning (unexpected response)');
      } catch (error) {
        lines.push(`search backend: searxng warning (${message(error)})`);
      } finally {
        timeout.done();
      }
    }
  }

  if (config.search.fallback) {
    lines.push(`search fallback: ${config.search.fallback}`);
  }

  if (config.search.fanout && config.search.fanout.mode !== 'off') {
    const providers = config.search.fanout.providers || ['duckduckgo', 'searxng', 'brave', 'youcom', 'exa', 'tavily'];
    lines.push(`search fanout: ${config.search.fanout.mode} (${providers.join(', ')})`);

    for (const provider of providers) {
      if (provider === 'searxng' && !resolveSearchBaseUrl(config.search, 'searxng')) {
        lines.push('search fanout provider searxng warning (missing baseUrl)');
      } else if (provider === 'degoog' && !resolveSearchBaseUrl(config.search, 'degoog')) {
        lines.push('search fanout provider degoog warning (missing baseUrl)');
      } else if (provider === 'google-serp') {
        const apiKey = process.env.PI_WEB_AGENT_GOOGLE_SERP_API_KEY;
        if (!resolveSearchBaseUrl(config.search, 'google-serp')) {
          lines.push('search fanout provider google-serp warning (missing baseUrl)');
        } else if (!apiKey?.trim()) {
          lines.push('search fanout provider google-serp warning (missing PI_WEB_AGENT_GOOGLE_SERP_API_KEY)');
        }
      } else if (provider === 'brave') {
        const apiKey = process.env.PI_WEB_AGENT_BRAVE_API_KEY;
        if (!apiKey?.trim()) {
          lines.push('search fanout provider brave warning (missing PI_WEB_AGENT_BRAVE_API_KEY)');
        }
      } else if (provider === 'youcom') {
        const apiKey = process.env.YDC_API_KEY;
        if (!apiKey?.trim()) {
          lines.push('search fanout provider youcom warning (missing YDC_API_KEY)');
        }
      } else if (provider === 'exa') {
        const apiKey = process.env.EXA_API_KEY;
        if (!apiKey?.trim()) {
          lines.push('search fanout provider exa warning (missing EXA_API_KEY)');
        }
      } else if (provider === 'tavily') {
        const apiKey = process.env.TAVILY_API_KEY;
        if (!apiKey?.trim()) {
          lines.push('search fanout provider tavily warning (missing TAVILY_API_KEY)');
        }
      } else if (provider === 'context') {
        if (!process.env.CONTEXT_DEV_API_KEY?.trim()) {
          lines.push('search fanout provider context warning (missing CONTEXT_DEV_API_KEY)');
        }
      } else if (provider === 'keenable') {
        if (!process.env.KEENABLE_API_KEY?.trim()) {
          lines.push('search fanout provider keenable warning (missing KEENABLE_API_KEY)');
        }
      } else if (provider === 'firecrawl') {
        if (!process.env.PI_WEB_AGENT_FIRECRAWL_API_KEY?.trim()) {
          lines.push('search fanout provider firecrawl warning (missing PI_WEB_AGENT_FIRECRAWL_API_KEY)');
        }
      }
    }
  }

  if (config.fetch.provider !== 'http' && !config.fetch.baseUrl) {
    lines.push('fetch backend: firecrawl warning (missing baseUrl)');
  } else if (config.fetch.provider !== 'http') {
    const timeout = withTimeout(timeoutMs);
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (config.fetch.apiKey ?? process.env.PI_WEB_AGENT_FIRECRAWL_API_KEY) {
        headers.Authorization = `Bearer ${config.fetch.apiKey ?? process.env.PI_WEB_AGENT_FIRECRAWL_API_KEY}`;
      }
      const response = await fetchImpl(new URL('/v1/scrape', config.fetch.baseUrl).toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify(firecrawlDoctorBody(config.fetch.options)),
        signal: timeout.signal
      });
      lines.push(response.ok ? 'fetch backend: firecrawl ok' : `fetch backend: firecrawl warning (HTTP ${response.status})`);
    } catch (error) {
      lines.push(`fetch backend: firecrawl warning (${message(error, [config.fetch.apiKey])})`);
    } finally {
      timeout.done();
    }
  }

  if (config.fetch.fallback) {
    lines.push(`fetch fallback: ${config.fetch.fallback}`);
  }

  if (config.headless.provider === 'local-browser') {
    lines.push('headless backend: local-browser (managed Chromium fallback configured)');
  }

  return lines;
}
