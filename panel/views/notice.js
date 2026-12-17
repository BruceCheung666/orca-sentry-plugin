// Экран-сообщение в слоте main (ADR 0014 п. 6): ошибка чтения подключений и подсказка «выберите issue» в табе.
import { Component } from '../../kit/panel/component.js';
import { t } from '../i18n.js';
import { h, icon } from '../core/dom.js';

/** Блок «значок, заголовок, текст» (`.empty`); extra — узлы под текстом (кнопка «Повторить» и т. п.). */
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
 * props: { icon?, title, text?, retry?: () => void, bar?: () => Node[] }. retry — кнопка «Повторить»; bar — панель
 * «Назад…» над сообщением (карточка без подключения).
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
