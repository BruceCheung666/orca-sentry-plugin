// Orca Sentry worker: panel handlers, commands, status bar; Sentry API goes through sentry-api.mjs.
import { readFileSync } from 'node:fs';
import { registerActions } from './actions.mjs';
import { createAnswers, wrapHandle } from './chunk.mjs';
import { registerConnections } from './connections.mjs';
import { registerFix } from './fix-in-worktree.mjs';
import { registerIssues } from './issues.mjs';
import { createLinks, registerLinks } from './links.mjs';
import { registerMergeWatch } from './merge-watch.mjs';
import { registerMcp } from './mcp.mjs';
import { createNotifier, registerNotify } from './notify.mjs';
import { registerFrame } from './open-frame.mjs';
import { REQUESTS } from './protocol.mjs';
import { registerRepoMap } from './repo-map.mjs';
import { registerSkips } from './skips.mjs';
import { registerTab } from './workspace.mjs';

const VERSION = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')).version;

let notifier = null;
let mergeWatch = null;
let mcp = null;

export default function activate(orca) {
  const answers = createAnswers();
  const handle = wrapHandle(orca.panels, answers);

  handle(REQUESTS.answerPart, (input) => answers.part(input));
  handle(REQUESTS.ping, () => ({ ok: true, version: VERSION }));
  // Returns { resolveConnection, … }: the issues.* handlers take the connection from there.
  const connections = registerConnections(orca, handle);
  notifier?.stop();
  const links = createLinks(orca);
  notifier = createNotifier(orca, connections, { links });
  const issues = registerIssues(orca, notifier.seenOnList(handle), connections);
  registerNotify(orca, handle, notifier);
  const actions = registerActions(orca, handle, connections);
  registerSkips(orca, handle);
  registerLinks(orca, handle, connections, links);
  registerRepoMap(orca, handle, connections);
  registerFix(orca, handle, connections, { issues, links });
  mergeWatch?.stop();
  mergeWatch = registerMergeWatch(orca, handle, connections, { links, actions });
  mcp?.stop();
  mcp = registerMcp(orca, handle, { connections, issues, links, notifier, version: VERSION });

  registerTab(orca, handle, notifier.text);
  registerFrame(orca, handle);

  notifier.start();
  mergeWatch.start();
}

// Orca awaits deactivate for up to 2 s: the MCP server's port is released before the worker stops.
export function deactivate() {
  notifier?.stop();
  notifier = null;
  mergeWatch?.stop();
  mergeWatch = null;
  const closing = mcp?.stop();
  mcp = null;
  return closing;
}
