import { describe, expect, it } from 'vitest';
import {
  CLEARABLE_BACKEND_PATHS,
  DEFAULT_BACKEND_CONFIG,
  endpointProviderForClearPath,
  extractBackendConfigOverride,
  extractNetworkConfig,
  extractProxyConfig,
  mergeBackendConfigLayers,
  resolveSearchBaseUrl,
  stripProxyCredentials,
  validateBackendConfig,
  usableSearchProviders,
  fanoutPickerProviders
} from '../../src/backends/config.js';

describe('backend config', () => {
  it('defaults to existing providers', () => {
    expect(DEFAULT_BACKEND_CONFIG).toEqual({
      search: { provider: 'duckduckgo' },
      fetch: { provider: 'http' },
      headless: { provider: 'local-browser' }
    });
  });

  it('merges project overrides over global overrides', () => {
    expect(
      mergeBackendConfigLayers(
        DEFAULT_BACKEND_CONFIG,
        { search: { provider: 'searxng', baseUrl: 'http://global-searxng' }, fetch: { provider: 'http' } },
        { search: { provider: 'duckduckgo' }, fetch: { provider: 'firecrawl', baseUrl: 'http://firecrawl' } }
      )
    ).toEqual({
      search: { provider: 'duckduckgo' },
      fetch: { provider: 'firecrawl', baseUrl: 'http://firecrawl' },
      headless: { provider: 'local-browser' }
    });
  });

  it('drops provider-specific fields when a higher-precedence layer changes provider', () => {
    expect(
      mergeBackendConfigLayers(
        DEFAULT_BACKEND_CONFIG,
        {
          search: { provider: 'searxng', baseUrl: 'http://global-searxng' },
          fetch: { provider: 'firecrawl', baseUrl: 'http://global-firecrawl', apiKey: 'global-key' }
        },
        {
          search: { provider: 'duckduckgo' },
          fetch: { provider: 'http' }
        }
      )
    ).toEqual({
      search: { provider: 'duckduckgo' },
      fetch: { provider: 'http' },
      headless: { provider: 'local-browser' }
    });
  });

  it('extracts self-hosted backend config', () => {
    expect(
      mergeBackendConfigLayers(DEFAULT_BACKEND_CONFIG, {
        search: { provider: 'searxng', baseUrl: 'http://localhost:8080' },
        fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002', apiKey: 'test-key' }
      })
    ).toEqual({
      search: { provider: 'searxng', baseUrl: 'http://localhost:8080' },
      fetch: { provider: 'firecrawl', baseUrl: 'http://localhost:3002', apiKey: 'test-key' },
      headless: { provider: 'local-browser' }
    });
  });

  it('extracts fallback and supported backend options', () => {
    expect(
      mergeBackendConfigLayers(DEFAULT_BACKEND_CONFIG, {
        search: {
          provider: 'searxng',
          baseUrl: 'http://localhost:8080',
          fallback: 'duckduckgo',
          options: { categories: ['general', 'it'], language: 'en', safesearch: 1 }
        },
        fetch: {
          provider: 'firecrawl',
          baseUrl: 'http://localhost:3002',
          fallback: 'http',
          options: { formats: ['markdown'], onlyMainContent: true }
        }
      })
    ).toEqual({
      search: {
        provider: 'searxng',
        baseUrl: 'http://localhost:8080',
        fallback: 'duckduckgo',
        options: { categories: ['general', 'it'], language: 'en', safesearch: 1 }
      },
      fetch: {
        provider: 'firecrawl',
        baseUrl: 'http://localhost:3002',
        fallback: 'http',
        options: { formats: ['markdown'], onlyMainContent: true }
      },
      headless: { provider: 'local-browser' }
    });
  });

  it('accepts brave search provider with duckduckgo fallback', () => {
    const override = extractBackendConfigOverride({
      backends: {
        search: { provider: 'brave', fallback: 'duckduckgo', baseUrl: 'https://ignored.example' }
      }
    });

    expect(override.search).toEqual({ provider: 'brave', fallback: 'duckduckgo', baseUrl: 'https://ignored.example' });
  });

  it('allows duckduckgo fallback for brave but not duckduckgo itself', () => {
    expect(validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'brave', fallback: 'duckduckgo' }
    })).toEqual([]);

    expect(validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'duckduckgo', fallback: 'duckduckgo' }
    })).toContain('search fallback duckduckgo is only supported when search provider is searxng, brave, youcom, exa, tavily, parallel, google-serp, or degoog');
  });

  it('accepts youcom search provider with duckduckgo fallback', () => {
    const override = extractBackendConfigOverride({
      backends: {
        search: { provider: 'youcom', fallback: 'duckduckgo', baseUrl: 'https://ignored.example' }
      }
    });

    expect(override.search).toEqual({ provider: 'youcom', fallback: 'duckduckgo', baseUrl: 'https://ignored.example' });
  });

  it('extracts the google-serp key header regardless of selected provider', () => {
    expect(extractBackendConfigOverride({
      backends: {
        search: {
          provider: 'google-serp',
          baseUrl: 'https://serp.example/search',
          keyHeader: 'Authorization',
          fallback: 'duckduckgo'
        }
      }
    }).search).toEqual({
      provider: 'google-serp',
      baseUrl: 'https://serp.example/search',
      fallback: 'duckduckgo',
      keyHeader: 'Authorization'
    });

    expect(extractBackendConfigOverride({
      backends: {
        search: { provider: 'searxng', baseUrl: 'http://localhost:8080', keyHeader: 'Authorization' }
      }
    }).search).toEqual({ provider: 'searxng', baseUrl: 'http://localhost:8080', keyHeader: 'Authorization' });
  });

  it('accepts google-serp with an endpoint and duckduckgo fallback', () => {
    expect(validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'google-serp', baseUrl: 'https://serp.example/search', fallback: 'duckduckgo' }
    })).toEqual([]);
  });

  it('requires an endpoint for google-serp', () => {
    expect(validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'google-serp' }
    })).toEqual(['search provider google-serp requires backends.search.baseUrl']);
  });

  it('rejects a blank google-serp key header', () => {
    expect(validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'google-serp', baseUrl: 'https://serp.example/search', keyHeader: '  ' }
    })).toEqual(['search keyHeader must not be empty when provided']);
  });

  it('allows duckduckgo fallback for youcom', () => {
    expect(validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'youcom', fallback: 'duckduckgo' }
    })).toEqual([]);
  });

  it('drops provider-specific fallback and options when provider changes', () => {
    expect(
      mergeBackendConfigLayers(
        DEFAULT_BACKEND_CONFIG,
        {
          search: {
            provider: 'searxng',
            baseUrl: 'http://localhost:8080',
            fallback: 'duckduckgo',
            options: { categories: ['it'] }
          },
          fetch: {
            provider: 'firecrawl',
            baseUrl: 'http://localhost:3002',
            fallback: 'http',
            options: { formats: ['markdown'] }
          }
        },
        { search: { provider: 'duckduckgo' }, fetch: { provider: 'http' } }
      )
    ).toEqual({
      search: { provider: 'duckduckgo' },
      fetch: { provider: 'http' },
      headless: { provider: 'local-browser' }
    });
  });

  it('accepts exa search provider with duckduckgo fallback', () => {
    const override = extractBackendConfigOverride({
      backends: {
        search: { provider: 'exa', fallback: 'duckduckgo', baseUrl: 'https://ignored.example' }
      }
    });

    expect(override.search).toEqual({ provider: 'exa', fallback: 'duckduckgo', baseUrl: 'https://ignored.example' });
  });

  it('allows duckduckgo fallback for exa', () => {
    expect(validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'exa', fallback: 'duckduckgo' }
    })).toEqual([]);
  });

  it('accepts tavily search provider with duckduckgo fallback', () => {
    const override = extractBackendConfigOverride({
      backends: {
        search: { provider: 'tavily', fallback: 'duckduckgo', baseUrl: 'https://ignored.example' }
      }
    });

    expect(override.search).toEqual({ provider: 'tavily', fallback: 'duckduckgo', baseUrl: 'https://ignored.example' });
  });

  it('allows duckduckgo fallback for tavily', () => {
    expect(validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'tavily', fallback: 'duckduckgo' }
    })).toEqual([]);
  });

  it('keeps keyHeader in a layer without a provider', () => {
    // When a layer sets baseUrls and keyHeader without changing the provider,
    // the keyHeader should be preserved
    const override = extractBackendConfigOverride({
      backends: {
        search: {
          baseUrls: { 'google-serp': 'https://serp.invalid/search' },
          keyHeader: 'Authorization'
        }
      }
    });

    expect(override.search).toEqual({
      baseUrls: { 'google-serp': 'https://serp.invalid/search' },
      keyHeader: 'Authorization'
    });
  });

  it('merges keyHeader across layers when provider changes', () => {
    // When switching providers and keyHeader is set, it should be carried forward
    const merged = mergeBackendConfigLayers(
      DEFAULT_BACKEND_CONFIG,
      {
        search: {
          provider: 'searxng',
          baseUrl: 'http://localhost:8080',
          baseUrls: { 'google-serp': 'https://serp.invalid/search' },
          keyHeader: 'Authorization',
          fanout: { mode: 'on', providers: ['searxng', 'google-serp'] }
        }
      },
      {
        search: {
          provider: 'brave',
          fanout: { mode: 'on', providers: ['brave', 'google-serp'] }
        }
      }
    );

    expect(merged.search.keyHeader).toBe('Authorization');
  });
});

