# ТЗ: Path-роутинг мостов `/bridges/*` (S-11 / S-12 / S-13)

**Дата:** 2026-12-25
**Статус:** готово к работе — объём и решения подтверждены владельцем
**Составлено по:** плану раскатки apps-service (P-01/T7) и ADR-001
**Связанные документы:**
- [ADR-001](./adr/ADR-001-bridge-path-routing.md) — path-маршруты мостов;
- [ADR-004](./adr/ADR-004-bridge-deployment-model.md) — модель деплоя мостов;
- [IMPLEMENTATION_WORKFLOW_2026-12.md](./IMPLEMENTATION_WORKFLOW_2026-12.md) и
  [IMPLEMENTATION_BACKLOG_2026-12.md](./IMPLEMENTATION_BACKLOG_2026-12.md) — задачи S-11/S-12/S-13;
- apps-service: `docs/plan/13-path-routing.md` (T1–T7) — платформенный `type: path`.

---

## 1. Контекст

Платформа (apps-service, ветка `platform-cli-v2`) реализовала штатный
`routing[].type: path`: маршруты рендерятся как `handle <path>/*` внутри site-блока
domain-маршрута того же манифеста (коммиты T1–T6, плюс review-фикс `21aa7c9`).
Раскатка на прод (T7/P-01) — merge всей ветки в `main` и обновление сервера.

**Жёсткий порядок:** код платформы (master + CLI) должен быть на сервере **до**
правке манифеста support. На старом коде неизвестный `type` ронял валидацию
всего манифеста; T3 добавил устойчивость (unknown type → warning + skip), но
порядок «платформа → манифест» сохраняется.

Сейчас на проде `/bridges/vk` (callback, health) и `/bridges/examurfu/tickets`
живут **ручной правкой** в сгенерированном
`_core/caddy/conf.d/support_help_openedu_urfu_ru.caddy`.
`CaddyManager.regenerate_all()` при каждом старте/рестарте master удаляет все
`*.caddy` без префикса `_` — ручные правки **уже терялись** (задокументированный
инцидент). Цель — сделать маршруты декларативными в `service.yml`.

## 2. Решения владельца (зафиксированы 2026-12-25)

| # | Вопрос | Решение |
| --- | --- | --- |
| D1 | Модель деплоя мостов (ADR-004) | **A — обычные сервисы compose без `profiles`**; ADR-004 перевести в `accepted`. P-07 (profiles в платформе) не делаем |
| D3 | Судьба `help.urfu.online` | **Оставить как есть.** Domain-маршрут на `support-zammad-web:3000` остаётся в `service.yml`: ни path-маршрутов, ни редиректа, ни удаления. Редирект при желании — на уровне DNS или отдельная задача |
| D4 | Окно раскатки платформы | **Простой допустим.** Порядок: аудит сервера → бэкапы → стоп → обновление (платформа + support) → старт → проверки. Не нужны zero-downtime трюки и восстановление ручного Caddy |
| — | Объём раскатки платформы | Вся ветка `platform-cli-v2` → `main` → прод |

## 3. Объём работ (support)

### S-11. Вынести `internal/zammad-outbound` за публичный префикс `/bridges/*`

**Проблема.** `bridges/shared/src/http.ts:135-138` регистрирует outbound-эндпоинт
и под префиксом (`${prefix}/internal/zammad-outbound`), и голый
(`/internal/zammad-outbound`). Публичный префикс `handle /bridges/<channel>/*`
проксирует **любой** путь под нему — включая
`/bridges/<channel>/internal/zammad-outbound`. При включении path-маршрутов
внутренний outbound-эндпоинт становится публичным (ADR-001 п.6).

**Что сделать.**
- Убрать регистрацию `${prefix}/internal/zammad-outbound` из
  `bridges/shared/src/http.ts` (либо вынести outbound на отдельный внутренний
  маршрут/порт — на выбор исполнителя; допустим самый простой вариант: остаётся
  только голый `/internal/zammad-outbound`, доступный по имени контейнера
  внутри `platform_network`).
- Проверить `bridges/examurfu/server.mjs` — есть ли там outbound-эндпоинт под
  публичным префиксом (у ExamUrFU целевой путь `/bridges/examurfu/tickets`).
- Обновить URL webhook'ов в Zammad (ручной шаг, задокументировать):
  `http://support-<channel>-bridge:8080/internal/zammad-outbound`
  (по имени контейнера, без выхода в интернет).
