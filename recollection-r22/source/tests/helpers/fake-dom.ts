// Minimal recording DOM for the D2-V0 renderer tests. It implements only what render.js may use, so any other DOM
// API (innerHTML, insertAdjacentHTML, outerHTML...) is absent and would throw or be recorded as a violation.
export class FakeNode {
  readonly tagName: string;
  readonly attributes = new Map<string, string>();
  children: FakeNode[] = [];
  private text = "";
  constructor(tag: string) {
    this.tagName = tag;
  }
  set textContent(v: string) {
    this.text = String(v);
    this.children = [];
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  appendChild(n: FakeNode): FakeNode {
    this.children.push(n);
    return n;
  }
  replaceChildren(...nodes: FakeNode[]): void {
    this.text = "";
    this.children = [...nodes];
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  /** Every node in this subtree, including this one. */
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}

export class FakeDocument {
  readonly created: string[] = [];
  createElement(tag: string): FakeNode {
    this.created.push(tag);
    return new FakeNode(tag);
  }
}

export function regions(doc: FakeDocument): Record<string, FakeNode> {
  return { status: doc.createElement("p"), preview: doc.createElement("div"), queue: doc.createElement("div"), intake: doc.createElement("div"), evidence: doc.createElement("div") };
}
