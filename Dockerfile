FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements.txt .
RUN python -m pip install --no-cache-dir -r requirements.txt

COPY arbiter_demo/ arbiter_demo/
COPY tests/*.py tests/

USER 10001:10001
CMD ["python", "-m", "arbiter_demo"]
