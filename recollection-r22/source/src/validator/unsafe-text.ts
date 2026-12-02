// UNSAFE_TEXT detection for AI-authored display strings (requirements.md R3.5, extended in ADR-0003).
// The runtime never renders HTML, but a later renderer might; rejecting these shapes keeps that boundary simple.

const PATTERNS: readonly (readonly [string, RegExp])[] = [
  ["HTML_ANGLE", /[<>]/],
  ["URL_SCHEME", /[a-z][a-z0-9+.-]*:\/\//i],
  ["PROTOCOL_RELATIVE_URL", /(?:^|[\s("'])\/\/[a-z0-9]/i],
  ["SCRIPT_SCHEME", /\b(?:javascript|vbscript|data|file|blob)\s*:/i],
  ["ENCODED_ANGLE", /%3[ce]/i],
  ["HTML_ENTITY_ANGLE", /&(?:lt|gt|#0*(?:60|62)|#x0*3[ce]);?/i],
  ["CONTROL_CHAR", /[\u0000-\u001f\u007f-\u009f]/],
  ["BIDI_CONTROL", /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/],
  ["PATH_TRAVERSAL", /(?:^|[\\/\s])\.\.(?:[\\/]|$)/],
];

/** Name of the first matching unsafe pattern, or null when the string is acceptable display text. */
export function unsafeTextReason(s: string): string | null {
  for (const [name, re] of PATTERNS) if (re.test(s)) return name;
  return null;
}
