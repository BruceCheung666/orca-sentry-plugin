<img src="assets/icon.png" width="96" alt="">

# Sentry Issues for Orca

[English](README.md) · **Русский**

Issues [Sentry](https://sentry.io) прямо в [Orca](https://github.com/stablyai/orca): список в правом сайдбаре,
полноэкранный таб с деталями и привычные действия — Resolve, Archive, Assign, Bookmark.

> **Неофициальный плагин: не связан с Sentry (Functional Software, Inc.) и не одобрен ею.**
> «Sentry» — товарный знак владельца; здесь название лишь указывает, к какому сервису подключается плагин. Логотипы и
> брендовые элементы Sentry не используются. Плагин работает с публичным REST API Sentry по токену, который создаёте вы.

![Список issues и карточка в сайдбаре, тёмная тема](assets/screenshots/sidebar-dark.png)

## Возможности

- Список issues с поиском на синтаксисе Sentry, фильтрами по проекту и окружению, периодом, сортировкой и пагинацией.
- Карточка issue: график событий и пользователей, распределение тегов, стектрейс с контекстом кода (переход к файлу в
  текущем workspace), теги, breadcrumbs, запрос, контексты, пользователь и релиз; переключение между событиями issue.
- Действия как в Sentry: Resolve (в том числе «в следующем релизе»), Unresolve, Archive, Assign (участник, команда, «мне»),
  Bookmark, Mark as seen. Недоступные токену действия отключены с подсказкой, какого разрешения не хватает.
- Несколько подключений: self-hosted Sentry (24.x и новее) и sentry.io (в том числе региональные хосты).
- Уведомления о новых unresolved issues активного подключения (опрос раз в 3 минуты; отключаются в настройках плагина).
- Полноэкранный таб (команда **Sentry: open tab**), светлая и тёмная тема, интерфейс на английском и русском.

## Установка

Нужен Orca **1.4.291** или новее. Ставьте релиз — в теге `vX.Y.Z` лежат собранные страницы панели, которых нет в `main`:

```bash
orca plugin install mrakofff/orca-sentry-plugin            # последний тег vX.Y.Z; Orca покажет запрашиваемый доступ
orca plugin install mrakofff/orca-sentry-plugin@v0.1.0     # конкретный релиз
```

Для разработки: `bun install && node tools/build.mjs`, затем `orca plugin dev load . --approve <fingerprint>`.

## Подключение

Создайте в Sentry **Personal Token** (`sntryu_…`; Organization Token `sntrys_…` читать issues не умеет) и добавьте
подключение: URL Sentry, slug организации, токен. Кнопка **Test** покажет организацию, пользователя и scopes токена.
Какие разрешения выбрать при создании токена:

| Раздел формы  | Выбрать      | Scope         | Что даёт плагину                                                |
| ------------- | ------------ | ------------- | --------------------------------------------------------------- |
| Issue & Event | Read         | `event:read`  | список issues, события, стектрейсы, теги, breadcrumbs *         |
| Issue & Event | Read & Write | `event:write` | Resolve, Archive, Unresolve, Assign, Bookmark, Mark as seen     |
| Organization  | Read         | `org:read`    | проверка подключения, данные организации *                      |
| Project       | Read         | `project:read`| фильтр и названия проектов *                                    |
| Member        | Read         | `member:read` | список участников для Assign                                    |
| Team          | Read         | `team:read`   | Assign на команду                                               |

\* обязательны. «Assign to me» работает только с Personal Token.

## Приватность и безопасность

- Токен хранится только в системном keyring (`secrets:own`): не попадает в storage, настройки, файлы и логи и не
  передаётся в панель.
- Телеметрии нет. Сеть — только запросы на URL ваших подключений.
- Текст из Sentry (заголовки, теги, breadcrumbs) показывается как текст, не как HTML.

## Capabilities

| Capability           | Зачем                                                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `workspace:read`     | Найти текущий workspace: открыть таб и файл из стектрейса.                                                             |
| `workspace:write`    | Файл-маркер `Sentry.sentry` в корне workspace: Orca открывает кастомный редактор (таб) только файлом. Файл добавляется в локальный `.git/info/exclude`, в `git status` его нет. |
| `notifications:show` | Уведомления о новых issues.                                                                                            |
| `storage:own`        | Список подключений и уже показанные issues (без секретов).                                                             |
| `secrets:own`        | Токены Sentry в OS keyring.                                                                                            |
| `settings:own`       | Настройка `Notify about new issues`.                                                                                   |

## Ограничения

Таб требует локального workspace; уведомления — опрос (до ~3 минут задержки), при лимите Sentry (`429`) опрос
приостанавливается; self-hosted старше 24.x не поддерживается; Discover, Performance, Replays и алерты вне объёма.

## Лицензия

[MIT](LICENSE) © 2026 Andrei Mrakoff
