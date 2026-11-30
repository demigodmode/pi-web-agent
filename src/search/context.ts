import { createJsonSearchProvider, type Normalized } from './json-provider.js';

const CONTEXT_SEARCH_URL = 'https://api.context.dev/v1/web/search';

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function normalize(json: unknown): Normalized | undefined {
  const body = record(json);
  // This host cannot represent vendor-partial search results.
  if (
    !body || (body.partial !== undefined && body.partial !== false) ||
    body.error_code !== undefined || !Array.isArray(body.results)
  ) return undefined;

  const results = body.results.flatMap((value) => {
    const hit = record(value);
    if (!hit || typeof hit.url !== 'string') return [];
    try {
      const url = new URL(hit.url);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return [];
    } catch {
      return [];
    }
    const highlights = hit.highlights == null ? undefined : record(hit.highlights);
    if (hit.highlights != null && !highlights) return [];
    const code = highlights?.code;
    if (highlights && typeof code !== 'string') return [];
    const passages = highlights?.highlights;
    if (passages != null && (!Array.isArray(passages) || !passages.every((text) => typeof text === 'string'))) return [];
    const description = typeof hit.description === 'string' ? hit.description : '';
    const snippet = code === 'SUCCESS' && Array.isArray(passages) ? passages.join('\n').trim() : '';
    return [{
      url: hit.url,
      title: typeof hit.title === 'string' && hit.title.trim() ? hit.title : hit.url,
      snippet: snippet || description
    }];
  });
  return { rawCount: body.results.length, results: results.slice(0, 10) };
}

export function createContextSearchTool({ apiKey, fetchImpl = fetch }: { apiKey?: string; fetchImpl?: typeof fetch }) {
  return createJsonSearchProvider({
    name: 'context',
    label: 'Context',
    apiKey,
    missingKeyMessage: 'Context search requires CONTEXT_DEV_API_KEY.',
    maxQueryCharacters: 500,
    transportFailureMessage: 'the request did not complete',
    badResponseMessage: 'Context returned an invalid or partial search response.',
    fetchImpl,
    request: (query) => ({
      url: CONTEXT_SEARCH_URL,
      init: {
        method: 'POST',
        redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey ?? ''}` },
        body: JSON.stringify({ query, highlightsOptions: { enabled: true } })
      }
    }),
    normalize
  });
}
