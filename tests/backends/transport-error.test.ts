import { describe, expect, it } from 'vitest';
import { describeTransportError, UNSENDABLE_KEY_MESSAGE } from '../../src/backends/transport-error.js';

describe('describeTransportError', () => {
  it('replaces the native invalid-header message, which echoes the header value', async () => {
    const thrown = await fetch('https://api.test/x', { headers: { Authorization: 'Bearer SENTINEL-KEY\nTAIL' } }).catch((e) => e);
    const text = describeTransportError(thrown, ['SENTINEL-KEY\nTAIL']);
    expect(text).toBe(UNSENDABLE_KEY_MESSAGE);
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
  it('leaves short flag values alone', () => {
    expect(describeTransportError(new Error('connect ECONNREFUSED 127.0.0.1:1'), ['1'])).toBe('connect ECONNREFUSED 127.0.0.1:1');
  });

  it("doesn't blame the key for a bad response header", () => {
    const text = 'Response does not match the HTTP/1.1 protocol (Invalid header value char)';
    expect(describeTransportError(new Error(text), ['sk-live-abcdef123'])).toBe(text);
  });
});
