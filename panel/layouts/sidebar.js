// Раскладка сайдбара (ADR 0014 п. 6): шапка, баннер и экран маршрута в main — компоненты IssueList/IssueCard/
// ConnectionsScreen (или Notice с ошибкой), их описание { Cls, props } отдаёт SCREENS, ставит showMain.
import { SCREENS, createOutlets, openTabButton, showHeader, showMain } from '../shell.js';

export class SidebarLayout {
  /** @param {object} ctx  @param {{ doc?: Document, screens?: object }} [o] doc/screens — подмена в тестах */
  constructor(ctx, { doc = document, screens = SCREENS } = {}) {
    this.ctx = ctx;
    this.screens = screens;
    this.outlets = createOutlets(doc, ['header', 'banner', 'main']);
    this.header = showHeader(this.outlets, ctx, () => openTabButton(ctx));
  }

  /** Единственная точка смены экрана: резолвится, когда экран показан (или вытеснен более новым). */
  show(route) {
    const view = async (call) => {
      const screen = await this.screens[route.name](this.ctx);
      if (!call.destroyed) {
        this.header.redraw();
      }
      return screen;
    };
    return showMain(this.outlets.main, this.ctx, view);
  }
}
