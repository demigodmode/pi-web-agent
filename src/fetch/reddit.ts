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
