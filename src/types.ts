import type { PresentationEnvelope } from './presentation/types.js';
import type { PresentationStats } from './orchestration/presentation-stats.js';
import type { LengthLimit, ModelResultSelection } from './results/types.js';
import type { SourceSafety } from './safety/types.js';
import type { EmittedSourceSafety } from './safety/types.js';

export const TOOL_STATUSES = [
  'ok',
  'needs_headless',
  'blocked',
  'unsupported',
  'error'
] as const;

export type ToolStatus = (typeof TOOL_STATUSES)[number];

export type SearchResult = {
  title: string;
  url: string;
  snippet: string;
};

export type SearchProviderName = 'duckduckgo' | 'searxng' | 'brave' | 'youcom' | 'exa' | 'context' | 'tavily' | 'parallel' | 'google-serp' | 'degoog' | 'keenable' | 'firecrawl';

export type FanoutMode = 'off' | 'on' | 'auto';

export type FanoutMetadata = {
  mode: Exclude<FanoutMode, 'off'>;
  providers: SearchProviderName[]; // providers that actually contributed results
  skipped?: SearchProviderName[];  // providers queried but errored or returned nothing
  outcomes?: FanoutOutcome[];
};

export type FailureKind =
  | 'rate_limited'
  | 'quota_exhausted'
  | 'auth_failed'
  | 'not_found_or_inaccessible'
  | 'not_configured'
  | 'transient'
  | 'blocked'
  | 'bad_response'
  | 'bad_request'
  | 'config_global'
  | 'guard_refused'
  /** The site refuses automated reads by policy (Reddit #149). Never escalates, never falls back. */
  | 'site_blocks_automation';

export type FailureInfo = {
  kind: FailureKind;
  httpStatus?: number;
  /** Documented provider body code or tag, e.g. Exa `NO_MORE_CREDITS`. */
  providerCode?: string;
  /** Exactly what the provider reported, uncapped. */
  providerRetryAfterMs?: number;
};

export type Attempt = {
  backend: string;
  outcome: 'results' | 'empty' | 'failed' | 'skipped' | 'retried';
  failure?: FailureInfo;
  skipReason?: 'cooling_down' | 'disabled';
  cooldownUntil?: number;
  /** The provider's own message for a user-fixable failure, e.g. a missing key or base URL. */
  detail?: string;
  /** The provider's error text for a failed or skipped attempt. */
  message?: string;
};

export type SearchCoverage = {
  partial: true;
  unavailable: Array<{ provider: string; kind: FailureKind }>;
};

export type FanoutOutcome = {
  provider: SearchProviderName;
  outcome: 'results' | 'empty' | 'failed' | 'skipped';
  count?: number;
  failure?: FailureInfo;
  skipReason?: 'cooling_down' | 'disabled';
};

export type ToolError = {
  code: string;
  message: string;
  failure?: FailureInfo;
};

export type SearchMetadata = {
  backend: 'duckduckgo' | 'searxng' | 'brave' | 'youcom' | 'exa' | 'context' | 'tavily' | 'parallel' | 'google-serp' | 'degoog' | 'keenable' | 'firecrawl';
  cacheHit: boolean;
  fallbackFrom?: 'searxng' | 'brave' | 'youcom' | 'exa' | 'context' | 'tavily' | 'parallel' | 'google-serp' | 'degoog' | 'keenable' | 'firecrawl' | 'duckduckgo';
  fallbackReason?: string;
  fanout?: FanoutMetadata;
  attempts?: Attempt[];
  coverage?: SearchCoverage;
};

export type FetchMethod = 'http' | 'headless' | 'firecrawl' | 'github' | 'pdf' | 'youtube';

export type ResearchFetchInput = {
  url: string;
  query?: string;
  /** Cancels the fetch (#59). */
  signal?: AbortSignal;
};

export type SearchInput = {
  query: string;
  /** Cancels the search (#59). */
  signal?: AbortSignal;
};

export type FetchMetadata = {
  method: FetchMethod;
  cacheHit: boolean;
  fallbackFrom?: 'firecrawl';
  fallbackReason?: string;
  contentType?: string;
  /** The producer knows that source text existed beyond what it returned. */
  retrievalCut?: boolean;
  /** The producer intentionally selected part of a fetched/read source. */
  selectionOmitted?: boolean;
  /** @deprecated Compatibility marker; it does not establish why text was omitted. */
  truncated?: boolean;
  /** GitHub thread comments could not be completely read within the bounded reader request. */
  partialComments?: boolean;
  browser?: 'configured' | 'chrome' | 'edge' | 'brave' | 'chromium';
  navigationMs?: number;
  /** Headless only: browser requests refused by the private-address guard (#53). */
  blockedSubresources?: number;
  attempts?: Attempt[];
};

