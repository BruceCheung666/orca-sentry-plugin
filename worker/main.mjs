// Воркер Orca Sentry: хендлеры панели, команды, status bar; Sentry API — через sentry-api.mjs.
import { readFileSync } from 'node:fs';
import { registerActions } from './actions.mjs';
import { createAnswers, wrapHandle } from './chunk.mjs';
import { registerConnections } from './connections.mjs';
import { registerIssues } from './issues.mjs';
import { createNotifier, registerNotify } from './notify.mjs';
import { registerFrame } from './open-frame.mjs';
import { REQUESTS } from './protocol.mjs';
import { registerTab } from './workspace.mjs';

const VERSION = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')).version;

let notifier = null;

export default function activate(orca) {
  const answers = createAnswers();
  const handle = wrapHandle(orca.panels, answers);

  handle(REQUESTS.answerPart, (input) => answers.part(input));
  handle(REQUESTS.ping, () => ({ ok: true, version: VERSION }));
  // Возвращает { resolveConnection, … } — issues.*-хендлеры берут подключение оттуда.
  const connections = registerConnections(orca, handle);
  notifier?.stop();
  notifier = createNotifier(orca, connections);
  registerIssues(orca, notifier.seenOnList(handle), connections);
  registerNotify(orca, handle, notifier);
  registerActions(orca, handle, connections);

  registerTab(orca, handle, notifier.text);
  registerFrame(orca, handle);

  notifier.start();
}

export function deactivate() {
  notifier?.stop();
  notifier = null;
}