describe('fanout config', () => {
  it('parses a valid fanout block', () => {
    const override = extractBackendConfigOverride({
      backends: { search: { provider: 'brave', fanout: { mode: 'auto', providers: ['duckduckgo', 'brave', 'exa'] } } }
    });
    expect(override.search?.fanout).toEqual({ mode: 'auto', providers: ['duckduckgo', 'brave', 'exa'] });
  });

  it('drops the fanout block on unknown provider names or invalid mode', () => {
    const badMode = extractBackendConfigOverride({
      backends: { search: { provider: 'brave', fanout: { mode: 'sideways', providers: ['brave'] } } }
    });
    expect(badMode.search?.fanout).toBeUndefined();

    const badProvider = extractBackendConfigOverride({
      backends: { search: { provider: 'brave', fanout: { mode: 'on', providers: ['brave', 'bogus'] } } }
    });
    expect(badProvider.search?.fanout).toBeUndefined();
  });

  it('flags searxng in the fanout set without a base url', () => {
    const issues = validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'duckduckgo', fanout: { mode: 'on', providers: ['duckduckgo', 'searxng'] } }
    });
    expect(issues.some((i) => i.includes('searxng'))).toBe(true);
  });

  it('flags google-serp in the fanout set without an endpoint of its own', () => {
    const issues = validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'duckduckgo', fanout: { mode: 'on', providers: ['duckduckgo', 'google-serp'] } }
    });
    expect(issues).toContain('search fanout with google-serp requires backends.search.baseUrls.google-serp');
  });

  it('flags a google-serp fanout entry that only has the SearXNG baseUrl', () => {
    // The endpoint the fanout set would otherwise hand to Google SERP belongs to SearXNG.
    const issues = validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: {
        provider: 'searxng',
        baseUrl: 'http://localhost:8080',
        fanout: { mode: 'on', providers: ['duckduckgo', 'searxng', 'google-serp'] }
      }
    });
    expect(issues).toContain('search fanout with google-serp requires backends.search.baseUrls.google-serp');
    expect(issues.some((i) => i.includes('searxng'))).toBe(false);
  });

  it('accepts a fanout set where each endpoint-backed provider has its own url', () => {
    const issues = validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: {
        provider: 'searxng',
        baseUrl: 'http://localhost:8080',
        baseUrls: { 'google-serp': 'https://serp.example/search' },
        fanout: { mode: 'on', providers: ['duckduckgo', 'searxng', 'google-serp'] }
      }
    });
    expect(issues.filter((i) => i.includes('requires backends.search.baseUrl'))).toEqual([]);
  });

  it('flags a blank baseUrls entry', () => {
    const issues = validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'duckduckgo', baseUrls: { searxng: '   ' } }
    });
    expect(issues).toContain('search baseUrls.searxng must not be empty when provided');
  });

  it('parses fanout even when no provider is set (provider inherited)', () => {
    const override = extractBackendConfigOverride({
      backends: { search: { fanout: { mode: 'auto', providers: ['duckduckgo', 'brave'] } } }
    });
    expect(override.search?.provider).toBeUndefined();
    expect(override.search?.fanout).toEqual({ mode: 'auto', providers: ['duckduckgo', 'brave'] });
  });

  it('project fanout off overrides an inherited global fanout on after reload', () => {
    const globalOverride = extractBackendConfigOverride({ backends: { search: { provider: 'brave', fanout: { mode: 'on' } } } });
    const projectOverride = extractBackendConfigOverride({ backends: { search: { fanout: { mode: 'off' } } } });
    const effective = mergeBackendConfigLayers(DEFAULT_BACKEND_CONFIG, globalOverride, projectOverride);
    expect(effective.search.fanout?.mode).toBe('off');
  });
});