- Обновить `docs/CHANNELS_BRIDGES.md`, `docs/EXAMURFU.md`, `docs/DEPLOYMENT.md`.

**Критерии приёмки.**
- `POST /bridges/<channel>/internal/zammad-outbound` с внешнего hostname →
  404 (не обрабатывается).
- Внутренний webhook Zammad (голый путь по имени контейнера) работает.
- Unit-тесты маршрутов: публичные пути (health, webhook, tickets) живы;
  internal под префиксом — 404.

**Границы.** Не менять бизнес-логику доставки; не трогать секреты/query-параметры
(ужесточение — S-20, отдельная задача); не включать path-маршруты в `service.yml`
(это S-13).

### S-12. Мосты — обычные сервисы compose (ADR-004 A)

**Проблема.** `docker-compose.yml` объявляет `max-bridge` / `vk-bridge` /
`examurfu-bridge` через `profiles: ["max"] / ["vk"] / ["examurfu"]`. Платформа
деплоит как `docker compose ... up -d --remove-orphans` **без `--profile`** →
профильные мосты не попадают в активный набор, а `--remove-orphans` рискует их
удалить при каждом деплое support.

**Что сделать.**
- Убрать `profiles` у `max-bridge`, `vk-bridge`, `examurfu-bridge`
  (`docker-compose.yml`).
- Telegram-профиль **не трогаем** (удаление Telegram — отдельная задача S-01).
- Проверить зависимости (`redis`, `zammad-web`), healthcheck, лимиты, logging
  у трёх мостов (необходимое, без переписывания compose).
- Обновить инструкции/комментарии: `--profile max/vk/examurfu` больше не нужен,
  обычный `docker compose up -d` поднимает ядро и все три моста.

**Критерии приёмки.**
- `docker compose config --services` в default-режиме включает
  `max-bridge`, `vk-bridge`, `examurfu-bridge`;
- `docker compose config --quiet` успешен;
- в compose нет `profiles` у целевых трёх мостов;
- симуляция `up -d --remove-orphans` не удаляет мосты;
- `docs/CHANNELS_BRIDGES.md` / `docs/DEPLOYMENT.md` не требуют `--profile`.

**Границы.** Не удалять Telegram; не добавлять profiles в платформу (P-07 при
D1=B — отклонено решением D1=A); не менять path-маршруты (S-13).

### S-13. Path-маршруты `/bridges/*` в `service.yml`

**Что сделать.** Добавить три `routing`-записи в `service.yml` support:

| `path` | `domain` | Бэкенд |
| --- | --- | --- |
| `/bridges/max` | `help.openedu.urfu.ru` | `support-max-bridge:8080` |
| `/bridges/vk` | `help.openedu.urfu.ru` | `support-vk-bridge:8080` |
| `/bridges/examurfu` | `help.openedu.urfu.ru` | `support-examurfu-bridge:8080` |

Для каждой: `type: path`, `internal_port: 8080`,
`container_name: support-<name>-bridge` (имена контейнеров из compose:
`support-max-bridge`, `support-vk-bridge`, `support-examurfu-bridge`).

- `help.urfu.online` path-маршрутов **не получает** и остаётся domain-маршрутом
  (решение D3).
- Домен `help.openedu.urfu.ru` уже имеет domain-маршрут в этом же манифесте —
  требование `validate_path_routes` выполнено.
- Удалить из `service.yml` комментарий «Only domain routes are supported by this
  platform» (строки 23-24).
- Проверить `curl https://help.openedu.urfu.ru/bridges/vk` (голый путь без
  хвостового `/`): Caddy `handle /bridges/vk/*` его не матчит — зафиксировать
  поведение (404/fallback на Zammad) в доках; при необходимости `redir` добавляется
  **на стороне платформы**, не в support.
- После подтверждения на проде — убрать из `docs/EXAMURFU.md` и
  `docs/CHANNELS_BRIDGES.md` recovery-инструкции по ручной правке
  `conf.d/*.caddy`.

**Критерии приёмки.**
- Манифест валидируется платформой (валидаторы master/platform-cli);
- в сгенерированном `support_help_openedu_urfu_ru.caddy` присутствуют
  `handle /bridges/max/*`, `handle /bridges/vk/*`, `handle /bridges/examurfu/*`;
- `curl -i` на рабочие пути `/bridges/<channel>/...` идёт через платформенный Caddy
  на мост, а не на `zammad-web`;
