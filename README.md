# Пшик · engine (интегрированная версия)

Учебная студенческая экономика PSH на локальной EVM-сети (chainId 734903),
контракт `pshik/contracts/LeafEconomy.sol`. Ветка — результат интеграции трёх
направлений: сайт/узел из `feture/ai_agent`, публичный REST API и MCP из `engine`,
Telegram-бот из `tg_bot`. Что откуда взято — см. [МЕРДЖ.md](МЕРДЖ.md).

## Архитектура (одна топология)

```
сайт/узел (pshik, Node 24) ──▶ REST API /api/v1 ──▶ JSON-KV (kv.json вместо node:sqlite)
        │  /api (JSON-RPC сайта)      │ реальные балансы из блокчейна
        │                             ├──────────────▶ Telegram-бот (tg_bot)
        ▼ push (POST /internal/pshik/review)
Арбитр (arbiter_demo, stub/GigaChat) ◀── MCP-сервер: list_cases / get_evidence / submit_recommendation
```

- **Пшик** — источник данных: балансы, история, обращения, дела арбитра.
- **Арбитр** — отдельный сервис; Пшик сам отправляет ему факты спора (push-модель).
- **MCP** — агент-интерфейс к очереди дел арбитра через API Пшика.
- **Бот** подключается к Пшику и показывает настоящие кошельки, а не демо-заглушки.

## Быстрый старт

### Локально (Node 24 + Python 3.11+)

```bash
python3 run_pshik.py            # генерирует .env.pshik и запускает всё
python3 run_pshik.py --telegram # то же с ботом
python3 run_pshik.py admin LOGIN # выдать права оператора
```

Или по частям:

```bash
cd pshik && pnpm install --frozen-lockfile && pnpm start   # сайт+узел+API на http://127.0.0.1:4184
HACK_COIN_ARBITER=stub python3 -m arbiter_demo             # арбитр на :8080
TELEGRAM_BOT_TOKEN=... HACK_COIN_BACKEND=http HACK_COIN_API_URL=http://127.0.0.1:4184 python3 -m tg_bot
```

### Docker

```bash
cp .env.example .env  # заполнить токены (HACK_COIN_API_TOKEN, PSH_ARBITER_TOKEN — разные, ≥32 символов)
docker compose up -d --build                 # ядро + арбитр
docker compose --profile telegram up -d      # + бот
docker compose --profile mcp run mcp         # MCP-сервер (stdio) для агент-фреймворка
```

## REST API `/api/v1` (Bearer-токены)

| Метод и путь | Токен | Назначение |
|---|---|---|
| `GET /api/v1/wallet/balance?telegram_user_id=` | бота | баланс привязанного кошелька |
| `GET /api/v1/wallet/history?telegram_user_id=&limit=` | бота | история операций |
| `GET /api/v1/reports?telegram_user_id=` | бота | мои обращения |
| `POST /api/v1/reports` `{telegram_user_id, chat_id, text}` | бота | создать обращение |
| `POST /api/v1/links` `{telegram_user_id, chat_id, code}` | бота | привязка Telegram |
| `POST /api/v1/demo/arbiter/chat` | бота | диалог с арбитром (прокси в arbiter) |
| `GET /api/v1/arbiter/cases` | арбитра | очередь подтверждённых табелей |
| `GET /api/v1/arbiter/cases/{id}` | арбитра | факты дела |
| `POST /api/v1/arbiter/cases/{id}/recommendation` | арбитра | сохранить рекомендацию |

Ошибки — `{code: ...}`; авторизация — `Authorization: Bearer ...`; контракты описаны в
[docs/telegram-api.md](docs/telegram-api.md) и [docs/ERD.md](docs/ERD.md).

Привязка Telegram: сайт → «Поддержка» → «Привязать Telegram» выдаёт одноразовый код
(живёт 10 минут); в боте отправьте `/link <код>` в личный чат.

## MCP (агент-интерфейс арбитра)

```bash
export HACK_COIN_API_URL=http://127.0.0.1:4184
export PSH_ARBITER_TOKEN=...
node pshik/scripts/mcp.mjs          # stdio-сервер: tools/list, tools/call
```

Инструменты: `list_cases` → `get_evidence` → `submit_recommendation`.

## Документация

- [docs/ERD.md](docs/ERD.md) — схема данных (сущности и связи).
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/TECHNICAL_SPEC.md](docs/TECHNICAL_SPEC.md) — устройство сайта/узла.
- [docs/ECONOMY.md](docs/ECONOMY.md), [docs/CONCEPT.md](docs/CONCEPT.md) — экономика и концепция.
- [docs/telegram-api.md](docs/telegram-api.md) — контракт бот↔Пшик.
- [pshik/ARBITER-SETUP.md](pshik/ARBITER-SETUP.md) — подключение арбитра и MCP.
- [pshik/network-kit/](pshik/network-kit/) — пилот Besu QBFT (chainId 734901, 4 валидатора).

## Тесты

```bash
cd pshik && pnpm test          # контракт, сеть, локальный сервер (Node 24)
python3 -m unittest discover -s tests   # бот, арбитр, мост Пшик↔арбитр (33 теста)
```