describe('usableSearchProviders', () => {
  it('returns only duckduckgo when no baseUrl and no env keys', () => {
    const providers = usableSearchProviders(
      { provider: 'duckduckgo' },
      {} // empty env
    );
    expect(providers).toEqual(['duckduckgo']);
  });

  it('includes searxng when baseUrl is set', () => {
    const providers = usableSearchProviders(
      { provider: 'duckduckgo', baseUrl: 'http://localhost:8080' },
      {} // empty env
    );
    expect(providers).toEqual(['duckduckgo', 'searxng']);
  });

  it('includes brave when PI_WEB_AGENT_BRAVE_API_KEY is set', () => {
    const providers = usableSearchProviders(
      { provider: 'duckduckgo' },
      { PI_WEB_AGENT_BRAVE_API_KEY: 'test-key' }
    );
    expect(providers).toEqual(['duckduckgo', 'brave']);
  });

  it('includes youcom when YDC_API_KEY is set', () => {
    const providers = usableSearchProviders(
      { provider: 'duckduckgo' },
      { YDC_API_KEY: 'test-key' }
    );
    expect(providers).toEqual(['duckduckgo', 'youcom']);
  });

  it('includes exa when EXA_API_KEY is set', () => {
    const providers = usableSearchProviders(
      { provider: 'duckduckgo' },
      { EXA_API_KEY: 'test-key' }
    );
    expect(providers).toEqual(['duckduckgo', 'exa']);
  });

  it('includes google-serp when it has an endpoint of its own and the API key is set', () => {
    const search = {
      provider: 'duckduckgo' as const,
      baseUrl: 'https://searxng.example',
      baseUrls: { 'google-serp': 'https://serp.example/search' }
    };

    expect(usableSearchProviders(search, { PI_WEB_AGENT_GOOGLE_SERP_API_KEY: 'test-key' }))
      .toEqual(['duckduckgo', 'searxng', 'google-serp']);
    expect(usableSearchProviders(search, {})).toEqual(['duckduckgo', 'searxng']);
  });

  it('does not offer google-serp a bare baseUrl that belongs to SearXNG', () => {
    // Regression: both endpoint-backed providers used to read the one baseUrl, so the fanout set
    // offered Google SERP a SearXNG URL and posted the Google key to it.
    const search = { provider: 'duckduckgo' as const, baseUrl: 'https://searxng.example' };

    expect(usableSearchProviders(search, { PI_WEB_AGENT_GOOGLE_SERP_API_KEY: 'test-key' }))
      .toEqual(['duckduckgo', 'searxng']);
  });

  it('does not offer SearXNG the endpoint of a selected google-serp provider', () => {
    // The reverse configuration: Google SERP selected, default fanout enabled. SearXNG has no
    // endpoint of its own here, so it stays out of the set instead of querying the Google endpoint.
    const search = { provider: 'google-serp' as const, baseUrl: 'https://serp.example/search' };

    expect(usableSearchProviders(search, { PI_WEB_AGENT_GOOGLE_SERP_API_KEY: 'test-key' }))
      .toEqual(['duckduckgo', 'google-serp']);
  });

  it('includes tavily when TAVILY_API_KEY is set', () => {
    const providers = usableSearchProviders(
      { provider: 'duckduckgo' },
      { TAVILY_API_KEY: 'test-key' }
    );
    expect(providers).toEqual(['duckduckgo', 'tavily']);
  });

  it('treats a whitespace-only key as not usable', () => {
    const providers = usableSearchProviders(
      { provider: 'duckduckgo' },
      { EXA_API_KEY: '   ' } as NodeJS.ProcessEnv
    );
    expect(providers).not.toContain('exa');
    expect(providers).toEqual(['duckduckgo']);
  });

  it('returns all usable providers when all are configured', () => {
    const providers = usableSearchProviders(
      { provider: 'duckduckgo', baseUrl: 'http://localhost:8080' },
      {
        PI_WEB_AGENT_BRAVE_API_KEY: 'brave-key',
        YDC_API_KEY: 'ydc-key',
        EXA_API_KEY: 'exa-key',
        TAVILY_API_KEY: 'tavily-key'
      }
    );
    expect(providers).toEqual(['duckduckgo', 'searxng', 'brave', 'youcom', 'exa', 'tavily']);
  });
});

