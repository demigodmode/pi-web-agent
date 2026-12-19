import { describe, expect, it } from 'vitest';
import { classifySourceProfile, requestProjectNames } from '../../src/orchestration/source-profile.js';

describe('classifySourceProfile', () => {
  it.each([
    ['djangoproject.com', 'django', 'official-docs'],
    ['about.com', 'how do I go about parsing dates', 'unknown'],
    ['make.com', 'how do I make a web request', 'unknown'],
    ['x.org', 'what is x in python', 'unknown'],
    ['react.github.io', 'react', 'unknown'],
    ['react.vercel.app', 'react', 'unknown'],
    ['react.netlify.app', 'react', 'unknown'],
    ['docs.google.com/document', 'google', 'unknown'],
    ['drive.google.com/document', 'google', 'unknown'],
    ['sites.google.com/document', 'google', 'unknown'],
    ['forms.google.com/document', 'google', 'unknown'],
    ['react.vercel.app/guide', 'react', 'official-docs'],
    ['vue-router.dev', 'vue router', 'official-docs'],
    ['vuerouter.dev', 'vue router', 'official-docs'],
    ['scikit-learn.org', 'scikit learn', 'official-docs'],
    ['rubyonrails.org', 'ruby on rails', 'official-docs'],
    ['tailwindcss.com', 'tailwind css', 'official-docs'],
    ['tailwindcss.com', 'tailwind', 'official-docs'],
    ['django.co.uk', 'django', 'official-docs'],
    ['github.com/django/core', 'django', 'official-docs'],
    ['github.com/org/django/tree/main/docs', 'django', 'official-docs'],
    ['github.com/org/django/blob/main/README.md', 'django', 'official-docs'],
    ['github.com/org/django/releases', 'django', 'official-docs'],
    ['nodejs.org', 'node', 'official-docs'],
    ['react.dev', 'react', 'official-docs'],
    ['react-docs.org', 'react', 'official-docs'],
    ['go.dev/doc/', 'go', 'official-docs'],
    ['go.dev', 'go', 'official-docs'],
    ['golang.org/doc/', 'go modules', 'official-docs'],
    ['about.com/x/dates', 'how do i go about parsing dates', 'unknown'],
    ['docs.python.org', '', 'official-docs'],
    ['docs.example.net', '', 'official-docs'],
    ['example.net/docs', '', 'official-docs'],
    ['example.net/api', '', 'official-docs'],
    ['example.net/reference', '', 'official-docs'],
    ['example.net/guide', '', 'official-docs'],
    ['example.net/manual', '', 'official-docs'],
    ['playwright.dev/docs/intro', '', 'official-docs'],
    ['vitest.dev/guide/testing', '', 'official-docs'],
    ['github.com/vitest-dev/vitest/blob/main/docs/index.md', '', 'official-docs'],
    ['learn.microsoft.com', '', 'official-docs'],
    ['playwright.dev/docs/api/test', '', 'official-api'],
    ['vitest.dev/config/options', '', 'official-api'],
    ['react-tutorials.net', 'react', 'unknown'],
    ['medium.com/docs', 'react', 'unknown'],
    ['dev.to/docs', 'react', 'unknown'],
    ['a.hashnode.dev/docs', 'react', 'unknown'],
    ['a.substack.com/docs', 'react', 'unknown'],
    ['a.blogspot.com/docs', 'react', 'unknown'],
    ['react.dev/docs/blog/test', 'react', 'unknown'],
    ['stackoverflow.com/docs', 'react', 'unknown'],
    ['reddit.com/docs', 'react', 'unknown'],
    ['forum.react.dev/docs', 'react', 'unknown'],
    ['github.com/other/core/blob/main/docs/test', 'react', 'unknown'],
    ['vitest-tips.com', 'vitest', 'unknown'],
    ['github.com/org/django/issues/1', 'django', 'issue-thread'],
    ['github.com/org/django/discussions/1', 'django', 'issue-thread'],
    ['github.com/org/django/pull/1', 'django', 'issue-thread'],
    ['npmjs.com/package/foo', 'npmjs', 'package-page']
  ])('%s with project %s is %s', (url, name, kind) => {
    expect(classifySourceProfile(`https://${url}`, requestProjectNames(name)).sourceKind).toBe(kind);
  });

  it('classifies reddit posts and comments as forum threads', () => {
    expect(classifySourceProfile('https://www.reddit.com/r/selfhosted/comments/abc/post_title/')).toEqual({
      kind: 'forum-thread',
      sourceKind: 'community',
      shouldPreferHeadlessWhenWeak: true
    });
    expect(classifySourceProfile('https://www.reddit.com/r/selfhosted/comments/abc/comment/def/?context=3')).toEqual({
      kind: 'forum-thread',
      sourceKind: 'community',
      shouldPreferHeadlessWhenWeak: true
    });
  });

  it('classifies GitHub issues and discussions as issue threads', () => {
    expect(classifySourceProfile('https://github.com/org/repo/issues/123').sourceKind).toBe('issue-thread');
    expect(classifySourceProfile('https://github.com/org/repo/discussions/456').sourceKind).toBe('issue-thread');
  });

  it('classifies stack overflow and forum-like paths as forum threads', () => {
    expect(classifySourceProfile('https://stackoverflow.com/questions/123/example').kind).toBe('forum-thread');
    expect(classifySourceProfile('https://community.example.com/t/a-thread/123').kind).toBe('forum-thread');
    expect(classifySourceProfile('https://forum.example.com/topic/123').kind).toBe('forum-thread');
  });

  it('keeps package pages low-value by default', () => {
    expect(classifySourceProfile('https://www.npmjs.com/package/foo')).toEqual({
      kind: 'package-page',
      sourceKind: 'package-page',
      shouldPreferHeadlessWhenWeak: false
    });
  });

  it('does not treat generic config or single-letter paths as special sources', () => {
    expect(classifySourceProfile('https://example.com/blog/config/options').kind).toBe('unknown');
    expect(classifySourceProfile('https://example.com/t/not-a-thread').kind).toBe('unknown');
  });
});

describe('requestProjectNames', () => {
  it.each([
    ['Read https://react.dev/api/hooks with Django', ['django']],
    ['Compare "/tmp/React Hooks.pdf" with Django', ['django']],
    ['how do I go about 3js x 123', ['go']],
    ['Ruby on Rails', ['ruby', 'rails', 'rubyonrails', 'ruby-on-rails']],
    ['Vue Router', ['vue', 'router', 'vuerouter', 'vue-router']]
  ] as const)('extracts names from %s', (query, expected) => {
    expect(requestProjectNames(query)).toEqual(new Set(expected));
  });
});
