/**
 * Turns a thrown fetch error into text that is safe to show. Keyed requests put the key in
 * a header, and Node echoes the rejected header value (newline and all) in its TypeError,
 * so the raw message can carry the key into search results and doctor output.
 */
// Node's request-side wording (`Headers.append: "..." is an invalid header value.`). Kept narrow so a
// bad response header from the server isn't blamed on the key.
const HEADER_VALUE_ERROR = /Headers\.(append|set)\b.*invalid header value/is;

export const UNSENDABLE_KEY_MESSAGE =
  "the API key contains characters that can't be sent in a header (check for a stray newline)";

export function describeTransportError(thrown: unknown, secrets: readonly (string | undefined)[] = []): string {
  const raw = thrown instanceof Error ? thrown.message : String(thrown);
  if (HEADER_VALUE_ERROR.test(raw)) return UNSENDABLE_KEY_MESSAGE;
  let text = raw;
  for (const form of secretForms(secrets)) text = text.split(form).join('[redacted]');
  return text;
}

/** The whole value, its trimmed form, and each non-trivial line, longest first so none is half-redacted. */
function secretForms(secrets: readonly (string | undefined)[]): string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    // Short values (flags like =1) aren't credentials, and redacting them would mangle unrelated text.
    if (!secret || secret.trim().length < 8) continue;
    forms.add(secret);
    for (const part of secret.split(/\r?\n/)) {
      const trimmed = part.trim();
      if (trimmed.length >= 8) forms.add(trimmed);
    }
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

/** Values of env vars that look like credentials, for doctor output that has no config object in hand. */
export function credentialEnvValues(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.entries(env).flatMap(([name, value]) => (/KEY|TOKEN|SECRET/i.test(name) && value ? [value] : []));
}
