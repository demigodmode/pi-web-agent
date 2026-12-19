// Keep each caller's existing word boundaries for spaced scripts. Ranked
// queries also keep dots so version numbers can receive their separate bonus.
const spacedWords = {
  section: /[\p{L}\p{N}]{3,}/gu,
  passage: /[\p{L}\p{N}][\p{L}\p{N}\p{M}]{2,}/gu,
  query: /[\p{L}\p{N}][\p{L}\p{N}\p{M}.]*/gu
};

const unspacedRuns = /((?:(?=[\p{L}\p{M}])[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}])+)/gu;
const singleKana = /^[\p{scx=Hiragana}\p{scx=Katakana}]$/u;
let segmenter: Intl.Segmenter | undefined;

function unspacedTerms(run: string): string[] {
  const normalized = run.normalize('NFC');
  if (typeof globalThis.Intl?.Segmenter === 'function') {
    segmenter ??= new Intl.Segmenter('und', { granularity: 'word' });
    return Array.from(segmenter.segment(normalized))
      .filter(({ segment, isWordLike }) => isWordLike && !singleKana.test(segment))
      .map(({ segment }) => segment);
  }

  const chars = Array.from(normalized);
  if (chars.length === 1) return singleKana.test(normalized) ? [] : chars;
  return chars.slice(1).map((char, index) => chars[index] + char);
}

export function matchingTerms(text: string, mode: keyof typeof spacedWords): string[] {
  return text.split(unspacedRuns).flatMap((part, index) => {
    if (index % 2 === 1) return unspacedTerms(part);
    const words = part.match(spacedWords[mode]) ?? [];
    return mode === 'query' ? words.filter((word) => Array.from(word.toLowerCase()).length >= 3) : words;
  });
}

export const QUERY_SYMBOL_BONUS = 0.5;

export function isQueryProperName(token: string): boolean {
  return /^\p{Lu}/u.test(token) && Array.from(token).length >= 3;
}

export function querySymbols(query: string): Set<string> {
  // A call or mixed-case identifier written in the query is more specific
  // than a topic word in a heading. Count it in the body where it is explained.
  const symbols = new Set<string>();
  for (const match of query.replace(/https?:\/\/\S+/giu, ' ').matchAll(/\b([A-Za-z_]\w*)\b(\()?/gu)) {
    const name = match[1]!;
    if (isQueryProperName(name)) continue;
    if (match[2] || /[a-z][A-Z]/u.test(name)) symbols.add(name.toLowerCase());
  }
  return symbols;
}
