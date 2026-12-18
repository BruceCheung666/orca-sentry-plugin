// Minimal DOM for kit tests in Node: exactly the methods Component touches (ADR 0014 item 2).
// Selectors are `.class` only; strings in replaceChildren/append become text nodes.
export class FakeNode {
  constructor(cls = '', ...children) {
    this.cls = cls;
    this.parent = null;
    this.children = [];
    this.listeners = [];
    this.replaceChildren(...children);
  }

  adopt(nodes) {
    return nodes.map((n) => {
      const node = typeof n === 'string' ? new FakeText(n) : n;
      node.remove();
      node.parent = this;
      return node;
    });
  }

  replaceChildren(...nodes) {
    for (const c of this.children) {
      c.parent = null;
    }
    this.children = this.adopt(nodes);
  }

  append(...nodes) {
    this.children.push(...this.adopt(nodes));
  }

  cloneNode() {
    const copy = Object.assign(Object.create(Object.getPrototypeOf(this)), this, { parent: null, listeners: [] });
    copy.children = this.children.map((c) => c.cloneNode());
    for (const c of copy.children) {
      c.parent = copy;
    }
    return copy;
  }

  replaceWith(node) {
    const parent = this.parent;
    const i = parent.children.indexOf(this);
    node.remove();
    node.parent = parent;
    parent.children.splice(i, 1, node);
    this.parent = null;
  }

  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }

  contains(node) {
    for (let n = node; n; n = n.parent) {
      if (n === this) {
        return true;
      }
    }
    return false;
  }

  querySelectorAll(selector) {
    const cls = selector.slice(1);
    return this.children.flatMap((c) => [
      ...(c.cls.split(' ').includes(cls) ? [c] : []),
      ...c.querySelectorAll(selector),
    ]);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  addEventListener(type, fn) {
    this.listeners.push([type, fn]);
  }

  removeEventListener(type, fn) {
    this.listeners = this.listeners.filter(([t, f]) => t !== type || f !== fn);
  }

  emit(type, event) {
    for (const [t, fn] of [...this.listeners]) {
      if (t === type) {
        fn(event);
      }
    }
  }

  get text() {
    return this.children.map((c) => c.text).join('');
  }
}

export class FakeText extends FakeNode {
  constructor(value) {
    super('text');
    this.value = value;
  }

  get text() {
    return this.value;
  }

  querySelectorAll() {
    return [];
  }
}
