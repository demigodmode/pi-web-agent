import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager
} from '@earendil-works/pi-coding-agent';
import extension from '../src/extension.js';

describe('web_explore in the system prompt', () => {
  it('shows web_explore under Available tools when the extension is loaded through the SDK', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pwa-prompt-snippet-'));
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

    expect(session.getActiveToolNames()).toContain('web_explore');
    expect(session.systemPrompt).toContain('- web_explore: Search the web and read the best sources');
  });
});