describe('proxy config', () => {
  it('extracts proxy config from the config file', () => {
    const override = extractBackendConfigOverride({
      backends: {
        proxy: { url: 'http://127.0.0.1:7890', username: 'user', password: 'secret' }
      }
    });

    expect(override.proxy).toEqual({ url: 'http://127.0.0.1:7890', username: 'user', password: 'secret' });
  });

  it('drops proxy entries with a missing url', () => {
    expect(extractBackendConfigOverride({ backends: { proxy: {} } }).proxy).toBeUndefined();
    expect(extractBackendConfigOverride({ backends: { proxy: { url: 42 } } }).proxy).toBeUndefined();
  });

  it('keeps a malformed proxy url so validation can flag it', () => {
    // Dropping these would silently disable the proxy and send traffic direct.
    expect(extractBackendConfigOverride({ backends: { proxy: { url: 'not a url' } } }).proxy).toEqual({
      url: 'not a url'
    });
    expect(extractBackendConfigOverride({ backends: { proxy: { url: 'ftp://nope.example' } } }).proxy).toEqual({
      url: 'ftp://nope.example'
    });
    expect(
      extractBackendConfigOverride({
        backends: { proxy: { url: 'htttp://proxy:8080', username: 'user' } }
      }).proxy
    ).toEqual({ url: 'htttp://proxy:8080', username: 'user' });
  });

  it('flags a malformed proxy url extracted from a config file', () => {
    const override = extractBackendConfigOverride({ backends: { proxy: { url: 'htttp://proxy:8080' } } });
    const issues = validateBackendConfig(
      mergeBackendConfigLayers(DEFAULT_BACKEND_CONFIG, override)
    );
    expect(issues).toContain('backends.proxy.url must be an http or https URL');
  });

  it('ignores empty usernames but keeps passwords', () => {
    const override = extractBackendConfigOverride({
      backends: { proxy: { url: 'http://127.0.0.1:7890', username: '   ', password: '' } }
    });

    expect(override.proxy).toEqual({ url: 'http://127.0.0.1:7890', password: '' });
  });

  it('merges proxy fields across config layers', () => {
    expect(
      mergeBackendConfigLayers(
        DEFAULT_BACKEND_CONFIG,
        { proxy: { url: 'http://127.0.0.1:7890', username: 'user' } },
        { proxy: { url: 'http://127.0.0.1:7891', password: 'secret' } }
      ).proxy
    ).toEqual({ url: 'http://127.0.0.1:7891', username: 'user', password: 'secret' });
  });

  it('reads an explicit blank url as a disable-proxy marker', () => {
    expect(extractBackendConfigOverride({ backends: { proxy: { url: '' } } }).proxy).toEqual({ url: '' });
    expect(extractProxyConfig({ url: '' })).toEqual({ url: '' });
  });

  it('lets an explicit disable in a higher layer clear a lower-layer proxy', () => {
    expect(
      mergeBackendConfigLayers(
        DEFAULT_BACKEND_CONFIG,
        { proxy: { url: 'http://127.0.0.1:7890', username: 'user' } },
        { proxy: { url: '' } }
      ).proxy
    ).toBeUndefined();
  });

  it('lets a later real proxy re-enable after an explicit disable', () => {
    expect(
      mergeBackendConfigLayers(
        DEFAULT_BACKEND_CONFIG,
        { proxy: { url: '' } },
        { proxy: { url: 'http://127.0.0.1:7891' } }
      ).proxy
    ).toEqual({ url: 'http://127.0.0.1:7891' });
  });

  it('flags a malformed proxy url in a hand-built config', () => {
    expect(
      validateBackendConfig({
        search: { provider: 'duckduckgo' },
        fetch: { provider: 'http' },
        headless: { provider: 'local-browser' },
        proxy: { url: 'not a url' }
      })
    ).toContain('backends.proxy.url must be an http or https URL');
  });

  it('rejects credentials embedded in the proxy url', () => {
    expect(
      validateBackendConfig({
        search: { provider: 'duckduckgo' },
        fetch: { provider: 'http' },
        headless: { provider: 'local-browser' },
        proxy: { url: 'http://user:secret@127.0.0.1:7890' }
      })
    ).toContain(
      'backends.proxy.url must not include credentials (user:pass@); set PI_WEB_AGENT_PROXY_USERNAME and PI_WEB_AGENT_PROXY_PASSWORD (or backends.proxy.username / backends.proxy.password) instead'
    );
  });

  it('flags a proxy url that embeds only a username', () => {
    expect(
      validateBackendConfig({
        search: { provider: 'duckduckgo' },
        fetch: { provider: 'http' },
        headless: { provider: 'local-browser' },
        proxy: { url: 'http://user@127.0.0.1:7890' }
      })
    ).toContain(
      'backends.proxy.url must not include credentials (user:pass@); set PI_WEB_AGENT_PROXY_USERNAME and PI_WEB_AGENT_PROXY_PASSWORD (or backends.proxy.username / backends.proxy.password) instead'
    );
  });

  it('accepts a proxy url with no embedded credentials', () => {
    expect(
      validateBackendConfig({
        search: { provider: 'duckduckgo' },
        fetch: { provider: 'http' },
        headless: { provider: 'local-browser' },
        proxy: { url: 'http://127.0.0.1:7890', username: 'user', password: 'secret' }
      })
    ).toEqual([]);
  });

  it('strips credentials from a proxy url', () => {
    expect(stripProxyCredentials('http://user:secret@127.0.0.1:7890')).toBe('http://127.0.0.1:7890');
    expect(stripProxyCredentials('https://user@proxy.example:8443')).toBe('https://proxy.example:8443');
    expect(stripProxyCredentials('http://127.0.0.1:7890')).toBe('http://127.0.0.1:7890');
  });

  it('returns (invalid URL) for unparseable proxy urls without special chars in password', () => {
    expect(stripProxyCredentials('http://u:secretpw@[broken')).toBe('(invalid URL)');
  });

  it('returns (invalid URL) for malformed urls with credentials containing /', () => {
    expect(stripProxyCredentials('http://u:secret/pw@[broken')).toBe('(invalid URL)');
  });

  it('returns (invalid URL) for malformed urls with credentials containing ?', () => {
    expect(stripProxyCredentials('http://u:secret?pw@[broken')).toBe('(invalid URL)');
  });
});

