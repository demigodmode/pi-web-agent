import { expect, it } from 'vitest';
import { readerEvidence } from '../../src/orchestration/reader-evidence.js';
import { createWebExploreTool } from '../../src/tools/web-explore.js';
import { serializeExploreResult } from '../../src/tools/serialize-explore-result.js';

const query = 'python argparse mutually exclusive group add_mutually_exclusive_group';
const dump = [
  '```python',
  'assignee = None',
  'closed_at = None',
  'created_at = <Date 2021-02-19.02:28:41.907>',
  "labels = ['type-feature', 'library']",
  "title = 'python argparse mutually exclusive group add_mutually_exclusive_group'",
  '```'
].join('\n');

function issue(number: number, text: string) {
  return readerEvidence({
    status: 'ok', url: `https://github.com/python/cpython/issues/${number}`,
    metadata: { method: 'github', cacheHit: false },
    content: { title: `Argparse issue ${number}`, text }
  }, query);
}

it('identifies the issue that quotes a link in each labelled finding', async () => {
  const issues = [
    issue(101337, '[add_mutually_exclusive_group()](https://docs.python.org/3/library/argparse.html#argparse.ArgumentParser.add_mutually_exclusive_group) on a mutually exclusive group is deprecated since version 3.11.'),
    issue(87425, 'https://bugs.python.org/issue25882 argparse help error: arguments created by add_mutually_exclusive_group() are shown outside their parent group created by add_argument_group().')
  ];
  const tool = createWebExploreTool({ explore: async () => ({ decision: { action: 'answer' }, workerPass: {}, evidence: issues }) });
  const result = await tool({ query });
  for (const text of [serializeExploreResult(result), result.presentation.views.verbose ?? '']) {
    for (const [index, item] of issues.entries()) {
      const label = `[S${index + 1}]`;
      const lines = text.split('\n').filter(line => line.includes(label));
      expect(lines).toHaveLength(2);
      for (const line of lines) expect(line).toContain(item.url);
      expect(text).toContain('Community/practical context: ' + item.summary.slice(0, 90));
    }
  }
});

it('selects the argparse example over a migrated issue header for excerpts and findings', () => {
  const code = '```py\nparser = argparse.ArgumentParser()\ngroup = parser.add_mutually_exclusive_group(required=True)\n```';
  const item = issue(87425, [dump, code].join('\n\n'));
  expect(item.resultCandidates?.map(candidate => candidate.text)).toEqual([code]);
  expect(item.summary).toContain('parser.add_mutually_exclusive_group');
  expect(item.readerDocument).toContain(dump);
});

it('keeps the original source ID when a metadata-only issue has no finding', async () => {
  const issues = [issue(87425, dump), issue(101337, 'Argparse supports mutually exclusive groups.')];
  const tool = createWebExploreTool({ explore: async () => ({ decision: { action: 'answer' }, workerPass: {}, evidence: issues }) });
  const result = await tool({ query });
  expect(result.findingSourceIds).toEqual([['S2']]);
  expect(result.evidence?.map(({ id, url }) => [id, url])).toEqual([['S1', issues[0]!.url], ['S2', issues[1]!.url]]);
  expect(serializeExploreResult(result)).not.toContain('assignee =');
});
