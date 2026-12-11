import { describe, expect, it } from 'vitest';
import { isMarkdownName, splitFrontMatter } from '../../src/extract/front-matter.js';

describe('splitFrontMatter', () => {
  it('reads a title field and drops the block', () => {
    expect(splitFrontMatter('---\nurl: /guide/coverage.md\ntitle: "Coverage report"\n---\n\nBody.\n'))
      .toEqual({ declaredTitle: 'Coverage report', prose: 'Body.\n' });
  });

  it('reads a folded block scalar title', () => {
    const text = '---\ntitle: >-\n  Coverage\n  Guide\nlayout: doc\n---\n# Heading\n';
    expect(splitFrontMatter(text)).toEqual({ declaredTitle: 'Coverage Guide', prose: '# Heading\n' });
  });

  it('reads a literal block scalar title', () => {
    expect(splitFrontMatter('---\ntitle: |\n  Coverage\n---\nBody\n').declaredTitle).toBe('Coverage');
  });

  it('keeps the block out of prose when there is no title field', () => {
    expect(splitFrontMatter('---\nurl: /guide/coverage.md\nlayout: doc\n---\n# Coverage\n'))
      .toEqual({ prose: '# Coverage\n' });
  });

  it('accepts list items and indented continuation lines inside the block', () => {
    expect(splitFrontMatter('---\ntags:\n  - docs\n  - coverage\n---\nBody\n').prose).toBe('Body\n');
  });

  it('leaves a leading horizontal rule alone when prose sits between two rules', () => {
    const text = '---\n# Guide\n\nSome setup text.\n\n---\n\nMore text.\n';
    expect(splitFrontMatter(text)).toEqual({ prose: text });
  });

  it('leaves a block whose first line is not a key alone', () => {
    const text = '---\nSome sentence: with a colon\nmore words here\n---\nBody\n';
    expect(splitFrontMatter(text)).toEqual({ prose: text });
  });

  it('leaves a block with no key lines alone', () => {
    expect(splitFrontMatter('---\n---\nBody\n')).toEqual({ prose: '---\n---\nBody\n' });
    expect(splitFrontMatter('---\n- a\n- b\n---\nBody\n')).toEqual({ prose: '---\n- a\n- b\n---\nBody\n' });
  });

  it('does not treat a `---` that is not at the top as front matter', () => {
    const text = 'Intro.\n\n---\ntitle: not front matter\n---\nBody\n';
    expect(splitFrontMatter(text)).toEqual({ prose: text });
  });

  it('never strips text outside markdown', () => {
    const text = '---\ntitle: x\n---\nBody\n';
    expect(splitFrontMatter(text, 'text')).toEqual({ prose: text });
  });

  it('handles CRLF line endings', () => {
    expect(splitFrontMatter('---\r\ntitle: Coverage\r\n---\r\n\r\nBody\r\n'))
      .toEqual({ declaredTitle: 'Coverage', prose: 'Body\r\n' });
  });

  it('keeps a block whose keys are all unknown, even when the lines look like YAML', () => {
    const note = '---\nNote: this page is archived.\n---\n';
    expect(splitFrontMatter(note)).toEqual({ prose: note });
    const single = '---\nfoo: bar\n---\nBody\n';
    expect(splitFrontMatter(single)).toEqual({ prose: single });
  });

  it('strips a leading byte order mark before matching', () => {
    expect(splitFrontMatter('﻿---\ntitle: Coverage\n---\nBody\n'))
      .toEqual({ declaredTitle: 'Coverage', prose: 'Body\n' });
  });

  it('skips full-line YAML comments inside the block', () => {
    expect(splitFrontMatter('---\n# generated\ntitle: Coverage\n---\n# Heading\n'))
      .toEqual({ declaredTitle: 'Coverage', prose: '# Heading\n' });
  });

  it('strips inline comments and quotes from a title value', () => {
    expect(splitFrontMatter('---\ntitle: Coverage # short name\n---\nBody\n').declaredTitle).toBe('Coverage');
    expect(splitFrontMatter('---\ntitle: "Coverage: guide" # note\n---\nBody\n').declaredTitle).toBe('Coverage: guide');
  });

  it('matches the title key regardless of case', () => {
    expect(splitFrontMatter('---\nTitle: Coverage\n---\nBody\n').declaredTitle).toBe('Coverage');
  });

  it('keeps escaped quotes inside a quoted title', () => {
    expect(splitFrontMatter('---\ntitle: "Press \\" # then continue"\n---\nBody\n').declaredTitle).toBe('Press " # then continue');
    expect(splitFrontMatter("---\ntitle: 'It''s here' # note\n---\nBody\n").declaredTitle).toBe("It's here");
    expect(splitFrontMatter('---\ntitle: "Caf\\u00E9 \\x41 C:\\\\tmp \\q"\n---\nBody\n').declaredTitle).toBe('Café A C:\\tmp \\q');
  });

  it('handles a long run of spaces in an unquoted title quickly', () => {
    const started = Date.now();
    const title = `Coverage${' '.repeat(200_000)}x`;
    expect(splitFrontMatter(`---\ntitle: ${title}\n---\nBody\n`).declaredTitle).toBe(title);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('isMarkdownName', () => {
  it.each(['guide.md', 'docs/Guide.MDX', 'page.markdown', 'llms.txt', 'docs/llms-full.txt', 'README.md', 'README.mdown', 'notes.mkd'])('recognises %s', (name) => {
    expect(isMarkdownName(name)).toBe(true);
  });

  it.each(['README', 'README.txt', 'notes.txt', 'src/index.ts'])('does not recognise %s', (name) => {
    expect(isMarkdownName(name)).toBe(false);
  });
});
