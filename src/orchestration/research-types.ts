import type { Attempt, FailureInfo, SearchFailure, SearchProviderName, SearchUnavailable } from '../types.js';
import type { ResearchBudgetReason, ResearchBudgetSnapshot } from './run-budget.js';
import type { PassageCandidate } from './evidence-passages.js';
import type { SourceSafety } from '../safety/types.js';

export type ResearchSourceKind =
  | 'official-docs'
  | 'official-api'
  | 'official-discussion'
  | 'community'
  | 'issue-thread'
  | 'package-page'
  | 'unknown'
  | 'other';

export type ResearchMethod = 'search' | 'http' | 'headless' | 'firecrawl' | 'github' | 'pdf' | 'youtube';

export type ResearchEvidence = {
  reused?: boolean;
  title: string;
  url: string;
  /** The link the user typed, set on every direct or repo read (also when it redirected). */
  requestedUrl?: string;
  sourceKind: ResearchSourceKind;
  rankingKind?: ResearchSourceKind;
  method: Exclude<ResearchMethod, 'search'>;
  summary: string;
  supports: string[];
  /** Rich candidate excerpts used for result allocation, not serialized research support. */
  resultCandidates?: PassageCandidate[];
  /** Complete reader text retained for the Standard result policy. */
  readerDocument?: string;
  sectionAnchor?: string;
  retrievedAt?: string;
  retrievalCut?: boolean;
  selectionOmitted?: boolean;
  /** @deprecated Compatibility marker; it does not establish why text was omitted. */
  truncated?: boolean;
  partialComments?: boolean;
  /** Internal-only source annotations retained for later allocation. */
  sourceSafety?: SourceSafety;
};

export type ResearchGap = {
  kind: 'needs-more-evidence' | 'conflict' | 'fetch-failed';
  message: string;
  /** Kept for a read a site refused (site_blocks_automation), so it is counted but not called unreadable (#149). */
  failure?: FailureInfo;
};

export type ResearchLowValueOutcome = {
  kind: 'empty-search' | 'bot-check' | 'low-value-page' | 'duplicate-evidence';
  url?: string;
  message: string;
};

export type ResearchWorkerResult = {
  searchQueries: string[];
  evidence: ResearchEvidence[];
  gaps: ResearchGap[];
  lowValueOutcomes: ResearchLowValueOutcome[];
  suggestedHeadlessUrl?: string;
  exhaustedBudget: boolean;
  fanoutProviders?: SearchProviderName[];
  fanoutSkipped?: SearchProviderName[];
  searchCoveragePartial?: boolean;
  searchAttempts?: Attempt[];
  fetchAttempts?: Attempt[];
  terminalFailure?: { code: string; message: string };
  /** The search backends that failed with a user-fixable kind on this pass. */
  searchUnavailable?: SearchUnavailable[];
  /** True when every provider that failed on this pass failed with a user-fixable kind. */
  searchUnavailableOnly?: boolean;
  /** True when this pass's search returned an error. */
  searchFailed?: boolean;
  /** The provider error texts behind a failed search on this pass. */
  searchFailures?: SearchFailure[];
};

export type ResearchRunMetadata = {
  searchPasses: number;
  fetchedPages: number;
  headlessAttempts: number;
  exhaustedBudget: boolean;
  fanoutProviders?: SearchProviderName[];
  fanoutSkipped?: SearchProviderName[];
  searchCoveragePartial?: boolean;
  terminalFailure?: { code: string; message: string };
  budgetReason?: ResearchBudgetReason;
  budget?: ResearchBudgetSnapshot;
  requiredSourceFailures?: RequiredSourceFailure[];
  executedQueries?: string[];
  /** Reads a site refused because it blocks automated reads (#149). */
  siteBlockedReads?: number;
  /** Final rule-detected task gaps; excludes historical page failures. */
  openGaps?: string[];
  /** Unexecuted, rule-based proposals for the caller. */
  suggestedQueries?: string[];
};

export type RequiredSourceFailure = {
  url: string;
  code: string;
  message: string;
  reason: 'read-failed' | 'limit' | 'deadline-in-flight' | 'deadline-unvisited';
  failure?: FailureInfo;
};

export type ResearchOrchestratorDecision =
  | {
      action: 'answer';
      rationale: string;
      approvedEvidence: ResearchEvidence[];
    }
  | {
      action: 'research-again';
      rationale: string;
      followupQuery: string;
    }
  | {
      action: 'escalate-headless';
      rationale: string;
      url: string;
      approvedEvidence: ResearchEvidence[];
    };