describe('network config', () => {
  it('extracts the allow list from the config file', () => {
    const override = extractBackendConfigOverride({
      backends: { network: { allowRanges: ['198.18.0.0/15', 'fd00::/8'] } }
    });
    expect(override.network).toEqual({ allowRanges: ['198.18.0.0/15', 'fd00::/8'] });
  });

  it('keeps an explicitly empty allow list so a layer can clear a lower one', () => {
    expect(extractNetworkConfig({ allowRanges: [] })).toEqual({ allowRanges: [] });
  });

  it('drops network entries without an array, but keeps non-string entries coerced to strings', () => {
    expect(extractNetworkConfig({})).toBeUndefined();
    expect(extractNetworkConfig({ allowRanges: '10.0.0.0/8' })).toBeUndefined();
    // Non-string entries are coerced rather than dropped, so validateBackendConfig can flag them.
    expect(extractNetworkConfig({ allowRanges: [42] })).toEqual({ allowRanges: ['42'] });
  });

  it('keeps invalid ranges so validation can flag them', () => {
    expect(extractNetworkConfig({ allowRanges: ['nonsense'] })).toEqual({ allowRanges: ['nonsense'] });
  });

  it('replaces the allow list from a higher layer instead of merging entries', () => {
    const merged = mergeBackendConfigLayers(
      DEFAULT_BACKEND_CONFIG,
      { network: { allowRanges: ['198.18.0.0/15'] } },
      { network: { allowRanges: ['10.0.0.0/8'] } }
    );
    expect(merged.network).toEqual({ allowRanges: ['10.0.0.0/8'] });

    const cleared = mergeBackendConfigLayers(
      DEFAULT_BACKEND_CONFIG,
      { network: { allowRanges: ['198.18.0.0/15'] } },
      { network: { allowRanges: [] } }
    );
    expect(cleared.network).toEqual({ allowRanges: [] });
  });

  it('flags invalid and all-address ranges', () => {
    const issues = validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      network: { allowRanges: ['nonsense', '0.0.0.0/0', '::/0', '198.18.0.0/15'] }
    });
    expect(issues).toEqual([
      'backends.network.allowRanges entry "nonsense" is not a valid CIDR range',
      'backends.network.allowRanges entry "0.0.0.0/0" allows every address, which turns the guard off; list specific ranges instead',
      'backends.network.allowRanges entry "::/0" allows every address, which turns the guard off; list specific ranges instead'
    ]);
  });

  it('coerces non-string allow list entries so validation can flag them instead of dropping the whole list', () => {
    expect(extractNetworkConfig({ allowRanges: ['10.0.0.0/8', 5] })).toEqual({ allowRanges: ['10.0.0.0/8', '5'] });

    const issues = validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      network: { allowRanges: ['10.0.0.0/8', '5'] }
    });
    expect(issues).toEqual(['backends.network.allowRanges entry "5" is not a valid CIDR range']);
  });

  it('extracts trustProxyDns on its own or alongside the allow list', () => {
    expect(extractNetworkConfig({ trustProxyDns: true })).toEqual({ trustProxyDns: true });
    expect(extractNetworkConfig({ allowRanges: ['10.0.0.0/8'], trustProxyDns: false })).toEqual({
      allowRanges: ['10.0.0.0/8'],
      trustProxyDns: false
    });
    expect(extractNetworkConfig({ trustProxyDns: 'yes' })).toBeUndefined();
  });

  it('merges network fields independently across layers', () => {
    const merged = mergeBackendConfigLayers(
      DEFAULT_BACKEND_CONFIG,
      { network: { allowRanges: ['198.18.0.0/15'], trustProxyDns: true } },
      { network: { allowRanges: ['10.0.0.0/8'] } }
    );
    expect(merged.network).toEqual({ allowRanges: ['10.0.0.0/8'], trustProxyDns: true });

    const trustOff = mergeBackendConfigLayers(
      DEFAULT_BACKEND_CONFIG,
      { network: { allowRanges: ['198.18.0.0/15'], trustProxyDns: true } },
      { network: { trustProxyDns: false } }
    );
    expect(trustOff.network).toEqual({ allowRanges: ['198.18.0.0/15'], trustProxyDns: false });
  });

  it('flags trustProxyDns without an upstream proxy', () => {
    expect(validateBackendConfig({ ...DEFAULT_BACKEND_CONFIG, network: { trustProxyDns: true } })).toContain(
      'backends.network.trustProxyDns has no effect without backends.proxy'
    );
    expect(
      validateBackendConfig({
        ...DEFAULT_BACKEND_CONFIG,
        proxy: { url: 'http://127.0.0.1:3128' },
        network: { trustProxyDns: true }
      })
    ).not.toContain('backends.network.trustProxyDns has no effect without backends.proxy');
  });
});

