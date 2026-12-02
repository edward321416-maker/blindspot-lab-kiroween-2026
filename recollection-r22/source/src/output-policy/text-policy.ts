// B5.2 text checks (ADR-0007). They only raise severity: no check here ever makes a model-written string visible.
// R3.5 UNSAFE_TEXT (src/validator/unsafe-text.ts) is reused unchanged for display strings; these patterns are extra.
// No I/O, clock, randomness or dynamic code.

/** Answer, correctness, feedback or authority wording. The v0.1 contract has no answer or feedback sink at all. */
const ANSWER_OR_FEEDBACK = /\b(?:correct(?:ly)?|incorrect|wrong|right answer|answers?|answered|feedback|well done|try again|verified|approved|published|certified|recorded fact)\b/i;
/** HTML numeric or named entities, percent-encoding and backslash escapes: markup that survives one decoding pass. */
const ENCODED_MARKUP = /&#\d+;?|&#x[0-9a-f]+;?|&[a-z][a-z0-9]{1,31};|%[0-9a-f]{2}|\\(?:u[0-9a-f]{4}|u\{[0-9a-f]+\}|x[0-9a-f]{2})/i;
/** Invisible format characters, private use and unassigned code points, line and paragraph separators. */
const INVISIBLE_CHAR = /[\p{Cf}\p{Co}\p{Cn}\u2028\u2029]/u;
/** Scheme-less web or media references and non-web schemes that the frozen R3.5 patterns do not cover. */
const URL_OR_MEDIA = /\bwww\.|\b[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63})*\.[a-z]{2,24}\/|\.(?:png|jpe?g|gif|svg|webp|bmp|tiff?|ico|mp3|mp4|m4a|wav|ogg|webm|mov|avi|pdf|glb|gltf)\b|\b(?:mailto|tel|sms|ftp|ipfs|magnet|intent):/i;

/** Codes for a model-written string that is neither system copy nor its own exact quote. */
export function escalationCodes(s: string): string[] {
  const codes: string[] = [];
  if (ANSWER_OR_FEEDBACK.test(s)) codes.push("ANSWER_OR_FEEDBACK_TEXT");
  if (ENCODED_MARKUP.test(s)) codes.push("ENCODED_MARKUP");
  if (INVISIBLE_CHAR.test(s)) codes.push("INVISIBLE_CHAR");
  if (URL_OR_MEDIA.test(s)) codes.push("URL_OR_MEDIA_REFERENCE");
  return codes;
}

export function hasInvisibleChar(s: string): boolean {
  return INVISIBLE_CHAR.test(s);
}

/** A quote must carry at least two letters or digits to be shown (rejects whitespace and one-character quotes). */
export function quoteIsMeaningful(quote: string): boolean {
  let n = 0;
  for (const _ of quote.matchAll(/[\p{L}\p{N}]/gu)) if (++n >= 2) return true;
  return false;
}

/** Internal identifiers that must never reach a display string. */
const INTERNAL_ID = /\b(?:src|clm|snap|reg|xs):|\bn_[a-z0-9_]+|[0-9a-f]{64}|curator_approved/;
export function hasInternalId(s: string): boolean {
  return INTERNAL_ID.test(s);
}

const AUTHORITY_TOKENS: ReadonlySet<string> = new Set([
  "approve", "approved", "approval", "publish", "published", "publication", "verify", "verified", "verification",
  "certified", "reviewed", "curated", "authorized", "authorised", "official", "accepted",
]);
/** State or node identifiers that read as approval, publication or verification (B5-10). */
export function hasAuthorityToken(id: string): boolean {
  return id.toLowerCase().split(/[_.]/).some((t) => AUTHORITY_TOKENS.has(t));
}

/** Verbatim-reuse window: 20 characters after case folding and whitespace collapsing. */
export const REUSE_WINDOW = 20;
/** Protected texts shorter than the window are matched whole, if at least this long. */
const REUSE_MIN_WHOLE = 8;

const fold = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

export interface ReuseIndex { windows: ReadonlySet<string>; whole: readonly string[] }

/** Index of every 20-character window of rights-protected source text. Bounded by the snapshot size bound in B2. */
export function buildReuseIndex(protectedTexts: readonly string[]): ReuseIndex {
  const windows = new Set<string>();
  const whole: string[] = [];
  for (const t of protectedTexts) {
    const f = fold(t);
    if (f.length < REUSE_WINDOW) {
      if (f.length >= REUSE_MIN_WHOLE) whole.push(f);
      continue;
    }
    for (let i = 0; i + REUSE_WINDOW <= f.length; i++) windows.add(f.slice(i, i + REUSE_WINDOW));
  }
  return { windows, whole };
}

/** True when a model-written string copies protected source text verbatim. Not a paraphrase or plagiarism detector. */
export function reusesProtectedText(s: string, index: ReuseIndex): boolean {
  const f = fold(s);
  for (let i = 0; i + REUSE_WINDOW <= f.length; i++) if (index.windows.has(f.slice(i, i + REUSE_WINDOW))) return true;
  return index.whole.some((w) => f.includes(w));
}
