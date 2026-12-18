from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).parent / "release-dec18"))
from aiohttp import web
from arbiter_demo.__main__ import Settings, configured_app

async def chat_only():
    app = await configured_app(Settings.from_env())
    @web.middleware
    async def restrict(request, handler):
        if request.path not in {"/internal/pshik/chat","/internal/pshik/metrics"}:
            raise web.HTTPNotFound()
        return await handler(request)
    app.middlewares.insert(0,restrict)
    return app

web.run_app(chat_only(), host="127.0.0.1", port=4191, access_log=None, print=None)
