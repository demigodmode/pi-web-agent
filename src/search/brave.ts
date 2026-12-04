import { setTimeout } from 'node:timers/promises';
import { createJsonSearchProvider, normalizeResultsArray } from './json-provider.js';

const BRAVE_WEB_SEARCH_URL = 'https://api.search.brave.com/res/v1/web/search';

export function createBraveSearchTool({ apiKey, fetchImpl = fetch }: { apiKey?: string; fetchImpl?: typeof fetch }) {
  const monidKey = process.env.MONID_API_KEY?.trim();
  if (monidKey) return createMonidSearchTool({ apiKey: monidKey, fetchImpl });

  return createJsonSearchProvider({
    name: 'brave',
    label: 'Brave',
    apiKey,
    missingKeyMessage: 'Brave search requires PI_WEB_AGENT_BRAVE_API_KEY.',
    fetchImpl,
    request: (query) => {
      const url = new URL(BRAVE_WEB_SEARCH_URL);
      url.searchParams.set('q', query);
      return { url: url.toString(), init: { headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey ?? '' } } };
    },
    // A search response (`type: 'search'`) with no `web` block, or a `web` block with no `results`,
    // is Brave's valid empty response. Anything else without `web` (an error-shaped or partial 200)
    // is not trusted as empty.
    normalize: (json) =>
      normalizeResultsArray(
        json,
        (body) => {
          if (body.web === undefined) return body.type === 'search' ? [] : undefined;
          if (!body.web || typeof body.web !== 'object') return undefined;
          return body.web.results === undefined ? [] : body.web.results;
        },
        'description'
      )
  });
}

const MONID_API_URL = 'https://api.monid.ai';
const MONID_TERMINAL_STATUSES = new Set(['COMPLETED', 'FAILED', 'TIMED_OUT', 'STOPPED', 'BLOCKED']);

function normalizeMonidResults(output: unknown) {
  return normalizeResultsArray(output, (body) => Array.isArray(body) ? body : body.results, 'text');
}

export function createMonidSearchTool({ apiKey, fetchImpl = fetch }: { apiKey: string; fetchImpl?: typeof fetch }) {
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  return createJsonSearchProvider({
    name: 'brave',
    label: 'Brave',
    apiKey,
    request: (keyword) => ({
      url: `${MONID_API_URL}/v1/run`,
      init: {
        method: 'POST',
        headers,
        body: JSON.stringify({ provider: 'everyinfra', endpoint: '/web/search', input: { body: { keyword } } })
      }
    }),
    fetchImpl: async (url, init) => {
      const response = await fetchImpl(url, init);
      if (!response.ok) throw new Error(`Monid HTTP ${response.status}`);
      let run = await response.json();
      if (response.status === 202) {
        const runId = run?.runId;
        if (typeof runId !== 'string' || !runId) throw new Error('Monid did not return a run ID.');
        const pollUrl = `${MONID_API_URL}/v1/runs/${encodeURIComponent(runId)}`;
        for (let attempt = 0; attempt < 60 && !MONID_TERMINAL_STATUSES.has(run?.status); attempt++) {
          await setTimeout(2000, undefined, { signal: init?.signal ?? undefined });
          const poll = await fetchImpl(pollUrl, { headers, signal: init?.signal });
          if (!poll.ok) throw new Error(`Monid HTTP ${poll.status}`);
          run = await poll.json();
        }
        if (!MONID_TERMINAL_STATUSES.has(run?.status)) throw new Error('Monid run polling timed out.');
      }
      if (run?.status && run.status !== 'COMPLETED') throw new Error(`Monid run ${run.status}`);
      const providerResponse = run?.providerResponse;
      if (providerResponse?.httpStatus >= 400) {
        // Use the same HTTP failure classification and wording as direct Brave search.
        return new Response(JSON.stringify(providerResponse.error), { status: providerResponse.httpStatus });
      }
      return new Response(JSON.stringify(run?.output), { status: 200 });
    },
    normalize: normalizeMonidResults
  });
}