describe('headless browser path config', () => {
  it('parses and trims backends.headless.executablePath', () => {
    expect(extractBackendConfigOverride({
      backends: { headless: { provider: 'local-browser', executablePath: '  /usr/bin/chromium  ' } }
    }).headless).toEqual({ provider: 'local-browser', executablePath: '/usr/bin/chromium' });
  });

  it('ignores a non-string executablePath', () => {
    expect(extractBackendConfigOverride({
      backends: { headless: { provider: 'local-browser', executablePath: 42 } }
    }).headless).toEqual({ provider: 'local-browser' });
  });

  it('keeps a blank executablePath so validation reports it', () => {
    const override = extractBackendConfigOverride({ backends: { headless: { executablePath: '   ' } } });
    expect(override.headless).toEqual({ executablePath: '' });

    const config = mergeBackendConfigLayers(DEFAULT_BACKEND_CONFIG, override);
    expect(validateBackendConfig(config)).toContain('backends.headless.executablePath must not be empty when provided');
  });

  it('lets a project layer override the global browser path', () => {
    const config = mergeBackendConfigLayers(
      DEFAULT_BACKEND_CONFIG,
      extractBackendConfigOverride({ backends: { headless: { executablePath: '/global/chrome' } } }),
      extractBackendConfigOverride({ backends: { headless: { executablePath: '/project/chrome' } } })
    );

    expect(config.headless).toEqual({ provider: 'local-browser', executablePath: '/project/chrome' });
  });

  it('keeps the global browser path when the project layer does not set one', () => {
    const config = mergeBackendConfigLayers(
      DEFAULT_BACKEND_CONFIG,
      extractBackendConfigOverride({ backends: { headless: { executablePath: '/global/chrome' } } }),
      extractBackendConfigOverride({ backends: { search: { provider: 'duckduckgo' } } })
    );

    expect(config.headless.executablePath).toBe('/global/chrome');
  });

  it('clears an inherited browser path with the cleared list', () => {
    const cleared = extractBackendConfigOverride({ backends: { cleared: ['headless.executablePath'] } });
    expect(cleared.cleared).toEqual(['headless.executablePath']);

    const config = mergeBackendConfigLayers(
      DEFAULT_BACKEND_CONFIG,
      extractBackendConfigOverride({ backends: { headless: { executablePath: '/global/chrome' } } }),
      cleared
    );

    expect(config.headless).toEqual({ provider: 'local-browser' });
  });
});

