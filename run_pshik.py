"""Local team launcher; Python 3.11+ and Node.js 24 LTS."""
import argparse
import os
from pathlib import Path
import secrets
import shutil
import signal
import subprocess
import sys
import time
import venv

ROOT = Path(__file__).resolve().parent
SITE = ROOT / "pshik"
CONFIG = ROOT / ".env.pshik"
VENV = ROOT / ".venv"


def settings():
    if not CONFIG.exists():
        fd = os.open(CONFIG, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            file.write(f"HACK_COIN_API_TOKEN={secrets.token_hex(32)}\nPSH_ARBITER_TOKEN={secrets.token_hex(32)}\n"
                       f"HACK_COIN_DEMO_ADMIN_TOKEN={secrets.token_hex(32)}\n"
                       "HACK_COIN_ARBITER=stub\nTELEGRAM_BOT_TOKEN=\nGIGACHAT_CREDENTIALS=\n")
    env = dict(os.environ)
    for line in CONFIG.read_text(encoding="utf-8-sig").splitlines():
        if line.strip() and not line.startswith("#"):
            key, value = line.split("=", 1)
            env.setdefault(key.strip(), value.strip())
    env.setdefault("HACK_COIN_API_URL", "http://127.0.0.1:" + env.get("PORT", "4184"))
    env.setdefault("PSH_ARBITER_URL", "http://127.0.0.1:8080")
    env.setdefault("DATABASE_URL", "postgresql://pshik:pshik-dev@127.0.0.1:5432/pshik")
    return env


def run():
    parser = argparse.ArgumentParser(description="Сайт, арбитр и Telegram для Пшика")
    parser.add_argument("command", nargs="?", choices=("start", "init", "admin", "revoke"), default="start")
    parser.add_argument("login", nargs="?")
    parser.add_argument("--telegram", action="store_true")
    args = parser.parse_args()
    env = settings()
    if args.command == "init":
        print(f"Файл подключения готов: {CONFIG}")
        return
    node = shutil.which("node")
    if not node:
        raise SystemExit("Для запуска установите Node.js 24 LTS.")
    if not (SITE / "node_modules" / "ganache" / "package.json").exists():
        pnpm = shutil.which("pnpm")
        npx = shutil.which("npx")
        if not (pnpm or npx):
            raise SystemExit("Установите pnpm 10 или npm вместе с Node.js.")
        runner = [pnpm] if pnpm else [npx, "--yes", "pnpm@10.12.1"]
        subprocess.run([*runner, "install", "--frozen-lockfile"], cwd=SITE, check=True)
    if not (SITE / "server" / "node_modules" / "fastify" / "package.json").exists():
        npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
        if not npm:
            raise SystemExit("Установите npm для зависимостей Fastify.")
        subprocess.run([npm, "install", "--prefix", "server", "--no-audit", "--no-fund"], cwd=SITE, check=True)
    if args.command in ("admin", "revoke"):
        if not args.login:
            parser.error("Укажите зарегистрированный логин")
        subprocess.run([node, "scripts/admin.mjs", "grant" if args.command == "admin" else "revoke", args.login],
                       cwd=SITE, env=env, check=True)
        return
    if args.telegram and not env.get("TELEGRAM_BOT_TOKEN"):
        raise SystemExit("Добавьте TELEGRAM_BOT_TOKEN в .env.pshik перед запуском --telegram.")
    py = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if not py.exists():
        venv.EnvBuilder(with_pip=True).create(VENV)
    marker = VENV / "pshik-requirements"
    reqs = (ROOT / "requirements.txt").read_bytes()
    if not marker.exists() or marker.read_bytes() != reqs:
        subprocess.run([str(py), "-m", "pip", "install", "-r", "requirements.txt"], cwd=ROOT, check=True)
        marker.write_bytes(reqs)
    subprocess.run([node, "scripts/build.mjs"], cwd=SITE, check=True)
    def scoped(*allowed):
        hidden = {"PSH_ARBITER_TOKEN", "HACK_COIN_API_TOKEN", "HACK_COIN_DEMO_ADMIN_TOKEN", "TELEGRAM_BOT_TOKEN", "GIGACHAT_CREDENTIALS", "LOCAL_LLM_API_KEY", "CLOUDRU_API_KEY"}
        return {k:v for k,v in env.items() if k not in hidden or k in allowed}
    jobs = []
    def stop(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, stop)
    try:
        jobs.append(subprocess.Popen([node, "scripts/local.mjs"], cwd=SITE, env=scoped("HACK_COIN_API_TOKEN","PSH_ARBITER_TOKEN")))
        jobs.append(subprocess.Popen([str(py), "-m", "arbiter_demo"], cwd=ROOT,
                                     env=scoped("PSH_ARBITER_TOKEN", "HACK_COIN_API_TOKEN", "HACK_COIN_DEMO_ADMIN_TOKEN", "GIGACHAT_CREDENTIALS", "LOCAL_LLM_API_KEY", "CLOUDRU_API_KEY")))
        if args.telegram:
            bot = scoped("HACK_COIN_API_TOKEN","TELEGRAM_BOT_TOKEN")
            bot.update(HACK_COIN_BACKEND="pshik", HACK_COIN_DEMO_CASES="0", HACK_COIN_API_TIMEOUT="40")
            jobs.append(subprocess.Popen([str(py), "-m", "tg_bot"], cwd=ROOT, env=bot))
        while all(p.poll() is None for p in jobs):
            time.sleep(.5)
        raise SystemExit("Один из процессов остановлен. Проверьте сообщения выше и доступность порта.")
    except KeyboardInterrupt:
        pass
    finally:
        for p in jobs:
            if p.poll() is None:
                p.terminate()
        for p in jobs:
            p.wait()


if __name__ == "__main__":
    run()

