// Раскладка сайдбара (ADR 0014 п. 6): шапка, баннер и экран маршрута в main; экран в слоте — через LegacyView до миграции.
import { SCREENS, createOutlets, keepOf, openTabButton, showHeader } from '../shell.js';
import { LegacyView } from './legacy-view.js';

export class SidebarLayout {
  /** @param {object} ctx  @param {{ doc?: Document, screens?: object }} [o] doc/screens — подмена в тестах */
  constructor(ctx, { doc = document, screens = SCREENS } = {}) {
    this.ctx = ctx;
    this.screens = screens;
    this.outlets = createOutlets(doc, ['header', 'banner', 'main']);
    this.header = showHeader(this.outlets, ctx, openTabButton);
  }

  /** Единственная точка смены экрана: резолвится, когда экран показан (или вытеснен более новым). */
  show(route) {
    const view = async (self) => {
      const node = await this.screens[route.name]();
      if (!self.destroyed) {
        this.header.redraw();
      }
      return node;
    };
    const main = this.outlets.main;
    return main.show(LegacyView, this.ctx, { view, keep: keepOf(main) }).ready;
  }
}
