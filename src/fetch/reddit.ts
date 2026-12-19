import type { FailureInfo, ToolError } from '../types.js';

export const REDDIT_BLOCKED_MESSAGE = "Reddit blocks automated reads, so this page can't be read.";

/** reddit.com, its subdomains, and redd.it short links. Reddit media hosts (i.redd.it, v.redd.it) are not pages. */
export function isRedditUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return false;
  }
  return host === 'reddit.com' || host.endsWith('.reddit.com') || host === 'redd.it';
}

/** The error for a Reddit page. Its failure kind never escalates to headless or falls back to HTTP. */
export function redditBlockedError(): ToolError & { failure: FailureInfo } {
  return { code: 'SITE_BLOCKS_AUTOMATION', message: REDDIT_BLOCKED_MESSAGE, failure: { kind: 'site_blocks_automation' } };
}

export type RedditLinkSpan = {
  /** https URL, not yet canonicalized. */
  url: string;
  /** Offsets of the link itself in the text, without wrapping markdown or punctuation. */
  start: number;
  end: number;
  /** Typed without a scheme, e.g. `redd.it/abc123`. */
  bare: boolean;
  /** A post or share link (`/comments/`, `/r/x/s/`, or a redd.it short id), not a subreddit page. */
  threadShaped: boolean;
};

/**
 * Trims sentence punctuation off the end of a link, then the markdown run that opened it (`**https://…**`).
 * Only one copy of the opener comes off, so a literal `*` before the closer stays in the URL.
 */
export function trimLinkTail(text: string, opener: string): string {
  let next = text.trim();
  let stripped = true;
  while (stripped) {
    stripped = false;
    while (/[),.;!?\]]$/.test(next)) {
      const last = next.at(-1);
      if (last === ')' && next.includes('(') && next.lastIndexOf('(') > next.lastIndexOf(')')) break;
      next = next.slice(0, -1);
    }
    if (opener && next.length > opener.length && next.endsWith(opener)) {
      next = next.slice(0, -opener.length);
      stripped = true;
    }
  }
  return next;
}

/** Reddit page links in free text, in the order they appear. Bare links need a path, and an email address is not a link. */
export function redditLinkSpans(text: string): RedditLinkSpan[] {
  const spans: RedditLinkSpan[] = [];
  for (const match of text.matchAll(/[^\s<>"'()[\]{}]+/g)) {
    const raw = match[0];
    // Markdown wrappers (`**`, backticks, `__`) come off both ends. The trailing side only drops the characters that opened the link.
    const lead = raw.match(/^[`*_~]*/)?.[0] ?? '';
    const body = trimLinkTail(raw.slice(lead.length), lead);
    if (!body) continue;
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(body);
    if (hasScheme && !/^https?:\/\//i.test(body)) continue;
    // For a bare link, an `@` before the first slash means an email address, e.g. support@reddit.com.
    if (!hasScheme && body.split('/')[0].includes('@')) continue;
    const url = hasScheme ? body : `https://${body}`;
    if (!isRedditUrl(url)) continue;
    const parsed = new URL(url);
    if (parsed.pathname === '/') continue;
    const start = (match.index ?? 0) + lead.length;
    spans.push({
      url,
      start,
      end: start + body.length,
      bare: !hasScheme,
      threadShaped: parsed.hostname === 'redd.it' || /\/comments\//.test(parsed.pathname) || /^\/r\/[^/]+\/s\//.test(parsed.pathname)
    });
  }
  return spans;
}

/** True when a prompt holds a Reddit page link. A bare link counts only when it's a post link, so `reddit.com/r/x` in "exclude it" doesn't. */
export function promptHasRedditLink(text: string): boolean {
  return redditLinkSpans(text).some((span) => !span.bare || span.threadShaped);
}
