import { describe, expect, it } from 'vitest';
import { captures, chunkBlock, PageStore } from '../../src/cache/page-store.js';
import type { ResearchEvidence } from '../../src/orchestration/research-types.js';

describe('page store', () => {
  it('preserves every code point of a long code line', () => {
    const line = '🐙'.repeat(2000);
    const chunks = chunkBlock({ text: line, code: true });
    expect(chunks.map(chunk => Array.from(chunk).length)).toEqual([900, 900, 200]);
    expect(chunks.join('')).toBe(line);
  });

  it('rechecks the destination, expires by read time and ignores late writes', async () => {
    const content = {};
    const requested = 'https://example.org/start';
    const destination = 'https://example.org/end';
    captures.set(content, { destination, blocks: [{ text: 'hello' }], cut: false });
    let blocked = false;
    let time = 0;
    const store = new PageStore(async url => { if (blocked && url === destination) throw Error(); }, () => time);
    const evidence = { url: destination, method: 'http', title: 'Hello' } as ResearchEvidence;
    await store.publish(requested, content, evidence);
    expect(await store.lookup(requested)).toBeDefined();
    blocked = true;
    expect(await store.lookup(requested)).toBeUndefined();
    blocked = false;
    time = 1800000;
    expect(await store.lookup(requested)).toBeUndefined();
    const pending = store.publish(requested, content, evidence);
    store.dispose();
    await pending;
    expect(await store.lookup(requested)).toBeUndefined();
  });
});

it('marks fully emitted duplicates and rejects history for a replaced document', async () => {
  const requested = 'https://example.org';
  const content = {};
  captures.set(content, { destination: requested, blocks: ['Same text', 'Same text', 'Longer passage', 'Note', 'Usage', '   '].map(text => ({ text, code: true })), cut: false });
  const store = new PageStore(async () => {});
  const evidence = { title: 'Example', url: requested, method: 'http' } as ResearchEvidence;
  await store.publish(requested, content, evidence);
  const old = (await store.lookup(requested))!;
  expect(old.passages).toHaveLength(5);
  store.recordExcerpts(old, [{ text: 'Same   text\nLonger pas… Notebook UsageStats' }]);
  expect([...old.seen]).toEqual([0, 1]);
  await store.publish(requested, content, evidence);
  store.recordExcerpts(old, [{ text: 'Longer passage' }]);
  expect((await store.lookup(requested))!.seen.size).toBe(0);
  expect([...old.seen]).toEqual([0, 1]);
});
