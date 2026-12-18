import { describe, expect, it } from 'vitest';
import { isRedditUrl } from '../../src/fetch/reddit.js';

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
