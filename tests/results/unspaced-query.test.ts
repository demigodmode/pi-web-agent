import { expect, it, vi } from 'vitest';
import { selectRelevantContent } from '../../src/extract/section-selector.js';
import { rankEvidencePassages, selectEvidencePassages } from '../../src/orchestration/evidence-passages.js';

const japaneseAnswer = '相互排他グループを作成します。';

it.each([
  ['相互排他グループを作成する方法', japaneseAnswer],
  ['相互排他 グループ 作成 方法', japaneseAnswer],
  ['如何创建互斥参数组', '使用此方法可以创建一组互斥参数。'],
  ['วิธียกเลิกคำสั่งซื้อ', 'ลูกค้าสามารถยกเลิกการสั่งซื้อได้ที่นี่']
])('selects and ranks the answer for %s', (query, answer) => {
  const source = ['General introduction.', 'Getting started.', 'Other options.', answer].join('\n\n');
  expect.soft(selectRelevantContent({ source, query, format: 'text', maxLength: answer.length }).text).toBe(answer);
  expect.soft(rankEvidencePassages(source, query)[0]?.text).toBe(answer);
  expect(selectEvidencePassages(source, query).excerpts).toContain(answer);
});

it('matches overlapping character pairs when word segmentation is unavailable', () => {
  vi.stubGlobal('Intl', { Segmenter: undefined });
  try {
    const source = '请先阅读简介。\n\n这里说明退款流程。';
    const query = '如何申请退款';
    expect(selectRelevantContent({ source, query, format: 'text' }).text).toBe('这里说明退款流程。');
    expect(rankEvidencePassages(source, query)[0]?.text).toBe('这里说明退款流程。');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps English whole-word, minimum-length, version and proper-name scoring', () => {
  const source = 'Capital city in June.\n\nTest the API at version 1.5.';
  const query = 'API in 1.5';
  expect(selectRelevantContent({ source, query, format: 'text' }).text).toBe('Test the API at version 1.5.');
  expect(rankEvidencePassages(source, query).map(({ score }) => score)).toEqual([3, 0]);
});

it('counts spaced query terms after lowercasing', () => {
  expect(rankEvidencePassages('İş', 'İş')[0]?.score).toBe(1);
});
