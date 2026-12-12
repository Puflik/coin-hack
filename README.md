# «Пшик» · Telegram и ИИ

В этой ветке два самостоятельных процесса и их совместные тесты. Узел альфы подключается отдельно.

## Проверка без настоящих сообщений

В виртуальном окружении Python 3.12 и с Node.js 22 выполните из корня ветки

```bash
python -m pip install -r requirements.txt
python -m unittest discover -s tests
node --test tests/js/*.test.mjs
```

Тесты в `tests/test_telegram_arbiter.py` отправляют события через тестовый транспорт бота на временный HTTP-сервер арбитра.

## Демо в Docker Compose

Скопируйте `.env.example` в `.env`, задайте разные `HACK_COIN_API_TOKEN` и `HACK_COIN_DEMO_ADMIN_TOKEN`.
Для запуска только арбитра используйте `docker compose up --build arbiter_demo`.
Для совместного запуска укажите токен тестового бота `TELEGRAM_BOT_TOKEN` и выполните `docker compose up --build`.
При этом начнётся настоящий polling Telegram. Остановите другие процессы с тем же токеном.
Compose подключает бота к учебному арбитру в режиме `http`. У каждого контейнера свой набор ключей.

## Отдельный запуск

Экспортируйте переменные нужного процесса и запустите `python -m arbiter_demo` или `python -m tg_bot`.
При совместном запуске на хосте задайте боту `HACK_COIN_API_URL=http://127.0.0.1:8080`.
Для подключения к внешнему узлу вместо демо используйте режим `pshik` и его служебный ключ.
См. [контракт](docs/telegram-api.md) и [настройку Telegram Login](docs/telegram-login-setup.md).


Для внутренних методов `/internal/pshik/` задайте отдельный `PSH_ARBITER_TOKEN` длиной от 32 символов.
Для `HACK_COIN_ARBITER` по умолчанию используется `stub`. В режиме `local` укажите `LOCAL_LLM_URL` с путём `/v1` и `LOCAL_LLM_MODEL`. Для режима `cloudru` укажите `CLOUDRU_API_KEY`.

## Три агента

Эмитент проверяет роль участника, аудитор сверяет данные о начислениях, арбитр разбирает обращения.
Проверка с локальной моделью и синтетическими данными — `python tests/check_local_agents.py --url http://127.0.0.1:8081/v1 --model local`.
Вспомогательные модули для внешнего Node.js-процесса лежат в `arbiter_demo/js/`. Их тесты запускаются из корня ветки командой `node --test tests/js/*.test.mjs` (Node.js 22).

Параллелизм, длина очереди и лимит запросов в минуту задаются отдельно для `LOCAL_LLM`, `GIGACHAT` и `CLOUDRU` по образцу из `.env.example`.
Для резервного локального провайдера задайте `LOCAL_LLM_FALLBACK_URL` и модель.
Параметры замера производительности — `python tests/measure_agents.py --help`.
