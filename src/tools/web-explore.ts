import { QUESTION_WORDS } from '../orchestration/source-profile.js';
import { prepareLocalPdfQuery } from '../orchestration/local-pdf-links.js';
import { bindings, type More, type StoredPage, type PageStore } from '../cache/page-store.js';
import { resolveLengthLimit } from '../results/length.js';
import { createResearchWorkflow } from '../orchestration/index.js';
import { synthesizeAnswer } from '../orchestration/answer-synthesizer.js';
import type { ResearchEvidence } from '../orchestration/research-types.js';
import { buildExplorePresentation } from '../presentation/explore-presentation.js';
import type { EvidenceCaveatReason } from '../orchestration/evidence-quality.js';
import type { WebExploreResponse } from '../types.js';
import { raceAbort, throwIfAborted } from '../abort.js';
import { prepareEvidenceSources } from './evidence-records.js';
import { allocateResult } from '../results/allocate.js';
import { DEFAULT_RESULTS_CONFIG } from '../results/config.js';
import type { ModelContext, ResultsConfig } from '../results/types.js';
import type { ResearchProgress } from '../orchestration/progress.js';
import { redactUrlForDisplay, redactUrlsInText } from '../orchestration/url.js';
import type { PresentationEnvelope } from '../presentation/types.js';
import { detectInputSecret } from '../safety/secrets.js';
import { secretRefusal } from '../safety/refusal.js';

// Output-only: the orchestrator keeps raw URLs for fetching, and every view is built from this copy.
// Findings and evidence excerpts are page content and stay as read.
function redactStrings<T>(value: T): T {
  if (typeof value === 'string') return redactUrlsInText(value) as T;
  if (Array.isArray(value)) return value.map(redactStrings) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactStrings(item)])) as T;
  }
  return value;
}

function withRedactedUrls(response: WebExploreResponse): WebExploreResponse {
  const redactUrls = <T extends { url: string; requestedUrl?: string }>(item: T): T => ({
    ...item,
    url: redactUrlForDisplay(item.url),
    ...(item.requestedUrl ? { requestedUrl: redactUrlForDisplay(item.requestedUrl) } : {})
  });
  return {
    ...response,
    sources: response.sources.map(redactUrls),
    ...(response.evidence ? { evidence: response.evidence.map(redactUrls) } : {}),
    ...(response.caveat ? { caveat: redactUrlsInText(response.caveat) } : {}),
    ...(response.error ? { error: redactStrings(response.error) } : {}),
    ...(response.requiredSourceFailures ? { requiredSourceFailures: redactStrings(response.requiredSourceFailures) } : {}),
    ...(response.searchUnavailable ? { searchUnavailable: redactStrings(response.searchUnavailable) } : {}),
    ...(response.browserUnavailable ? { browserUnavailable: redactStrings(response.browserUnavailable) } : {}),
    ...(response.searchFailures ? { searchFailures: redactStrings(response.searchFailures) } : {}),
    ...(response.metadata ? { metadata: redactStrings(response.metadata) } : {})
  };
}

function toPublicResponse(response: WebExploreResponse): WebExploreResponse & { presentation: PresentationEnvelope } {
  const redacted = withRedactedUrls(response);
  return { ...redacted, presentation: buildExplorePresentation(redacted) };
}

type ExploreInput = { more?: More; pageStore?: boolean; query: string; signal?: AbortSignal; onProgress?: (event: ResearchProgress) => void };
type ExploreResult = {
  continuation?: { page?: StoredPage; store?: PageStore };
  decision: { action: 'answer' | 'research-again' | 'escalate-headless' };
  evidence: ResearchEvidence[];
  workerPass: unknown;
  metadata?: WebExploreResponse['metadata'];
  terminalFailure?: { code: string; message: string };
  requiredSourceEvidence?: ResearchEvidence[];
  requiredSourceFailures?: NonNullable<WebExploreResponse['requiredSourceFailures']>;
  searchUnavailable?: WebExploreResponse['searchUnavailable'];
  browserUnavailable?: WebExploreResponse['browserUnavailable'];
  searchFailures?: WebExploreResponse['searchFailures'];
  skippedRedditResults?: number;
};
type ExploreRunner = (input: ExploreInput) => Promise<ExploreResult>;

