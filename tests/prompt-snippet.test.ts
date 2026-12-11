import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager
} from '@earendil-works/pi-coding-agent';
import extension from '../src/extension.js';

const snippet = 'Search the web and read the best sources';

describe('web_explore in the system prompt', () => {
  const cleanup: Array<() => void> = [];

  afterEach(() => {
    while (cleanup.length > 0) cleanup.pop()?.();
  });

  it('shows web_explore under Available tools when the extension is loaded through the SDK', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pwa-prompt-snippet-'));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const agentDir = join(root, 'agent');
    const cwd = join(root, 'project');

    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      extensionFactories: [extension],
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd,
      agentDir,
      resourceLoader,
      sessionManager: SessionManager.inMemory(cwd)
    });
    cleanup.push(() => session.dispose());

    expect(session.getActiveToolNames()).toContain('web_explore');
    // Only check that the tool name and its snippet share a line, not the bullet or separator pi uses.
    const listed = session.systemPrompt.split('\n').some((line) => line.includes('web_explore') && line.includes(snippet));
    expect(listed).toBe(true);
  });
});
