# МЕРДЖ · что и откуда взято в новой версии engine

Итог интеграции трёх веток (вариант 1): **база — `feture/ai_agent`**, в неё возвращены
**рабочий REST API и MCP из `engine`**, **бот из `tg_bot`** подключён к Пшику.
Все пути ниже — как они лежат в этом архиве (то есть в ветке `engine` после переноса).

## 1. Из `feture/ai_agent` (база, лейаут 02-local → pshik/)

| Что | Куда легло | Состояние |
|---|---|---|
| `02-local/web/` (v2-фронт: экраны, network.js с `appealFacts/appealReview`) | `pshik/web/` | как есть |
| `02-local/contracts/LeafEconomy.sol` | `pshik/contracts/` | как есть |
| `02-local/network/` (Ganache/QBFT старт) | `pshik/network/` | как есть |
| `02-local/network-kit/` (пилот Besu 734901, 4 валидатора) | `pshik/network-kit/` | как есть |
| `02-local/test/` (contract, network, local, attendance) | `pshik/test/` | как есть |
| `02-local/scripts/{compile,build,serve,browser-check,e2e}` | `pshik/scripts/` | как есть |
| `02-local/scripts/local.mjs` | `pshik/scripts/local.mjs` | **переписан** (см. п.4) |
| `02-local/ARBITER-SETUP.md`, `START.cmd`, `LICENSE`, `README.md`, `package.json`, `pnpm-*` | `pshik/` | как есть (README: одна правка про 127.0.0.1) |
| `02-local/docs/*.md` + `analytics.pdf`, `brandbook.pdf` | `docs/` | как есть |
| `arbiter_demo/` (app.py c `POST /internal/pshik/review`) | `arbiter_demo/` | **фикс токена** (см. п.5) |
| `tests/test_{backend,handlers,arbiter_demo,pshik_bridge}.py` | `tests/` | **2 файла поправлены** под новый токен |
| `Dockerfile` (python-образ), `.dockerignore`, `.gitignore`, `requirements.txt` | корень | как есть |
| `docs/telegram-api.md` | `docs/` | как есть |

В ai_agent **не было** `admin.mjs`, `integration.mjs`, `mcp.mjs` — они возвращены из engine.

## 2. Из веток `tg_bot` и `engine` (бот)

| Что | Куда легло | Состояние |
|---|---|---|
| `tg_bot/` — **версия из `engine`** (новее: команда `/link`, `backend.link_wallet`, POST `/links`) | `tg_bot/` | как есть |
| тесты бота `tests/test_{backend,handlers}.py` — из `engine` | `tests/` | как есть |
| контракт `docs/telegram-api.md` — из `tg_bot`/`ai_agent` | `docs/` | как есть |

Уточнение к первой версии архива: файлы бота в ветках **не совпадают** — бот из ветки
`tg_bot` старее и не умел `/link`, поэтому взят из `engine`.

## 3. Из старого `engine` (перенесено и переработано)

| Что было | Что стало |
|---|---|
| `pshik/scripts/integration.mjs` (REST `rest()` на ~190 строк + node:sqlite) | логика разбита: HTTP — `api.mjs`, бизнес-правила — `integration.mjs` (без БД) |
| `pshik/scripts/mcp.mjs` | `pshik/scripts/mcp.mjs` — перенесён, сверен с новым API |
| `run_pshik.py` | корень, как есть |
| `pshik/Dockerfile` (Node 24) | `pshik/Dockerfile`, как есть |
| `compose.pshik.yaml` (pull-воркер арбитра) | переделан: минимальный вариант без арбитра |

## 4. Новое в этой версии (файлы, написанные с нуля)

| Файл | Что делает |
|---|---|
| `pshik/scripts/store.js` | **Замена node:sqlite** («ублюдская sqlite»): KV поверх одного JSON-файла, атомарная запись, `transaction()` вместо BEGIN/COMMIT |
| `pshik/scripts/api.mjs` | Чистый маршрутизатор `/api/v1`: таблица эндпоинтов, Bearer-аутентификация, валидация, единые ошибки `{code}` |
| `pshik/scripts/integration.mjs` | Бизнес-логика (обращения, арбитраж, привязка TG, права) — чистый модуль без HTTP и БД |
| `pshik/scripts/local.mjs` | Переписан: store.js + api.mjs + push-арбитр + `PSH_LISTEN=0.0.0.0` для контейнера (иначе бот/арбитр не достучались бы в compose) |
| `pshik/scripts/admin.mjs` | Переписан на store.js (был node:sqlite) |
| `docs/ERD.md` | **ER-диаграмма** — та самая «erd скинь проще», которой не было ни в одной ветке (404 из README закрыты) |
| `compose.yaml` | Новая топология: pshik (хаб) + arbiter (push) + telegram→pshik + профиль `mcp` |
| `README.md`, `.env.example`, `package.json`, `МЕРДЖ.md` | Корень под интегрированную версию |

