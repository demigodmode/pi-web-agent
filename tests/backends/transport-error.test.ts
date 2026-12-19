import { describe, expect, it } from 'vitest';
import { credentialEnvValues, describeTransportError, redactSecrets } from '../../src/backends/transport-error.js';

describe('describeTransportError', () => {
  it('replaces the native invalid-header message, which echoes the header value', async () => {
    const thrown = await fetch('https://api.test/x', { headers: { Authorization: 'Bearer SENTINEL-KEY\nTAIL' } }).catch((e) => e);
    const text = describeTransportError(thrown, ['SENTINEL-KEY\nTAIL']);
    expect(text).toBe("the API key contains characters that can't be sent in a header (check for a stray newline)");
    expect(text).not.toContain('SENTINEL');
  });

  it('redacts configured secrets from other messages, including trimmed and line parts', () => {
    const text = describeTransportError(new Error('socket to host failed for key SENTINEL-KEY and TAIL-PART'), [
      ' SENTINEL-KEY\nTAIL-PART '
    ]);
    expect(text).toBe('socket to host failed for key [redacted] and [redacted]');
  });

  it('passes through messages that carry no secret', () => {
    expect(describeTransportError(new Error('connect ECONNREFUSED'), ['SENTINEL'])).toBe('connect ECONNREFUSED');
    expect(describeTransportError('plain string', [undefined])).toBe('plain string');
  });
});

describe('describeTransportError edge cases', () => {
  it('leaves short flag values alone when they come from the env scan', () => {
    const env = credentialEnvValues({ PI_WEB_AGENT_SOMETHING_API_KEY: '1' });
    expect(describeTransportError(new Error('connect ECONNREFUSED 127.0.0.1:1'), env)).toBe('connect ECONNREFUSED 127.0.0.1:1');
  });

  it("doesn't blame the key for a bad response header", () => {
    const text = 'Response does not match the HTTP/1.1 protocol (Invalid header value char)';
    expect(describeTransportError(new Error(text), ['sk-live-abcdef123'])).toBe(text);
  });
});

describe('credential redaction beyond thrown fetch errors', () => {
  it('masks userinfo in a URL that native fetch refuses to build', async () => {
    const thrown = await fetch('http://user:pw-secret@127.0.0.1:9/').catch((e) => e);
    const text = describeTransportError(thrown, []);

    expect(text).toContain('http://[redacted]@127.0.0.1:9/');
    expect(text).not.toContain('pw-secret');
    expect(text).not.toContain('user:');
  });

  it('masks userinfo even when no secret is known', () => {
    expect(redactSecrets('see https://me:hunter2@host.example/path')).toBe('see https://[redacted]@host.example/path');
  });

  it('redacts a short known key, since known request credentials are not length-filtered', () => {
    expect(redactSecrets('Bearer dev-key was refused', ['dev-key'])).toBe('Bearer [redacted] was refused');
  });

  it('gives neutral wording for a header error when no key was supplied', async () => {
    const thrown = await fetch('https://api.test/x', { headers: { 'X-Thing': 'a\nb' } }).catch((e) => e);
    expect(describeTransportError(thrown, [])).toBe("a request header has a value that can't be sent (check for a stray newline)");
  });
});
