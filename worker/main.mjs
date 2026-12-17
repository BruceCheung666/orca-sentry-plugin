// Воркер Orca Sentry: хендлеры панели, команды, status bar; Sentry API — через sentry-api.mjs.
import { readFileSync } from 'node:fs';
import { createAnswers, wrapHandle } from './chunk.mjs';
import { registerConnections } from './connections.mjs';
import { registerIssues } from './issues.mjs';
import { REQUESTS } from './protocol.mjs';

const VERSION = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8')).version;
const STATUS_ITEM = { id: 'sentry', text: 'Sentry', tooltip: 'Sentry: open tab', visible: true };
// Orca может потерять элементы status bar при перезагрузке окна — переотправляем периодически.
const STATUS_REFRESH_MS = 60_000;

let statusTimer = null;

export default function activate(orca) {
  const answers = createAnswers();
  const handle = wrapHandle(orca.panels, answers);

  handle(REQUESTS.answerPart, (input) => answers.part(input));
  handle(REQUESTS.ping, () => ({ ok: true, version: VERSION }));
  // Возвращает { resolveConnection, … } — issues.*-хендлеры берут подключение оттуда.
  registerIssues(orca, handle, registerConnections(orca, handle));

  orca.commands.register('openTab', async () => 'The tab will appear in a future version');

  const updateStatus = async () => {
    try {
      await orca.host.call('statusBar.update', STATUS_ITEM);
    } catch (e) {
      orca.log(`statusBar.update: ${e?.message || e}`);
    }
  };
  updateStatus();
  clearInterval(statusTimer);
  statusTimer = setInterval(updateStatus, STATUS_REFRESH_MS);
}

export function deactivate() {
  clearInterval(statusTimer);
  statusTimer = null;
}
