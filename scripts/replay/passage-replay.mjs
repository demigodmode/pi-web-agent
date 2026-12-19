#!/usr/bin/env node
// Offline replay of the registered web_explore tool against a built tag (#133).
//
//   node scripts/replay/passage-replay.mjs matrix --build v1.17.0=66d26fb --build v1.18.1=836fccb
//   node scripts/replay/passage-replay.mjs matrix --build candidate=HEAD --lengths auto8k,standard
//
// matrix: for each build, makes a detached worktree in /tmp/pwa-replay-<label>, npm ci + build,
// runs every question x length cell in a fresh child process (cold, twice), then removes the worktree.
// run: one cell in one process; used by matrix, also usable directly with --dist.
//
// The shim: before the build's dist/backends/factory.js is evaluated, a Node load hook renames its
// createBackendSet to a base function and exports a wrapper that merges the replay deps into the
// factory's own deps argument. Nothing under the tag's checkout is edited; the hook exists only in
// this process. The deps use the factory's existing seams: createModelFetch (page and reader HTTP),
// createDuckDuckGoSearch (recorded search rows), networkGuard (no DNS), createHeadlessFetch (blocked),
// resolveGithubToken (no token lookup). Orchestration, extraction, section selection, allocation and
// serialization all run from the loaded build.

import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import dns from 'node:dns';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const DEFAULT_MANIFESTS = [path.join(REPO, 'tests', 'replay', 'passage-manifest.json')];
const DEFAULT_OUT = path.join(REPO, 'local_docs', 'replay-results', '133-smoke');
const DEFAULT_LENGTHS = ['auto8k', 'standard'];
const CELL_TIMEOUT_MS = 300_000;

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

function loadManifest(paths = DEFAULT_MANIFESTS) {
  const parts = paths.map((p) => JSON.parse(readFileSync(p, 'utf8')));
  const base = parts.find((p) => p.lengths && p.clock) ?? parts[0];
  const manifest = { ...base, pages: {}, questions: [] };
  for (const part of parts) {
    if (part.fixtureDir !== parts[0].fixtureDir) throw new Error('manifests must share fixtureDir');
    Object.assign(manifest.pages, part.pages);
    manifest.questions.push(...part.questions);
  }
  const ids = manifest.questions.map((q) => q.id);
  if (new Set(ids).size !== ids.length) throw new Error('duplicate question ids across manifests');
  for (const [key, page] of Object.entries(manifest.pages)) {
    const bytes = readFileSync(path.join(REPO, manifest.fixtureDir, page.file));
    if (sha256(bytes) !== page.sha256) throw new Error(`fixture hash mismatch for ${key}: ${page.file}`);
  }
  for (const question of manifest.questions) {
    if (!question.searchFixture) throw new Error(`no captured search for ${question.id}`);
    const bytes = readFileSync(path.join(REPO, manifest.fixtureDir, question.searchFixture.file));
    if (sha256(bytes) !== question.searchFixture.sha256) throw new Error(`search fixture hash mismatch: ${question.id}`);
  }
  return manifest;
}

function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const opts = { mode, builds: [], prebuilt: [], manifests: [], lengths: DEFAULT_LENGTHS, questions: null, out: DEFAULT_OUT, repeat: 2 };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    const value = () => {
      const v = rest[++i];
      if (v === undefined) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (flag === '--build') {
      const [label, ref] = value().split('=');
      if (!label || !ref) throw new Error('--build needs label=ref');
      opts.builds.push({ label, ref });
    } else if (flag === '--prebuilt') {
      const [label, dir] = value().split('=');
      if (!label || !dir) throw new Error('--prebuilt needs label=worktree-path');
      opts.prebuilt.push({ label, dir: path.resolve(dir) });
    } else if (flag === '--manifest') {
      opts.manifests.push(path.resolve(value()));
    } else if (flag === '--lengths') opts.lengths = value().split(',');
    else if (flag === '--questions') opts.questions = value().split(',');
    else if (flag === '--out') opts.out = path.resolve(value());
    else if (flag === '--repeat') opts.repeat = Number(value());
    else if (flag === '--dist') opts.dist = path.resolve(value());
    else if (flag === '--label') opts.label = value();
    else if (flag === '--sha') opts.sha = value();
    else if (flag === '--question') opts.question = value();
    else if (flag === '--length') opts.length = value();
    else if (flag === '--file') opts.file = path.resolve(value());
    else throw new Error(`unknown flag ${flag}`);
  }
  return opts;
}

