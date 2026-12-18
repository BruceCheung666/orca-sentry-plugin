import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Component, Outlet } from '../kit/panel/component.js';
import { createQueryKit } from '../kit/panel/query.js';
import { createStore } from '../kit/panel/store.js';
import { FakeNode } from './helpers/fake-dom.mjs';

class Card extends Component {
  render() {
    return new FakeNode('card', new FakeNode('head'), new FakeNode('body'));
  }
}

// Cleanup failures go to reportError (in Node without it — a deferred throw that would crash the run).
const reported = [];
globalThis.reportError = (e) => reported.push(e);

const handle = (log, name) => ({
  result: { status: 'pending' },
  destroy: () => log.push(`${name}.destroy`),
});
const ctxWith = (log) => ({
  query: {
    observe: () => handle(log, 'observe'),
    observeInfinite: () => handle(log, 'infinite'),
    mutation: () => handle(log, 'mutation'),
  },
});

test('Component: mount — render once, root in slot, mounted after insertion, props frozen', () => {
  const calls = [];
  class X extends Component {
    render() {
      calls.push('render');
      return new FakeNode('x');
    }
    mounted() {
      calls.push(`mounted in-slot=${this.slot.children.includes(this.root)}`);
    }
  }
  const slot = new FakeNode('slot', 'old');
  const x = new X({}, { id: 1 }).mount(slot);
  assert.deepEqual(calls, ['render', 'mounted in-slot=true']);
  assert.equal(slot.children.length, 1, 'replaceChildren: the old content is gone');
  assert.ok(Object.isFrozen(x.props));
  assert.equal(x.props.id, 1);
  assert.throws(() => x.mount(slot), /mounted/);
  new X({}).mount(slot, { append: true });
  assert.equal(slot.children.length, 2, 'append: true — add to the end');
});

test('Component: render without an implementation, and $ only inside root', () => {
  assert.throws(() => new Component({}).mount(new FakeNode()), /render\(\) is not implemented/);
  const outside = new FakeNode('head');
  const slot = new FakeNode('slot', outside);
  const c = new Card({});
  c.mount(slot, { append: true });
  assert.notEqual(c.$('.head'), outside, 'a node outside root is not found');
  assert.equal(c.$('.head').parent, c.root);
  assert.equal(c.$('.nope'), null);
  assert.equal(c.$$('.head').length, 1);
});

test('Component.fill: strings are text nodes, child components inside the subslot are destroyed', () => {
  class Two extends Component {
    render() {
      return new FakeNode('two', new FakeNode('left'), new FakeNode('right'));
    }
  }
  const c = new Two({}).mount(new FakeNode('slot'));
  const kid = c.child(Card, {}, c.$('.right'));
  const other = c.child(Card, {}, c.$('.left'));
  c.fill('.right', 'hello <b>x</b>', 5, null, false);
  assert.ok(kid.destroyed && !other.destroyed);
  assert.equal(c.$('.right').text, 'hello <b>x</b>5');
  assert.equal(c.$('.right').children[0].cls, 'text');
  assert.throws(() => c.fill('.nope'), /no element/);
});

test('Component.destroy: children, then unsubscribes in reverse order, then root.remove(); idempotent', () => {
  const log = [];
  const slot = new FakeNode('slot');
  class Kid extends Card {
    mounted() {
      this.track(() => log.push('kid'));
    }
  }
  class P extends Card {
    mounted() {
      this.track(() => log.push('first'));
      this.child(Kid, {}, this.$('.body'));
      this.track(() => log.push('second'));
    }
  }
  const p = new P({}).mount(slot);
  p.destroy();
  p.destroy();
  assert.deepEqual(log, ['kid', 'second', 'first']);
  assert.equal(p.destroyed, true);
  assert.equal(p.root, null);
  assert.equal(slot.children.length, 0);
  assert.throws(() => p.child(Card, {}, slot), /destroyed/);
});

test('Component: a failure in one cleanup does not leave the other subscriptions alive and does not vanish silently', () => {
  const log = [];
  const c = new Card({ log: { debug: (m) => log.push(m) } }).mount(new FakeNode());
  const boom = new Error('boom');
  c.track(() => log.push('a'));
  c.track(() => {
    throw boom;
  });
  c.track(() => log.push('c'));
  reported.length = 0;
  c.destroy();
  assert.deepEqual(log, ['c', 'Card: destroy cleanup failed', 'a']);
  assert.deepEqual(reported, [boom], 'without an enabled logger the error is still visible');
});

