/**
 * Keeps credentials out of text that is shown or stored: thrown fetch errors, and vendor
 * prose that can echo a key back. Keyed requests put the key in a header, and Node echoes the
 * rejected header value (newline and all) in its TypeError. A URL with userinfo is echoed too.
 */

// Node's request-side wording (`Headers.append: "..." is an invalid header value.`). Kept narrow so a
// bad response header from the server isn't blamed on the key.
const HEADER_VALUE_ERROR = /Headers\.(append|set)\b.*invalid header value/is;

// Node's `Request cannot be constructed from a URL that includes credentials: http://u:pw@host/`.
const URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;

const UNSENDABLE_KEY = "the API key contains characters that can't be sent in a header (check for a stray newline)";
const UNSENDABLE_HEADER = "a request header has a value that can't be sent (check for a stray newline)";

export function describeTransportError(thrown: unknown, secrets: readonly (string | undefined)[] = [], fallback?: string): string {
  const raw = thrown instanceof Error ? thrown.message : String(thrown);
  if (HEADER_VALUE_ERROR.test(raw)) {
    return secrets.some((secret) => secret?.trim()) ? UNSENDABLE_KEY : UNSENDABLE_HEADER;
  }
  return fallback ?? redactSecrets(raw, secrets);
}

/**
 * Replaces every known secret (and URL userinfo) in `text`. Known request credentials are redacted at any
 * length; only the per-line parts of a multi-line value are floored, so short fragments like a stray
 * "x" aren't mangled into the rest of the text.
 */
export function redactSecrets(text: string, secrets: readonly (string | undefined)[] = []): string {
  let out = text;
  for (const form of secretForms(secrets)) out = out.split(form).join('[redacted]');
  return out.replace(URL_USERINFO, '$1[redacted]@');
}

function secretForms(secrets: readonly (string | undefined)[]): string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    const whole = secret?.trim();
    if (!whole) continue;
    forms.add(whole);
    for (const part of whole.split(/\r?\n/)) {
      const trimmed = part.trim();
      if (trimmed.length >= 4) forms.add(trimmed);
    }
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

/**
 * Values of env vars that look like credentials, for doctor output that has no config object in hand.
 * Values under 8 characters are dropped: flags like `=1` aren't credentials.
 */
export function credentialEnvValues(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(env).flatMap(([name, value]) =>
    /KEY|TOKEN|SECRET/i.test(name) && value && value.trim().length >= 8 ? [value] : []
  );
}
