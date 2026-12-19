import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContextSearchTool } from '../../src/search/context.js';
import { createBackendSet } from '../../src/backends/factory.js';
import { DEFAULT_BACKEND_CONFIG, DUCKDUCKGO_FALLBACK_PROVIDERS, usableSearchProviders } from '../../src/backends/config.js';
import { checkBackendHealth } from '../../src/backends/doctor.js';
import { buildBackendSettingsItems } from '../../src/commands/web-agent-config.js';
import { createResearchWorkflow } from '../../src/orchestration/index.js';
import { createWebExploreTool } from '../../src/tools/web-explore.js';
import extension from '../../src/extension.js';
import { createHttpFetcher } from '../../src/fetch/http-fetch.js';
import { planSearchQueries } from '../../src/orchestration/query-planner.js';

const KEY = "fixture-context-quote'\\secret";
const ENDPOINT = 'https://api.context.dev/v1/web/search';
const DESCRIPTION = 'A search description, not a retrieved Highlight.';
let server: Server;
let origin: string;
let mode = 'ok';
let requests: Array<{ path: string; authorization: string | undefined; body: any }> = [];
let closedWhileReading = false;
let responseStarted = false;

function hit(code: unknown = 'SUCCESS', highlights: unknown = ['Query-relevant passage']) {
  return { title: 'Source', url: `${origin}/source`, description: DESCRIPTION, highlights: { code, highlights } };
}

const transport: typeof fetch = async (input, init) => {
  expect(String(input)).toBe(ENDPOINT);
  const response = await fetch(`${origin}/v1/web/search`, init);
  responseStarted = true;
  return response;
};
const config = () => ({ ...DEFAULT_BACKEND_CONFIG, search: { provider: 'context' as const } });
const provider = (fetchImpl = transport) => createContextSearchTool({ apiKey: KEY, fetchImpl });
function safe(result: unknown) {
  const text = JSON.stringify(result);
  expect(text).not.toContain(KEY);
  expect(text).not.toContain(JSON.stringify(KEY).slice(1, -1));
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    if (req.url === '/source') {
      res.setHeader('content-type', 'text/html');
      res.end('<html><title>Source</title><article><h1>Current source</h1><p>PostgreSQL CREATE INDEX creates an index. Query-relevant documentation is available from this source. Repeatable local research evidence.</p></article></html>');
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ path: req.url!, authorization: req.headers.authorization, body });
    if (mode === 'body-hang') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"results":');
      res.on('close', () => { closedWhileReading = true; });
      return;
    }
    if (mode.startsWith('http-')) {
      res.writeHead(Number(mode.slice(5)), { 'content-type': 'application/json', 'retry-after': '2' });
      res.end(JSON.stringify({ status: KEY, error_code: KEY, message: `Rejected ${KEY}`, error_data: { private: JSON.stringify(KEY) } }));
      return;
    }
    res.setHeader('content-type', 'application/json');
    if (mode === 'invalid-json') { res.end('{'); return; }
    if (mode === 'malformed-results') { res.end(JSON.stringify({ results: {} })); return; }
    if (mode === 'error-envelope') { res.end(JSON.stringify({ results: [], error_code: KEY, message: KEY })); return; }
    const results = mode === 'empty' ? [] : mode === 'invalid-row' ? [{ url: 'javascript:alert(1)' }] :
      mode === 'failed-highlights' ? [hit('TIMEOUT', ['Stale passage must not be used'])] :
      mode === 'unknown-code' ? [hit('FUTURE_UNAVAILABLE', ['Unverified passage'])] :
      mode === 'empty-highlights' ? [hit('SUCCESS', [])] :
      mode === 'malformed-code' ? [hit({ private: KEY })] : [hit()];
    res.end(JSON.stringify({ results, ...(mode === 'partial' ? { partial: true } : {}) }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => { mode = 'ok'; requests = []; closedWhileReading = false; responseStarted = false; vi.stubEnv('CONTEXT_DEV_API_KEY', KEY); });
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });

