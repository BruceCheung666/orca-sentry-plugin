// Базовый компонент и Outlet (ADR 0014 п. 2). Наследование — ровно один уровень (тест kit-boundary), переиспользование —
// композицией через child(). Рендер синхронный; данные приходят в слушатели query/watch, а не через await в render().
import { report } from './report.js';

export class Component {
  #children = [];
  #disposers = [];

  /** @param {object} ctx общий объект зависимостей  @param {object} [props] входные данные, только чтение */
  constructor(ctx, props = {}) {
    this.ctx = ctx;
    this.props = Object.freeze({ ...props });
    this.slot = null;
    this.slotName = null;
    this.root = null;
    this.destroyed = false;
  }

  /** Разметка корня (через h). Вызывается один раз в mount; запросов и подписок здесь нет. */
  render() {
    throw new Error(`${this.constructor.name}: render() is not implemented`);
  }

  /** Хук после вставки root в slot: подписки, запросы, начальное заполнение подслотов. */
  mounted() {}

  mount(slot, { append = false } = {}) {
    if (this.destroyed || this.root) {
      throw new Error(`${this.constructor.name}: mount() on a ${this.destroyed ? 'destroyed' : 'mounted'} component`);
    }
    this.slot = slot;
    this.root = this.render();
    if (append) {
      slot.append(this.root);
    } else {
      slot.replaceChildren(this.root);
    }
    this.mounted();
    return this;
  }

  /** Поиск только внутри root — никогда не document. После destroy — null/[]: ответ мутации приходит и после ухода с экрана. */
  $(selector) {
    return this.destroyed ? null : this.root.querySelector(selector);
  }

  $$(selector) {
    return this.destroyed ? [] : [...this.root.querySelectorAll(selector)];
  }

  /** Перезаполнить подслот: дочерние компоненты внутри него сначала уничтожаются; строки — текстовые узлы. */
  fill(selector, ...nodes) {
    if (this.destroyed) {
      return null;
    }
    const el = this.$(selector);
    if (!el) {
      throw new Error(`${this.constructor.name}.fill: no element ${selector}`);
    }
    for (const c of this.#children.filter((c) => c.root && el.contains(c.root))) {
      c.destroy();
    }
    el.replaceChildren(
      ...nodes.filter((n) => n != null && n !== false).map((n) => (typeof n === 'number' ? String(n) : n)),
    );
    return el;
  }

  /** Любая функция очистки; возвращает функцию «снять раньше» (идемпотентна). После destroy — очистка сразу. */
  track(dispose) {
    if (this.destroyed) {
      dispose();
      return () => {};
    }
    let done = false;
    const off = () => {
      if (done) {
        return;
      }
      done = true;
      this.#disposers = this.#disposers.filter((d) => d !== off);
      dispose();
    };
    this.#disposers.push(off);
    return off;
  }

  /** addEventListener на внешнем target (window, document, slot); обработчики на узлах root уходят вместе с ним. */
  on(target, type, listener, options) {
    target.addEventListener(type, listener, options);
    return this.track(() => target.removeEventListener(type, listener, options));
  }

  watch(store, selector, listener, opts) {
    return this.track(store.select(selector, listener, opts));
  }

  query(options, listener) {
    return this.#handle(this.ctx.query.observe(options, listener));
  }

  infinite(options, listener) {
    return this.#handle(this.ctx.query.observeInfinite(options, listener));
  }

  mutation(options) {
    return this.#handle(this.ctx.query.mutation(options));
  }

  #handle(handle) {
    this.track(() => handle.destroy());
    return handle;
  }

  /** Композиция: new Cls(opts.ctx ?? this.ctx, props).mount(slot, opts); уничтожается вместе с родителем. */
  child(Cls, props, slot, opts = {}) {
    if (this.destroyed) {
      throw new Error(`${this.constructor.name}: child() on a destroyed component`);
    }
    const c = new Cls(opts.ctx ?? this.ctx, props);
    c.slotName = this.slotName;
    this.#children = this.#children.filter((x) => !x.destroyed);
    this.#children.push(c);
    return c.mount(slot, opts);
  }

  /** Идемпотентно: дети → отписки в обратном порядке → root.remove(). */
  destroy() {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    const children = this.#children.reverse();
    const disposers = this.#disposers.reverse();
    this.#children = [];
    this.#disposers = [];
    // Сбой одной очистки не должен оставить остальные подписки живыми.
    for (const run of [...children.map((c) => () => c.destroy()), ...disposers]) {
      try {
        run();
      } catch (e) {
        report(this.ctx?.log, `${this.constructor.name}: destroy cleanup failed`, e);
      }
    }
    this.root?.remove();
    this.root = null;
  }
}

/** Место в раскладке, где живёт ровно один компонент; смена экрана синхронная, без гонок async-рендера. */
export class Outlet {
  constructor(el, name) {
    this.el = el;
    this.name = name;
    this.current = null;
  }

  show(Cls, ctx, props) {
    this.current?.destroy();
    const c = new Cls(ctx, props);
    c.slotName = this.name;
    this.current = c;
    return c.mount(this.el);
  }

  clear() {
    this.current?.destroy();
    this.current = null;
    this.el.replaceChildren();
  }
}