export function createWebExploreTool({
  prepareQuery = prepareLocalPdfQuery,
  explore,
  now = () => performance.now()
}: {
  prepareQuery?: (text: string) => { query: string; unresolved: boolean };
  explore?:
    | {
        run: ExploreRunner;
      }
    | ExploreRunner;
  now?: () => number;
} = {}) {
  let runExplore: ExploreRunner | undefined;
  const getRunExplore = (): ExploreRunner => {
    if (!runExplore) {
      const configured = explore ?? createResearchWorkflow();
      const runner: ExploreRunner = typeof configured === 'function' ? configured : configured.run.bind(configured);
      runExplore = runner;
    }
    return runExplore;
  };

  return async function webExplore({ query, more, signal, onProgress, startedAt, results = DEFAULT_RESULTS_CONFIG, modelContext }: { more?: More; query: string; signal?: AbortSignal; onProgress?: (event: ResearchProgress) => void; startedAt?: number; results?: ResultsConfig; modelContext?: ModelContext }) {
    const localStartedAt = now();
    const durationMs = () => Math.max(0, now() - (startedAt ?? localStartedAt));
    throwIfAborted(signal);
    const secret = detectInputSecret(query) ?? detectInputSecret(more?.url ?? '') ?? detectInputSecret(more?.find ?? '');
    if (secret) return toPublicResponse({ ...secretRefusal(secret), durationMs: durationMs() });
    const normalizedQuery = query.trim();

    if (!normalizedQuery) {
      const result: WebExploreResponse = {
        status: 'error',
        durationMs: durationMs(),
        findings: [],
        sources: [],
        error: { code: 'INVALID_QUERY', message: 'Query must not be empty.' }
      };

      return toPublicResponse(result);
    }

    const safeProgress = onProgress ? (event: ResearchProgress) => {
      try { onProgress(event); } catch { /* Display callbacks must not fail research. */ }
    } : undefined;
    const prepared = more ? { query: normalizedQuery, unresolved: false } : prepareQuery(normalizedQuery);
    if (prepared.unresolved) return toPublicResponse({ status: 'error', sources: [], findings: [], durationMs: durationMs(),
      error: { code: 'LOCAL_PDF_UNRESOLVED', message: 'Could not resolve the local PDF path. Pass the path exactly as the user typed it, keeping quotes around paths with spaces.' } });
    const run = getRunExplore()({ query: prepared.query, ...(more ? { more } : {}), ...(results.pageStore === false ? { pageStore: false } : {}), ...(signal ? { signal } : {}), ...(safeProgress ? { onProgress: safeProgress } : {}) });
    // Backstop: Pi waits for this promise, so answer the cancel right away even if
    // some layer underneath is slow to stop. The run itself keeps its lease in
    // extension.ts until it really settles.
    const result = signal ? await raceAbort(run, signal) : await run;
    throwIfAborted(signal);
    if (more) {
      const pagesRead = result.continuation?.page && result.continuation.store?.current(result.continuation.page) ? 1 : 0;
      safeProgress?.({ phase: 'complete', state: 'settled', searches: 0, fetches: 0, headless: 0, pagesRead, failedReads: 0 });
      throwIfAborted(signal);
      return continuationResponse(more, normalizedQuery, result.continuation, results, modelContext, durationMs());
    }
    const counts = result.metadata?.budget ?? {
      searches: result.metadata?.searchPasses ?? 0,
      fetches: result.metadata?.fetchedPages ?? 0,
      headless: result.metadata?.headlessAttempts ?? 0
    };
    const presentationStats = result.metadata?.presentationStats;
    safeProgress?.({ phase: 'complete', state: 'settled', searches: counts.searches, fetches: counts.fetches, headless: counts.headless, ...(presentationStats ? { pagesRead: presentationStats.pagesRead, failedReads: presentationStats.failedReads } : {}) });
    throwIfAborted(signal);
    if (result.terminalFailure) {
      const required = result.requiredSourceEvidence ?? [];
      const publicEvidence = required;
      const base: WebExploreResponse = {
        status: 'error',
        durationMs: durationMs(),
        findings: required.map((item) => item.summary),
        sources: required.map((item) => ({ title: item.title, url: item.url, ...(item.requestedUrl ? { requestedUrl: item.requestedUrl } : {}), method: item.method })),
        evidence: [],
        error: result.terminalFailure,
        metadata: result.metadata,
        requiredSourceFailures: result.requiredSourceFailures ?? result.metadata?.requiredSourceFailures,
        ...(result.searchUnavailable ? { searchUnavailable: result.searchUnavailable } : {}),
        ...(result.browserUnavailable ? { browserUnavailable: result.browserUnavailable } : {}),
        ...(result.searchFailures ? { searchFailures: result.searchFailures } : {}),
        ...(result.skippedRedditResults ? { skippedRedditResults: result.skippedRedditResults } : {})
      };
      return allocatePublicResponse(base, publicEvidence, normalizedQuery, required.length, results, modelContext);
    }

    const required = result.requiredSourceEvidence ?? [];
    const discretionary = result.evidence.filter((item) => !required.some((direct) =>
      (direct.requestedUrl !== undefined && direct.requestedUrl === item.requestedUrl) || direct.url === item.url
    ));
    const publicEvidence = [...required, ...discretionary].slice(0, required.length + 5);
    const selectedEvidence = publicEvidence.slice(0, 5);
    const sources = publicEvidence.map((item) => ({
      title: item.title,
      url: item.url,
      ...(item.requestedUrl ? { requestedUrl: item.requestedUrl } : {}),
      method: item.method
    }));
    const reasons = (result.metadata?.caveatReasons ?? []) as EvidenceCaveatReason[];
    const decisionPartial = result.decision.action !== 'answer';
    const coveragePartial = reasons.includes('partial-search-coverage');
    const threadCommentsPartial = reasons.includes('partial-thread-comments');
    const synthesized = synthesizeAnswer({
      evidence: selectedEvidence,
      partial: decisionPartial || coveragePartial || threadCommentsPartial,
      // A confident answer with partial coverage mentions only the coverage, not unrelated quality notes.
      caveatReasons: decisionPartial ? reasons : reasons.filter((reason) => reason === 'partial-search-coverage' || reason === 'partial-thread-comments'),
      missingComparisonTargets: result.metadata?.missingComparisonTargets
    });

    const shaped: WebExploreResponse = {
      status: 'ok',
      durationMs: durationMs(),
      findings: synthesized.findings,
      sources,
      evidence: [],
      caveat: synthesized.caveat,
      metadata: result.metadata,
      requiredSourceFailures: result.requiredSourceFailures ?? result.metadata?.requiredSourceFailures,
      ...(result.searchUnavailable ? { searchUnavailable: result.searchUnavailable } : {}),
      ...(result.browserUnavailable ? { browserUnavailable: result.browserUnavailable } : {}),
      ...(result.searchFailures ? { searchFailures: result.searchFailures } : {}),
      ...(result.skippedRedditResults ? { skippedRedditResults: result.skippedRedditResults } : {})
    };

    return allocatePublicResponse(shaped, publicEvidence, normalizedQuery, required.length, results, modelContext);
  };
}