describe('Context through native HTTP', () => {
  it('sends only the query and enabled Highlights, with a header credential', async () => {
    const result = await provider()({ query: ' query ' });
    expect(result.status).toBe('ok');
    expect(result.results[0].snippet).toBe('Query-relevant passage');
    expect(requests).toEqual([{ path: '/v1/web/search', authorization: `Bearer ${KEY}`, body: { query: 'query', highlightsOptions: { enabled: true } } }]);
    safe(result);
  });
  it('does not call HTTP without a key or with a blank query', async () => {
    expect((await createContextSearchTool({ fetchImpl: transport })({ query: 'query' })).error?.failure?.kind).toBe('not_configured');
    expect((await provider()({ query: '  ' })).error?.failure?.kind).toBe('bad_request');
    expect(requests).toHaveLength(0);
  });
  it.each([
    ['ASCII boundary', 'a'.repeat(500), true],
    ['ASCII over limit', 'a'.repeat(501), false],
    ['Unicode boundary', '🧭'.repeat(500), true],
    ['Unicode over limit', '🧭'.repeat(501), false]
  ] as const)('validates the planned %s query before HTTP', async (_name, query, allowed) => {
    const planned = planSearchQueries({ originalQuery: query, passIndex: 0, previousQueries: [], gaps: [] })[0];
    const result = await provider()({ query: planned });
    expect(result.status).toBe(allowed ? 'ok' : 'error');
    expect(requests).toHaveLength(allowed ? 1 : 0);
    if (allowed) expect(requests[0].body.query).toBe(query);
    else expect(result.error?.failure?.kind).toBe('bad_request');
  });
  it.each(['failed-highlights', 'unknown-code', 'empty-highlights'])('uses description for %s', async (scenario) => {
    mode = scenario;
    const result = await provider()({ query: 'query' });
    expect(result.status).toBe('ok');
    expect(result.results[0].snippet).toBe(DESCRIPTION);
  });
  it('accepts an empty successful result without inventing content', async () => {
    mode = 'empty';
    expect(await provider()({ query: 'query' })).toMatchObject({ status: 'ok', results: [] });
  });
  it.each(['invalid-json', 'malformed-results', 'invalid-row', 'malformed-code', 'partial', 'error-envelope'])('fails explicitly for %s', async (scenario) => {
    mode = scenario;
    const result = await provider()({ query: 'query' });
    expect(result).toMatchObject({ status: 'error', results: [], error: { code: 'BAD_RESPONSE' } });
    safe(result);
  });
  it.each([[400, 'bad_request'], [401, 'auth_failed'], [402, 'quota_exhausted'], [403, 'auth_failed'], [408, 'transient'], [429, 'rate_limited'], [500, 'transient']])('preserves safe HTTP %s classification', async (status, kind) => {
    mode = `http-${status}`;
    const result = await provider()({ query: 'query' });
    expect(result).toMatchObject({ status: 'error', error: { message: `Context search request failed: HTTP ${status}`, failure: { kind, httpStatus: status } } });
    if (status === 429) expect(result.error?.failure?.providerRetryAfterMs).toBe(2_000);
    safe(result);
  });
  it('explains a malformed header without reflecting the pasted key', async () => {
    const tool = createContextSearchTool({ apiKey: KEY + '\n' + KEY, fetchImpl: async (_url, init) => {
      new Headers(init?.headers);
      throw new Error('expected an invalid header');
    } });
    const response = await tool({ query: 'test' });
    expect(response.error?.message).toContain('check for a stray newline');
    safe(response);
  });
  it.each([KEY, JSON.stringify(KEY)])('does not reflect transport exception text %s', async (secret) => {
    const result = await provider(async () => { throw new Error(secret); })({ query: 'query' });
    expect(result.status).toBe('error');
    expect(result.error?.failure?.kind).toBe('transient');
    expect(result.error?.message).toContain('the request did not complete');
    safe(result);
  });
  it('cancels an actual unfinished HTTP body', async () => {
    mode = 'body-hang';
    const controller = new AbortController();
    const pending = provider()({ query: 'query', signal: controller.signal });
    await expect.poll(() => responseStarted, { timeout: 1_000 }).toBe(true);
    controller.abort(new Error(KEY));
    const result = await pending;
    expect(result.status).toBe('error');
    safe(result);
    await expect.poll(() => closedWhileReading, { timeout: 1_000 }).toBe(true);
  });
});

describe('Context native consumers', () => {
  it('requires explicit opt-in and never joins DuckDuckGo fallback', () => {
    expect(usableSearchProviders(DEFAULT_BACKEND_CONFIG.search)).not.toContain('context');
    expect(usableSearchProviders(config().search)).toContain('context');
    expect(DUCKDUCKGO_FALLBACK_PROVIDERS).not.toContain('context');
  });
  it('offers the selectable backend and a non-editable secret settings row', () => {
    const items = buildBackendSettingsItems('project', config(), {});
    expect(items.find((item) => item.id === 'backend:search:provider')?.values).toContain('context');
    expect(items.find((item) => item.id === 'backend:secret:context')).toMatchObject({ label: 'Context API key', currentValue: 'env var', values: ['env var'] });
    safe(items);
  });
  it('reports actual doctor health and missing credentials', async () => {
    const lines = await checkBackendHealth(config(), { fetchImpl: transport });
    expect(lines).toContain('search backend: context ok');
    vi.stubEnv('CONTEXT_DEV_API_KEY', '');
    const missing = await checkBackendHealth(config(), { fetchImpl: transport });
    expect(missing).toContain('search backend: context warning (missing CONTEXT_DEV_API_KEY)');
  });
  it('reports HTTP doctor warnings and fanout missing-key warnings safely', async () => {
    mode = 'http-401';
    const lines = await checkBackendHealth(config(), { fetchImpl: transport });
    expect(lines.some((line) => line.includes('context warning') && line.includes('HTTP 401'))).toBe(true);
    safe(lines);
    vi.stubEnv('CONTEXT_DEV_API_KEY', '');
    const missing = await checkBackendHealth({ ...config(), search: { provider: 'duckduckgo', fanout: { mode: 'on', providers: ['context'] } } }, { fetchImpl: transport });
    expect(missing).toContain('search fanout provider context warning (missing CONTEXT_DEV_API_KEY)');
  });
  it('runs registered Pi web_explore through the factory and actual HTTP research path', async () => {
    const backends = createBackendSet(config(), { createContextSearch: ({ apiKey }: { apiKey?: string }) => createContextSearchTool({ apiKey, fetchImpl: transport }) });
    const workflow = createResearchWorkflow({
      search: backends.search,
      fetchPage: ({ url, query, signal }) => createHttpFetcher()(url, query, signal),
      headlessFetch: async ({ url }) => ({ status: 'unsupported', url, metadata: { method: 'headless', cacheHit: false } })
    });
    const tools: any[] = [];
    extension({ registerTool: (tool: any) => tools.push(tool), registerCommand() {}, on() {}, __webExploreTool: createWebExploreTool({ explore: workflow }) } as never);
    try {
      const result = await tools.find((tool) => tool.name === 'web_explore').execute('context-http', { query: 'PostgreSQL CREATE INDEX documentation' });
      expect(result.isError).not.toBe(true);
      expect(result.details.sources.length).toBeGreaterThan(0);
      expect(requests.length).toBeGreaterThan(0);
      safe(result);
    } finally { await workflow.close(); await backends.close(); }
  });
});
