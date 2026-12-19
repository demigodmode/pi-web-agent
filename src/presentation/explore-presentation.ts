import type { FetchMethod, WebExploreResponse } from '../types.js';
import type { PresentationEnvelope } from './types.js';
import { attemptLines } from './search-presentation.js';
import { clipTerminalText, endWithPeriod, formatCitedFinding, safeDisplayQuery, sanitizeTerminalText } from './explore-display-text.js';
import { formatResearchContext } from './research-context.js';
import { sourceSafetyNotices } from '../safety/result-notices.js';

export { sanitizeTerminalText } from './explore-display-text.js';

const methodLabels = {
  http: 'HTTP',
  headless: 'Browser',
  firecrawl: 'Firecrawl',
  github: 'GitHub',
  pdf: 'PDF',
  youtube: 'YouTube',
  repo: 'Repository'
} as const;

/** The user-facing reader name, or undefined when the method has no label (the bracket is then omitted). */
function methodTag(method?: FetchMethod): string {
  const label = method ? (methodLabels as Record<string, string | undefined>)[method] : undefined;
  return label ? `[${label}] ` : '';
}

/** One line per distinct unavailable provider, using the provider's own message. */
export function searchUnavailableNotices(result: Pick<WebExploreResponse, 'searchUnavailable'>, clean: (text: string) => string = (text) => text): string[] {
  const lines = (result.searchUnavailable ?? []).map((item) => {
    const message = item.message.replace(/\.*$/, '.');
    return clean(`Search unavailable (${item.provider}): ${message} Run /web-agent doctor to check backend settings.`);
  });
  return [...new Set(lines)];
}

/**
 * When nothing usable came back and every search failed, the providers' own error texts,
 * one line per distinct message. A provider already named as unavailable is not repeated.
 */
export function searchFailureNotices(result: Pick<WebExploreResponse, 'searchUnavailable' | 'searchFailures' | 'findings' | 'sources'>, clean: (text: string) => string = (text) => text): string[] {
  if (!result.searchFailures?.length || result.findings.length > 0 || result.sources.length > 0) return [];
  const named = new Set((result.searchUnavailable ?? []).map((item) => item.provider));
  const lines = result.searchFailures
    .filter((item) => !named.has(item.provider))
    .map((item) => clean(`Search failed (${item.provider}): ${endWithPeriod(item.message)}`));
  return [...new Set(lines)];
}

/**
 * The configured browser path was missing on a discretionary read. A required link that hit the same error
 * already says so in its own notice, so this one stays quiet then.
 */
export function browserUnavailableNotices(result: Pick<WebExploreResponse, 'browserUnavailable' | 'requiredSourceFailures'>, clean: (text: string) => string = (text) => text): string[] {
  const message = result.browserUnavailable?.message;
  if (!message) return [];
  if (result.requiredSourceFailures?.some((failure) => failure.message.includes(message))) return [];
  return [clean(`${endWithPeriod(message)} Pages that needed a browser were not read. Point the path at an installed Chromium or remove it, then run /web-agent doctor to check.`)];
}

/** Reddit hits left unread (#149). One line, so the model and the terminal both say it once. */
export function redditSkippedNotices(result: Pick<WebExploreResponse, 'skippedRedditResults'>, clean: (text: string) => string = (text) => text): string[] {
  const count = result.skippedRedditResults;
  if (!count) return [];
  return [clean(`Skipped ${count} Reddit ${count === 1 ? 'result' : 'results'}: Reddit blocks automated reads.`)];
}

/** The notice lines a result shows: a missing browser, unavailable providers, failures when nothing usable came back, then skipped Reddit hits. */
export function searchNoticeLines(result: Pick<WebExploreResponse, 'browserUnavailable' | 'requiredSourceFailures' | 'searchUnavailable' | 'searchFailures' | 'findings' | 'sources' | 'skippedRedditResults'>, clean: (text: string) => string = (text) => text): string[] {
  return [...browserUnavailableNotices(result, clean), ...searchUnavailableNotices(result, clean), ...searchFailureNotices(result, clean), ...redditSkippedNotices(result, clean)];
}

function joinSourceIds(ids: readonly string[]): string {
  if (ids.length < 2) return ids[0] ?? '';
  if (ids.length === 2) return `${ids[0]} and ${ids[1]}`;
  return `${ids.slice(0, -1).join(', ')}, and ${ids.at(-1)}`;
}