function allocatePublicResponse(base: WebExploreResponse, rawEvidence: ResearchEvidence[], query: string, requiredCount: number, results: ResultsConfig, modelContext?: ModelContext) {
  // URLs and metadata are public output. Candidate text remains the unredacted page content.
  const redacted = withRedactedUrls(base);
  const sources = prepareEvidenceSources(rawEvidence, query, requiredCount).map((source) => ({
    ...source,
    url: redactUrlForDisplay(source.url),
    ...(source.requestedUrl ? { requestedUrl: redactUrlForDisplay(source.requestedUrl) } : {})
  }));
  // Synthesis emits one summary per source in order. Bind it to its allocated ID
  // before removing empty summaries or applying the result budget.
  const cited = redacted.findings.flatMap((text, index) => text ? [{ text, id: sources[index]!.id }] : []);
  const findings = cited.map(finding => finding.text);
  const findingSourceIds = cited.map(finding => [finding.id]);
  const allocation = allocateResult({
    sources,
    findings,
    findingSourceIds,
    context: redacted.metadata ?? {},
    setting: results.lengthLimit,
    ...(modelContext ? { model: modelContext } : {})
  });
  const response: WebExploreResponse = {
    ...redacted,
    findings,
    findingSourceIds,
    evidence: allocation.evidence,
    modelResult: allocation.modelResult,
    metadata: {
      ...(redacted.metadata ?? { searchPasses: 0, fetchedPages: 0, headlessAttempts: 0, exhaustedBudget: false }),
      resultLength: { setting: results.lengthLimit, ...(allocation.effectiveChars !== undefined ? { effectiveChars: allocation.effectiveChars } : {}), contentChars: allocation.modelResult.contentChars, requiredOverflowChars: allocation.requiredOverflowChars, cutSourceIds: allocation.cutSourceIds }
    }
  };
  for (const [index, item] of rawEvidence.entries()) {
    const binding = bindings.get(item);
    const emitted = response.evidence?.[index];
    if (emitted && item.reused) emitted.reused = true;
    if (!binding || !emitted || !binding.store.current(binding.page)) continue;
    const { page } = binding;
    binding.store.recordExcerpts(page, emitted.excerpts);
    if (moreAvailable(page)) emitted.moreUrl = page.requested;
  }
  return { ...response, presentation: buildExplorePresentation(response) };
}

function moreAvailable(page: StoredPage, additionalSeen = 0) {
  return page.seen.size + additionalSeen < page.passages.length &&
    [page.requested, page.url].every(url => redactUrlForDisplay(url) === url);
}

const FIND_WORD = /[\p{L}\p{N}_]+/gu;
const FIND_STOP_WORDS = new Set([...QUESTION_WORDS, 'section', 'page', 'part', 'find', 'explain', 'talk', 'mention', 'per']);