- `docker compose config` успешен (после S-12);
- поведение голого `/bridges/<channel>` проверено/отражено;
- в доках нет обязательных ручных правок `conf.d/*.caddy` (после I2-подтверждения).

**Границы.** Не менять код платформы (P-01); не добавлять path на
`help.urfu.online`; не вводить поддомены; не менять URL webhook'ов внешних
сервисов (VK/Max/ExamUrFU) — они сохраняются.

### ADR-004: `proposed` → `accepted`

Зафиксировать в `docs/adr/ADR-004-bridge-deployment-model.md`: решение владельца —
вариант A (2026-12-25), P-07 отложен до появления потребности включать/выключать
каналы без деплоя.

### Документация (итоговая сверка)

- `docs/CHANNELS_BRIDGES.md` — маршруты через `service.yml` вместо ручного Caddy;
  webhook Zammad по имени контейнера; smoke-команды.
- `docs/EXAMURFU.md` — убрать recovery-секцию ручной правки Caddy (после I2).
- `docs/DEPLOYMENT.md` — `docker compose up -d` без `--profile`; чеклист
  `https://help.urfu.online` остаётся валидным (домен сохранён по D3).
- Устаревшие упоминания «platform cannot parse type path» (там, где ещё остались).

## 4. Вне объёма (явно)

- **S-07** — чистка `service.yml` от мёртвых полей (`resources`, `logging`,
  `dependencies`, `environment`, `hooks`, `notifications`, `maintainer`,
  `repository`); `help.urfu.online` в манифесте остаётся по D3. Отдельная задача.
- **S-08/S-09/S-10** — backup/restore-контракт, секреты.
- **S-14 и дальше** — labels/health/logging, мониторинг, безопасность (S-20…),
  Telegram-удаление (S-01).
- **P-02…P-06** — задачи apps-service (Kopia, сети, манифест-контракт, labels,
  rate-limit).
- Редирект-фича платформы для `help.urfu.online` (D3: DNS или потом).

## 5. Ограничения платформенного path-роутинга (из кода master)

Факты, которые должен учитывать исполнитель (источники:
`_core/master/app/services/discovery.py`, `_core/caddy/templates/domain.caddy.j2`
на ветке `platform-cli-v2` apps-service):

- `path` — `/prefix` без хвостового `/`; начинается с `/`;
- в манифесте обязателен `domain`-маршрут на тот же домен (осиротевшие не
  генерируются);
- дубли `(domain, path)` в пределах манифеста запрещены;
- вложенные path затеняют друг друга (first-match-wins) — в целевом наборе
  вложенности нет;
- `type: path` запрещён для `visibility: internal` (handle обходит IP-ограничения);
- path-маршруты **не проверяются** платформенным health-checker'ом;
- `handle` исполняется до fallback `reverse_proxy` — остальные запросы домена идут
  на Zammad, как и сейчас;
