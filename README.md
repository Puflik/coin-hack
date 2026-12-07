# Telegram-бот «Пшик»

Укажите `TELEGRAM_BOT_TOKEN`. В режиме `HACK_COIN_BACKEND=stub` бот работает с учебными данными.
Для отдельного демо-сервиса задайте `HACK_COIN_BACKEND=http`, адрес `HACK_COIN_API_URL` и служебный ключ `HACK_COIN_API_TOKEN`.

Для узла «Пшик» выберите `HACK_COIN_BACKEND=pshik`. [HTTP-контракт](docs/telegram-api.md) описывает обмен с внешним сервером.
Доступность ответов на уточнения, возражений и сведений о мероприятиях зависит от версии API.

## Запуск

В виртуальном окружении Python 3.12 установите зависимости командой `python -m pip install -r requirements.txt`.
Задайте переменные из `.env.example` в окружении и выполните `python -m tg_bot`.
Проверка без внешних сервисов — `python -m unittest discover -s tests`.

Для Docker Compose скопируйте `.env.example` в `.env`, заполните ключи только этого модуля и выполните `docker compose up --build`.
