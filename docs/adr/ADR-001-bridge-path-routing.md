# ADR-001: Path-маршруты мостов на `help.openedu.urfu.ru`

## Статус

`accepted`

## Контекст

- Мосты Max / VK / ExamUrFU (Telegram в целевую конфигурацию не входит) принимают внешние
  webhook/HTTP-запросы по путям `/bridges/<channel>/*` на домене `help.openedu.urfu.ru`.
- Сейчас на проде эти пути живут вручную в сгенерированном Caddy-конфиге
  (`conf.d/support_help_openedu_urfu_ru.caddy`), а `CaddyManager.regenerate_all()`
  удаляет все `*.caddy` без префикса `_` при каждом рестарте master. Ручные правки
  теряются (это уже происходило в проде).
- В текущей ветке `apps-service` (`platform-cli-v2`, коммиты `59a87cb` … `04f7847`)
  реализован штатный `routing[].type: path`: `handle <path>/*` внутри site-блока
  домена, см. `apps-service/docs/plan/13-path-routing.md`. В `main` и на проде этого
  ещё нет; план T7 требует сначала выкатить платформу, затем править манифест.
- `help.urfu.online` не должен получать path-маршруты: Zammad не работает с двумя
  доменами одновременно; целевой домен — `help.openedu.urfu.ru`.

## Решение

1. После раскатки платформы с поддержкой `type: path` добавить в `service.yml`
   support path-маршруты на `help.openedu.urfu.ru`:
   - `/bridges/max` → `support-max-bridge:8080`
   - `/bridges/vk` → `support-vk-bridge:8080`
   - `/bridges/examurfu` → `support-examurfu-bridge:8080`
   (для каждого — `type: path`, `domain: help.openedu.urfu.ru`, `path: /bridges/<name>`,
   `internal_port: 8080`, `container_name: support-<name>-bridge`).
2. Раскатка строго в порядке: платформа (path-роутинг в `main`/прод) → манифест
   support → проверка `/bridges/*` → удаление ручных правок Caddy и ручных
   recovery-инструкций из `docs/EXAMURFU.md` / `docs/CHANNELS_BRIDGES.md`.
3. Отдельные поддомены под мосты и per-site import не вводим: path-роутинг
   сохраняет существующие URL (webhook'и Max/VK/ExamUrFU перенастраивать не нужно).
4. На `help.urfu.online` path-маршруты не добавляем.
5. Учесть ограничения платформенного path-роутинга:
   - обязателен `domain`-маршрут на тот же домен в этом же манифесте;
   - `path` — `/prefix` без хвостового `/`;
   - вложенные path-маршруты затеняют друг друга (first-match-wins) — не допускать;
   - path-маршруты не попадают в health-check платформы;
   - path-маршруты обходят `internal_only` и становятся публичными;
   - `/bridges/<channel>` без хвостового `/` не матчится `handle /bridges/<channel>/*`
     (при необходимости отдельный `redir` на стороне платформы).
6. Так как публичный префикс `/bridges/<channel>/*` открывает и
   `/bridges/<channel>/internal/zammad-outbound`, не выставлять этот внутренний
   endpoint наружу: убрать его из префиксного HTTP-приложения либо требовать
   обязательный секрет и не использовать query-параметр. Внутренний webhook из
   Zammad должен ходить по имени контейнера внутри `platform_network`.

## Альтернативы

1. **Ручные правки сгенерированного Caddy + per-site import.**
   Отклонено: правки теряются при `regenerate_all()`, конфигурация не версионируется,
   восстановление после регенерации — ручная операция (уже инцидент в проде).
2. **Отдельные поддомены под каждый мост (`vk-bridge.apps...` / `max...`).**
   Отклонено: меняются публичные URL webhook'ов (перенастройка Max/VK/ExamUrFU),
   нужны отдельные DNS/сертификаты; не требуется по постановке.
3. **Path-роутинг вручную в Caddy + перенос в `service.yml` позже.**
   Отклонено: тот же костыль, что и вариант 1; цель — «как сейчас, но не на костылях».

## Последствия

- **Положительные:** маршруты `/bridges/*` становятся декларативными и
  воспроизводимыми из `service.yml`; регенерация Caddy больше не ломает мосты;
  единый источник истины для доменов и путей.
- **Отрицательные:** до раскатки платформы сохраняется ручной Caddy-контур;
  path-маршруты не покрываются платформенным health-check; публичный префикс
  требует отдельной защиты внутреннего outbound-endpoint'а.
- **Нейтральные:** `service.yml` support после раскатки должен обновиться;
  `service.local.yml` при локальной проверке path-маршрутов нужно дополнять
  вручную (deep-merge заменяет список `routing` целиком).
