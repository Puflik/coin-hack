# Пшик · alpha-0.1

[Три агента, настройки и сквозной тест](docs/agents.md)

Учебная студенческая экономика PSH на локальной EVM-сети (chainId 734903). В альфе сайт и Telegram используют общие кошельки и обращения. Сайт хранит данные пилота в JSON-KV и журнале локальной сети. Арбитр объясняет операции и проверяет споры о начислениях. Выплату подтверждает оператор, сумму рассчитывает сервер.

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

Сайт по умолчанию открывается на `http://127.0.0.1:4184`. Сначала создайте учебный кошелёк. На сайте откройте «Поддержку», нажмите «Привязать Telegram» и отправьте боту `/link <код>` в личном чате. Код действителен 10 минут. Бот показывает баланс, историю и статус обращений. В меню «Помощь» можно задать вопрос арбитру или подать обращение. Статус можно посмотреть на сайте и по кнопке «Мои обращения». Автоматические уведомления о решении пока не предусмотрены.

Для выдачи прав оператору выполните `docker compose exec pshik node scripts/admin.mjs grant ЛОГИН` после регистрации этого аккаунта. Для спора о начислении участник отправляет подписанный табель, оператор подтверждает его в очереди арбитража и подтверждает выплату после рекомендации. Для споров по заказам и переводам доступны регистрация обращения и подсказки для участника.

## Локальный запуск без Docker

Требуются Node.js 24 LTS и Python 3.11+. Команда `python3 run_pshik.py init` создаёт локальный `.env.pshik` со служебными токенами. Добавьте ключ модели и токен бота при необходимости.

```bash
python3 run_pshik.py            # сайт и арбитр
python3 run_pshik.py --telegram # также Telegram
python3 run_pshik.py admin ЛОГИН
```

Храните заполненные файлы настройки отдельно и передавайте их по приватному каналу. Шаблон можно использовать для нового стенда с чистыми данными.

## REST API

| Метод и путь | Назначение |
|---|---|
| `GET /api/v1/wallet/balance?telegram_user_id=` | Баланс привязанного кошелька |
| `GET /api/v1/wallet/history?telegram_user_id=&limit=` | История и реквизиты операций |
| `GET /api/v1/reports?telegram_user_id=` | Статусы обращений |
| `POST /api/v1/reports` | Создать обращение с темой и номером или хешем операции |
| `POST /api/v1/links` | Привязка Telegram одноразовым кодом |
| `POST /api/v1/demo/arbiter/chat` | Диалог с арбитром по привязанному кошельку |
| `GET /api/v1/arbiter/cases` | Очередь подтверждённых табелей |
| `GET /api/v1/arbiter/cases/{id}` | Факты и ревизия дела |
| `POST /api/v1/arbiter/cases/{id}/recommendation` | Сохранить рекомендацию |

Служебные вызовы используют `Authorization: Bearer …`. Токен бота обслуживает кошелёк, обращения и диалог. При статусе `waiting_member` можно ответить в разделе «Мои обращения» на сайте или командой `/reply КОД ТЕКСТ` в Telegram. Подробности в [контракте Telegram](docs/telegram-api.md).

## MCP для трёх ролей

Для внешнего клиента запустите отдельный stdio-процесс на каждую роль. Выберите `issuer`, `auditor` или `arbiter` и передайте адаптеру только соответствующий секрет. Пример для эмитента с уже заданным секретом в окружении терминала.

```bash
export HACK_COIN_API_URL=http://127.0.0.1:4184
export PSH_MCP_ROLE=issuer
export PSH_MCP_TOKEN="${PSH_ISSUER_TOKEN:?Задайте ключ эмитента}"
node pshik/scripts/mcp.mjs
```

В Docker задайте `PSH_MCP_ROLE` и `PSH_MCP_TOKEN` для выбранного клиента и выполните `docker compose --profile mcp run --rm -T mcp`. Чтобы направить задания внешнему клиенту, включите соответствующую переменную `PSH_EXTERNAL_*` на сервере. [Настройка ролей и очередей](docs/agents.md) · [Схема и список инструментов](docs/ARCHITECTURE.md#mcp-в-серверной-альфе)

## Документация

- [docs/ERD.md](docs/ERD.md) — схема данных (сущности и связи).
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/TECHNICAL_SPEC.md](docs/TECHNICAL_SPEC.md) — устройство сайта/узла.
- [docs/ECONOMY.md](docs/ECONOMY.md), [docs/CONCEPT.md](docs/CONCEPT.md) — экономика и концепция.
- [docs/telegram-api.md](docs/telegram-api.md) — контракт бот↔Пшик.
- [pshik/ARBITER-SETUP.md](pshik/ARBITER-SETUP.md) — подключение арбитра и MCP.
- [pshik/network-kit/](pshik/network-kit/) — пилот Besu QBFT (chainId 734901, 4 валидатора).

## Тесты

```bash
(cd pshik && pnpm test)                 # контракт, сеть и локальный сервер
python3 -m unittest discover -s tests   # из корня проекта, бот, арбитр и REST
```
