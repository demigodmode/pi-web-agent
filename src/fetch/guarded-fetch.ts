import type { ToolError } from '../types.js';
import { type NetworkGuard } from './network-guard.js';

export const MAX_REDIRECTS = 5;

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

const CROSS_ORIGIN_UNSAFE_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];

function originOf(url: string): string {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host}`;
}

/** A redirect chain we won't follow: a loop past the hop limit, or a hop to a non-http(s) URL. */
export class RedirectError extends Error {
  override name = 'RedirectError';
}

/** Every hop must be plain http/https. Unparseable URLs are left to fail naturally, as before. */
function assertHttpProtocol(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RedirectError(`Unsupported protocol: ${parsed.protocol}`);
  }
}

/**
 * Follows redirects itself so every hop gets checked. A check on the first URL
 * alone is worthless: a public page can 302 to http://169.254.169.254/.
 */
/** A URL the caller refuses (a site that blocks automated reads, #149). Thrown before any request to it. */
export class RefusedUrlError extends Error {
  override name = 'RefusedUrlError';
  constructor(readonly url: string, readonly refusal: ToolError) {
    super(refusal.message);
  }
}

export function createGuardedFetch(
  baseFetch: typeof fetch,
  guard: NetworkGuard,
  options: { refuse?: (url: string) => ToolError | undefined } = {}
): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    let currentInit: RequestInit = { ...init };

    if (input instanceof Request) {
      // A Request's body is a stream that can only be read once, but a 307/308
      // redirect must resend it. Buffer it up front instead of passing the stream
      // through, which also lets us drop `duplex` (only needed for streaming bodies).
      const body = input.body ? await input.clone().arrayBuffer() : undefined;
      const seeded: RequestInit = {
        method: input.method,
        headers: input.headers,
        body,
        signal: input.signal
      };
      currentInit = { ...seeded, ...init };
    }

    let url = requestUrl(input);

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      // A redirect chain can outlive a cancel; stop before the next hop.
      currentInit.signal?.throwIfAborted();
      const refusal = options.refuse?.(url);
      if (refusal) throw new RefusedUrlError(url, refusal);
      assertHttpProtocol(url);
      await guard.assertUrlAllowed(url);
      const response = await baseFetch(url, { ...currentInit, redirect: 'manual' });

      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      if (!location) return response;

      await response.body?.cancel().catch(() => undefined);

      const previousUrl = url;
      const nextUrl = new URL(location, url).toString();
      const method = (currentInit.method ?? 'GET').toUpperCase();
      const headers = new Headers(currentInit.headers);
      let nextInit: RequestInit = { ...currentInit, headers };

      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        nextInit = { ...nextInit, method: 'GET', body: undefined };
        headers.delete('content-type');
        headers.delete('content-length');
      }

      if (originOf(nextUrl) !== originOf(previousUrl)) {
        for (const name of CROSS_ORIGIN_UNSAFE_HEADERS) headers.delete(name);
      }

      currentInit = nextInit;
      url = nextUrl;
    }

    throw new RedirectError(`Too many redirects (more than ${MAX_REDIRECTS}).`);
  }) as typeof fetch;
}
