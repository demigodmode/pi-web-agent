import type { ResearchEvidence } from './research-types.js';

export function retrievalKind(evidence: ResearchEvidence) {
  return evidence.rankingKind ?? evidence.sourceKind;
}

function sourceRank(evidence: ResearchEvidence) {
  switch (retrievalKind(evidence)) {
    case 'official-docs':
      return 0;
    case 'official-api':
      return 1;
    case 'official-discussion':
      return 2;
    case 'issue-thread':
      return 3;
    case 'unknown':
      return 4;
    case 'community':
      return 5;
    case 'package-page':
      return 6;
    default:
      return 7;
  }
}

export function rankEvidence(evidence: ResearchEvidence[]) {
  const bestByUrl = new Map<string, ResearchEvidence>();
  for (const item of evidence) {
    const current = bestByUrl.get(item.url);
    if (!current || sourceRank(item) < sourceRank(current)) {
      bestByUrl.set(item.url, item);
    }
  }

  return [...bestByUrl.values()].sort((left, right) => sourceRank(left) - sourceRank(right));
}

export function hasOfficialEvidence(evidence: ResearchEvidence[]) {
  return evidence.some((item) => retrievalKind(item) === 'official-docs' || retrievalKind(item) === 'official-api');
}

export function strongEvidenceCount(evidence: ResearchEvidence[]) {
  return evidence.filter(
    (item) =>
      item.sourceKind === 'official-docs' ||
      item.sourceKind === 'official-api' ||
      item.sourceKind === 'official-discussion'
  ).length;
}
