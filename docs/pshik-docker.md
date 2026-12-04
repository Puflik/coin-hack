# Пшик в Docker

Из корня репозитория выполните команды. Первая создаёт локальный `.env.pshik` с двумя разными служебными ключами. Также можно заполнить этот файл вручную. Для `HACK_COIN_API_TOKEN` и `PSH_ARBITER_TOKEN` используйте отдельные случайные значения длиной от 32 символов.

```sh
python run_pshik.py init
docker compose --env-file .env.pshik -f compose.pshik.yaml up --build -d
```

Сайт откроется по адресу [127.0.0.1:4184](http://127.0.0.1:4184). Если на этом порту уже работает локальный Пшик, остановите его перед запуском Docker. Docker хранит собственные аккаунты, обращения и цепочку в томе `pshik_data`. После обычного `down` и `up` данные сохраняются.

### Администратор

Зарегистрируйте отдельный аккаунт на сайте. Из корня репозитория выполните команду, подставив зарегистрированный логин.

```sh
docker compose --env-file .env.pshik -f compose.pshik.yaml exec pshik node scripts/admin.mjs grant LOGIN
```

Войдите под этим аккаунтом, чтобы открыть кабинет администратора. Арбитр Антона получает подтверждённый табель и сохраняет рекомендацию. Администратор читает её и подтверждает выплату.

### Telegram и GigaChat

Для Telegram добавьте `TELEGRAM_BOT_TOKEN` в `.env.pshik` и запустите Compose с профилем бота.

```sh
docker compose --env-file .env.pshik -f compose.pshik.yaml --profile telegram up --build -d
```

Для GigaChat укажите `HACK_COIN_ARBITER=gigachat` и заполните `GIGACHAT_CREDENTIALS`. По умолчанию используется StubArbiter Антона.

### MCP

В MCP-клиенте укажите команду `docker` и следующие аргументы. Рабочей папкой должен быть корень репозитория. `-T` отключает псевдотерминал для передачи JSON-RPC по stdio.

```text
compose --env-file .env.pshik -f compose.pshik.yaml exec -T pshik node scripts/mcp.mjs
```

Альтернативный локальный запуск и маршруты HTTP описаны в [инструкции для команды](pshik-start.md).
