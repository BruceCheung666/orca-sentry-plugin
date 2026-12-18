# kit

A universal core for HTML panels of Orca plugins: class-based components, a store, a wrapper over `@tanstack/query-core`
and logger/Redux DevTools adapters. Contract and decisions — [ADR 0014](../.claude/docs/decisions/0014-kit.md).

- `panel/component.js` — `Component` (one level of inheritance, subscriptions auto-unsubscribed in `destroy()`), `Outlet`.
- `panel/store.js` — `createStore` (get / set / subscribe / select), `isSerializable`.
- `panel/query.js` — `createQueryKit`, `retryByCode`: queries and mutations on top of the plugin transport (`request`).
- `panel/logger.js`, `panel/devtools.js` — pluggable adapters; they do nothing without the flag and without the extension.
- `panel/report.js` — internal `report`: a listener failure goes to the logger and `reportError` without breaking the notification chain.
- `worker/` — reserved (empty).

**Rule: kit does not import the plugin.** Imports are allowed only from `kit/**` and the vendor entry (from `panel/query.js`);
the request, worker events and labels are passed into the factories from outside, kit does not know `window.orca`, and it has no user-facing strings.
The boundaries are checked by `tests/kit-boundary.test.mjs`; kit gets into the panel page as the `__kit` scope (`KIT` in `tools/build.mjs`).
To copy into another plugin, take the whole `kit/` folder plus `panel/vendor/<package>/` (the consumer layout is the same).
