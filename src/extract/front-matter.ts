export type FrontMatter = { declaredTitle?: string; prose: string };

const BLOCK = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
const KEY_LINE = /^[A-Za-z_][\w.-]*[ \t]*:(?:[ \t]|$)/;
const CONTINUATION_LINE = /^(?:[ \t]+\S|[ \t]*-(?:[ \t]|$))/;

// The block only counts as front matter when it opens the Markdown and every line looks like YAML,
// so a `---` rule that is followed by prose and another rule is left alone.
function yamlLines(block: string): string[] | undefined {
  const lines = block.split(/\r?\n/);
  const content = lines.filter((line) => line.trim() !== '');
  if (!content.length || !KEY_LINE.test(content[0]!)) return undefined;
  return content.every((line) => KEY_LINE.test(line) || CONTINUATION_LINE.test(line)) ? lines : undefined;
}

function declaredTitleOf(lines: string[]): string | undefined {
  const index = lines.findIndex((line) => /^title[ \t]*:/.test(line));
  if (index < 0) return undefined;
  const value = lines[index]!.replace(/^title[ \t]*:[ \t]*/, '').trim();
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
  return value.replace(/^(["'])(.*)\1$/, '$2').trim() || undefined;
}

export function splitFrontMatter(text: string, format: 'markdown' | 'text' = 'markdown'): FrontMatter {
  if (format !== 'markdown') return { prose: text };
  const match = text.match(BLOCK);
  if (!match) return { prose: text };
  const lines = yamlLines(match[1] ?? '');
  if (!lines) return { prose: text };
  const declaredTitle = declaredTitleOf(lines);
  return {
    ...(declaredTitle ? { declaredTitle } : {}),
    prose: text.slice(match[0].length).replace(/^(?:\r?\n)+/, '')
  };
}
