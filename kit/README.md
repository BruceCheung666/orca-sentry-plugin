# kit

Универсальное ядро для HTML-панелей Orca-плагинов: компоненты-классы, store, обёртка над `@tanstack/query-core` и
адаптеры логгера/Redux DevTools. Контракт и решения — [ADR 0014](../.claude/docs/decisions/0014-kit.md).

- `panel/component.js` — `Component` (один уровень наследования, подписки с автоотпиской в `destroy()`), `Outlet`.
- `panel/store.js` — `createStore` (get / set / subscribe / select), `isSerializable`.
- `panel/query.js` — `createQueryKit`, `retryByCode`: запросы и мутации поверх транспорта плагина (`request`).
- `panel/logger.js`, `panel/devtools.js` — подключаемые адаптеры; без флага и без расширения ничего не делают.
- `panel/report.js` — внутренний `report`: сбой слушателя уходит в логгер и `reportError`, не обрывая цепочку уведомлений.
- `worker/` — зарезервировано (пусто).

**Правило: kit не импортирует плагин.** Разрешены импорты только из `kit/**` и entry вендора (из `panel/query.js`);
запрос, события воркера и подписи приходят в фабрики снаружи, `window.orca` kit не знает, пользовательских строк в нём нет.
Границы проверяет `tests/kit-boundary.test.mjs`; в страницу панели kit попадает областью `__kit` (`KIT` в `tools/build.mjs`).
Копирование в другой плагин — папка `kit/` целиком плюс `panel/vendor/<пакет>/` (раскладка потребителя та же).