## 5. Исправленные баги из веток

1. **Токен push-арбитра (ai_agent):** `local.mjs` отправлял `PSH_ARBITER_TOKEN`, но
   `arbiter_demo/app.py` проверял `HACK_COIN_API_TOKEN` — любой push получал бы 401.
   Теперь у арбитра отдельный `arbiter_token` (`PSH_ARBITER_TOKEN`), три токена строго различны.
2. **Host-проверка (engine):** сервер жёстко требовал `Host: 127.0.0.1` — в compose бот
   ходит с `Host: pshik:4184` и получал бы 403. Теперь ограничение действует только
   локально (`PSH_LISTEN≠0.0.0.0`).
3. **README → 404:** ссылки на `docs/ERD.md` / `docs/telegram-api.md` вели в пустоту — файлы добавлены.
4. **Двойная модель арбитра устранена:** одна топология — push `/internal/pshik/review`;
   `/api/v1/arbiter/cases*` остались как очередь дел для MCP (не отдельный поллер).

## 6. Проверки перед сборкой архива

- `node --check` — все 10 файлов `pshik/scripts` без синтаксических ошибок.
- `python3 -m unittest discover -s tests` — **33 теста OK** (бот, арбитр, мост Пшик↔арбитр).
- `net.*` — все 13 методов, вызываемых из `local.mjs`, присутствуют в `web/js/network.js`.
- Требуемый рантайм: Node ≥22.13 (в Docker — node:24), Python 3.11+.

## 7. Правки после ревью (v2)

Исправлено то, что было сломано самим merge (унаследованное и отложенное командой
не трогалось: пустые `confirmed_minutes` в `appealFacts` — дизайн ai_agent «посещение
подтверждает платформа»; миграция старых данных — не требуется; ночной аудит — вне приоритета).

| # | Претензия ревью | Правка |
|---|---|---|
| 1 | В боте нет `/link`, сайт не выдаёт код | Бот заменён на версию из `engine` (`/link`, `backend.link_wallet`); в `local.mjs` возвращён RPC `telegramLink`; в экран «Поддержка» добавлена кнопка «Привязать Telegram» с одноразовым кодом на 10 минут |
| 2 | `caseAdmin` не подключён — табель не попадает в очередь | В `local.mjs` возвращён RPC `caseAdmin` (только для администратора), `operatorView` снова отдаёт `cases` (очередь с вариантами табелей); в кабинете появилась карточка «Очередь арбитража» и действия «Подтвердить табель» / «Выплатить» |
| 3 | Выплата без рекомендации арбитра, общий код оператора | Возвращена модель `engine`: доступ к `operator`/`operatorView`/`caseAdmin` — только по сессии администратора (`core.admin(owner)`, права через `admin.mjs`); прямой `operator settle` запрещён ответом «Подтвердите табель и получите рекомендацию арбитра», выплата идёт через `caseAdmin approve` с проверкой рекомендации в `integration.approve()` |
| 4 | Права из `admin.mjs` не подхватываются | `store.js` теперь сверяет кэш с mtime **и размером** `kv.json` при каждом обращении — выдача/отзыв прав отдельным процессом видны без перезапуска (проверено тестом) |
| 5 | Автозапуск зовёт несуществующий `pshik_worker` | `run_pshik.py` запускает `python -m arbiter_demo` (push-модель) с нужным набором токенов; в `.env.pshik` добавлен `HACK_COIN_DEMO_ADMIN_TOKEN` (обязателен арбитру) |

Проверки: `node --check` на всех скриптах и экранах; `python3 -m unittest discover -s tests` — 33 теста OK;
сквозной тест store.js (выдача/отзыв прав из «второго процесса» видны сразу); контракт бота сверён с `api.mjs`
(`Idempotency-Key`, тело `/links`, `ReportReceipt`/`LinkReceipt`).
