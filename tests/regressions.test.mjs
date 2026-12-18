import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConnections } from '../worker/connections.mjs';
import { createLinks, LINKS_PREFIX } from '../worker/links.mjs';
import { createNotifier, REGRESSION_PREFIX } from '../worker/notify.mjs';
import { diffRegressed } from '../worker/poller.mjs';
import { issueFixture, startFakeSentry } from './helpers/fake-sentry.mjs';

const TOKEN = 'sntryu_secret_token_0123456789';
const CONN = 'c1';
const WS = 'identity:wt2:local:11111111-1111-4111-8111-111111111111';
const ISSUES = 'GET /api/0/organizations/acme/issues/';

const item = (id, status = 'unresolved', substatus = 'ongoing') => ({ id, status, substatus });
const regressed = (id) => item(id, 'unresolved', 'regressed');
const ids = (list) => list.map((i) => i.id);

test('diffRegressed: first sight only records the baseline — an already regressed issue is current but not fresh', () => {
  const first = diffRegressed(null, ['1', '2'], [regressed('1'), item('2')]);
  assert.deepEqual(first.fresh, []);
  assert.deepEqual(ids(first.current), ['1'], 'the status bar still counts it');
  assert.deepEqual(first.known, { 1: true, 2: false });
});

test('diffRegressed: a transition not-regressed → regressed is fresh once; the next cycle is silent', () => {
  const base = diffRegressed(null, ['1'], [item('1')]).known;
  const t = diffRegressed(base, ['1'], [regressed('1')]);
  assert.deepEqual(ids(t.fresh), ['1']);
  const again = diffRegressed(t.known, ['1'], [regressed('1')]);
  assert.deepEqual(again.fresh, [], 'no repeat notification');
  assert.deepEqual(ids(again.current), ['1']);
});

test('diffRegressed: resolved and regressed again is a new transition', () => {
  const regressedNow = diffRegressed({ 1: true }, ['1'], [regressed('1')]);
  assert.deepEqual(regressedNow.fresh, []);
  const resolved = diffRegressed(regressedNow.known, ['1'], [item('1', 'resolved', null)]);
  assert.deepEqual(resolved.known, { 1: false });
  assert.deepEqual(ids(diffRegressed(resolved.known, ['1'], [regressed('1')]).fresh), ['1']);
});

test('diffRegressed: only linked ids count; a missing answer keeps the state; an unlinked id is dropped; junk is ignored', () => {
  assert.deepEqual(diffRegressed({}, ['1'], [regressed('9')]).known, {}, 'not linked');
  assert.deepEqual(diffRegressed({ 1: false }, ['1'], []).known, { 1: false }, 'an empty answer fakes no transition');
  assert.deepEqual(diffRegressed({ 1: false }, ['1'], []).fresh, []);
  assert.deepEqual(diffRegressed({ 1: false }, [], [regressed('1')]).known, {}, 'unlinked');
  assert.deepEqual(diffRegressed({ 1: 'x', 2: 5 }, ['1', '2'], [null, 5, {}]).known, {}, 'junk state is dropped');
  assert.deepEqual(diffRegressed({ 1: false }, ['1'], [item('1', 'ignored', 'regressed')]).fresh, [], 'archived');
  assert.deepEqual(diffRegressed(null, ['1'], undefined).current, []);
  const known = { 1: false };
  diffRegressed(known, ['1'], [regressed('1')]);
  assert.deepEqual(known, { 1: false }, 'the input is not mutated');
});

function fakeOrca() {
  const store = new Map();
  const calls = [];
  const logs = [];
  const orca = {
    panels: { handle() {}, post() {} },
    commands: { register() {} },
    storage: {
      get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null),
      set: async (k, v) => void store.set(k, JSON.stringify(v)),
      delete: async (k) => void store.delete(k),
    },
    secrets: { get: async (k) => (k === `token:${CONN}` ? TOKEN : null), set: async () => {} },
    settings: { get: async () => undefined },
    host: {
      has: () => true,
      call: async (method, params) => {
        calls.push({ method, params });
        return { ok: true };
      },
    },
    log: (m) => logs.push(m),
  };
  return {
    orca,
    store,
    logs,
    shown: () => calls.filter((c) => c.method === 'notifications.show').map((c) => c.params),
    bar: () => calls.filter((c) => c.method === 'statusBar.update').at(-1)?.params,
  };
}

