# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
"""Explicit, loopback-only V2 sandbox. Never import this from the game service."""
import argparse
import os
import sys
from pathlib import Path
from threading import Lock
from time import sleep

ROOT = Path(__file__).resolve().parent.parent
DIRECTORY = ROOT / "work" / "v2-integration"
DATABASE = DIRECTORY / "game.sqlite"
SERVICE = "voice-checkin-v2-local"
PLAYERS = {"integration-" + name for name in ("alice", "bob", "carol", "outsider")}


def configure_environment():
    # Ignore inherited production settings before game.py reads its constants.
    os.environ.update(GAME_DATABASE=str(DATABASE), SPEECH_URL="http://127.0.0.1:1",
                      WECHAT_APP_ID="", WECHAT_APP_SECRET="")


def mock_identity(code):
    from fastapi import HTTPException
    if code not in PLAYERS:
        raise HTTPException(400, "This sandbox accepts integration-alice/bob/carol/outsider only")
    return "local-sandbox-" + code


def mock_audio(raw, spell):
    from fastapi import HTTPException
    if raw == b"integration:slow":
        sleep(0.5)
    elif raw == b"integration:reject":
        raise HTTPException(400, "Simulated speech mismatch")
    elif raw == b"integration:unavailable":
        raise HTTPException(503, "Simulated speech service unavailable")
    elif raw != b"integration:success":
        raise HTTPException(400, "Synthetic fixture audio required; real recognition is disabled")
    return spell, "Synthetic audio verification; no real model or microphone"


def create_app(stop):
    if "game" in sys.modules:
        raise RuntimeError("Start local_integration.py in its own process before importing game")
    configure_environment()
    import game
    from fastapi import HTTPException, Request

    runtime = {"audio_inflight": 0}
    lock = Lock()

    def verify(raw, spell):
        with lock:
            runtime["audio_inflight"] += 1
        try:
            return mock_audio(raw, spell)
        finally:
            with lock:
                runtime["audio_inflight"] -= 1

    game.exchange_wechat_code = mock_identity
    game.check_spell = lambda *_: None
    game.verify_audio = verify

    @game.app.get("/integration/status")
    def status():
        with game.database() as db:
            schema = db.execute("PRAGMA user_version").fetchone()[0]
        with lock:
            inflight = runtime["audio_inflight"]
        return {"service": SERVICE, "pid": os.getpid(), "database": str(DATABASE),
                "schema_version": schema, "mocks_enabled": True, "audio_inflight": inflight}

    @game.app.post("/integration/stop")
    def shutdown(request: Request):
        if request.client.host != "127.0.0.1" or request.headers.get("X-Integration-Control") != "local":
            raise HTTPException(403, "Local integration control header required")
        stop()
        return {"service": SERVICE, "stopping": True}

    return game.app


def port_value(value):
    port = int(value)
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("Port must be between 1 and 65535")
    return port


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=port_value, default=18183)
    args = parser.parse_args()
    DIRECTORY.mkdir(parents=True, exist_ok=True)
    previous_streams = sys.stdout, sys.stderr
    with (DIRECTORY / "server.log").open("w", encoding="utf-8", buffering=1) as stream:
        try:
            sys.stdout = sys.stderr = stream
            import uvicorn
            runner = {}
            app = create_app(lambda: setattr(runner["server"], "should_exit", True))
            server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=args.port,
                                                 access_log=False, proxy_headers=False))
            runner["server"] = server
            server.run()
        except BaseException:
            import traceback
            traceback.print_exc(file=stream)
            raise
        finally:
            sys.stdout, sys.stderr = previous_streams


if __name__ == "__main__":
    main()
