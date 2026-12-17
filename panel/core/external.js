import { t } from '../i18n.js';
import { errText } from './errors.js';
import { toast } from './overlays.js';
import { hasOrca } from './transport.js';

export async function openInSentry(url) {
  // permalink приходит из Sentry — открываем только http(s).
  if (!hasOrca || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    toast(t('issues.noLink'), 'error');
    return;
  }
  try {
    const r = await window.orca.host.call('shell.openExternal', { url });
    if (r?.opened === false) {
      toast(t('issues.openCancelled'), 'warn');
    }
  } catch (e) {
    toast(errText(e), 'error');
  }
}