async function setup() {
  const sentry = await startFakeSentry();
  // The new-issues poll and the linked-ids read go to the same endpoint; the linked read carries `group`.
  const state = { poll: [], linked: [], status: 200 };
  sentry.route(ISSUES, (r) =>
    r.query.has('group')
      ? { status: state.status, body: state.status === 200 ? state.linked : { detail: 'boom' } }
      : { body: state.poll },
  );
  const f = fakeOrca();
  await f.orca.storage.set('connections.v1', {
    connections: [{ id: CONN, name: 'Acme', url: sentry.url, org: 'acme' }],
    activeId: CONN,
  });
  const links = createLinks(f.orca);
  const notifier = createNotifier(f.orca, createConnections(f.orca), { pollMs: 1e9, firstDelayMs: 1e9, links });
  notifier.start();
  return {
    sentry,
    state,
    f,
    links,
    notifier,
    linkedRequests: () => sentry.requests.filter((r) => r.query.has('group')),
    done: async () => {
      notifier.stop();
      await sentry.close();
    },
  };
}

const linkIssue = (links, id) =>
  links.add({ connectionId: CONN, issueId: String(1000 + id), shortId: `ACME-${id}`, workspaceId: WS });
const unlinkIssue = (links, id) => links.remove({ connectionId: CONN, issueId: String(1000 + id), workspaceId: WS });
const regressedFixture = (n) => issueFixture(n, { status: 'unresolved', substatus: 'regressed' });
const resolvedFixture = (n) => issueFixture(n, { status: 'resolved', substatus: null });

test('regressions: a transition of a linked issue to regressed — one notification and a "warning" marker; later cycles stay silent', async () => {
  const t = await setup();
  try {
    await linkIssue(t.links, 5);
    t.state.linked = [issueFixture(5)];
    await t.notifier.check();
    assert.deepEqual(t.f.shown(), []);
    assert.equal(t.f.bar().tone, 'neutral');

    t.state.linked = [regressedFixture(5)];
    await t.notifier.check();
    assert.equal(t.f.shown().length, 1);
    assert.deepEqual(t.f.shown()[0], {
      title: 'Linked Sentry issue regressed · web',
      body: 'ACME-5 TypeError: boom 5',
    });
    assert.equal(t.f.bar().tone, 'warning');
    assert.match(t.f.bar().text, /1 regressed/);
    assert.match(t.f.bar().tooltip, /1 linked issue regressed/);

    await t.notifier.check();
    await t.notifier.check();
    assert.equal(t.f.shown().length, 1, 'once per regression, not once per cycle');
    assert.equal(t.f.bar().tone, 'warning', 'the marker stays while the issue is regressed');

    t.state.linked = [resolvedFixture(5)];
    await t.notifier.check();
    assert.equal(t.f.bar().tone, 'neutral', 'the marker goes away when it is no longer regressed');
    t.state.linked = [regressedFixture(5)];
    await t.notifier.check();
    assert.equal(t.f.shown().length, 2, 'a second regression is a new event');
  } finally {
    await t.done();
  }
});

test('regressions: the first cycle (after a start) with an already regressed linked issue — a marker, no notification', async () => {
  const t = await setup();
  try {
    await linkIssue(t.links, 5);
    t.state.linked = [regressedFixture(5)];
    await t.notifier.check();
    assert.deepEqual(t.f.shown(), [], 'the baseline is recorded silently');
    assert.equal(t.f.bar().tone, 'warning');
    await t.notifier.check();
    assert.deepEqual(t.f.shown(), []);
  } finally {
    await t.done();
  }
});

test('regressions: linking an already regressed issue later does not notify; a restart (new notifier on the stored state) stays silent too', async () => {
  const t = await setup();
  try {
    await linkIssue(t.links, 5);
    t.state.linked = [issueFixture(5), regressedFixture(6)];
    await t.notifier.check();
    await linkIssue(t.links, 6);
    await t.notifier.check();
    assert.deepEqual(t.f.shown(), [], 'issue 6 was regressed before it was linked');
    assert.equal(t.f.bar().tone, 'warning');

    t.notifier.stop();
    const again = createNotifier(t.f.orca, createConnections(t.f.orca), {
      pollMs: 1e9,
      firstDelayMs: 1e9,
      links: t.links,
    });
    again.start();
    await again.check();
    again.stop();
    assert.deepEqual(t.f.shown(), []);
  } finally {
    await t.done();
  }
});

