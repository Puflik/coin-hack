# Учебный арбитр «Пшик»

Сгенерируйте разные случайные ключи `HACK_COIN_API_TOKEN` для клиента и `HACK_COIN_DEMO_ADMIN_TOKEN` для оператора.
По умолчанию `HACK_COIN_ARBITER=stub`. Для GigaChat задайте режим `gigachat` и `GIGACHAT_CREDENTIALS`.
Сервис слушает `127.0.0.1:8080`. Учебные кошельки и решения хранятся в памяти процесса.

Для внутренних методов `/internal/pshik/` задайте отдельный `PSH_ARBITER_TOKEN` длиной от 32 символов.
В режиме `local` укажите `LOCAL_LLM_URL` с путём `/v1` и `LOCAL_LLM_MODEL`. Для режима `cloudru` укажите `CLOUDRU_API_KEY`.

## Три агента

Эмитент проверяет роль участника, аудитор сверяет данные о начислениях, арбитр разбирает обращения.
Проверка с локальной моделью и синтетическими данными — `python tests/check_local_agents.py --url http://127.0.0.1:8081/v1 --model local`.
Вспомогательные модули для внешнего Node.js-процесса лежат в `arbiter_demo/js/`. Их тесты запускаются из корня ветки командой `node --test tests/js/*.test.mjs` (Node.js 22).

Параллелизм, длина очереди и лимит запросов в минуту задаются отдельно для `LOCAL_LLM`, `GIGACHAT` и `CLOUDRU` по образцу из `.env.example`.
Для резервного локального провайдера задайте `LOCAL_LLM_FALLBACK_URL` и модель.
Параметры замера производительности — `python tests/measure_agents.py --help`.

## Запуск

В виртуальном окружении Python 3.12 установите зависимости командой `python -m pip install -r requirements.txt`.
Задайте переменные из `.env.example` в окружении и выполните `python -m arbiter_demo`.
Проверка без внешних сервисов — `python -m unittest discover -s tests`.

Для Docker Compose скопируйте `.env.example` в `.env`, заполните ключи только этого модуля и выполните `docker compose up --build`.
