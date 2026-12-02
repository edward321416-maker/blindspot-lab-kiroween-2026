// B09 (ADR-0011): follow the server event stream of this viewer (GET /api/events). The server sends its current demo
// state version when a stream opens and again after every change made by another client or tab. A message is a signal
// only: it can make a page clear itself and ask the server again, never show anything.
export const STREAM_KIND = "recollection-demo-state";

/** The version in a stream message, or null unless the message is exactly { kind, stateVersion } with a safe version. */
export function streamVersion(data) {
  let m = null;
  try {
    m = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof m !== "object" || m === null || Array.isArray(m)) return null;
  if (Object.keys(m).length !== 2 || m.kind !== STREAM_KIND || !Number.isSafeInteger(m.stateVersion) || m.stateVersion < 0) return null;
  return m.stateVersion;
}

/**
 * Open the stream and report onVersion(version), or onDown() when it breaks. An unreadable message closes the stream for
 * good: the page stays down until it is loaded again. While the page is hidden and isShowing() is true, signals are held
 * and handed over by flush(), which the page calls first when it is shown again, so a hidden page is cleared before it is
 * seen. restart() drops the connection and opens a new one; the page is down until its first message.
 */
export function followServer({ url, doc, EventSourceCtor, isShowing, onVersion, onDown }) {
  let source = null;
  let heldDown = false;
  let heldVersion = null;
  let latest = -1;
  const holding = () => doc.hidden === true && isShowing();
  function down() {
    heldVersion = null;
    if (holding()) {
      heldDown = true;
      return;
    }
    heldDown = false;
    onDown();
  }
  function open() {
    const s = new EventSourceCtor(url);
    source = s;
    s.addEventListener("message", (e) => {
      if (s !== source) return;
      const version = streamVersion(e.data);
      if (version === null) {
        s.close();
        source = null;
        down();
        return;
      }
      heldDown = false;
      latest = version;
      if (holding()) {
        heldVersion = version;
        return;
      }
      heldVersion = null;
      onVersion(version);
    });
    s.addEventListener("error", () => {
      if (s === source) down();
    });
  }
  open();
  return {
    flush() {
      if (heldDown) {
        heldDown = false;
        onDown();
      } else if (heldVersion !== null) {
        const version = heldVersion;
        heldVersion = null;
        onVersion(version);
      }
    },
    /** The newest version received on the stream so far, held or handed over (-1 before the first message). */
    latest: () => latest,
    restart() {
      if (source !== null) source.close();
      source = null;
      down();
      open();
    },
  };
}
