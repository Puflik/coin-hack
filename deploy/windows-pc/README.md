# Existing Windows PC deployment

These scripts describe the current PC installation, not a general installer. They expect `release-dec18`, `.venv`, `logs`, `chat-private`, PostgreSQL 17 and a pre-existing Ganache chain under the deployment root. Review paths, TLS forwarding and scheduled tasks before use on another computer. Only one Telegram polling instance may run for a bot.

Copy `runtime.env.example` to `runtime.env` beside the scripts and set the real values locally. Keep all tokens distinct and outside Git. Each service loads only its required values. The model launcher writes the local model key to `chat-private/model.key` because llama-server consumes an API key file. Restrict access to both files and backups to the service account.

`service.ps1` runs Fastify or Telegram, `worker17.ps1` runs one agent role, and `chat-pc.ps1` runs Qwen or its chat adapter. `chat-pc.py` serves the adapter. The live PC keeps these scripts in `%USERPROFILE%\pshik-main-tailnet`, alongside its existing runtime data.
