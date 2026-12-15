# Пшик · alpha-0.1

Учебная студенческая экономика PSH на локальной EVM-сети (chainId 734903). Сайт и Telegram используют общие кошельки и обращения. Fastify с TypeBox обслуживает API, PostgreSQL хранит прикладные данные, а Ganache хранит балансы и журнал операций. При первой регистрации учебный кошелёк получает 164 PSH. Выплату за участие подтверждает оператор.

## Запуск в Docker

```bash
cp .env.example .env
openssl rand -hex 32  # выполните три раза для независимых служебных токенов
```

Заполните `HACK_COIN_API_TOKEN`, `PSH_ARBITER_TOKEN` и `HACK_COIN_DEMO_ADMIN_TOKEN` отдельными случайными значениями. Для Telegram добавьте `TELEGRAM_BOT_TOKEN`. По умолчанию в `.env.example` указан `stub`, который даёт программную рекомендацию по подтверждённому табелю. Для диалога в «Помощи» выберите модель.

| `HACK_COIN_ARBITER` | Дополнительные параметры |
|---|---|
| `gigachat` | `GIGACHAT_CREDENTIALS`; корневой сертификат входит в сборку. |
| `cloudru` | `CLOUDRU_API_KEY`; модель задаётся `CLOUDRU_MODEL`. |
| `local` | Адрес сервера vLLM через `LOCAL_LLM_URL` с `/v1`, имя модели и, если нужен, `LOCAL_LLM_API_KEY`. Из Docker адрес должен быть доступен контейнеру арбитра. |

```bash
docker compose up -d --build                    # сайт и арбитр
docker compose --profile telegram up -d --build # также Telegram
docker compose logs -f pshik arbiter telegram
```

Сайт по умолчанию открывается на `http://127.0.0.1:4184`. Сначала создайте учебный кошелёк. Бот показывает баланс, историю и обращения для существующих привязок. Для новой привязки подготовлены таблицы PostgreSQL. Отправка и ввод кода появятся отдельно. В меню «Помощь» привязанный пользователь может задать вопрос арбитру или подать обращение.

Для выдачи прав оператору выполните `docker compose exec pshik node scripts/admin.mjs grant ЛОГИН` после регистрации этого аккаунта. Для спора о начислении участник отправляет подписанный табель, оператор подтверждает его в очереди арбитража и подтверждает выплату после рекомендации. Для споров по заказам и переводам доступны регистрация обращения и подсказки для участника.

## Локальный запуск без Docker

Требуются Node.js 24 LTS, Python 3.11+ и работающий PostgreSQL. Команда `python3 run_pshik.py init` создаёт локальный `.env.pshik` со служебными токенами. При необходимости задайте там `DATABASE_URL`, ключ модели и токен бота. Адрес PostgreSQL по умолчанию — `postgresql://pshik:pshik-dev@127.0.0.1:5432/pshik`. Можно запустить только базу через `docker compose up -d postgres` после настройки `.env` или использовать отдельный PostgreSQL.

```bash
python3 run_pshik.py            # сайт и арбитр
python3 run_pshik.py --telegram # также Telegram
python3 run_pshik.py admin ЛОГИН
```

Храните заполненные файлы настройки отдельно и передавайте их по приватному каналу. Шаблон можно использовать для нового стенда с чистыми данными.

## Хранилище и переход с JSON

При запуске сервер применяет [SQL-миграции](pshik/server/migrations/). Для существующей установки остановите старый сервер и сохраните вместе `kv.json` и `ledger/` из `PSH_LOCAL_DATA`. Запустите новый сервер с тем же каталогом и пустой базой. Он однократно импортирует аккаунты, табели, обращения, права и существующие Telegram-привязки. Ключи ролей и настройки цепочки переносятся в `chain-identity.json` в каталоге `PSH_LOCAL_DATA`. Для резервной копии новой установки нужны PostgreSQL, `chain-identity.json` и `ledger/`.

## REST API

| Метод и путь | Назначение |
|---|---|
| `GET /api/v1/wallet/balance?telegram_user_id=` | Баланс привязанного кошелька |
| `GET /api/v1/wallet/history?telegram_user_id=&limit=` | История и реквизиты операций |
| `GET /api/v1/reports?telegram_user_id=` | Статусы обращений |
| `POST /api/v1/reports` | Создать обращение с темой и номером или хешем операции |
| `POST /api/v1/links` | Путь прежней привязки. Возвращает `503 telegram_link_unavailable`. |
| `POST /api/v1/demo/arbiter/chat` | Диалог с арбитром по привязанному кошельку |
| `GET /api/v1/arbiter/cases` | Очередь подтверждённых табелей |
| `GET /api/v1/arbiter/cases/{id}` | Факты и ревизия дела |
| `POST /api/v1/arbiter/cases/{id}/recommendation` | Сохранить рекомендацию |

Служебные вызовы используют `Authorization: Bearer …`. Токен бота обслуживает кошелёк, обращения и диалог. Токен арбитра обслуживает очередь, рекомендации и внутренние вызовы Пшика к арбитру. Подробности в [контракте Telegram](docs/telegram-api.md).

## MCP (агент-интерфейс арбитра)

```bash
export HACK_COIN_API_URL=http://127.0.0.1:4184
export PSH_ARBITER_TOKEN=...
node pshik/scripts/mcp.mjs          # локальный stdio-сервер
```

В Docker запустите `docker compose --profile mcp run --rm -T mcp`. Инструменты доступны в порядке `list_cases` → `get_evidence` → `submit_recommendation`.

## Документация

- [Админка, магазин и схема PostgreSQL](docs/ADMIN_AND_STORE.md) — запуск, аудит API по ТЗ и варианты QR-отметки.
- [pshik/server/migrations/0000_initial.sql](pshik/server/migrations/0000_initial.sql) — рабочая схема PostgreSQL.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/TECHNICAL_SPEC.md](docs/TECHNICAL_SPEC.md) — устройство сайта/узла.
- [docs/ECONOMY.md](docs/ECONOMY.md), [docs/CONCEPT.md](docs/CONCEPT.md) — экономика и концепция.
- [docs/telegram-api.md](docs/telegram-api.md) — контракт бот↔Пшик.
- [pshik/ARBITER-SETUP.md](pshik/ARBITER-SETUP.md) — подключение арбитра и MCP.
- [pshik/network-kit/](pshik/network-kit/) — пилот Besu QBFT (chainId 734901, 4 валидатора).

## Тесты

```bash
(cd pshik && pnpm test)                 # контракт, сеть и посещаемость
PSH_TEST_DATABASE_URL=postgresql://pshik:pshik-dev@127.0.0.1:5432/pshik pnpm --dir pshik test
python3 -m unittest discover -s tests   # из корня проекта, бот, арбитр и REST
```

Интеграционный тест Fastify использует отдельную временную схему PostgreSQL. Для ручной установки Node-зависимостей выполните `pnpm --dir pshik install --frozen-lockfile` и `npm ci --prefix pshik/server`.
