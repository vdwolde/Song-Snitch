// A small stand-in for the browser page, just enough for react-dom to render the two screens in Node: no layout,
// no CSS, no real events. A test presses a button through the handler that React attached to it.
type Handler = (event: Record<string, unknown>) => void;

export class FakeElement {
  nodeType = 1;
  parentNode: FakeElement | null = null;
  childNodes: FakeElement[] = [];
  attributes: Record<string, string> = {};
  style: Record<string, unknown> = { setProperty: () => {} };
  nodeValue = '';
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  constructor(public nodeName: string, public ownerDocument: FakeDocument) {}
  get tagName() { return this.nodeName; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild(): FakeElement | null { return this.childNodes.at(-1) ?? null; }
  get nextSibling(): FakeElement | null {
    const all = this.parentNode?.childNodes ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  get textContent(): string { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(text: string) {
    this.childNodes = [];
    if (text) this.appendChild(this.ownerDocument.createTextNode(text));
  }
  insertBefore(child: FakeElement, before: FakeElement | null) {
    child.parentNode?.removeChild(child);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
    child.parentNode = this;
    return child;
  }
  appendChild(child: FakeElement) { return this.insertBefore(child, null); }
  removeChild(child: FakeElement) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1);
    child.parentNode = null;
    return child;
  }
  setAttribute(name: string, value: unknown) { this.attributes[name] = String(value); }
  removeAttribute(name: string) { delete this.attributes[name]; }
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  hasAttribute(name: string) { return name in this.attributes; }
  get options() { return this.all('option'); }
  addEventListener() {}
  removeEventListener() {}
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  showModal() { this.setAttribute('open', ''); }
  /** `tag`, `[attribute]` and `tag[attribute]`, with commas. */
  matches(selector: string) {
    return selector.split(',').some((part) => {
      const [, tag, attribute] = /^\s*([a-z0-9]*)(?:\[([\w-]+)\])?\s*$/.exec(part)!;
      return this.nodeType === 1 && (!tag || this.nodeName.toLowerCase() === tag) && (!attribute || attribute in this.attributes);
    });
  }
  closest(selector: string): FakeElement | null { return this.matches(selector) ? this : (this.parentNode?.closest(selector) ?? null); }
  all(selector: string): FakeElement[] { return this.childNodes.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.all(selector)]); }
  querySelector(selector: string) { return this.all(selector)[0] ?? null; }
  /** Calls the handler React has for this element, for example `fire('onClick', { detail: 1 })`. */
  fire(name: string, event: Record<string, unknown> = {}) {
    const key = Object.keys(this).find((k) => k.startsWith('__reactProps$'))!;
    const props = (this as unknown as Record<string, Record<string, unknown>>)[key];
    if (props.disabled) return;
    (props[name] as Handler | undefined)?.({ preventDefault() {}, currentTarget: this, target: this, detail: 0, ...event });
  }
}

export class FakeDocument extends FakeElement {
  documentElement: FakeElement;
  body: FakeElement;
  activeElement: FakeElement;
  fullscreenElement = null;
  fullscreenEnabled = false;
  visibilityState = 'visible';
  defaultView: unknown = globalThis;
  constructor() {
    super('#document', null as unknown as FakeDocument);
    this.nodeType = 9;
    this.documentElement = this.appendChild(this.createElement('html'));
    this.body = this.documentElement.appendChild(this.createElement('body'));
    this.activeElement = this.body;
  }
  createElement(tag: string) { return new FakeElement(tag.toUpperCase(), this); }
  createElementNS(_: string, tag: string) { return new FakeElement(tag, this); }
  createTextNode(text: string) {
    const node = new FakeElement('#text', this);
    node.nodeType = 3;
    node.nodeValue = text;
    return node;
  }
}

export class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: { t: string }[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  constructor() { FakeSocket.all.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}

/** Puts the page in the global scope. Call it before anything imports react-dom. Returns the page's key listeners. */
export function installPage(): { document: FakeDocument; press: (key: string, event?: Record<string, unknown>) => void } {
  const document = new FakeDocument();
  const keyListeners = new Set<Handler>();
  const store = new Map<string, string>();
  Object.assign(globalThis, {
    window: globalThis,
    document,
    Element: FakeElement,
    HTMLIFrameElement: class {},
    WebSocket: FakeSocket,
    IS_REACT_ACT_ENVIRONMENT: true,
    location: { host: '127.0.0.1:1', pathname: '/host', search: '', hash: '' },
    history: { replaceState: () => {} },
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    addEventListener: (type: string, listener: Handler) => void (type === 'keydown' && keyListeners.add(listener)),
    removeEventListener: (_: string, listener: Handler) => void keyListeners.delete(listener),
  });
  const press = (key: string, event: Record<string, unknown> = {}) => {
    for (const listener of keyListeners) listener({ key, target: document.body, preventDefault() {}, ...event });
  };
  return { document, press };
}
