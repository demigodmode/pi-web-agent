export type FrontMatter = { declaredTitle?: string; prose: string };

const BLOCK = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
const KEY_LINE = /^([A-Za-z_][\w.-]*)[ \t]*:(?:[ \t]|$)/;
const CONTINUATION_LINE = /^(?:[ \t]+\S|[ \t]*-(?:[ \t]|$))/;
const COMMENT_LINE = /^[ \t]*#/;
const MARKDOWN_FILE_NAMES = new Set(['llms.txt', 'llms-full.txt']);

// Keys that show up in static-site and docs front matter. A block needs at least one of these,
// so a `Note: ...` line that merely looks like YAML stays in the text.
const KNOWN_KEYS = new Set([
  'title', 'url', 'description', 'layout', 'date', 'lastupdated', 'tags', 'categories', 'sidebar', 'outline',
  'slug', 'id', 'author', 'authors', 'lang', 'head', 'permalink', 'draft', 'weight', 'hero', 'features',
  'pageclass', 'editlink', 'prev', 'next', 'aside', 'nav', 'sidebar_position', 'sidebar_label', 'keywords',
  'summary', 'image'
]);

export function isMarkdownName(name: string): boolean {
  const base = (name.split('/').pop() ?? '').toLowerCase();
  return /\.(?:md|markdown|mdown|mkd|mkdn|mdx)$/.test(base) || MARKDOWN_FILE_NAMES.has(base);
}

function keyOf(line: string): string | undefined {
  return line.match(KEY_LINE)?.[1]?.toLowerCase();
}

function blockLines(block: string): string[] | undefined {
  const lines = block.split(/\r?\n/);
  const content = lines.filter((line) => line.trim() !== '');
  const first = content.find((line) => !COMMENT_LINE.test(line));
  if (first === undefined || !KEY_LINE.test(first)) return undefined;
  const yamlLike = content.every((line) => KEY_LINE.test(line) || CONTINUATION_LINE.test(line) || COMMENT_LINE.test(line));
  const knownKey = content.some((line) => KNOWN_KEYS.has(keyOf(line) ?? ''));
  return yamlLike && knownKey ? lines : undefined;
}

const SIMPLE_ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', n: ' ', t: ' ', r: '', _: '\u00a0', ' ': ' ' };

// YAML double-quoted escapes that make sense in a title; anything else keeps its backslash.
function unescapeDoubleQuoted(value: string): string {
  return value.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/g, (whole, escape: string) => {
    if (escape.length > 1) {
      const code = Number.parseInt(escape.slice(1), 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return SIMPLE_ESCAPES[escape] ?? whole;
  });
}

// Quoted values keep everything inside the quotes; plain values lose a trailing ` # comment`.
function scalar(value: string): string {
  const double = value.match(/^"((?:[^"\\]|\\.)*)"(?:[ \t]+#.*)?$/);
  if (double) return unescapeDoubleQuoted(double[1]!).trim();
  const single = value.match(/^'((?:[^']|'')*)'(?:[ \t]+#.*)?$/);
  if (single) return single[1]!.replace(/''/g, "'").trim();
  // indexOf-style search, not a backtracking regex: titles can sit on very long lines.
  const comment = value.search(/[ \t]#/);
  return (comment < 0 ? value : value.slice(0, comment)).trim();
}

function declaredTitleOf(lines: string[]): string | undefined {
  const index = lines.findIndex((line) => keyOf(line) === 'title');
  if (index < 0) return undefined;
  const value = lines[index]!.replace(KEY_LINE, '').trim();
  if (/^[>|][-+]?$/.test(value)) {
    // Folded or literal block scalar: join the indented lines that follow.
    const parts: string[] = [];
    for (const line of lines.slice(index + 1)) {
      if (line.trim() === '') continue;
      if (!/^[ \t]/.test(line)) break;
      parts.push(line.trim());
    }
    return parts.join(' ').trim() || undefined;
  }
  return scalar(value) || undefined;
}

export function splitFrontMatter(text: string, format: 'markdown' | 'text' = 'markdown'): FrontMatter {
  if (format !== 'markdown') return { prose: text };
  const bare = text.replace(/^﻿/, '');
  const match = bare.match(BLOCK);
  if (!match) return { prose: text };
  const lines = blockLines(match[1] ?? '');
  if (!lines) return { prose: text };
  const declaredTitle = declaredTitleOf(lines);
  return {
    ...(declaredTitle ? { declaredTitle } : {}),
    prose: bare.slice(match[0].length).replace(/^(?:\r?\n)+/, '')
  };
}
