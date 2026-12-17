import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import activate, { deactivate } from '../worker/main.mjs';
import { REQUESTS } from '../worker/protocol.mjs';

const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'));

// Фейк orca по образцу Git Control (research/orca-plugin-testing §4).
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

test('worker: activate регистрирует хендлеры, команду и показывает status bar; deactivate чистит таймеры', async () => {
  const before = timers().length;
  const f = fakeOrca();
  activate(f.orca);
  assert.ok(timers().length > before, 'активный воркер держит таймер status bar');
  try {
    assert.deepEqual(Object.keys(f.handlers).sort(), Object.values(REQUESTS).sort());
    assert.deepEqual(await f.handlers.ping(null), { ok: true, version: manifest.version });

    // Фейковый host не знает фокусного workspace — команда отвечает текстом ошибки, файл не пишет (ORC-6).
    assert.match(await f.commands.openTab(), /workspace/i);

    const bar = f.calls.find((c) => c.method === 'statusBar.update');
    assert.ok(bar, 'statusBar.update при активации');
    assert.equal(bar.params.id, manifest.contributes.statusBarItems[0].id);
    assert.equal(bar.params.visible, true);
    assert.ok(bar.params.tooltip.length <= 256);

    // Ответы хендлеров — plain JSON ≤ 960 KiB (тест-кит Orca это не проверяет).
    const out = await f.handlers.ping(null);
    assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
  } finally {
    deactivate();
  }
  assert.equal(timers().length, before, 'после deactivate нет таймеров воркера');
  assert.deepEqual(f.logs, []);
});

test('worker: ошибка statusBar.update пишется в лог, активация не падает', async () => {
  const f = fakeOrca();
  f.orca.host.call = async () => {
    throw new Error('capability not enabled');
  };
  activate(f.orca);
  deactivate();
  await new Promise((r) => setImmediate(r));
  assert.match(f.logs.join('\n'), /statusBar\.update: capability not enabled/);
});
