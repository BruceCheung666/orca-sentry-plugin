// Sidebar layout (ADR 0014 item 6): header, banner and the route screen in main are the IssueList/IssueCard/
// ConnectionsScreen components (or a Notice with an error); SCREENS returns their { Cls, props } description, showMain mounts it.
import { SCREENS, createOutlets, openTabButton, showHeader, showMain } from '../shell.js';

export class SidebarLayout {
  /** @param {object} ctx  @param {{ doc?: Document, screens?: object }} [o] doc/screens are test overrides */
  constructor(ctx, { doc = document, screens = SCREENS } = {}) {
    this.ctx = ctx;
    this.screens = screens;
    this.outlets = createOutlets(doc, ['header', 'banner', 'main']);
    this.header = showHeader(this.outlets, ctx, () => openTabButton(ctx));
  }

  /** The single screen-change point: resolves when the screen is shown (or displaced by a newer one). */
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
