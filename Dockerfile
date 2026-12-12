FROM python:3.12-slim AS arbiter_demo

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements-ai.txt requirements.txt
RUN python -m pip install --no-cache-dir -r requirements.txt

COPY arbiter_demo/ arbiter_demo/
COPY tests/test_arbiter_demo.py tests/test_pshik_bridge.py tests/test_agents.py tests/test_parallel.py tests/test_policy_matrix.py tests/

USER 10001:10001
CMD ["python", "-m", "arbiter_demo"]

FROM python:3.12-slim AS tg_bot

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements-telegram.txt requirements.txt
COPY tg_bot/requirements-login.txt tg_bot/
RUN python -m pip install --no-cache-dir -r requirements.txt

COPY tg_bot/ tg_bot/
COPY tests/test_backend.py tests/test_handlers.py tests/test_tg*.py tests/

USER 10001:10001
CMD ["python", "-m", "tg_bot"]
