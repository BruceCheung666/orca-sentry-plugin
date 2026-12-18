import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import activate, { deactivate } from '../worker/main.mjs';
import { REQUESTS } from '../worker/protocol.mjs';

const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'));

// Fake orca modeled on Git Control (research/orca-plugin-testing §4).
function fakeOrca() {
  const handlers = {};
  const commands = {};
  const calls = [];
  const logs = [];
  const orca = {
    panels: { handle: (name, fn) => (handlers[name] = fn), post() {} },
    commands: { register: (id, fn) => (commands[id] = fn) },
    events: { on() {} },
    storage: { get: async () => null, set: async () => {} },
    host: {
      has: () => true,
      call: async (method, params) => {
        calls.push({ method, params });
        return { ok: true };
      },
    },
    log: (m) => logs.push(m),
  };
  return { orca, handlers, commands, calls, logs };
}

const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout');

test('worker: activate registers handlers, the command and shows the status bar; deactivate clears timers', async () => {
  const before = timers().length;
  const f = fakeOrca();
  activate(f.orca);
  assert.ok(timers().length > before, 'an active worker holds the status bar timer');
  try {
    assert.deepEqual(Object.keys(f.handlers).sort(), Object.values(REQUESTS).sort());
    assert.deepEqual(await f.handlers.ping(null), { ok: true, version: manifest.version });

    // The fake host does not know the focused workspace: the command answers with error text and writes no file (ORC-6).
    assert.match(await f.commands.openTab(), /workspace/i);

    const bar = f.calls.find((c) => c.method === 'statusBar.update');
    assert.ok(bar, 'statusBar.update on activation');
    assert.equal(bar.params.id, manifest.contributes.statusBarItems[0].id);
    assert.equal(bar.params.visible, true);
    assert.ok(bar.params.tooltip.length <= 256);

    // Handler responses are plain JSON ≤ 960 KiB (the Orca test kit does not check this).
    const out = await f.handlers.ping(null);
    assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
  } finally {
    deactivate();
  }
  assert.equal(timers().length, before, 'no worker timers after deactivate');
  assert.deepEqual(f.logs, []);
});

test('worker: a statusBar.update error is logged, activation does not fail', async () => {
  const f = fakeOrca();
  f.orca.host.call = async () => {
    throw new Error('capability not enabled');
  };
  activate(f.orca);
  deactivate();
  await new Promise((r) => setImmediate(r));
  assert.match(f.logs.join('\n'), /statusBar\.update: capability not enabled/);
});
