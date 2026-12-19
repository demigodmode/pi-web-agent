import { describe, expect, it } from 'vitest';
import { extractDirectUrls, stripDirectUrls } from '../../src/orchestration/direct-url.js';

describe('extractDirectUrls', () => {
  it('extracts http and https urls from a research query', () => {
    expect(
      extractDirectUrls('Read https://example.com/post and compare it with http://example.org/docs.')
    ).toEqual(['https://example.com/post', 'http://example.org/docs']);
  });

  it('strips trailing punctuation without damaging url paths', () => {
    expect(extractDirectUrls('Read this: https://example.com/docs/foo).')).toEqual([
      'https://example.com/docs/foo'
    ]);
  });

  it('removes tracking params but keeps meaningful params', () => {
    expect(
      extractDirectUrls(
        'https://www.reddit.com/r/selfhosted/comments/1tw2ywm/comment/oplq3te/?context=3&utm_source=share&utm_medium=web3x&utm_name=web3xcss'
      )
    ).toEqual([
      'https://www.reddit.com/r/selfhosted/comments/1tw2ywm/comment/oplq3te/?context=3'
    ]);
  });

  it('deduplicates normalized urls', () => {
    expect(
      extractDirectUrls('https://example.com/a?utm_source=x https://example.com/a')
    ).toEqual(['https://example.com/a']);
  });

  it('ignores non-http urls', () => {
    expect(extractDirectUrls('Try ftp://example.com/file and mailto:a@example.com')).toEqual([]);
  });
});

describe('extractDirectUrls with Reddit links (#168)', () => {
  it('treats a bare Reddit thread link as a direct URL', () => {
    expect(extractDirectUrls('what about reddit.com/r/selfhosted/comments/abc/title/ ?')).toEqual([
      'https://reddit.com/r/selfhosted/comments/abc/title'
    ]);
  });

  it('leaves a subreddit mention after "exclude" as search text', () => {
    expect(extractDirectUrls('Find vendor docs and exclude reddit.com/r/selfhosted')).toEqual([]);
  });

  it('keeps other bare domains as plain search text', () => {
    expect(extractDirectUrls('compare example.com/docs with nginx')).toEqual([]);
  });
});

describe('extractDirectUrls ordering, wrappers and duplicates (#168)', () => {
  it('keeps query order across bare and https links', () => {
    expect(extractDirectUrls('https://example.org/b then redd.it/abc123 and https://example.com/a')).toEqual([
      'https://example.org/b',
      'https://redd.it/abc123',
      'https://example.com/a'
    ]);
  });

  it('strips markdown wrappers from a bold https short link and fetches it once', () => {
    expect(extractDirectUrls('**https://redd.it/abc123**')).toEqual(['https://redd.it/abc123']);
  });

  it('dedupes a bare and an https form of the same Reddit link', () => {
    expect(extractDirectUrls('redd.it/abc123 and https://redd.it/abc123')).toEqual(['https://redd.it/abc123']);
  });
});

describe('stripDirectUrls (#168)', () => {
  it('blanks a bare Reddit post link so only the words are left', () => {
    expect(stripDirectUrls('redd.it/abc123').trim()).toBe('');
    expect(stripDirectUrls('read reddit.com/r/x/comments/abc please').trim().split(/\s+/)).toEqual(['read', 'please']);
  });
});

describe('markdown wrappers vs literal characters in URLs (#168)', () => {
  it('keeps a literal trailing * in an archive-style URL', () => {
    expect(extractDirectUrls('https://web.archive.org/web/*/example.org/*')).toEqual(['https://web.archive.org/web/*/example.org/*']);
  });

  it('keeps a literal trailing ~ or _ when nothing opened the link', () => {
    expect(extractDirectUrls('https://example.com/notes~')).toEqual(['https://example.com/notes~']);
    expect(extractDirectUrls('https://example.com/notes_')).toEqual(['https://example.com/notes_']);
  });

  it('drops the wrapper that opened the link, and only that one', () => {
    expect(extractDirectUrls('~~https://example.com/notes~~')).toEqual(['https://example.com/notes']);
    expect(extractDirectUrls('`https://example.com/notes`')).toEqual(['https://example.com/notes']);
    expect(extractDirectUrls('_https://example.com/notes_')).toEqual(['https://example.com/notes']);
    expect(extractDirectUrls('`https://example.com/notes~`')).toEqual(['https://example.com/notes~']);
  });

  it('keeps the wrapped archive URL distinct from the one without the star', () => {
    expect(extractDirectUrls('**https://web.archive.org/web/*/example.org/*** and https://web.archive.org/web/*/example.org/')).toEqual([
      'https://web.archive.org/web/*/example.org/*',
      'https://web.archive.org/web/*/example.org'
    ]);
  });
});
