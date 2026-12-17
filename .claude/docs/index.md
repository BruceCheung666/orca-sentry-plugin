# Docs Router — что читать по типу задачи

CLAUDE.md автозагружает только каркас: команды, guardrails, универсальные камни.
Профилированное чтение — по таблице; «не читать» — чтобы не жечь контекст.

| Профиль задачи | Читать обязательно | По надобности | Не читать |
|---|---|---|---|
| `plugin-dev` — код плагина (воркер, панель, манифест) | [pitfalls.md](pitfalls.md), [decisions/](decisions/README.md) | типы Orca `/Applications/Orca.app/Contents/Resources/plugins/types/*.d.ts` (точечно, grep по методу), эталон Git Control (`/tmp/orca-git-ext-src/repo`, при отсутствии — клонировать `SatangBudsai/orca-git-extension` в пустую папку), docs.sentry.io через context7, [verification.md](verification.md) (перед сдачей) | [process/coordinator.md](process/coordinator.md), [delivery.md](delivery.md), [reviews/](reviews/) |
| `coordinator` — планирование, тикеты, раздача работы | [process/README.md](process/README.md) (worker/coordinator/linear/commits/workspaces), [team.md](team.md), [delivery.md](delivery.md) | [index.md](index.md) (адресация агентов), [decisions/](decisions/README.md), [pitfalls.md](pitfalls.md), [templates/ticket.md](../templates/ticket.md) | эталонный код Git Control целиком |
| `delivery-reviewer` — ревью плана/результатов, очередь | [delivery.md](delivery.md), [process/linear.md](process/linear.md), [decisions/](decisions/README.md) | [reviews/](reviews/), [pitfalls.md](pitfalls.md) | код панели целиком |
| `researcher` — исследование без правок кода | [pitfalls.md](pitfalls.md) | [decisions/](decisions/README.md), [reviews/](reviews/), типы Orca, docs.sentry.io | — |
| `worker` — воркер кода в orca-воркспейсе | [process/worker.md](process/worker.md), [process/commits.md](process/commits.md), [pitfalls.md](pitfalls.md) | [process/linear.md](process/linear.md) (отчёт-комментарий), [verification.md](verification.md), [decisions/](decisions/README.md) | [process/coordinator.md](process/coordinator.md) (роль принимающей стороны) |

Код `kit/` (ядро панелей: компонент, store, query-обёртка, логгер/DevTools) и `panel/vendor/` (чужой код как есть) — контракт
в [decisions/0014-kit.md](decisions/0014-kit.md); правила границ — `tests/kit-boundary.test.mjs`, вендор правится только
`node tools/vendor.mjs`.

Спорный случай — читай обе обязательные колонки. Шаблон постановки тикета —
[templates/ticket.md](../templates/ticket.md); разметка Linear — [process/linear.md](process/linear.md).
Проверки после задач — [verification.md](verification.md). Ревью и ресёрчи —
[reviews/](reviews/), [research/](research/) (по прямому запросу).
