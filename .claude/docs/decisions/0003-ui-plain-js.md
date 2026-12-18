# 0003 — UI in plain HTML/JS, without a framework

Date: 2026-12-16. Decided by: the owner (the question "plain HTML or React?", the coordinator's
recommendation was accepted with an addition about own helpers).

## Context

Orca provides `ui: html` panels (own document) and `ui: components` (a declarative tree of
Orca components). Plugins are loaded without a bundler: bare npm imports are rejected
(research/orca-plugin-testing §2), the web client loads the frame as a single document
(pitfalls). React in `ui: html` would require vendoring ~140 KB and building JSX;
`components` do not provide their own stack trace layout. The Git Control reference is plain JS with an
`h()` helper.

## Decision

1. The panel and tab are plain HTML/CSS/JS (`panel/app.js`), rendering via `h()` over
   `createElement` + `textContent` (guardrail 5), `toast/dialog/menu` primitives
   modeled on the reference (research/git-control-panel §3, §8).
2. **Own helpers are allowed by precedent**: when "sheets" of similar DOM manipulations
   appear, extract them into small helpers/classes in `app.js` (a simplified jQuery
   analog: selection, classes, events, delegation, list → nodes). Introducing an abstraction
   in advance "for growth" — no; three repeats — yes.
3. React/Preact/lit and any JSX bundler are not used; a revision is a new ADR
   with an exception to guardrail 1.

## Consequences

- Panel logic lives, where possible, in DOM-independent functions (tested in
  Node, research/orca-plugin-testing §6 item 4); the DOM layer is thin.
- Review watches for DOM code duplication between views as a signal for a helper.
