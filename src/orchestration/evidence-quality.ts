import { retrievalKind } from './evidence-ranker.js';
import type { ResearchEvidence, ResearchGap, ResearchLowValueOutcome } from './research-types.js';

export type EvidenceCaveatReason =
  | 'community-only'
  | 'unknown-authority'
  | 'missing-comparison-target'
  | 'low-diversity'
  | 'unreadable-direct-source'
  | 'unreadable-thread-source'
  | 'site-blocks-automation'
  | 'possible-conflict'
  | 'bot-check'
  | 'partial-search-coverage'
  | 'partial-thread-comments'
  | 'budget-exhausted';

export type EvidenceQualityReport = {
  counts: {
    total: number;
    official: number;
    community: number;
    thread: number;
    packagePage: number;
    unknown: number;
    distinctHosts: number;
  };
  flags: {
    hasOfficialEvidence: boolean;
    hasOnlyCommunityEvidence: boolean;
    hasLowDiversity: boolean;
    hasUnreadableDirectSource: boolean;
    hasUnreadableThreadSource: boolean;
    hasPossibleConflict: boolean;
  };
  caveatReasons: EvidenceCaveatReason[];
};

function hostname(url: string) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return url.toLowerCase();
  }
}

function hasConflictMarkers(evidence: ResearchEvidence[]) {
  const combined = evidence
    .flatMap((item) => [item.summary, ...item.supports])
    .join('\n')
    .toLowerCase();

  const caution = /\bdeprecated\b|not recommended|use at your own risk|should not/.test(combined);
  const positiveText = combined.replace(/not recommended/g, '');
  const positive = /\brecommended\b/.test(positiveText);
  return positive && caution;
}

function addReason(reasons: EvidenceCaveatReason[], reason: EvidenceCaveatReason, enabled: boolean) {
  if (enabled && !reasons.includes(reason)) reasons.push(reason);
}

export function analyzeEvidenceQuality({
  evidence,
  gaps,
  lowValueOutcomes,
  partialSearchCoverage = false,
  opinionQuestion = false,
  missingComparisonTargets = []
}: {
  evidence: ResearchEvidence[];
  gaps: ResearchGap[];
  lowValueOutcomes: ResearchLowValueOutcome[];
  partialSearchCoverage?: boolean;
  opinionQuestion?: boolean;
  missingComparisonTargets?: string[];
}): EvidenceQualityReport {
  const discovered = evidence.filter(item => item.requestedUrl === undefined);
  const official = evidence.filter((item) => item.sourceKind === 'official-docs' || item.sourceKind === 'official-api').length;
  const community = evidence.filter((item) => item.sourceKind === 'community').length;
  const thread = evidence.filter((item) => item.sourceKind === 'issue-thread' || item.sourceKind === 'official-discussion').length;
  const packagePage = evidence.filter((item) => item.sourceKind === 'package-page').length;
  const unknown = evidence.filter((item) => item.sourceKind === 'unknown').length;
  const distinctHosts = new Set(evidence.map((item) => hostname(item.url))).size;

  const hasOfficialEvidence = official > 0;
  const hasOnlyCommunityEvidence = evidence.length > 0 && evidence.every((item) =>
    retrievalKind(item) === 'community' || retrievalKind(item) === 'issue-thread' || retrievalKind(item) === 'official-discussion');
  const hasLowDiversity = evidence.length > 1 && distinctHosts <= 1;
  // Refused Reddit reads have their own reason, so they stay out of the generic unreadable wording (#149).
  const genericGaps = gaps.filter((gap) => gap.failure?.kind !== 'site_blocks_automation');
  const hasUnreadableDirectSource = genericGaps.some((gap) => /Direct URL could not be read reliably/i.test(gap.message));
  const hasUnreadableThreadSource = genericGaps.some((gap) => /Thread source could not be read reliably/i.test(gap.message));
  const hasPossibleConflict = hasConflictMarkers(evidence);
  const hasBotCheck = lowValueOutcomes.some((outcome) => outcome.kind === 'bot-check');

  const caveatReasons: EvidenceCaveatReason[] = [];
  addReason(caveatReasons, 'community-only', hasOnlyCommunityEvidence && !opinionQuestion);
  addReason(caveatReasons, 'unknown-authority', discovered.some(item => item.sourceKind === 'unknown') &&
    !discovered.some(item => item.sourceKind === 'official-docs' || item.sourceKind === 'official-api'));
  addReason(caveatReasons, 'missing-comparison-target', missingComparisonTargets.length > 0);
  addReason(caveatReasons, 'low-diversity', hasLowDiversity);
  addReason(caveatReasons, 'unreadable-direct-source', hasUnreadableDirectSource);
  addReason(caveatReasons, 'unreadable-thread-source', hasUnreadableThreadSource);
  addReason(caveatReasons, 'possible-conflict', hasPossibleConflict);
  addReason(caveatReasons, 'bot-check', hasBotCheck);
  addReason(caveatReasons, 'partial-search-coverage', partialSearchCoverage);
  addReason(caveatReasons, 'partial-thread-comments', evidence.some((item) => item.partialComments));

  return {
    counts: {
      total: evidence.length,
      official,
      community,
      thread,
      packagePage,
      unknown,
      distinctHosts
    },
    flags: {
      hasOfficialEvidence,
      hasOnlyCommunityEvidence,
      hasLowDiversity,
      hasUnreadableDirectSource,
      hasUnreadableThreadSource,
      hasPossibleConflict
    },
    caveatReasons
  };
}