// ---------------------------------------------------------------- matrix

function git(args, opts = {}) {
  return (execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8', ...opts }) ?? '').trim();
}

function buildTag({ label, ref, dir }, manifest, opts) {
  // A prebuilt tree (--prebuilt) is built by the caller and is neither created nor removed here.
  const prebuilt = Boolean(dir);
  const sha = prebuilt ? 'prebuilt' : git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  const wt = prebuilt ? dir : `/tmp/pwa-replay-${label}`;
  if (!prebuilt) {
    if (existsSync(wt)) throw new Error(`${wt} already exists; remove it first`);
    git(['worktree', 'add', '--detach', wt, sha], { stdio: 'inherit' });
  }
  const cells = [];
  try {
    const env = { ...process.env };
    if (!prebuilt) {
      execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: wt, stdio: 'inherit', timeout: 900_000, env });
      execFileSync('npm', ['run', 'build'], { cwd: wt, stdio: 'inherit', timeout: 600_000, env });
    }
    const dist = path.join(wt, 'dist');
    const questions = manifest.questions.filter((q) => !opts.questions || opts.questions.includes(q.id));
    mkdirSync(path.join(opts.out, label), { recursive: true });
    for (const length of opts.lengths) {
      for (const question of questions) {
        const runs = [];
        for (let r = 1; r <= opts.repeat; r++) {
          const file = path.join(opts.out, label, `${question.id}.${length}.run${r}.json`);
          const child = spawnSync(process.execPath, [
            fileURLToPath(import.meta.url), 'run',
            '--dist', dist, '--label', label, '--sha', sha,
            '--question', question.id, '--length', length, '--file', file,
            ...opts.manifests.flatMap((m) => ['--manifest', m])
          ], { cwd: REPO, encoding: 'utf8', timeout: CELL_TIMEOUT_MS, env: minimalEnv() });
          const ok = child.status === 0 && existsSync(file);
          const record = ok ? JSON.parse(readFileSync(file, 'utf8')) : null;
          runs.push({ run: r, exit: child.status, signal: child.signal, record, stderr: ok ? '' : (child.stderr ?? '').slice(-2000) });
        }
        cells.push(summarizeCell(label, question, length, runs));
      }
    }
  } finally {
    if (!prebuilt) git(['worktree', 'remove', '--force', wt], { stdio: 'inherit' });
  }
  return { label, sha, cells };
}

function summarizeCell(label, question, length, runs) {
  const good = runs.filter((r) => r.record);
  const texts = good.map((r) => r.record.textSha256);
  const identical = good.length === runs.length && texts.length > 0 && texts.every((t) => t === texts[0]);
  const first = good[0]?.record;
  return {
    label, question: question.id, length,
    ok: good.length === runs.length,
    identical,
    textSha256: texts[0] ?? null,
    contentCount: first?.contentCount ?? null,
    cutNotices: first?.cutNotices ?? null,
    settings: first?.settings ?? null,
    failures: runs.filter((r) => !r.record).map((r) => ({ run: r.run, exit: r.exit, signal: r.signal, stderr: r.stderr })),
    runs: runs.map((r) => ({ run: r.run, exit: r.exit, file: r.record ? undefined : null, unrecorded: r.record?.unrecorded ?? null }))
  };
}

