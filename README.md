# Orca Sentry

Плагин для [Orca](https://github.com/stablyai/orca): issues Sentry в правом сайдбаре и
в полноэкранном табе — список, стектрейс, теги, breadcrumbs, действия как в Sentry
(Resolve, Archive, Assign, Bookmark), несколько подключений (self-hosted и sentry.io),
уведомления о новых issues.

Статус: в разработке (MVP). Решения по форме — `.claude/docs/decisions/`, правила
работы агентов — `CLAUDE.md` и `.claude/docs/`.

## Разработка

```bash
node tools/build.mjs                                   # собрать панели
node --test 'tests/**/*.test.mjs' '.claude/hooks/*.test.mjs'
orca plugin validate .
orca plugin dev load . --approve <fingerprint>         # загрузить в Orca как dev-плагин
git config core.hooksPath .githooks                    # хук формата коммитов
```
