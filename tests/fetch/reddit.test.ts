import { describe, expect, it } from 'vitest';
import { isRedditUrl, promptHasRedditLink, redditLinkSpans } from '../../src/fetch/reddit.js';

describe('isRedditUrl', () => {
  it('matches reddit.com and its subdomains', () => {
    for (const url of [
      'https://reddit.com/r/selfhosted',
      'https://www.reddit.com/r/selfhosted/comments/abc/title/',
      'https://old.reddit.com/r/selfhosted',
      'https://new.reddit.com/r/selfhosted',
      'https://np.reddit.com/r/selfhosted',
      'https://m.reddit.com/r/selfhosted',
      'https://WWW.Reddit.com/r/selfhosted'
    ]) {
      expect(isRedditUrl(url), url).toBe(true);
    }
  });

  it('matches redd.it short links', () => {
    expect(isRedditUrl('https://redd.it/abc123')).toBe(true);
  });

  it('leaves Reddit media hosts and look-alike hosts alone', () => {
    for (const url of [
      'https://i.redd.it/abc.jpg',
      'https://v.redd.it/abc/DASH_720.mp4',
      'https://preview.redd.it/abc.png',
      'https://notreddit.com/r/selfhosted',
      'https://reddit.com.example.org/r/selfhosted',
      'https://example.com/reddit.com'
    ]) {
      expect(isRedditUrl(url), url).toBe(false);
    }
  });

  it('returns false for text that is not a URL', () => {
    expect(isRedditUrl('not a url')).toBe(false);
  });
});

describe('promptHasRedditLink', () => {
  it('finds reddit.com, its subdomains and redd.it links in a prompt', () => {
    for (const prompt of [
      'https://reddit.com/r/selfhosted/comments/abc/title/',
      'https://www.reddit.com/r/selfhosted/comments/abc/title/',
      'https://old.reddit.com/r/selfhosted/comments/abc/',
      'https://np.reddit.com/r/selfhosted/comments/abc/',
      'https://redd.it/abc123',
      'reddit.com/r/selfhosted/comments/abc/',
      'https://WWW.REDDIT.COM/r/selfhosted'
    ]) {
      expect(promptHasRedditLink(prompt), prompt).toBe(true);
    }
  });

  it('finds a link inside other text, with trailing punctuation or markdown', () => {
    expect(promptHasRedditLink('what do you think of https://www.reddit.com/r/x/comments/abc/title/?')).toBe(true);
    expect(promptHasRedditLink('see reddit.com/r/x/comments/abc.')).toBe(true);
    expect(promptHasRedditLink('(https://old.reddit.com/r/x/comments/abc),thanks')).toBe(true);
    expect(promptHasRedditLink('summary of [this thread](https://www.reddit.com/r/x/comments/abc/)')).toBe(true);
  });

  it('ignores prompts without a Reddit page link', () => {
    for (const prompt of [
      'what does reddit say about selfhosted backups',
      'search reddit for vitest tips',
      'https://notreddit.com/r/selfhosted',
      'https://reddit.com.example.org/r/selfhosted',
      'https://example.com/?u=reddit.com',
      'https://i.redd.it/abc.jpg',
      'redditor needs help',
      ''
    ]) {
      expect(promptHasRedditLink(prompt), prompt).toBe(false);
    }
  });
});

describe('promptHasRedditLink edge cases (#168)', () => {
  it('finds links wrapped in backticks or bold, underscores or tildes', () => {
    expect(promptHasRedditLink('`https://www.reddit.com/r/x/comments/abc/`')).toBe(true);
    expect(promptHasRedditLink('**https://old.reddit.com/r/x/comments/abc/**')).toBe(true);
    expect(promptHasRedditLink('__reddit.com/r/x/comments/abc__')).toBe(true);
    expect(promptHasRedditLink('~~https://redd.it/abc123~~')).toBe(true);
  });

  it('rejects email addresses on a Reddit domain', () => {
    expect(promptHasRedditLink('mail support@reddit.com about this')).toBe(false);
    expect(promptHasRedditLink('support@reddit.com')).toBe(false);
    expect(promptHasRedditLink('`support@reddit.com`')).toBe(false);
  });

  it('needs a path for a bare Reddit link', () => {
    expect(promptHasRedditLink('reddit.com')).toBe(false);
    expect(promptHasRedditLink('https://www.reddit.com/')).toBe(false);
    expect(promptHasRedditLink('reddit.com/r/x/comments/abc')).toBe(true);
  });

  it('counts a bare subreddit mention only as a thread link, so an exclusion stays search text', () => {
    expect(promptHasRedditLink('Find vendor docs and exclude reddit.com/r/selfhosted')).toBe(false);
    expect(promptHasRedditLink('Find vendor docs and exclude https://reddit.com/r/selfhosted')).toBe(true);
    expect(promptHasRedditLink('redd.it/abc123')).toBe(true);
    expect(promptHasRedditLink('reddit.com/r/x/s/AbCdEf')).toBe(true);
  });

  it('returns normalized https links for bare and scheme links, in order', () => {
    expect(redditLinkSpans('see reddit.com/r/x/comments/abc/ and https://old.reddit.com/r/y/comments/def/.').map((span) => span.url)).toEqual([
      'https://reddit.com/r/x/comments/abc/',
      'https://old.reddit.com/r/y/comments/def/'
    ]);
    expect(redditLinkSpans('https://old.reddit.com/r/y/comments/def/ then reddit.com/r/x/comments/abc').map((span) => span.bare)).toEqual([false, true]);
  });

  it('keeps a trailing underscore unless a leading one wrapped the link', () => {
    expect(redditLinkSpans('reddit.com/r/x/comments/abc_')[0]?.url).toBe('https://reddit.com/r/x/comments/abc_');
    expect(redditLinkSpans('_reddit.com/r/x/comments/abc_')[0]?.url).toBe('https://reddit.com/r/x/comments/abc');
  });

  it('checks for an @ only before the host, so a query string with an address still counts', () => {
    expect(promptHasRedditLink('me@reddit.com/r/x/comments/abc')).toBe(false);
    expect(promptHasRedditLink('reddit.com/r/x/comments/abc?ref=me@example.com')).toBe(true);
  });

  it('strips bold wrappers around a bare short link', () => {
    expect(redditLinkSpans('**redd.it/abc123**')[0]?.url).toBe('https://redd.it/abc123');
  });
});

describe('redditLinkSpans wrappers (#168)', () => {
  it('keeps a literal trailing ~ on a bare link, and drops one that opened it', () => {
    expect(redditLinkSpans('reddit.com/r/x/comments/abc~')[0]?.url).toBe('https://reddit.com/r/x/comments/abc~');
    expect(redditLinkSpans('~~reddit.com/r/x/comments/abc~~')[0]?.url).toBe('https://reddit.com/r/x/comments/abc');
  });
});