test('Component: after destroy $ → null, $$ → [], fill → null (a mutation response arrives even after leaving the screen)', () => {
  const c = new Card({}).mount(new FakeNode());
  c.destroy();
  assert.equal(c.$('.head'), null);
  assert.deepEqual(c.$$('.head'), []);
  assert.equal(c.fill('.head', 'late'), null);
  const live = new Card({}).mount(new FakeNode());
  assert.throws(() => live.fill('.nope'), /no element/, 'a live component without the selector still throws');
});

test('Component.destroy removes all subscriptions: on, watch, query, infinite, mutation, track', () => {
  const log = [];
  const target = new FakeNode('window');
  const store = createStore({ n: 0 }, { name: 's' });
  const c = new Card(ctxWith(log)).mount(new FakeNode());
  let hits = 0;
  c.on(target, 'focus', () => hits++);
  c.watch(
    store,
    (s) => s.n,
    () => hits++,
  );
  c.query({ key: ['a', {}] }, () => {});
  c.infinite({ key: ['b', {}], next: () => null }, () => {});
  c.mutation({ name: 'm' });
  c.track(() => log.push('custom'));
  target.emit('focus');
  store.set({ n: 1 });
  assert.equal(hits, 2);
  c.destroy();
  target.emit('focus');
  store.set({ n: 2 });
  assert.equal(hits, 2, 'after destroy the listeners are silent');
  assert.equal(target.listeners.length, 0);
  assert.deepEqual(log.sort(), ['custom', 'infinite.destroy', 'mutation.destroy', 'observe.destroy']);
});

test('Component.on/track: the unsubscribe function removes early and does not fire twice', () => {
  const log = [];
  const c = new Card({}).mount(new FakeNode());
  const off = c.track(() => log.push('x'));
  off();
  off();
  c.destroy();
  assert.deepEqual(log, ['x']);
  const late = c.track(() => log.push('late'));
  assert.deepEqual(log, ['x', 'late'], 'track after destroy — cleanup runs immediately');
  late();
});

test('Component.child: parent ctx by default, explicit narrowing via opts.ctx, slotName from the parent, append', () => {
  const ctx = { v: 1 };
  const p = new Card(ctx);
  p.slotName = 'main';
  p.mount(new FakeNode());
  const body = p.$('.body');
  const a = p.child(Card, { id: 1 }, body, { append: true });
  const b = p.child(Card, {}, body, { append: true, ctx: { v: 2 } });
  assert.equal(a.ctx, ctx);
  assert.equal(b.ctx.v, 2);
  assert.equal(a.slotName, 'main');
  assert.equal(a.props.id, 1);
  assert.equal(body.children.length, 2);
  p.destroy();
  assert.ok(a.destroyed && b.destroyed);
});

test('Outlet: show destroys the previous screen and sets slotName before mounted; clear empties the slot', () => {
  const seen = [];
  class Screen extends Card {
    mounted() {
      seen.push(this.slotName);
    }
  }
  const el = new FakeNode('main');
  const outlet = new Outlet(el, 'main');
  const a = outlet.show(Screen, {}, { id: 1 });
  assert.equal(outlet.current, a);
  assert.equal(a.props.id, 1);
  const b = outlet.show(Screen, {}, { id: 2 });
  assert.ok(a.destroyed && !b.destroyed);
  assert.equal(el.children.length, 1);
  assert.deepEqual(seen, ['main', 'main']);
  outlet.clear();
  assert.ok(b.destroyed);
  assert.equal(outlet.current, null);
  assert.equal(el.children.length, 0);
});

test('Component + real kit: query/mutation/infinite go through request, destroy removes observers and silences listeners', async (t) => {
  const calls = [];
  const kit = createQueryKit({
    request: async (name, input) => {
      calls.push(name);
      await new Promise((r) => setTimeout(r, 10));
      return { name, input };
    },
    focus: false,
  });
  t.after(() => kit.destroy());
  const seen = [];
  class Screen extends Card {
    mounted() {
      this.issue = this.query({ key: ['issues.get', { id: '1' }] }, (r) => {
        seen.push(r.status);
        this.fill('.body', r.status);
      });
      this.list = this.infinite({ key: ['issues.list', {}], next: () => null }, () => {});
      this.save = this.mutation({ name: 'issues.update' });
    }
  }
  const c = new Screen({ query: kit }).mount(new FakeNode());
  assert.equal(c.issue.result.status, 'pending');
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(c.issue.result.status, 'success');
  assert.equal(c.$('.body').text, 'success', 'the listener redrew the subslot');
  const late = c.save.mutate({ ids: ['1'] });
  c.destroy();
  seen.length = 0;
  await late;
  kit.invalidate(['issues.get']);
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(seen, [], 'after destroy the listener is silent, responses go only to the cache');
  assert.equal(c.fill('.body', 'late'), null);
  assert.deepEqual(calls.sort(), ['issues.get', 'issues.list', 'issues.update']);
});
