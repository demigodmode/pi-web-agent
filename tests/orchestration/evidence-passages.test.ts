import { describe, expect, it } from 'vitest';
import { rankEvidencePassages, selectEvidencePassages, splitEvidenceParagraphs } from '../../src/orchestration/evidence-passages.js';

describe('selectEvidencePassages', () => {
  it('discards standalone metadata records even when they are the only matching passage', () => {
    const header = 'assignee = None, closed_at = None';
    expect(selectEvidencePassages(header, 'assignee').excerpts).toEqual([]);
    expect(rankEvidencePassages(header, 'assignee')).toEqual([]);
  });

  it('never picks a paragraph that is only HTML tags as a passage', () => {
    const text = 'Argparse groups can hold existing arguments.\n\n</p></details>\n\n<p><br></p>\n\nA later note about conflicts.';
    expect(splitEvidenceParagraphs(text)).not.toContain('</p></details>');
    const excerpts = selectEvidencePassages(text, 'argparse conflicts').excerpts;
    expect(excerpts.join('\n')).not.toContain('</p></details>');
    expect(rankEvidencePassages(text, 'argparse conflicts').map((candidate) => candidate.text)).not.toContain('</p></details>');
  });

  it('keeps a standalone autolink and an image whose alt text describes an error', () => {
    const autolink = '<https://example.org/guide/install>';
    const image = '<img src="trace.png" alt="Traceback: KeyError in parse_args">';
    const text = `${autolink}\n\n${image}\n\n</p></details>`;
    expect(splitEvidenceParagraphs(text)).toEqual([autolink, image]);
    expect(selectEvidencePassages(text, 'traceback keyerror').excerpts).toContain(image);
    expect(rankEvidencePassages(text, 'install guide').some((candidate) => candidate.text.includes(autolink))).toBe(true);
  });

  it('handles a long malformed run of angle brackets quickly', () => {
    const text = '<'.repeat(50_000) + 'a';
    const started = performance.now();
    expect(splitEvidenceParagraphs(text)).toEqual([text]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each([
    'Set required = True, default = None when configuring this group.',
    'assignee = None\nclosed_at = calculate_deadline()',
    '```python\nx = 1\ny = 2\n```',
    '```python\nassignee = None\nclosed_at = None\nprint(assignee)\n```'
  ])('preserves prose and working examples with assignments: %s', text => {
    expect(selectEvidencePassages(text, 'group').excerpts).toEqual([text]);
    expect(rankEvidencePassages(text, 'group').map(candidate => candidate.text)).toEqual([text]);
  });

  it('keeps a relevant late paragraph under a bounded passage count', () => {
    const text = ['General introduction.', 'Unrelated background.', 'More background.', 'Install the coverage provider with npm install @vitest/coverage-v8.'].join('\n\n');
    const result = selectEvidencePassages(text, 'install vitest coverage provider');
    expect(result.excerpts).toContain('Install the coverage provider with npm install @vitest/coverage-v8.');
    expect(result.excerpts).toHaveLength(3);
    expect(result.truncated).toBe(true);
  });

  it('does not score a query term inside a longer word', () => {
    const text = [
      'The capital city has a large population.',
      'Capital projects require annual budget approval.',
      'Capital letters are used at the start of sentences.',
      'The API contract requires an Authorization header.'
    ].join('\n\n');

    const result = selectEvidencePassages(text, 'API');

    expect(result.excerpts).toEqual([
      'The capital city has a large population.',
      'Capital projects require annual budget approval.',
      'The API contract requires an Authorization header.'
    ]);
  });

  it('preserves line breaks in a relevant code block', () => {
    const code = '```ts\nconst coverage = {\n  provider: "v8"\n};\n```';
    const result = selectEvidencePassages(`Intro.\n\n${code}`, 'coverage provider');
    expect(result.excerpts).toContain(code);
  });

  it('keeps fenced code with an internal blank line as one excerpt', () => {
    const code = '```ts\nconst coverage = true;\n\nconsole.log(coverage);\n```';
    const result = selectEvidencePassages(`Intro.\n\n${code}`, 'coverage');
    expect(result.excerpts).toContain(code);
  });

  it('keeps early substantive passages when nothing matches', () => {
    const result = selectEvidencePassages('First paragraph.\n\nSecond paragraph.', 'unrelated term');
    expect(result.excerpts).toEqual(['First paragraph.\n\nSecond paragraph.']);
  });

  it('packs early paragraphs in order when nothing matches, and keeps a fence whole', () => {
    const code = '```ts\nconst coverage = { provider: "v8" };\n```';
    const text = ['Intro line.', 'More intro.', code, `${'Long body text. '.repeat(40)}`, 'Tail.'].join('\n\n');
    const result = selectEvidencePassages(text, 'unrelated term');
    expect(result.excerpts[0]!.startsWith(`Intro line.\n\nMore intro.\n\n${code}\n\n`)).toBe(true);
    expect(result.excerpts.every((excerpt) => excerpt.length <= 900)).toBe(true);
  });

  it('packs no-match paragraphs for ranking too, with the fence flagged as code', () => {
    const code = '```ts\nconst x = 1;\n```';
    const ranked = rankEvidencePassages(`Heading\n\nShort body.\n\n${code}`, 'unrelated term');
    expect(ranked[0]).toMatchObject({ text: `Heading\n\nShort body.\n\n${code}`, codeBlock: true });
  });

  it('caps a long passage and reports truncation', () => {
    const result = selectEvidencePassages(`coverage ${'details '.repeat(200)}`, 'coverage');
    expect(result.excerpts[0]?.length).toBeLessThanOrEqual(900);
    expect(result.truncated).toBe(true);
  });

  it('keeps tilde-fenced code with interior blank lines as one ordered paragraph', () => {
    const code = '~~~ts\nconst value = 1;\n\nconsole.log(value);\n~~~';
    expect(splitEvidenceParagraphs(`Before.\n\n${code}\n\nAfter.`)).toEqual(['Before.', code, 'After.']);
  });

  it('ranks a late exact version over navigation boilerplate', () => {
    const text = [
      'Home Docs Blog Cookies Privacy Sign in.',
      'API version 1.5 added the Unicode parser for AcmeWidget.',
      'Home Docs Blog Cookies Privacy Sign in.'
    ].join('\n\n');
    const ranked = rankEvidencePassages(text, 'AcmeWidget API 1.5');
    expect(ranked[0]).toMatchObject({ text: 'API version 1.5 added the Unicode parser for AcmeWidget.', codeBlock: false });
  });

  it('preserves code provenance for every long fenced-code chunk', () => {
    const code = `~~~ts\n${'const value = call(value);\n'.repeat(70)}~~~`;
    const ranked = rankEvidencePassages(code, 'call value');
    expect(ranked.length).toBeGreaterThan(1);
    expect(ranked.every((candidate) => candidate.codeBlock)).toBe(true);
  });

  it('keeps a short exact version answer when other candidates are boilerplate', () => {
    const ranked = rankEvidencePassages('Home Docs Cookies Privacy.\n\n1.4', 'version 1.4');
    expect(ranked.map((candidate) => candidate.text)).toContain('1.4');
  });

  it('ranks an exact numeric answer above an earlier generic matching paragraph', () => {
    const ranked = rankEvidencePassages([
      'Version notes describe the rollout.',
      'Version 42 is the supported rollout.'
    ].join('\n\n'), 'version 42');
    expect(ranked[0]?.text).toBe('Version 42 is the supported rollout.');
  });

  it('filters ordinary consent and subscribe boilerplate without losing a short code answer', () => {
    const consent = 'We use cookies to personalize content and measure traffic. Accept all cookies, manage consent preferences, subscribe to our newsletter, or sign in to continue.';
    const ranked = rankEvidencePassages(`${consent}\n\n\`--force\``, 'force');
    expect(ranked.map((candidate) => candidate.text)).not.toContain(consent);
    expect(ranked.map((candidate) => candidate.text)).toContain('`--force`');
  });

  it('keeps a four-backtick block intact when it contains shorter tick and tilde fences', () => {
    const code = '````markdown\n```\n~~~\n````';
    expect(splitEvidenceParagraphs(`Before.\n\n${code}\n\nAfter.`)).toEqual(['Before.', code, 'After.']);
    expect(rankEvidencePassages(code, 'markdown')[0]).toMatchObject({ text: code, codeBlock: true });
  });

  it('keeps a heading with the paragraph under it as one excerpt', () => {
    const text = '## Install\n\nRun `npm install @vitest/coverage-v8` in the project.\n\nUnrelated history of the project and its maintainers over many years.';
    const result = selectEvidencePassages(text, 'install coverage');
    expect(result.excerpts).toContain('## Install\nRun `npm install @vitest/coverage-v8` in the project.');
    expect(result.excerpts.some((excerpt) => excerpt === '## Install')).toBe(false);
    expect(rankEvidencePassages(text, 'install coverage')[0]?.text).toBe('## Install\nRun `npm install @vitest/coverage-v8` in the project.');
  });

  it('picks the body under a matching heading when a query names it', () => {
    const filler = 'General project background that is not about billing. '.repeat(8);
    const text = `# Guide\n\n${filler}\n\n## Refund policy\n\nRefunds are issued within 14 days of purchase.\n\n${filler}`;
    const ranked = rankEvidencePassages(text, 'refund policy');
    expect(ranked[0]?.text).toBe('## Refund policy\nRefunds are issued within 14 days of purchase.');
    expect(selectEvidencePassages(text, 'refund policy').excerpts).toContain('## Refund policy\nRefunds are issued within 14 days of purchase.');
  });

  it('keeps a fence intact when a heading leads into it', () => {
    const code = '```ts\nexport default defineConfig({ test: {} })\n```';
    const ranked = rankEvidencePassages(`## Config\n\n${code}`, 'config');
    expect(ranked[0]).toMatchObject({ text: `## Config\n${code}`, codeBlock: true });
  });

  it('never packs a boilerplate paragraph with real text when nothing matches', () => {
    const banner = 'We use cookies. Accept all cookies or manage preferences. Subscribe to our newsletter for privacy updates.';
    const text = ['Real opening paragraph about setup.', banner, 'Real second paragraph about options.'].join('\n\n');
    const result = selectEvidencePassages(text, 'unrelated term');
    expect(result.excerpts.join('\n')).toContain('Real opening paragraph about setup.');
    expect(result.excerpts.join('\n')).toContain('Real second paragraph about options.');
    expect(result.excerpts.some((excerpt) => excerpt.includes('cookies'))).toBe(false);
  });

  it('scores a body on its own terms, without a heading above it adding them', () => {
    const text = 'Install the coverage tool.\n\n## Provider\n\nInstall the coverage.';
    const ranked = rankEvidencePassages(text, 'install coverage provider');
    expect(ranked[0]?.text).toBe('Install the coverage tool.');
  });

  it.each([
    ['यह क्या है।', 'Devanagari danda'],
    ['هل هذا آمن؟', 'Arabic question mark'],
    ['他说「这是最好的。」', 'CJK sentence inside quotes']
  ])('does not treat a sentence ending in %s (%s) as a heading', (sentence) => {
    const text = `${sentence}\n\nInstall the coverage tool now.`;
    const ranked = rankEvidencePassages(text, 'coverage');
    expect(ranked[0]?.text).toBe('Install the coverage tool now.');
  });

  it('keeps a real paragraph when the nav line above it is boilerplate', () => {
    const text = 'Home Docs Cookies Privacy\n\nInstall with npm install vitest and run the tests.\n\nHistory of the project goes here and continues.';
    const excerpts = selectEvidencePassages(text, 'unrelated term').excerpts.join('\n');
    expect(excerpts).toContain('Install with npm install vitest and run the tests.');
    expect(excerpts).not.toContain('Home Docs');
  });

  it('does not drop a pack whose paragraphs each pass the boilerplate check', () => {
    const text = [
      'Cookies expire after a day.',
      'Preferences persist locally.',
      'Plain detail about the setup. '.repeat(31).trim(),
      'History of the team.'
    ].join('\n\n');
    const candidates = rankEvidencePassages(text, 'unrelated term');
    expect(candidates.some((candidate) => candidate.text.includes('Cookies expire after a day.'))).toBe(true);
  });

  it('keeps a closing fence in the same candidate when a heading would push it over the cap', () => {
    const code = `~~~ts\n${'x'.repeat(883)}\n~~~`;
    expect(code.length).toBe(893);
    const candidates = rankEvidencePassages(`## Example configuration\n\n${code}`, 'configuration');
    const fenced = candidates.find((candidate) => candidate.text.includes('~~~ts'));
    expect(fenced?.text.trimEnd().endsWith('~~~')).toBe(true);
    expect(candidates.every((candidate) => candidate.text.length <= 900)).toBe(true);
  });

  it('keeps a heading line from joining a metadata record under it', () => {
    const text = '# Issue\nassignee = None, closed_at = None\n\nThe parser fails on empty input.';
    const paragraphs = splitEvidenceParagraphs(text);
    expect(paragraphs.some((paragraph) => paragraph.includes('assignee'))).toBe(false);
    expect(paragraphs).toContain('The parser fails on empty input.');
  });

  it('ignores the numbers inside a versioned URL when the rest of the query has none', () => {
    const text = 'Welcome to the project.\n\nVersion 3 adds streaming support for large files.\n\nMore background about the team.';
    const ranked = rankEvidencePassages(text, 'https://vitest.dev/3/guide');
    expect(ranked[0]?.text.startsWith('Welcome to the project.')).toBe(true);
    expect(ranked[0]?.text).toContain('More background about the team.');
  });

  it('keeps a matching chunk of a long mixed paragraph instead of dropping the whole paragraph as boilerplate', () => {
    const long = 'Cookies expire after thirty days and preferences reset. ' + 'Session tokens rotate on each login. '.repeat(25)
      + 'Preferences can be exported with the migration utility.';
    const ranked = rankEvidencePassages([long, 'Contact support for details.'].join('\n\n'), 'migration utility');
    expect(ranked[0]?.text).toContain('Preferences can be exported with the migration utility.');
  });

  it('follows consecutive headings down to the first body paragraph', () => {
    const text = 'Intro one about setup.\n\nIntro two about the app.\n\n## Troubleshooting\n\n### Desktop\n\nRestart the app and clear the cache.';
    const ranked = rankEvidencePassages(text, 'troubleshooting desktop');
    expect(ranked[0]?.text).toContain('Restart the app and clear the cache.');
    expect(ranked[0]?.text.startsWith('## Troubleshooting\n### Desktop\nRestart')).toBe(true);
  });

  it('attaches a word-bounded prefix of an oversized body under its heading', () => {
    const body = 'Restore the backup and verify the files. '.repeat(23).trim();
    const ranked = rankEvidencePassages(`## Recovery\n\n${body}`, 'recovery');
    expect(ranked[0]?.text.startsWith('## Recovery\nRestore the backup')).toBe(true);
    expect(ranked[0]?.text.length).toBeLessThanOrEqual(900);
    const prose = ranked[0]!.text.slice('## Recovery\n'.length);
    expect(body.startsWith(prose)).toBe(true);
    expect(body[prose.length]).toBe(' ');
  });

  // Guard: this already holds, and the prefix rule must not start splitting a fence that fits whole.
  it('keeps a fence that fits whole on its own separate from a heading that would not fit with it', () => {
    const code = `~~~ts\n${'x'.repeat(883)}\n~~~`;
    const ranked = rankEvidencePassages(`## Example configuration\n\n${code}`, 'configuration');
    expect(ranked.some((candidate) => candidate.text === code)).toBe(true);
  });

  it('keeps the closing fence of a block of 500 emoji', () => {
    const code = `\`\`\`\n${'😀'.repeat(500)}\n\`\`\``;
    const excerpts = selectEvidencePassages(`${code}\n\nUnrelated closing paragraph.`, 'emoji').excerpts;
    expect(excerpts.some((excerpt) => excerpt.includes(`${'😀'.repeat(500)}\n\`\`\``))).toBe(true);
  });
});
