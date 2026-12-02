// R1 static judge build (staging): the only Node global the engine uses is `Buffer.byteLength(string, "utf8")`, as a
// size bound (src/contract/spec.ts, src/validator/validate.ts, src/runtime/run.ts, src/output-policy/adapter.ts).
// A browser has no Buffer, so this installs a frozen stand-in with that one method. It never replaces a real Buffer
// (Node keeps its own), and any other encoding throws. Its counts are checked against Node in tests/static.
const encoder = new TextEncoder();
export function utf8ByteLength(text, encoding) {
  if (typeof text !== "string") throw new TypeError("static build: byteLength expects a string");
  if (encoding !== "utf8") throw new Error("static build: only utf8 byte lengths");
  return encoder.encode(text).length;
}
if (typeof globalThis.Buffer === "undefined") {
  Object.defineProperty(globalThis, "Buffer", { value: Object.freeze({ byteLength: utf8ByteLength }), writable: false, configurable: false, enumerable: false });
}
