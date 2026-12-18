// Base component and Outlet (ADR 0014 item 2). Inheritance is exactly one level (kit-boundary test); reuse is by
// composition via child(). Render is synchronous; data arrives in query/watch listeners, not via await in render().
import { report } from './report.js';

export class Component {
  #children = [];
  #disposers = [];

  /** @param {object} ctx shared dependencies object  @param {object} [props] input data, read-only */
  constructor(ctx, props = {}) {
    this.ctx = ctx;
    this.props = Object.freeze({ ...props });
    this.slot = null;
    this.slotName = null;
    this.root = null;
    this.destroyed = false;
  }

  /** Root markup (via h). Called once in mount; no queries or subscriptions here. */
  render() {
    throw new Error(`${this.constructor.name}: render() is not implemented`);
  }

  /** Hook after root is inserted into slot: subscriptions, queries, initial filling of subslots. */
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

  /** Search only inside root, never document. After destroy it returns null/[]: a mutation response arrives even after leaving the screen. */
  $(selector) {
    return this.destroyed ? null : this.root.querySelector(selector);
  }

  $$(selector) {
    return this.destroyed ? [] : [...this.root.querySelectorAll(selector)];
  }

  /** Refill a subslot: child components inside it are destroyed first; strings become text nodes. */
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

  /** Any cleanup function; returns an "undo early" function (idempotent). After destroy the cleanup runs immediately. */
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

  /** addEventListener on an external target (window, document, slot); handlers on root nodes go away with it. */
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

  /** Composition: new Cls(opts.ctx ?? this.ctx, props).mount(slot, opts); destroyed together with the parent. */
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

  /** Idempotent: children, then unsubscribes in reverse order, then root.remove(). */
  destroy() {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    const children = this.#children.reverse();
    const disposers = this.#disposers.reverse();
    this.#children = [];
    this.#disposers = [];
    // A failure in one cleanup must not leave the other subscriptions alive.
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

/** A place in the layout that holds exactly one component; screen switching is synchronous, with no async-render races. */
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