function sourceSafetyLines(result: WebExploreResponse) {
  const notices = sourceSafetyNotices(result);
  const directed = notices.flaggedIds.length
    ? `${joinSourceIds(notices.flaggedIds)} ${notices.flaggedIds.length === 1 ? 'contains' : 'contain'} text addressed to AI agents (marked for the model).`
    : undefined;
  const neutral = notices.neutral.map(({ id, author }) => author === 'site-authors'
    ? `${id} is written for AI agents by the site's authors.`
    : `${id} includes instructions written for AI agents by the repo's author, not the user.`);
  return { directed, neutral };
}

function terminalError(result: WebExploreResponse): string | undefined {
  if (result.status !== 'error') return undefined;
  const message = sanitizeTerminalText(result.error?.message ?? 'Unknown research failure.');
  if (result.error?.code !== 'SECRET_IN_QUERY') return `Research failed: ${message}`;
  const safe = message.replace(/^(?:Refused:|Research failed:)\s*/iu, '');
  return safe ? `Refused: ${safe}` : 'Refused: Research request refused.';
}

function buildLegacyExplorePresentation(result: WebExploreResponse): PresentationEnvelope {
  const notices = (result.requiredSourceFailures ?? []).map((failure) =>
    sanitizeTerminalText(`Required source not read: ${failure.url}. ${endWithPeriod(failure.message)} The requirements of this source were not checked.`)
  );
  const searchNotices = searchNoticeLines(result, sanitizeTerminalText);
  const safety = sourceSafetyLines(result);
  if (result.status === 'error') {
    const successful = result.sources.length
      ? [`Reviewed ${result.sources.length} successful required source${result.sources.length === 1 ? '' : 's'}:`, ...result.sources.map((source) => `- ${methodTag(source.method)}${sanitizeTerminalText(source.title)}: ${sanitizeTerminalText(source.url)}`)]
      : [];
    const compact = [...searchNotices, ...successful, ...notices, safety.directed, terminalError(result)].filter(Boolean).join('\n');
    const researchContext = formatResearchContext(result.metadata).join('\n');
    return {
      mode: 'compact',
      views: {
        compact,
        preview: compact,
        verbose: [compact, ...safety.neutral, researchContext].filter(Boolean).join('\n\n')
      }
    };
  }

  const fanoutProviders = result.metadata?.fanoutProviders;
  const fanoutSkipped = result.metadata?.fanoutSkipped;
  const fanoutNote = fanoutProviders?.length
    ? ` (fanout: ${fanoutProviders.join(', ')}${fanoutSkipped?.length ? `; skipped: ${fanoutSkipped.join(', ')}` : ''})`
    : fanoutSkipped?.length
      ? ` (fanout; skipped: ${fanoutSkipped.join(', ')})`
      : '';
  const internalSummary = result.metadata
    ? `Internal research: web_search ×${result.metadata.searchPasses}${fanoutNote}, web_fetch ×${result.metadata.fetchedPages}, web_fetch_headless ×${result.metadata.headlessAttempts}`
    : undefined;
  const hasEvidence = result.findings.length > 0 || result.sources.length > 0;
  const findingMethod = (index: number) => {
    const id = result.findingSourceIds?.[index]?.[0];
    return methodTag(id ? result.evidence?.find(source => source.id === id)?.method : result.sources[index]?.method);
  };
  const evidenceLines = hasEvidence
    ? result.findings.map((finding, index) => `- ${findingMethod(index)}${sanitizeTerminalText(finding)}`)
    : ['No usable evidence found.'];
  const verboseFindings = result.findings.map((finding, index) => {
    const ids = result.findingSourceIds?.[index] ?? [];
    return `- ${findingMethod(index)}${sanitizeTerminalText(formatCitedFinding(finding, ids, result.evidence))}`;
  });
  const preview = [
    ...searchNotices,
    ...notices,
    safety.directed,
    ...evidenceLines,
    internalSummary ? `\n${internalSummary}` : undefined
  ]
    .filter((line) => line !== undefined)
    .join('\n');
  const verbose = [
    ...(result.evidence ?? []).filter(item => item.reused).map(item => `${item.id} from this session's earlier read`),
    ...searchNotices,
    ...notices,
    safety.directed,
    ...safety.neutral,
    'Findings',
    ...(verboseFindings.length ? verboseFindings : evidenceLines),
    '',
    'Sources',
    ...result.sources.map((source) => `- ${methodTag(source.method)}${sanitizeTerminalText(source.title)}: ${sanitizeTerminalText(source.url)}`),
    ...(result.evidence?.length ? [
      '',
      'Evidence',
      ...result.evidence.flatMap((item) => [
        `- [${sanitizeTerminalText(item.id)}] ${sanitizeTerminalText(item.title)}: ${sanitizeTerminalText(item.url)}`,
        ...item.excerpts.map((excerpt) => `  ${excerpt.anchor ? `#${sanitizeTerminalText(excerpt.anchor)}: ` : ''}${sanitizeTerminalText(excerpt.text)}`)
      ])
    ] : []),
    formatResearchContext(result.metadata).join('\n') || undefined,
    internalSummary ? `\nInternal tools\n${internalSummary}` : undefined,
    result.caveat ? `\nCaveat\n${sanitizeTerminalText(result.caveat)}` : undefined,
    attemptLines(result.metadata?.attempts)
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  const compactBody = notices.length
    ? notices.join('\n')
    : hasEvidence
    ? `Reviewed ${result.sources.length} sources · synthesized answer with ${result.findings.length} findings`
    : 'No usable evidence found';

  return {
    mode: 'compact',
    views: {
      compact: [...searchNotices, compactBody, safety.directed].filter(Boolean).join('\n'),
      preview,
      verbose
    },
    metrics: {
      sourceCount: result.sources.length,
      resultCount: result.findings.length
    },
    sources: result.sources.map((source) => ({
      ...source,
      title: sanitizeTerminalText(source.title),
      url: sanitizeTerminalText(source.url)
    }))
  };
}

function summaryLine(result: WebExploreResponse) {
  const stats = result.metadata?.presentationStats;
  if (!stats || result.durationMs === undefined) return undefined;
  const elapsed = result.durationMs < 1_000 ? '<1s' : `${Math.floor(result.durationMs / 1_000)}s`;
  const searchLabel = stats.searches === 1 ? 'search' : 'searches';
  const pageLabel = stats.pagesRead === 1 ? 'page' : 'pages';
  return `${stats.searches} ${searchLabel} · ${stats.pagesRead} ${pageLabel} read · ${elapsed}`;
}

function requiredNotices(result: WebExploreResponse, compact = false) {
  const failures = result.requiredSourceFailures ?? [];
  if (!compact) return failures.map((failure) => sanitizeTerminalText(
    `Required source not read: ${failure.url}. ${endWithPeriod(failure.message)} The requirements of this source were not checked.`
  ));
  const grouped = new Map<string, { message: string; urls: string[] }>();
  for (const failure of failures) {
    const message = sanitizeTerminalText(endWithPeriod(failure.message));
    const key = `${failure.reason}\u0000${message}`;
    const group = grouped.get(key) ?? { message, urls: [] };
    group.urls.push(sanitizeTerminalText(failure.url));
    grouped.set(key, group);
  }
  return [...grouped.values()].map(({ message, urls }) => urls.length === 1
    ? `Required source not read: ${urls[0]}. ${message} The requirements of this source were not checked.`
    : `Required sources not read: ${urls.join(', ')}. ${message} The requirements were not checked for these sources.`
  );
}

function evidenceLines(result: WebExploreResponse) {
  return result.evidence?.flatMap((item) => {
    const targets = new Set<string>();
    for (const coverage of item.samePassageAs ?? []) {
      if (result.evidence?.find((source) => source.id === coverage.sourceId)?.excerpts[coverage.excerptIndex]) targets.add(`${coverage.relation === 'same' ? 'same passage as' : 'covered by a passage from'} ${coverage.sourceId}`);
    }
    return [`- [${sanitizeTerminalText(item.id)}] ${sanitizeTerminalText(item.title)}: ${sanitizeTerminalText(item.url)}`,
      ...(item.retrievalCut ? ['  (document longer than what was read)'] : []),
      ...item.excerpts.map((excerpt) => `  ${excerpt.anchor ? `#${sanitizeTerminalText(excerpt.anchor)}: ` : ''}${sanitizeTerminalText(excerpt.text)}`),
      ...[...targets].map((target) => `  ${target}`)];
  }) ?? [];
}

function spaceCutNotice(result: WebExploreResponse) {
  const ids = result.metadata?.resultLength?.cutSourceIds ?? [];
  return ids.length ? `${ids.join(ids.length === 2 ? ' and ' : ', ')} had more relevant text that didn't fit. Re-read a link with a narrower question if you need it.` : undefined;
}


/** Terminal-only views built from execution-time statistics; full evidence stays on the response. */
export function buildExplorePresentation(result: WebExploreResponse): PresentationEnvelope {
  const notice = result.continuationNotice && sanitizeTerminalText(result.continuationNotice);
  if (notice && !result.evidence?.length) {
    return { mode: 'compact', views: { compact: notice, preview: notice, verbose: notice } };
  }
  const summary = summaryLine(result);
  const stats = result.metadata?.presentationStats;
  if (!summary || !stats) return buildLegacyExplorePresentation(result);

  const failureNotices = requiredNotices(result);
  const compactNotices = requiredNotices(result, true);
  const safety = sourceSafetyLines(result);
  const noEvidence = result.findings.length === 0 && result.sources.length === 0;
  const error = terminalError(result);
  const limitation = !error && result.caveat ? sanitizeTerminalText(result.caveat) : undefined;
  const searchNotices = searchNoticeLines(result, sanitizeTerminalText);
  const researchContext = formatResearchContext(result.metadata).join('\n');
  const compact = [notice, summary, ...searchNotices, ...compactNotices, safety.directed, error ?? (noEvidence ? 'No usable evidence found.' : limitation)].filter(Boolean).join('\n');
  const previewFindings = result.findings.slice(0, 3).map((finding) =>
    `- ${clipTerminalText(sanitizeTerminalText(finding), 240)}`
  );
  const displayQueries = stats.executedQueries.map((query) => safeDisplayQuery(query)).filter(Boolean);
  const preview = [
    notice,
    summary,
    ...searchNotices,
    ...failureNotices,
    safety.directed,
    error ?? (noEvidence ? 'No usable evidence found.' : limitation),
    !error && previewFindings.length ? '\nFindings\n' + previewFindings.join('\n') : undefined
  ].filter(Boolean).join('\n');
  const verboseFindings = result.findings.map((finding, index) => {
    const ids = result.findingSourceIds?.[index] ?? [];
    return `- ${sanitizeTerminalText(formatCitedFinding(finding, ids, result.evidence))}`;
  });
  const retrieval = Object.entries(stats.methods)
    .filter((entry): entry is [keyof typeof methodLabels, number] => entry[1] !== undefined && entry[1] > 0)
    .map(([method, count]) => `${methodLabels[method]}: ${count}`);
  const verbose = [
    notice,
    ...(result.evidence ?? []).filter(item => item.reused).map(item => `${item.id} from this session's earlier read`),
    summary,
    ...searchNotices,
    ...failureNotices,
    safety.directed,
    ...safety.neutral,
    error,
    noEvidence ? 'No usable evidence found.' : undefined,
    displayQueries.length ? `Queries\n${displayQueries.join('\n')}` : undefined,
    verboseFindings.length ? `Findings\n${verboseFindings.join('\n')}` : undefined,
    result.sources.length ? `Sources\n${result.sources.map((source) => `- ${methodTag(source.method)}${sanitizeTerminalText(source.title)}: ${sanitizeTerminalText(source.url)}`).join('\n')}` : undefined,
    result.evidence?.length ? `Evidence\n${evidenceLines(result).join('\n')}` : undefined,
    spaceCutNotice(result),
    researchContext || undefined,
    result.caveat ? `Caveat\n${sanitizeTerminalText(result.caveat)}` : undefined,
    ['Retrieval', ...retrieval, `Failed reads: ${stats.failedReads}`].join('\n'),
    attemptLines(result.metadata?.attempts)
  ].filter(Boolean).join('\n\n');

  return {
    mode: 'compact',
    views: { compact, preview, verbose },
    metrics: { durationMs: result.durationMs, sourceCount: result.sources.length, resultCount: result.findings.length },
    sources: result.sources.map((source) => ({ ...source, title: sanitizeTerminalText(source.title), url: sanitizeTerminalText(source.url) }))
  };
}
