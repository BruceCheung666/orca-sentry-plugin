// Переходный адаптер функций-вьюх (ADR 0014 п. 6): удаляется последним тикетом миграции (ORC-31).
import { Component } from '../../kit/panel/component.js';
import { h } from '../core/dom.js';

/**
 * props: { view: (self) => Promise<Node | { Cls, props }>, keep?: Node[] }. view получает сам компонент — устаревший
 * вызов (destroyed) обязан не трогать страницу (роль прежних renderSeq/tabSeq). `ready` — когда экран показан или
 * отброшен. keep: узлы прежнего экрана слота (keepOf в shell.js) — Outlet очищает слот сразу, а прежний рендер подменял
 * узел только после ответа вьюхи; до ответа они лежат в новом корне, ошибка вьюхи оставляет их на месте.
 * Вьюха, ставшая компонентом (карточка), возвращает { Cls, props }: адаптер ничего не рисует и отдаёт описание в
 * `next` — компонент ставит на его место раскладка (showMain в shell.js); узлы keep остаются до этого.
 */
export class LegacyView extends Component {
  render() {
    return h('div', { class: 'slot-root' });
  }

  mounted() {
    this.root.replaceChildren(...(this.props.keep ?? []));
    this.next = null;
    this.ready = this.load();
  }

  async load() {
    const out = await this.props.view(this);
    if (this.destroyed) {
      return;
    }
    if (out instanceof Node) {
      this.root.replaceChildren(out);
      out.onMount?.();
    } else {
      this.next = out;
    }
  }
}
