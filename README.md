# Учебный арбитр «Пшик»

Сгенерируйте разные случайные ключи `HACK_COIN_API_TOKEN` для клиента и `HACK_COIN_DEMO_ADMIN_TOKEN` для оператора.
По умолчанию `HACK_COIN_ARBITER=stub`. Для GigaChat задайте режим `gigachat` и `GIGACHAT_CREDENTIALS`.
Сервис слушает `127.0.0.1:8080`. Учебные кошельки и решения хранятся в памяти процесса.

## Запуск

В виртуальном окружении Python 3.12 установите зависимости командой `python -m pip install -r requirements.txt`.
Задайте переменные из `.env.example` в окружении и выполните `python -m arbiter_demo`.
Проверка без внешних сервисов — `python -m unittest discover -s tests`.

Для Docker Compose скопируйте `.env.example` в `.env`, заполните ключи только этого модуля и выполните `docker compose up --build`.