describe('degoog provider config', () => {
  it('reads degoog as the selected provider with its baseUrl', () => {
    const override = extractBackendConfigOverride({ backends: { search: { provider: 'degoog', baseUrl: 'http://localhost:4444' } } });
    expect(override.search).toEqual({ provider: 'degoog', baseUrl: 'http://localhost:4444' });
  });

  it('does not hand a degoog baseUrl to SearXNG in a fanout set', () => {
    const search = { provider: 'degoog' as const, baseUrl: 'http://localhost:4444' };
    expect(resolveSearchBaseUrl(search, 'searxng')).toBeUndefined();
    expect(resolveSearchBaseUrl(search, 'degoog')).toBe('http://localhost:4444');
  });

  it('does not hand a SearXNG baseUrl to degoog', () => {
    const search = { provider: 'searxng' as const, baseUrl: 'http://localhost:8080' };
    expect(resolveSearchBaseUrl(search, 'degoog')).toBeUndefined();
  });

  it('uses baseUrls.degoog for a degoog set beside another provider', () => {
    const search = { provider: 'duckduckgo' as const, baseUrls: { degoog: 'http://localhost:4444' }, fanout: { mode: 'on' as const, providers: ['duckduckgo' as const, 'degoog' as const] } };
    expect(resolveSearchBaseUrl(search, 'degoog')).toBe('http://localhost:4444');
    expect(usableSearchProviders(search, {})).toEqual(['duckduckgo', 'degoog']);
  });

  it('is usable only with a baseUrl and needs no key', () => {
    expect(usableSearchProviders({ provider: 'degoog', baseUrl: 'http://localhost:4444' }, {})).toEqual(['duckduckgo', 'degoog']);
    expect(usableSearchProviders({ provider: 'degoog' }, {})).toEqual(['duckduckgo']);
  });

  it('requires a baseUrl when degoog is selected', () => {
    expect(validateBackendConfig({ ...DEFAULT_BACKEND_CONFIG, search: { provider: 'degoog' } })).toContain(
      'search provider degoog requires backends.search.baseUrl'
    );
  });

  it('allows the duckduckgo fallback for degoog', () => {
    const issues = validateBackendConfig({
      ...DEFAULT_BACKEND_CONFIG,
      search: { provider: 'degoog', baseUrl: 'http://localhost:4444', fallback: 'duckduckgo' }
    });
    expect(issues).toEqual([]);
  });

  it('clears the degoog endpoint on the clear paths', () => {
    expect(CLEARABLE_BACKEND_PATHS).toContain('search.endpoints.degoog');
    expect(CLEARABLE_BACKEND_PATHS).toContain('search.baseUrls.degoog');
    expect(endpointProviderForClearPath('search.endpoints.degoog')).toBe('degoog');
  });
});