test('regressions: unlink and link again an issue that is regressed — no false notification', async () => {
  const t = await setup();
  try {
    await linkIssue(t.links, 5);
    t.state.linked = [issueFixture(5)];
    await t.notifier.check();
    t.state.linked = [regressedFixture(5)];
    await t.notifier.check();
    assert.equal(t.f.shown().length, 1);
    await unlinkIssue(t.links, 5);
    await t.notifier.check();
    assert.equal(t.f.bar().tone, 'neutral');
    await linkIssue(t.links, 5);
    await t.notifier.check();
    assert.equal(t.f.shown().length, 1, 'relinking records a new baseline, it is not a transition');
    assert.equal(t.f.bar().tone, 'warning');
  } finally {
    await t.done();
  }
});

test('regressions: the read asks the same issues endpoint for the linked ids only and writes nothing to Sentry', async () => {
  const t = await setup();
  try {
    await linkIssue(t.links, 5);
    await linkIssue(t.links, 6);
    await t.links.add({ connectionId: CONN, issueId: '1005', shortId: 'ACME-5', workspaceId: `${WS}-2` }); // same issue, another workspace
    t.state.linked = [];
    await t.notifier.check();
    const [req] = t.linkedRequests();
    assert.equal(req.path, '/api/0/organizations/acme/issues/');
    assert.deepEqual(req.query.getAll('group'), ['1005', '1006']);
    assert.equal(req.query.get('query'), '', 'the search text is not touched, linked issues of any status come back');
    assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
    assert.ok(
      t.sentry.requests.every((r) => r.method === 'GET'),
      'only reads',
    );
  } finally {
    await t.done();
  }
});

test('regressions: nothing is linked — no extra request, no marker; the stored state is cleaned up', async () => {
  const t = await setup();
  try {
    await t.f.orca.storage.set(`${REGRESSION_PREFIX}${CONN}`, { known: { 5: true } });
    await t.notifier.check();
    assert.equal(t.linkedRequests().length, 0);
    assert.equal(t.f.store.has(`${REGRESSION_PREFIX}${CONN}`), false);
    assert.equal(t.f.bar().tone, 'neutral');
  } finally {
    await t.done();
  }
});

test('regressions: a failed linked read is logged and does not fail the cycle or the new-issues part', async () => {
  const t = await setup();
  try {
    await linkIssue(t.links, 5);
    t.state.status = 500;
    const res = await t.notifier.check();
    assert.equal(res.fresh, 0);
    assert.ok(t.f.logs.some((m) => m.startsWith('regressions:')));
    assert.equal(t.notifier.state.error, null);
    assert.equal(t.notifier.state.pausedUntil, 0, 'a 500 does not pause polling');
  } finally {
    await t.done();
  }
});

test('regressions: a 429 on the linked read pauses the next cycles like the main request', async () => {
  const t = await setup();
  try {
    await linkIssue(t.links, 5);
    t.state.status = 429;
    await t.notifier.check();
    assert.ok(t.notifier.state.pausedUntil > Date.now(), 'paused');
    await assert.rejects(t.notifier.check(), (e) => e.errorCode === 'sentry_rate_limited');
    assert.equal(t.linkedRequests().length, 1, 'no further requests while paused');
  } finally {
    await t.done();
  }
});

test('regressions: notifyNewIssues=off silences the notification but not the status bar marker', async () => {
  const t = await setup();
  try {
    t.f.orca.settings.get = async () => 'off';
    await linkIssue(t.links, 5);
    t.state.linked = [issueFixture(5)];
    await t.notifier.check();
    t.state.linked = [regressedFixture(5)];
    await t.notifier.check();
    assert.deepEqual(t.f.shown(), []);
    assert.equal(t.f.bar().tone, 'warning');
  } finally {
    await t.done();
  }
});

test('regressions: storage holds only ids and flags — no titles, no tokens', async () => {
  const t = await setup();
  try {
    await linkIssue(t.links, 5);
    t.state.linked = [regressedFixture(5)];
    await t.notifier.check();
    assert.deepEqual(JSON.parse(t.f.store.get(`${REGRESSION_PREFIX}${CONN}`)), { known: { 1005: true } });
    const text = [...t.f.store.entries()]
      .filter(([k]) => k.startsWith(REGRESSION_PREFIX) || k.startsWith(LINKS_PREFIX))
      .map(([, v]) => v)
      .join('\n');
    assert.ok(!text.includes('boom'), 'no issue title');
    assert.ok(!text.includes(TOKEN), 'no token');
  } finally {
    await t.done();
  }
});
