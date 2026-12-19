import type { ResearchEvidence } from './research-types.js';
import type { EvidenceCaveatReason } from './evidence-quality.js';

function normalizeSummary(summary: string) {
  return summary.replace(/\s+/g, ' ').trim();
}

function sentenceForReason(reason: EvidenceCaveatReason): string {
  switch (reason) {
    case 'community-only':
      return 'the strongest readable sources were mostly community/practical context';
    case 'unknown-authority':
      return 'no official docs among the discovered sources, so the findings come from forums, blogs or unrecognized sites';
    case 'missing-comparison-target':
      return 'comparison evidence is missing for one or more targets';
    case 'low-diversity':
      return 'the source set was narrow';
    case 'unreadable-direct-source':
      return 'one or more linked sources could not be read reliably';
    case 'unreadable-thread-source':
      return 'one or more thread sources could not be read reliably';
    case 'site-blocks-automation':
      return 'one or more sites block automated reads, so those pages could not be read';
    case 'possible-conflict':
      return 'readable sources include cautionary or possibly conflicting guidance';
    case 'bot-check':
      return 'some candidate sources showed bot-check or security verification pages';
    case 'partial-search-coverage':
      return 'some search backends were unavailable, so results may be incomplete';
    case 'partial-thread-comments':
      return 'the GitHub thread comments were incomplete';
    case 'budget-exhausted':
      return 'research reached its run limit';
  }
}

function joinReasons(reasons: string[]) {
  if (reasons.length === 0) return '';
  if (reasons.length === 1) return reasons[0];
  return `${reasons.slice(0, -1).join(', ')}, and ${reasons.at(-1)}`;
}

function caveatText(partial: boolean, caveatReasons: EvidenceCaveatReason[] = [], missingComparisonTargets: string[] = [], hasEvidence = true) {
  if (!partial) return undefined;
  const specificReasons = caveatReasons.map((reason) => reason === 'missing-comparison-target' && missingComparisonTargets.length
    ? `comparison evidence is missing for ${missingComparisonTargets.join(', ')}`
    : sentenceForReason(reason));
  if (specificReasons.length > 0) {
    return `Evidence is partial: ${joinReasons(specificReasons)}.`;
  }
  if (!hasEvidence) return 'No usable sources were found.';
  return 'Evidence is partial, so this answer is based on the strongest source found within the bounded research budget.';
}

export function synthesizeAnswer({
  evidence,
  partial,
  caveatReasons = [],
  missingComparisonTargets = []
}: {
  evidence: ResearchEvidence[];
  partial: boolean;
  caveatReasons?: EvidenceCaveatReason[];
  missingComparisonTargets?: string[];
}) {
  const findings = evidence.slice(0, 5).map((item) => {
    const summary = normalizeSummary(item.summary);
    if (!summary) return '';
    // A link the user typed is a requested source, not a discovered community thread.
    return (item.sourceKind === 'community' || item.sourceKind === 'issue-thread') && item.requestedUrl === undefined
      ? `Community/practical context: ${summary}`
      : summary;
  });

  return {
    findings,
    caveat: caveatText(partial, caveatReasons, missingComparisonTargets, evidence.length > 0)
  };
}