function minimalEnv() {
  const keep = {};
  for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR']) if (process.env[key]) keep[key] = process.env[key];
  return keep;
}

function runMatrix(opts) {
  if (opts.builds.length === 0 && opts.prebuilt.length === 0) throw new Error('matrix needs at least one --build or --prebuilt');
  const manifest = loadManifest(opts.manifests.length ? opts.manifests : undefined);
  mkdirSync(opts.out, { recursive: true });
  const results = [];
  for (const build of [...opts.builds, ...opts.prebuilt]) results.push(buildTag(build, manifest, opts));
  const summary = {
    repo: 'pi-web-agent replay-133',
    lengths: opts.lengths,
    repeat: opts.repeat,
    builds: results.map((b) => ({ label: b.label, sha: b.sha, cells: b.cells.map(({ runs, ...c }) => c) }))
  };
  writeFileSync(path.join(opts.out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  for (const b of results) {
    for (const c of b.cells) {
      console.log(`${b.label}\t${c.length}\t${c.question}\tok=${c.ok}\tidentical=${c.identical}\tsources=${c.contentCount?.sources ?? '-'}\texcerpts=${c.contentCount?.excerpts ?? '-'}\tchars=${c.contentCount?.chars ?? '-'}\tcuts=${c.cutNotices?.length ?? '-'}`);
      for (const f of c.failures) console.log(`  FAIL run ${f.run}: exit=${f.exit} ${f.stderr}`);
    }
  }
  const bad = results.flatMap((b) => b.cells).filter((c) => !c.ok || !c.identical).length;
  console.log(`results: ${opts.out}  cells not clean: ${bad}`);
  process.exitCode = bad === 0 ? 0 : 1;
}

// ---------------------------------------------------------------- run (one cell, one process)

async function runCell(opts) {
  const manifest = loadManifest(opts.manifests.length ? opts.manifests : undefined);
  const question = manifest.questions.find((q) => q.id === opts.question);
  const length = manifest.lengths[opts.length];
  if (!question) throw new Error(`unknown question ${opts.question}`);
  if (!length) throw new Error(`unknown length ${opts.length}`);
  const distDir = opts.dist;
  const frozenMs = Date.parse(manifest.clock.frozenAt);

  // Network and browser block. Any touch is recorded, and the replay fails on it even when the build swallows the error.
  const unrecorded = [];
  const blocked = (what) => {
    unrecorded.push(what);
    throw new TypeError(`replay: unrecorded request: ${what}`);
  };
  globalThis.fetch = async (input) => blocked(`global fetch ${typeof input === 'string' ? input : input?.url ?? String(input)}`);
  net.Socket.prototype.connect = function connectBlocked(...args) { return blocked(`socket connect ${JSON.stringify(args[0]).slice(0, 200)}`); };
  dns.lookup = (host, ...rest) => { const cb = rest.at(-1); const err = new Error(`replay: DNS blocked for ${host}`); if (typeof cb === 'function') process.nextTick(cb, err); unrecorded.push(`dns ${host}`); };
  dns.promises.lookup = async (host) => blocked(`dns ${host}`);

  // Clock frozen: Date and the extension's clock seam report the same instant every run.
  const RealDate = Date;
  globalThis.Date = class FrozenDate extends RealDate {
    constructor(...args) { if (args.length === 0) super(frozenMs); else super(...args); }
    static now() { return frozenMs; }
  };

  // Recorded routes: the exact URLs the build may request for this question's pages.
  const routes = new Map();
  const pageRows = [];
  // The captured search for this question: its replayRows are the search results the build sees, in order.
  const searchBytes = readFileSync(path.join(REPO, manifest.fixtureDir, question.searchFixture.file));
  if (sha256(searchBytes) !== question.searchFixture.sha256) throw new Error(`search fixture hash mismatch for ${question.id}`);
  const searchFixture = JSON.parse(searchBytes.toString('utf8'));
  for (const row of searchFixture.replayRows) {
    const page = manifest.pages[row.page];
    const bytes = readFileSync(path.join(REPO, manifest.fixtureDir, page.file));
    pageRows.push({ title: row.title, url: row.url, snippet: row.snippet });
    if (page.reader === 'github-thread') {
      const { title, body } = threadEnvelope(bytes.toString('utf8'), page);
      routes.set(page.apiItemUrl, { body: JSON.stringify({ title, body, html_url: page.url }), contentType: 'application/json' });
      routes.set(`${page.apiItemUrl}/comments?per_page=100`, { body: '[]', contentType: 'application/json' });
    } else {
      // The row's URL is the one the build requests (it can be a live variant of the page constant URL).
      routes.set(row.url, { body: bytes, contentType: page.served.contentType });
    }
  }

  const requests = [];
  const replayFetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method ?? 'GET').toUpperCase();
    requests.push(`${method} ${url}`);
    const route = routes.get(url);
    if (!route || method !== 'GET') blocked(`${method} ${url}`);
    const response = new Response(route.body, { status: 200, headers: { 'content-type': route.contentType } });
    Object.defineProperty(response, 'url', { value: url });
    return response;
  };

  const searchQueries = [];
  // Set once the loaded build's presentation module is imported (below); the search rows go through it.
  let buildSearchPresentation = () => undefined;
  const search = async ({ query }) => {
    searchQueries.push(query);
    const result = { status: 'ok', results: pageRows.map((row) => ({ ...row })), metadata: { backend: 'duckduckgo', cacheHit: false } };
    return { ...result, presentation: buildSearchPresentation(result) };
  };
  const stubGuard = {
    isBlockedAddress: () => false,
    resolveHost: async (host) => ({ status: 'unresolved', host }),
    checkHost: async () => ({ allowed: true, unresolved: true }),
    assertUrlAllowed: async () => undefined
  };
  const shimDeps = {
    createDuckDuckGoSearch: () => search,
    createModelFetch: () => replayFetch,
    networkGuard: stubGuard,
    createHeadlessFetch: () => async () => blocked('headless browser fetch'),
    createGuardProxy: async () => blocked('guard proxy start'),
    resolveGithubToken: async () => ({ source: 'none' }),
    policy: { now: () => frozenMs, sleep: async () => undefined, random: () => 0.5 }
  };
  globalThis.__pwaReplayShim = { deps: shimDeps };

  // The hook is the only place the tag is touched, and only in memory.
  const { registerHooks } = await import('node:module');
  const factoryUrl = pathToFileURL(path.join(distDir, 'backends', 'factory.js')).href;
  let shimApplied = false;
  registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (url !== factoryUrl) return loaded;
      const source = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString('utf8');
      const signature = 'export function createBackendSet(';
      if (source.split(signature).length !== 2) throw new Error(`replay shim: expected one ${signature} in ${url}`);
      shimApplied = true;
      const patched = source.replace(signature, 'function createBackendSetBase(') + `
export function createBackendSet(config, deps = {}) {
  return createBackendSetBase(config, { ...globalThis.__pwaReplayShim.deps, ...deps });
}
`;
      return { ...loaded, source: patched };
    }
  });

  const dist = (...parts) => pathToFileURL(path.join(distDir, ...parts)).href;
  const extension = (await import(dist('extension.js'))).default;
  const presentation = await import(dist('presentation', 'config.js'));
  const backends = await import(dist('backends', 'config.js'));
  const lengthModule = await import(dist('results', 'length.js'));
  const searchPresentation = await import(dist('presentation', 'search-presentation.js'));
  buildSearchPresentation = searchPresentation.buildSearchPresentation;

  const resultsSetting = { lengthLimit: length.lengthLimit };
  const tools = [];
  const pi = {
    registerTool: (def) => tools.push(def),
    registerCommand: () => undefined,
    on: () => undefined,
    __presentationConfigStore: {
      load: async () => ({
        effectiveConfig: presentation.DEFAULT_PRESENTATION_CONFIG,
        effectiveBackends: backends.DEFAULT_BACKEND_CONFIG,
        effectiveResults: resultsSetting
      })
    },
    __webExploreNow: () => 0
  };
  extension(pi);
  const tool = tools.find((t) => t.name === 'web_explore');
  if (!tool) throw new Error('web_explore was not registered');

  const ctx = { model: { id: 'replay-fixed', provider: 'replay', contextWindow: length.contextWindow ?? 8192 } };
  let toolResult;
  let thrown;
  try {
    toolResult = await tool.execute('replay-call-1', { query: question.prompt }, undefined, () => undefined, ctx);
  } catch (error) {
    thrown = String(error?.stack ?? error);
  }

  const text = toolResult?.content?.map((part) => part.text ?? '').join('\n') ?? '';
  const evidence = toolResult?.details?.evidence ?? [];
  const excerpts = evidence.flatMap((source) => source.excerpts ?? []);
  const cutNotices = text.split('\n').filter((line) => /\b(cut|cuts|omitted|truncated|not read|left out|trimmed)\b|didn't fit|did not fit|more relevant text|Still open|Required source/i.test(line));
  const structuralCuts = evidence.map((source) => ({
    id: source.id,
    retrievalCut: source.retrievalCut === true,
    selectionOmitted: source.selectionOmitted === true,
    spaceCut: source.spaceCut === true
  }));
  const record = {
    label: opts.label,
    sha: opts.sha,
    question: question.id,
    prompt: question.prompt,
    length: opts.length,
    settings: {
      lengthSetting: length,
      resolvedLength: lengthModule.resolveLengthLimit(length.lengthLimit, length.contextWindow),
      backend: backends.DEFAULT_BACKEND_CONFIG,
      searchRows: pageRows.length,
      shimApplied
    },
    status: toolResult?.isError ? 'error' : (thrown ? 'threw' : 'ok'),
    thrown: thrown ?? null,
    serialized: text,
    textSha256: sha256(text),
    contentCount: { sources: evidence.length, excerpts: excerpts.length, chars: excerpts.reduce((n, e) => n + Array.from(e.text ?? '').length, 0) },
    cutNotices,
    structuralCuts,
    searchQueries,
    requests,
    unrecorded
  };
  writeFileSync(opts.file, JSON.stringify(record, null, 2) + '\n');
  if (unrecorded.length > 0) {
    console.error(`replay failed: unrecorded requests: ${unrecorded.join('; ')}`);
    process.exitCode = 3;
  } else if (!shimApplied) {
    console.error('replay failed: shim did not apply to the factory module');
    process.exitCode = 4;
  }
}

// The reader text for a saved thread: title from the heading, body after the URL and timestamp lines.
// Served as one issue body with no comments, so the build's GitHub reader returns this text.
function threadEnvelope(text, page) {
  const lines = text.split('\n');
  const title = lines[0].replace(/^#\s*/, '').trim();
  const skipBlank = (i) => { while (i < lines.length && !lines[i].trim()) i++; return i; };
  let i = skipBlank(1);
  if (!lines[i]?.startsWith('https://')) throw new Error(`thread fixture header not as expected: ${page.file}`);
  i = skipBlank(i + 2);
  return { title, body: lines.slice(i).join('\n').trimEnd() };
}

// ---------------------------------------------------------------- entry

const opts = parseArgs(process.argv.slice(2));
if (opts.mode === 'matrix') {
  runMatrix(opts);
} else if (opts.mode === 'run') {
  await runCell(opts);
} else if (opts.mode === 'verify') {
  loadManifest(opts.manifests.length ? opts.manifests : undefined);
  console.log('fixture hashes match the manifest(s)');
} else {
  console.error('usage: passage-replay.mjs matrix|run|verify [flags]');
  process.exitCode = 2;
}
