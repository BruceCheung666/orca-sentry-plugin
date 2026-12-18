// A fake worker world for the MCP tests (ORC-52): in-memory storage/secrets/settings/hooks, a fake Sentry on 127.0.0.1,
// the real connections / issues / links layers and the real tool table on top.
import { createConnections } from '../../worker/connections.mjs';
import { createIssues } from '../../worker/issues.mjs';
import { createLinks } from '../../worker/links.mjs';
import { createTools } from '../../worker/mcp-tools.mjs';
import { startFakeSentry } from './fake-sentry.mjs';

export const TOKEN = 'sntryu_MCPTESTTOKEN0123456789abcdefghijklmnopqrstuvwxyz0123456789ab';
export const WS1 = 'identity:wt2:local:11111111-1111-4111-8111-111111111111';
export const WS2 = 'identity:wt2:local:22222222-2222-4222-8222-222222222222';

export function fakeOrca({ workspaces, hooks = true } = {}) {
  const store = new Map();
  const secrets = new Map();
  const settings = new Map();
  const logs = [];
  const calls = [];
  const notifications = [];
  const listeners = new Set();
  const hookHandlers = new Map();
  const settingListeners = new Set();
  const settingReads = [];
  const commands = new Map();
  const list = workspaces ?? [
    { id: WS1, name: 'orc-52', path: '/w/orc-52', branch: 'orc-52', hostId: 'local', projectId: 'p1' },
    { id: WS2, name: 'orc-49', path: '/w/orc-49', branch: 'orc-49', hostId: 'local', projectId: 'p1' },
  ];
  const orca = {
    storage: {
      get: async (k) => (store.has(k) ? structuredClone(store.get(k)) : null),
      set: async (k, v) => {
        store.set(k, structuredClone(v));
        for (const fn of listeners) {
          fn({ key: k });
        }
      },
      delete: async (k) => {
        store.delete(k);
      },
      onDidChange: (fn) => {
        listeners.add(fn);
        return { dispose: () => listeners.delete(fn) };
      },
    },
    secrets: {
      get: async (k) => secrets.get(k) ?? null,
      set: async (k, v) => secrets.set(k, v),
      delete: async (k) => secrets.delete(k),
    },
    settings: {
      get: async (k) => {
        settingReads.push(k);
        return settings.get(k);
      },
      onDidChange: (fn) => {
        settingListeners.add(fn);
        return { dispose: () => settingListeners.delete(fn) };
      },
    },
    commands: { register: (id, fn) => commands.set(id, fn) },
    host: {
      has: () => true,
      call: async (method, params) => {
        calls.push({ method, params });
        if (method === 'secrets.protection') {
          return { status: 'os-keyring' };
        }
        if (method === 'workspace.list') {
          return { workspaces: list };
        }
        if (method === 'notifications.show') {
          notifications.push(params);
          return { delivered: true };
        }
        throw new Error(`unexpected host call ${method}`);
      },
    },
    panels: { post() {} },
    log: (m) => logs.push(m),
  };
  if (hooks) {
    orca.hooks = {
      on: (name, fn) => {
        hookHandlers.set(name, fn);
        return { dispose: () => hookHandlers.delete(name) };
      },
    };
  }
  /** Runs a registered hook like Orca: → the event the chain goes on with, or the handler's other result. */
  const fireHook = async (name, event) => {
    const fn = hookHandlers.get(name);
    const out = await fn(event, (e) => ({ continued: true, event: e ?? event }));
    return out?.continued ? { kind: 'continue', event: out.event } : { kind: 'other', value: out };
  };
  /** Changes a setting like the user in Settings: stores it and tells the listeners. */
  const setSetting = async (key, value) => {
    settings.set(key, value);
    for (const fn of settingListeners) {
      await fn({ key });
    }
  };
  return {
    orca,
    store,
    secrets,
    settings,
    setSetting,
    settingReads,
    commands,
    logs,
    calls,
    notifications,
    listeners,
    hookHandlers,
    fireHook,
  };
}

/** Everything in one: `connections` is [{ name, org }], each saved with TOKEN; the first becomes active. */
export async function makeWorld({ connections: conns = [{ name: 'Prod', org: 'acme' }], workspaces } = {}) {
  const sentry = await startFakeSentry();
  const f = fakeOrca({ workspaces });
  const connections = createConnections(f.orca);
  const ids = [];
  for (const c of conns) {
    ids.push((await connections.save({ name: c.name, url: sentry.url, org: c.org, token: TOKEN })).id);
  }
  const issues = createIssues(connections);
  const links = createLinks(f.orca);
  const health = () => ({ server: { listening: true, error: null }, hook: true });
  const tools = createTools({ orca: f.orca, connections, issues, links, version: '9.9.9', health });
  return { ...f, sentry, connections, issues, links, tools, ids, health, close: () => sentry.close() };
}
