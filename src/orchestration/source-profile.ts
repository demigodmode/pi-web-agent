import { parse } from 'tldts';
import { stripDirectUrls } from './direct-url.js';
import type { ResearchSourceKind } from './research-types.js';

export type SourceProfileKind =
  | 'official-docs'
  | 'official-api'
  | 'issue-thread'
  | 'forum-thread'
  | 'package-page'
  | 'unknown'
  | 'community';

export type SourceProfile = {
  kind: SourceProfileKind;
  sourceKind: ResearchSourceKind;
  shouldPreferHeadlessWhenWeak: boolean;
};

const COMMUNITY_FORUM_HOST_RE = /(^|\.)(community|forum|forums|discuss|discourse)\./;

function profile(
  kind: SourceProfileKind,
  sourceKind: ResearchSourceKind,
  shouldPreferHeadlessWhenWeak: boolean
): SourceProfile {
  return { kind, sourceKind, shouldPreferHeadlessWhenWeak };
}

function parseUrl(rawUrl: string): URL | undefined {
  try {
    return new URL(rawUrl);
  } catch {
    return undefined;
  }
}

export function hostOf(rawUrl: string): string | undefined {
  return parseUrl(rawUrl)?.hostname.toLowerCase().replace(/^www\./, '');
}

function isOfficialApi(host: string, path: string) {
  return (
    (host === 'playwright.dev' && path.startsWith('/docs/api/')) ||
    (host === 'vitest.dev' && path.startsWith('/config/'))
  );
}

function isOfficialDocs(host: string, path: string) {
  return (
    (host === 'playwright.dev' && path.startsWith('/docs/')) ||
    (host === 'vitest.dev' && path.startsWith('/guide/')) ||
    (host === 'github.com' && path.startsWith('/vitest-dev/vitest/') && path.includes('/docs/')) ||
    host === 'learn.microsoft.com'
  );
}

function isIssueThread(host: string, path: string) {
  return host === 'github.com' && (path.includes('/issues/') || path.includes('/discussions/'));
}

function hasForumThreadPath(path: string) {
  return (
    path.includes('/forum/') ||
    path.includes('/forums/') ||
    path.includes('/t/') ||
    path.includes('/topic/') ||
    path.includes('/threads/')
  );
}

function isForumThread(host: string, path: string) {
  return (
    (host === 'reddit.com' && path.includes('/comments/')) ||
    (host === 'stackoverflow.com' && path.startsWith('/questions/')) ||
    (COMMUNITY_FORUM_HOST_RE.test(`${host}.`) && hasForumThreadPath(path))
  );
}

export function retrievalProfile(rawUrl: string): SourceProfile {
  const parsed = parseUrl(rawUrl);
  if (!parsed) return profile('unknown', 'unknown', false);

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname.toLowerCase();

  if (isOfficialApi(host, path)) {
    return profile('official-api', 'official-api', false);
  }

  if (isOfficialDocs(host, path)) {
    return profile('official-docs', 'official-docs', false);
  }

  if (isIssueThread(host, path)) {
    return profile('issue-thread', 'issue-thread', true);
  }

  if (isForumThread(host, path)) {
    return profile('forum-thread', 'community', true);
  }

  if (host === 'npmjs.com' && /^\/package\/(?:@[^/]+\/)?[^/]+\/?$/.test(path)) {
    return profile('package-page', 'package-page', false);
  }

  return profile('unknown', 'unknown', false);
}

export const QUESTION_WORDS: ReadonlySet<string> = new Set(
  'how do does i about what is make the in a an on and then read compare return use get set with for to of my can should why when where which say it this that not or'.split(' ')
);

export function requestProjectNames(query: string): ReadonlySet<string> {
  const words = stripDirectUrls(query).toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [];
  const names = new Set<string>();
  const validWord = (word: string) => word.length >= 2 && /^[a-z]/.test(word);
  for (const [start, first] of words.entries()) {
    if (!validWord(first) || QUESTION_WORDS.has(first)) continue;
    names.add(first);
    for (let end = start + 1; end < words.length && end <= start + 2; end++) {
      const last = words[end];
      if (!validWord(last)) break;
      if (QUESTION_WORDS.has(last)) continue;
      const phrase = words.slice(start, end + 1);
      names.add(phrase.join(''));
      names.add(phrase.join('-'));
    }
  }
  return names;
}

function matchesProject(label: string, names: ReadonlySet<string>) {
  return names.has(label) || ['css', 'js', 'project', 'lang', '-docs'].some(suffix =>
    label.endsWith(suffix) && names.has(label.slice(0, -suffix.length)));
}

const BLOG_HOST = /(^|\.)(medium\.com|dev\.to|hashnode\.(dev|com)|substack\.com|blogspot\.com|wordpress\.com)$/;
const QA_HOST = /(^|\.)(reddit\.com|stackoverflow\.com|stackexchange\.com)$/;

export function classifySourceProfile(rawUrl: string, names: ReadonlySet<string> = new Set()): SourceProfile {
  return authorityProfile(parseUrl(rawUrl), names, retrievalProfile(rawUrl));
}

function authorityProfile(parsed: URL | undefined, names: ReadonlySet<string>, existing: SourceProfile): SourceProfile {
  if (!parsed || !/^https?:$/.test(parsed.protocol)) return existing;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const path = parsed.pathname.toLowerCase();
  if (host === 'github.com' && /^\/[^/]+\/[^/]+\/(issues|discussions|pull|pulls)(\/|$)/.test(path)) {
    return profile('issue-thread', 'issue-thread', true);
  }
  if (existing.kind === 'forum-thread' || existing.kind === 'package-page') return existing;
  if (/^(docs|drive|sites|forms)\.google\.com$/.test(host)) return existing;
  if (BLOG_HOST.test(host) || QA_HOST.test(host) || COMMUNITY_FORUM_HOST_RE.test(host + '.') || path.split('/').includes('blog')) {
    return profile('unknown', 'unknown', false);
  }
  if (existing.kind !== 'unknown') return existing;

  let official: boolean;
  if (host === 'github.com') {
    const [, owner, repo, section] = path.split('/');
    official = !!repo && (matchesProject(owner, names) || matchesProject(repo, names)) &&
      (!section || /^(readme(?:\.md)?|docs|tree|blob|releases)$/.test(section));
  } else {
    const { domainWithoutSuffix: label, isPrivate } = parse(host, { allowPrivateDomains: true });
    official = (host === 'go.dev' && /^\/doc(\/|$)/.test(path)) || host.startsWith('docs.') || /^\/(docs|api|reference|guide|manual)(\/|$)/.test(path) ||
      (!isPrivate && !!label && matchesProject(label, names));
  }
  return official ? profile('official-docs', 'official-docs', false) : existing;
}

// Keep evidence ordering independent of the request-specific authority label.
export function evidenceSourceKinds(url: string, names: ReadonlySet<string>) {
  const retrieval = retrievalProfile(url);
  const { sourceKind } = authorityProfile(parseUrl(url), names, retrieval);
  return sourceKind === retrieval.sourceKind ? { sourceKind } : { sourceKind, rankingKind: retrieval.sourceKind };
}
