// Раскладка сайдбара (ADR 0014 п. 6): шапка, баннер и экран маршрута в main; функции-вьюхи (подключения) — через
// LegacyView до миграции, список и карточка issue — компоненты IssueList/IssueCard прямо в main.
import { SCREENS, createOutlets, openTabButton, showHeader, showMain } from '../shell.js';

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
      const node = await this.screens[route.name](this.ctx);
      if (!self.destroyed) {
        this.header.redraw();
      }
      return node;
    };
    return showMain(this.outlets.main, this.ctx, view);
  }
}
