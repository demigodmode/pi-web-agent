import { describe, expect, it } from 'vitest';
import { querySymbols } from '../../src/extract/matching-terms.js';
import { selectRelevantContent, selectRelevantExcerpt } from '../../src/extract/section-selector.js';

describe('section selection', () => {
  it('excludes proper names from the shared query symbols', () => {
    expect([...querySymbols('GitHub Actions with JavaScript readCache and parse()')]).toEqual(['readcache', 'parse']);
  });

  it.each(['GitHub', 'readCache()'])('prefers two distinct matches over a mention of %s', (name) => {
    const source = `<article><h2>Install</h2><p>Install ${name} from the website. ${name} signs you in.</p>
      <h2>Caching</h2><p>Cache keys are built from the lockfile hash. Restore them before install.</p></article>`;
    const result = selectRelevantContent({ source, format: 'html', query: `${name} Actions cache keys`, maxLength: 100 });
    expect(result.text).toContain('lockfile hash');
  });

  it('keeps the symbol bonus below two ordinary matches when both sections mention the topic', () => {
    const source = '<h2>Setup</h2><p>The client calls readCache() during installation.</p>' +
      '<h2>Storage</h2><p>The client derives cache keys from the lockfile hash before installation.</p>';
    const result = selectRelevantContent({ source, format: 'html', query: 'client readCache() cache keys', maxLength: 95 });
    expect(result.text).toContain('lockfile hash');
  });

  function streamingSelection(query: string) {
    const source = '<article><h2>Options</h2><dl><dt><code>parse</code></dt><dd>Parses input.</dd></dl>' +
      '<h2>Streaming</h2><p>Streams are read in chunks. Pass a Readable to parse() to stream data through the parser without buffering all of it in memory.</p></article>';
    return selectRelevantContent({ source, format: 'html', query, maxLength: 120 }).text;
  }

  // TODO: a dt stub named after the asked function still beats the body that explains it.
  // Flattening the symbol heading weight fixes this but loses the reduce TypeError at 8k.
  it.fails('prefers the explanation when asked what parse() does with streams', () => {
    expect(streamingSelection('what does parse() do with streams')).toContain('to stream data through the parser');
  });

  it('prefers a streaming explanation over a short definition stub', () => {
    expect(streamingSelection('stream data with parse()')).toContain('to stream data through the parser');
  });

  it('keeps the named parameter and nearby constraints together, with their labels', () => {
    const source = `<article><h2 id="usage">Buffer usage</h2><p>${'Buffer usage example. '.repeat(100)}</p>
      <h2 id="options">Options</h2><dl><dt><code>bufferSize</code></dt><dd><p>Sets the read buffer capacity.</p></dd></dl>
      <h2 id="errors">Errors</h2><p>A negative capacity raises RangeError.</p></article>`;
    const result = selectRelevantContent({ source, format: 'html', query: 'buffer usage with bufferSize', maxLength: 200 });
    expect(result.text).toContain('bufferSize Sets the read buffer capacity. Errors A negative capacity raises RangeError.');
    expect(result.anchor).toBeUndefined();
  });

  it('retains text directly inside a definition that also contains a paragraph', () => {
    const source = '<dl><dt><code>batchSize</code></dt><dd>Measured in bytes. <p>Defaults to 512.</p></dd></dl>';
    const result = selectRelevantContent({ source, format: 'html', query: 'batchSize' });
    expect(result.text).toContain('Measured in bytes.');
    expect(result.text).toContain('Defaults to 512.');
  });

  it('selects a late HTML heading and keeps its anchor', () => {
    const result = selectRelevantContent({
      source: `<article><h2>Introduction</h2><p>${'Generic information. '.repeat(300)}</p>
        <h2 id="deadline">Cancellation deadline</h2><p>The cancellation deadline is 14 days.</p></article>`,
      format: 'html', query: 'cancellation deadline', maxLength: 4000
    });
    expect(result.text).toContain('The cancellation deadline is 14 days.');
    expect(result.anchor).toBe('deadline');
    expect(result.omitted).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(4000);
  });

  it('drops the anchor when the selected text spans sections with different anchors', () => {
    const result = selectRelevantContent({
      source: `<article><h2 id="enable-coverage">Enable coverage</h2><p>Run vitest with --coverage to enable coverage.</p>
        <h2 id="custom-coverage-reporter">Custom coverage reporter</h2><p>A custom coverage reporter receives coverage results.</p></article>`,
      format: 'html', query: 'vitest coverage', maxLength: 4000
    });
    expect(result.text).toContain('--coverage');
    expect(result.text).toContain('custom coverage reporter');
    expect(result.anchor).toBeUndefined();
  });

  it('finds a late body match under an unrelated heading', () => {
    const result = selectRelevantContent({
      source: `<article><h2>Overview</h2><p>${'General information. '.repeat(300)}</p>
        <p>The cancellation deadline is 14 days.</p></article>`,
      format: 'html', query: 'cancellation deadline', maxLength: 4000
    });
    expect(result.text).toContain('The cancellation deadline is 14 days.');
  });

  it('prefers article content to matching page chrome', () => {
    const result = selectRelevantContent({
      source: `<nav><h2>Cancellation deadline</h2><p>Navigation item</p></nav>
        <header>Site header</header><main><article><h2 id="refund-policy">Refund policy</h2>
        <p>The cancellation deadline is 14 days.</p></article></main>
        <aside>Sidebar</aside><footer>Site footer</footer>`,
      format: 'html', query: 'cancellation deadline', maxLength: 4000
    });
    expect(result.text).toContain('The cancellation deadline is 14 days.');
    expect(result.text).not.toContain('Navigation item');
    expect(result.anchor).toBe('refund-policy');
  });

  it('searches across sibling articles when the page has no main region', () => {
    const result = selectRelevantContent({
      source: `<body><article><h2>Cancellation deadline</h2><p>Cancellation deadline is mentioned here only.</p></article>
        <article><h2 id="actual-deadline">Cancellation deadline</h2><p>The actual cancellation deadline is 14 days before departure.</p></article></body>`,
      format: 'html', query: 'cancellation deadline', maxLength: 4000
    });

    expect(result.text).toContain('The actual cancellation deadline is 14 days before departure.');
  });

  it('excludes ARIA-labelled page chrome inside the readable region', () => {
    const result = selectRelevantContent({
      source: `<main><div role="navigation" aria-label="Breadcrumb"><h2>Cancellation deadline</h2><p>Menu link</p></div>
        <div role="complementary"><p>Related cancellation deadline</p></div>
        <div role="banner"><p>Banner cancellation deadline</p></div>
        <div role="contentinfo"><p>Footer cancellation deadline</p></div>
        <article><h2 id="real">Cancellation deadline</h2><p>The deadline is 14 days.</p></article></main>`,
      format: 'html', query: 'cancellation deadline', maxLength: 4000
    });
    expect(result.text).toContain('The deadline is 14 days.');
    expect(result.text).not.toContain('Menu link');
    expect(result.text).not.toContain('Related cancellation deadline');
    expect(result.text).not.toContain('Banner cancellation deadline');
    expect(result.text).not.toContain('Footer cancellation deadline');
    expect(result.anchor).toBe('real');
  });

  it('bounds a matching heading that is longer than the output budget', () => {
    const heading = `Cancellation deadline ${'details '.repeat(30)}`;
    const result = selectRelevantContent({
      source: `<article><h2 id="deadline">${heading}</h2><p>Requests are accepted online.</p></article>`,
      format: 'html', query: 'cancellation deadline', maxLength: 80
    });
    expect(result.matched).toBe(true);
    expect(result.text).toBe(heading.slice(0, 80));
    expect(result.anchor).toBe('deadline');
    expect(result.text.length).toBeLessThanOrEqual(80);
  });

  it('finds a body match after an oversized unrelated heading', () => {
    const result = selectRelevantContent({
      source: `<article><h2 id="policy">${'General policy details. '.repeat(100)}</h2>
        <p>The cancellation deadline is 14 days.</p></article>`,
      format: 'html', query: 'cancellation deadline', maxLength: 120
    });
    expect(result.matched).toBe(true);
    expect(result.text).toContain('The cancellation deadline is 14 days.');
    expect(result.anchor).toBe('policy');
    expect(result.text.length).toBeLessThanOrEqual(120);
  });

  it('captures relevant text from an ordinary container after paragraph text', () => {
    const result = selectRelevantContent({
      source: '<article><p>General policy information.</p><div>The cancellation deadline is 14 days.</div></article>',
      format: 'html', query: 'cancellation deadline', maxLength: 4000
    });
    expect(result.matched).toBe(true);
    expect(result.text).toContain('The cancellation deadline is 14 days.');
    expect(result.omitted).toBe(false);
  });

  it('matches Han query text within continuous Han content', () => {
    const result = selectRelevantContent({
      source: '<article><p>这是取消政策详情和退款说明。</p></article>',
      format: 'html', query: '取消政策', maxLength: 4000
    });
    expect(result.matched).toBe(true);
    expect(result.text).toContain('这是取消政策详情和退款说明。');
  });

  it('bounds every part of an oversized unbroken token and finds a late match', () => {
    const token = `${'x'.repeat(80)}cancellationdeadline${'y'.repeat(80)}`;
    const result = selectRelevantContent({
      source: `<article><p>${token}</p></article>`,
      format: 'html', query: 'cancellationdeadline', maxLength: 40
    });
    expect(result.matched).toBe(true);
    expect(result.text).toContain('cancellationdeadline');
    expect(result.text.length).toBeLessThanOrEqual(40);
  });

  it('returns an empty unmatched result for a nonpositive output budget', () => {
    for (const maxLength of [-1, 0]) {
      const result = selectRelevantContent({
        source: '<article><p>The cancellation deadline is 14 days.</p></article>',
        format: 'html', query: 'cancellation deadline', maxLength
      });
      expect(result).toEqual({ text: '', omitted: true, matched: false });
    }
  });

  it('selects a late Markdown heading', () => {
    const result = selectRelevantContent({
      source: `# Guide\n\n${'Generic information. '.repeat(300)}\n\n## Cancellation deadline\n\nThe deadline is 14 days.`,
      format: 'markdown', query: 'cancellation deadline', maxLength: 4000
    });
    expect(result.text).toContain('The deadline is 14 days.');
    expect(result.text.length).toBeLessThanOrEqual(4000);
  });

  it('finds a late match in plain text without headings', () => {
    const result = selectRelevantContent({
      source: `${'Generic information. '.repeat(300)}\n\nThe cancellation deadline is 14 days.`,
      format: 'text', query: 'cancellation deadline', maxLength: 4000
    });
    expect(result.text).toContain('The cancellation deadline is 14 days.');
  });

  it('keeps markdown fences and line breaks when no terms match', () => {
    const code = '```ts\nconst a = 1;\n\nconst b = 2;\n```';
    const result = selectRelevantContent({
      source: `# Guide\n\nIntro line.\n\n${code}`,
      format: 'markdown', query: 'refund', maxLength: 4000
    });
    expect(result).toEqual({ text: `# Guide\n\nIntro line.\n\n${code}`, omitted: false, matched: false });
  });

  it('skips leading blank lines before the markdown budget is taken', () => {
    const result = selectRelevantContent({
      source: `${'\n'.repeat(4010)}Intro line.\n\nSecond line.`,
      format: 'markdown', query: 'refund', maxLength: 4000
    });
    expect(result.matched).toBe(false);
    expect(result.text.startsWith('Intro line.')).toBe(true);
    expect(result.text).toContain('Second line.');
  });

  it('returns the leading text when no terms match', () => {
    const result = selectRelevantContent({
      source: `<article><p>${'Generic information. '.repeat(300)}</p></article>`,
      format: 'html', query: 'cancellation deadline', maxLength: 4000
    });
    expect(result.matched).toBe(false);
    expect(result.text.startsWith('Generic information.')).toBe(true);
    expect(result.text.length).toBe(4000);
  });

  it('finds a late match inside one oversized section', () => {
    const result = selectRelevantContent({
      source: `<article><h2 id="policy">Policy</h2><p>${'Generic information. '.repeat(300)}</p>
        <p>The cancellation deadline is 14 days.</p></article>`,
      format: 'html', query: 'cancellation deadline', maxLength: 4000
    });
    expect(result.text).toContain('The cancellation deadline is 14 days.');
    expect(result.anchor).toBe('policy');
  });

  it('preserves source order within selected sections', () => {
    const result = selectRelevantContent({
      source: `<article><h2>Cancellation deadline</h2><p>Submit a request first.</p>
        <p>The cancellation deadline is 14 days.</p></article>`,
      format: 'html', query: 'cancellation deadline', maxLength: 4000
    });
    expect(result.text.indexOf('Submit a request first.')).toBeLessThan(result.text.indexOf('The cancellation deadline'));
  });

  it('chooses a relevant support excerpt after unrelated text', () => {
    const excerpt = selectRelevantExcerpt(
      `${'Unrelated introductory text. '.repeat(20)}\n\nThe cancellation deadline is 14 days.`,
      'cancellation deadline', 120
    );
    expect(excerpt).toContain('The cancellation deadline is 14 days.');
    expect(excerpt.length).toBeLessThanOrEqual(120);
  });
});