describe('fanoutPickerProviders', () => {
  const allOptIn = {
    CONTEXT_DEV_API_KEY: 'ctx-key',
    KEENABLE_API_KEY: 'kn-key',
    PI_WEB_AGENT_FIRECRAWL_API_KEY: 'fc-key'
  };

  it('offers keyed opt-in providers and keyless parallel while the implicit set stays unchanged', () => {
    const search = { provider: 'duckduckgo' as const, fanout: { mode: 'on' as const } };

    expect(fanoutPickerProviders(search, allOptIn)).toEqual(['duckduckgo', 'context', 'parallel', 'keenable', 'firecrawl']);
    expect(usableSearchProviders(search, allOptIn)).toEqual(['duckduckgo']);
  });

  it('leaves out opt-in providers whose key is absent', () => {
    const search = { provider: 'duckduckgo' as const };

    expect(fanoutPickerProviders(search, {})).toEqual(['duckduckgo', 'parallel']);
    expect(fanoutPickerProviders(search, { CONTEXT_DEV_API_KEY: '   ' })).toEqual(['duckduckgo', 'parallel']);
  });

  it('keeps the same order as usableSearchProviders for providers that are already usable', () => {
    const search = { provider: 'duckduckgo' as const, baseUrl: 'http://localhost:8080' };
    const env = { EXA_API_KEY: 'exa-key', PI_WEB_AGENT_BRAVE_API_KEY: 'brave-key' };

    expect(fanoutPickerProviders(search, env)).toEqual(['duckduckgo', 'searxng', 'brave', 'exa', 'parallel']);
    expect(usableSearchProviders(search, env)).toEqual(['duckduckgo', 'searxng', 'brave', 'exa']);
  });
});