- неизвестный `type` маршрута — warning + skip маршрута, а не падение манифеста
  (устойчивость rollout'а);
- **`service.local.yml` deep-merge заменяет список `routing` целиком**: если на
  сервере у support есть `service.local.yml` с собственным `routing`, path-маршруты
  будут потеряны — проверить/дополнить (см. §7).

## 6. Состояние репозитория support

- `origin` = `https://github.com/urfu-online/support`, `main` = `6c9d259`.
- Локально ветка `docs/architecture-audit-2026-12` (3 коммита от `main`:
  `ae80451` аудит, `6df8ed6` backup/restore, `7ab2185` workflow + бэклог) —
  **не запушена**. Также `fix/improve-project-quality` (1 коммит, запушен).
- **Вопрос перед работой:** вливать `docs/architecture-audit-2026-12` в `main`
  первой (ADR/backlog-доки станут базой) или ветвиться от `main` и тащить ADR
  отдельно. Рекомендация: сначала `docs/architecture-audit-2026-12` → `main`,
  затем от свежего `main` ветка под S-11/S-12/S-13.

## 7. Порядок раскатки (окно D4; простой допустим)

> **Гейт (решение владельца, 2026-12-25):** ветка `platform-cli-v2` apps-service
> проверена и готова к PR (921 тест зелёный, baseline master зафиксирован,
> коммиты `f9da964..54d35a4`), но **PR платформы открывается только после** этой
> доработки support и **сверки** двух реализаций: пути/имена контейнеров/порт
> 8080, webhook URL Zammad после S-11, `service.local.yml` на сервере, поведение
> голого `/bridges/<channel>`, неизменность `help.urfu.online` (D3). Дублировано
> в apps-service `docs/plan/13-path-routing.md` (§ «Гейт PR платформы»).

Код support мержится в `main` **до** окна; платформа — тоже (P-01). В окне:

### Шаг 0. Аудит сервера (ничего не выключаем)

```bash
ssh <сервер>
cd /apps
git log --oneline -3 && git status                 # состояние платформы
docker ps --format "table {{.Names}}\t{{.Status}}" # master, caddy, support, мосты
ls -la _core/caddy/conf.d/                          # какие конфиги, где ручная правка
cat _core/caddy/conf.d/support_help_openedu_urfu_ru.caddy
ls services/public/support/service.local.yml        # есть ли override с routing?
cd services/public/support && git log --oneline -3 && git status
docker compose -f services/public/support/docker-compose.yml ps
```

Зафиксировать: текущий коммит платформы, список сервисов/контейнеров, содержимое
ручного `.caddy`, наличие `service.local.yml` (если есть — его `routing`
обязан содержать новые path-маршруты, иначе override срезает их), состояние
мостов (какие реально запущены: по аудиту — `vk`, `examurfu`).

### Шаг 1. Бэкапы

- `_core/master/master.db`;
- `services/` (включая `support/service.yml` и `service.local.yml`);
- `_core/caddy/conf.d/` (ручная правка VK/examurfu — на случай отката);
- `ops list` / `platform list` → `/tmp/services-before.txt`.

### Шаг 2. Стоп

Остановить master (+ при желании caddy; домен не обязателен для внутренней
проверки, но внешний smoke после старта проще на живом Caddy — остановка всего
контура допустима, простой согласован).

### Шаг 3. Обновление

- `/apps`: `git pull origin main` (платформа с path-роутингом);
- `services/public/support`: `git pull origin main` (S-11/S-12/S-13);
- `docker compose build` / `up -d` support (мосты без profiles, новый код S-11);
- `./restart_core.sh --build` (master + caddy).

### Шаг 4. Проверки

- `docker logs platform-master --tail 50` — нет warning'ов про unknown route
  type, манифест support обнаружен;
- `docker exec platform-master curl -s http://127.0.0.1:8000/healthz` (master больше не публикует 8001 на хост);
- в `_core/caddy/conf.d/support_help_openedu_urfu_ru.caddy` — три `handle /bridges/*`;
- `curl -sS https://help.openedu.urfu.ru/bridges/vk/health` и `/bridges/max/health` → мосты;
- `POST /bridges/examurfu/tickets` с `{}` → 400;
- `curl https://help.openedu.urfu.ru/bridges/vk/internal/zammad-outbound` → 404;
- голый `/bridges/vk` — поведение зафиксировано;
- дым: сообщение в мост → тикет в Zammad; ответ агента → сообщение в мост;
- `https://help.urfu.online` — как раньше (Zammad, domain-маршрут не тронут).

### Откат (при провале)

`git reset --hard <прежний коммит>` в обоих репозиториях → восстановление
`service.yml`/`service.local.yml`/`conf.d` из бэкапов → `./restart_core.sh`.

## 8. Критерии приёмки (общие)

1. `main` platforms-service и `main` support содержат свои изменения; на проде
   `/bridges/{max,vk,examurfu}/*` обслуживается платформенным Caddy из
   `service.yml`;
2. ручной `.caddy`-контур не нужен (регенерация не ломает мосты);
3. `/bridges/<channel>/internal/zammad-outbound` снаружи закрыт, внутри работает;
4. `platform deploy support` поднимает и не удаляет мосты (`--remove-orphans`);
5. `help.urfu.online` не изменился (D3);
6. ADR-004 — `accepted`;
7. Тесты/проверки из §3 (S-11, S-12, S-13) зелёные, документация синхронизирована.

## 9. Открытые вопросы

| # | Вопрос | Кому |
| --- | --- | --- |
| 1 | Вливать `docs/architecture-audit-2026-12` в `main` support первой? (рекомендация: да) | владелец |
| 2 | Есть ли на сервере `service.local.yml` у support и что в его `routing` | аудит шага 0 |
| 3 | Поведение голого `/bridges/vk` (без `/`): acceptable 404/fallback или нужен platform `redir` | smoke шага 4 |
| 4 | URL webhook'ов Zammad после S-11: обновить на `http://support-<channel>-bridge:8080/internal/zammad-outbound` (ручной шаг) | владелец/админ |