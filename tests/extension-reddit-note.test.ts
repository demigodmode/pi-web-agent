import { describe, expect, it, vi } from 'vitest';
import extension from '../src/extension.js';

function beforeAgentStartHandler() {
  const on = vi.fn();
  extension({ registerTool: vi.fn(), registerCommand: vi.fn(), on } as never);
  const call = on.mock.calls.find((args) => args[0] === 'before_agent_start');
  expect(call).toBeDefined();
  return call![1] as (event: unknown) => unknown;
}

function userTurn(prompt: string) {
  return { type: 'before_agent_start', messageType: 'user', prompt, systemPromptOptions: { sections: {} as Record<string, string> } };
}

describe('Reddit link note (#168)', () => {
  it('adds the note section for a user turn with a Reddit link', () => {
    const handler = beforeAgentStartHandler();
    const event = userTurn('what do people say here https://www.reddit.com/r/selfhosted/comments/abc/title/');
    handler(event);

    const note = event.systemPromptOptions.sections.reddit_link_note;
    expect(note).toContain('web_explore');
    expect(note).toContain('paste the thread text');
  });

  it('leaves the sections alone when the prompt has no Reddit link', () => {
    const handler = beforeAgentStartHandler();
    const event = userTurn('search reddit for vitest tips');
    handler(event);

    expect(event.systemPromptOptions.sections).toEqual({});
  });

  it('treats a turn with no messageType (older pi builds) as a user turn', () => {
    const handler = beforeAgentStartHandler();
    const event: Record<string, unknown> = { type: 'before_agent_start', prompt: 'https://www.reddit.com/r/x/comments/abc/', systemPromptOptions: { sections: {} as Record<string, string> } };
    handler(event);

    expect((event.systemPromptOptions as { sections: Record<string, string> }).sections.reddit_link_note).toBeDefined();
  });

  it('adds no note to a run started by a custom message', () => {
    const handler = beforeAgentStartHandler();
    const event = {
      type: 'before_agent_start',
      messageType: 'custom',
      message: { customType: 'x', content: 'https://reddit.com/r/x/comments/abc', display: false },
      systemPromptOptions: { sections: {} }
    };
    handler(event);

    expect(event.systemPromptOptions.sections).toEqual({});
  });
});
