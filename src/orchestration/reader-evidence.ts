import type { WebFetchResponse } from '../types.js';
import { summarizeEvidence, rankEvidencePassages, splitEvidenceParagraphs } from './evidence-passages.js';
import type { ResearchEvidence } from './research-types.js';
import { evidenceSourceKinds, requestProjectNames } from './source-profile.js';
import { detectAgentDirectedParagraphs } from '../safety/agent-directed.js';
import { redactUrlForDisplay } from './url.js';

export function readerEvidence(result: WebFetchResponse, query: string, requestedUrl?: string, projectNames = requestProjectNames(query)): ResearchEvidence {
  const content = result.content!;
  const text = content.text;
  return {
    title: content.title ?? redactUrlForDisplay(result.url),
    url: result.url,
    ...(requestedUrl ? { requestedUrl } : {}),
    method: result.metadata.method,
    ...evidenceSourceKinds(result.url, projectNames),
    summary: summarizeEvidence(text, query),
    supports: splitEvidenceParagraphs(text),
    resultCandidates: rankEvidencePassages(text, query),
    readerDocument: text,
    retrievalCut: result.metadata.retrievalCut ?? false,
    selectionOmitted: result.metadata.selectionOmitted ?? false,
    truncated: result.metadata.truncated ?? false,
    ...(content.sectionAnchor ? { sectionAnchor: content.sectionAnchor } : {}),
    ...(result.metadata.partialComments ? { partialComments: true } : {}),
    sourceSafety: content.sourceSafety ?? (
      result.metadata.method === 'pdf' || result.metadata.method === 'youtube'
        ? { flaggedParagraphs: detectAgentDirectedParagraphs(text, 'text'), agentNotes: [] }
        : { flaggedParagraphs: [], agentNotes: [] }
    ),
    ...(result.metadata.cacheHit === false ? { retrievedAt: new Date().toISOString() } : {})
  };
}