function findStem(word: string) {
  if (word.length <= 3 || word.endsWith('ss')) return word;
  const singular = word.replace(/(ch|sh|ss|x|z)es$|s$/, '$1');
  return singular.replace(/^(.{4,}?)(?:ing|ed|e)$/u, '$1');
}

function continuationResponse(more: More, query: string, state: ExploreResult['continuation'], results: ResultsConfig, model: ModelContext | undefined, durationMs: number) {
  const page = state?.page;
  const empty = (message: string) => toPublicResponse({ status: 'ok', sources: [], findings: [], continuationNotice: message, durationMs });
  if (!page || !state?.store?.current(page)) return empty('That page is not stored in this session. Call again without `more` to read it.');
  const originals = new Map<string, string>();
  for (const word of more.find?.match(FIND_WORD) ?? []) {
    const lower = word.toLowerCase();
    const stem = findStem(lower);
    if (!FIND_STOP_WORDS.has(lower) && !originals.has(stem)) originals.set(stem, word);
  }
  let topic = page.title;
  try {
    topic += ' ' + new URL(page.url).pathname;
  } catch {
    // The title still supplies topic words when the stored URL is invalid.
  }
  const topicTerms = new Set(topic.toLowerCase().match(FIND_WORD)?.map(findStem));
  const allTerms = [...originals.keys()];
  const terms = allTerms.filter(term => !topicTerms.has(term));
  const queryTerms = terms.length ? [...new Set(query.replace(/https?:\/\/\S+/gi, '').toLowerCase().match(/\S+/g))] : [];
  const ranked = page.passages.map((p, index) => {
    const text = p.text.toLowerCase();
    const normalized = allTerms.length ? text.replace(FIND_WORD, findStem) : '';
    const matches = terms.filter(term => normalized.includes(term));
    return { ...p, index, seen: page.seen.has(index), matches,
      matchesAll: allTerms.every(term => normalized.includes(term)),
      queryScore: queryTerms.filter(term => text.includes(term)).length };
  });
  const present = new Set<string>();
  const missing: string[] = [];
  for (const term of terms) {
    const count = ranked.filter(p => p.matches.includes(term)).length;
    if (!count) missing.push(originals.get(term)!);
    else if (count <= ranked.length / 2) present.add(term);
  }
  if (missing.length && !present.size) return empty(`No passage on this page matches "${more.find}".`);
  const preferFullMatch = allTerms.length > 0 && !present.size && ranked.some(p => p.matchesAll);
  const candidates = ranked.map(p => ({ ...p, score: p.matches.filter(term => present.has(term)).length }))
    .filter(p => present.size ? p.score > 0 : preferFullMatch ? p.matchesAll : !p.seen)
    .sort((a, b) => b.score - a.score || Number(a.seen) - Number(b.seen) || b.matches.length - a.matches.length || b.queryScore - a.queryScore || a.index - b.index);
  if (!candidates.length) return empty('Nothing more on this page.');
  const limit = resolveLengthLimit(results.lengthLimit, model?.contextWindow);
  let available = limit.kind === 'bounded' ? limit.chars : 2700;
  const selected = [];
  for (const p of candidates) {
    if (p.seen !== candidates[0].seen) break;
    const size = Array.from(p.text).length + Number(selected.length > 0);
    if (size > available) break;
    selected.push(p);
    available -= size;
  }
  const source = { title: page.title, url: page.url, requestedUrl: page.requested, method: page.method };
  const showHint = !missing.length && moreAvailable(page, selected.filter(p => !p.seen).length);
  const response = toPublicResponse({ status: 'ok', sources: [source], findings: [], durationMs,
    ...(missing.length ? { continuationNotice: `Not on this page: ${missing.map(word => JSON.stringify(word)).join(', ')}. Showing passages that match the other words.` } : {}),
    metadata: { searchPasses: 0, fetchedPages: 0, headlessAttempts: 0, exhaustedBudget: false,
      presentationStats: { searches: 0, executedQueries: [], pagesRead: 1, failedReads: 0, methods: { [page.method]: 1 } } },
    evidence: [{ ...source, id: 'S1', reused: true, retrievedAt: page.retrievedAt, retrievalCut: page.retrievalCut,
      excerpts: selected.map(p => ({ text: p.text })), alreadyShown: selected[0]?.seen, ...(showHint ? { moreUrl: page.requested } : {}),
      safety: { markedParagraphs: selected.flatMap(p => p.safety.flaggedParagraphs), agentNotes: selected[0]?.safety.agentNotes ?? [] } }] });
  for (const p of selected) page.seen.add(p.index);
  return response;
}
