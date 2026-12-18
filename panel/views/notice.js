// A message screen in the main slot (ADR 0014 item 6): the connections read error and the "select an issue" hint in the tab.
import { Component } from '../../kit/panel/component.js';
import { t } from '../i18n.js';
import { h, icon } from '../core/dom.js';

/** An "icon, title, text" block (`.empty`); extra — nodes under the text (a "Retry" button etc.). */
export function issuesMessage(iconName, title, text, ...extra) {
  return h(
    'div',
    { class: 'empty' },
    icon(iconName, 28),
    h('div', { class: 'empty-title' }, title),
    text && h('p', null, text),
    extra,
  );
}

/**
 * props: { icon?, title, text?, retry?: () => void, bar?: () => Node[] }. retry — the "Retry" button; bar — the "Back…"
 * bar above the message (a card without a connection).
 */
export class Notice extends Component {
  render() {
    const { icon: name = 'alert', title, text, retry, bar } = this.props;
    return h(
      'div',
      { class: 'view' },
      bar && h('div', { class: 'card-bar' }, bar()),
      issuesMessage(
        name,
        title,
        text,
        retry && h('button', { class: 'btn', onClick: retry }, icon('refresh'), t('common.retry')),
      ),
    );
  }
}
