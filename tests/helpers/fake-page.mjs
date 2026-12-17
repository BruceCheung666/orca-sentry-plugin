// Фейковая страница для тестов раскладок: глобальные document/Node, которых касаются h()/icon(), и getElementById
// по слотам. Поверх FakeNode (селекторы — только `.класс`); ставится один раз на тестовый файл.
import { FakeNode, FakeText } from './fake-dom.mjs';

export class FakeEl extends FakeNode {
  constructor(tag = 'div') {
    super('');
    this.tag = tag;
    this.attrs = {};
    this.dataset = {};
    this.scrollTop = 0;
    this.style = {};
    const classes = () => this.cls.split(' ').filter(Boolean);
    this.classList = {
      contains: (c) => classes().includes(c),
      toggle: (c, on = !classes().includes(c)) => {
        const rest = classes().filter((x) => x !== c);
        this.cls = (on ? [...rest, c] : rest).join(' ');
        return on;
      },
      add: (c) => this.classList.toggle(c, true),
      remove: (c) => this.classList.toggle(c, false),
    };
  }

  get childNodes() {
    return this.children;
  }

  get className() {
    return this.cls;
  }

  set className(v) {
    this.cls = v;
  }

  focus() {}

  setAttribute(k, v) {
    this.attrs[k] = v;
  }

  getAttribute(k) {
    return this.attrs[k] ?? null;
  }
}

/** Страница со слотами по id; body — тоже элемент с classList. Возвращает { doc, slots }. */
export function installFakePage(ids = ['header', 'banner', 'main', 'side', 'drawer-backdrop']) {
  const slots = Object.fromEntries(ids.map((id) => [id, new FakeEl('div')]));
  const doc = {
    body: new FakeEl('body'),
    hidden: false,
    createElement: (tag) => new FakeEl(tag),
    createElementNS: (_ns, tag) => new FakeEl(tag),
    createTextNode: (s) => new FakeText(String(s)),
    getElementById: (id) => slots[id] ?? null,
    addEventListener() {},
  };
  globalThis.document = doc;
  globalThis.Node = FakeNode;
  return { doc, slots };
}