export type ExtractedContent = {
  title?: string;
  byline?: string;
  text: string;
  /** A bot or security verification marker appeared in the source before query selection. */
  botCheck?: boolean;
  /** Anchor of the section chosen for research; direct fetches do not set this. */
  sectionAnchor?: string;
  /** Internal source-level safety annotations; never exposed in public fetch metadata. */
  sourceSafety?: SourceSafety;
};

export type WebSearchResponse = {
  status: 'ok' | 'error';
  results: SearchResult[];
  metadata: SearchMetadata;
  presentation?: PresentationEnvelope;
  error?: ToolError;
};

export type WebFetchResponse = {
  status: ToolStatus;
  url: string;
  content?: ExtractedContent;
  metadata: FetchMetadata;
  presentation?: PresentationEnvelope;
  error?: ToolError;
};

export type WebFetchHeadlessResponse = {
  status: Exclude<ToolStatus, 'needs_headless'>;
  url: string;
  content?: ExtractedContent;
  metadata: FetchMetadata;
  presentation?: PresentationEnvelope;
  error?: ToolError;
};

/** A search provider that could not run for a reason the user can fix (missing key, bad key, quota). */
export type SearchUnavailable = {
  provider: string;
  kind: 'not_configured' | 'auth_failed' | 'quota_exhausted';
  message: string;
};

/** A search provider's own error text from a run where every search failed. */
export type SearchFailure = {
  provider: string;
  message: string;
};

export type WebExploreResponse = {
  continuationNotice?: string;
  status: 'ok' | 'error';
  /** Monotonic wall time for this individual exploration invocation. */
  durationMs?: number;
  findings: string[];
  sources: Array<{ title: string; url: string; requestedUrl?: string; method?: FetchMethod }>;
  /** Source IDs for each finding, in finding order. */
  findingSourceIds?: string[][];
  evidence?: Array<{
    id: string;
    url: string;
    requestedUrl?: string;
    title: string;
    method?: FetchMethod;
    excerpts: Array<{ text: string; anchor?: string }>;
    retrievedAt?: string;
    reused?: boolean;
    moreUrl?: string;
    alreadyShown?: boolean;
    /** @deprecated Old persisted records can retain this ambiguous marker. */
    truncated?: boolean;
    retrievalCut?: boolean;
    selectionOmitted?: boolean;
    spaceCut?: boolean;
    samePassageAs?: Array<{ sourceId: string; excerptIndex: number; relation: 'same' | 'covered' }>;
    safety?: EmittedSourceSafety;
  }>;
  caveat?: string;
  searchUnavailable?: SearchUnavailable[];
  /** A discretionary headless read hit a configured browser path that does not exist. */
  browserUnavailable?: { message: string };
  searchFailures?: SearchFailure[];
  /** Reddit search hits web_explore left unread, because Reddit blocks automated reads (#149). */
  skippedRedditResults?: number;
  requiredSourceFailures?: Array<{
    url: string;
    code: string;
    message: string;
    reason: 'read-failed' | 'limit' | 'deadline-in-flight' | 'deadline-unvisited';
    failure?: FailureInfo;
  }>;
  metadata?: {
    searchPasses: number;
    fetchedPages: number;
    headlessAttempts: number;
    exhaustedBudget: boolean;
    caveatReasons?: string[];
    budgetReason?: 'deadline' | 'search-limit' | 'fetch-limit' | 'headless-limit';
    budget?: { searches: number; fetches: number; headless: number; limitReason?: 'deadline' | 'search-limit' | 'fetch-limit' | 'headless-limit' };
    missingComparisonTargets?: string[];
    fanoutProviders?: SearchProviderName[];
    fanoutSkipped?: SearchProviderName[];
    attempts?: Attempt[];
    requiredSourceFailures?: NonNullable<WebExploreResponse['requiredSourceFailures']>;
    /** Reads a site refused because it blocks automated reads, required or discretionary (#149). */
    siteBlockedReads?: number;
    presentationStats?: PresentationStats;
    executedQueries?: string[];
    /** Final rule-detected task gaps; excludes historical page failures. */
    openGaps?: string[];
    /** Unexecuted, rule-based proposals for the caller. */
    suggestedQueries?: string[];
    resultLength?: { setting: LengthLimit; effectiveChars?: number; contentChars: number; requiredOverflowChars: number; cutSourceIds: string[] };
  };
  modelResult?: ModelResultSelection;
  presentation?: PresentationEnvelope;
  error?: ToolError;
};
