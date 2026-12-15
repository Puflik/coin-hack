FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements.txt .
COPY tg_bot/requirements-login.txt tg_bot/
RUN python -m pip install --no-cache-dir -r requirements.txt

COPY arbiter_demo/*.py arbiter_demo/russian_trusted_root_ca.pem arbiter_demo/
COPY tg_bot/*.py tg_bot/
COPY tests/*.py tests/

USER 10001:10001
CMD ["python", "-m", "arbiter_demo"]
