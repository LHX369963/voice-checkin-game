# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
"""Fail closed on database isolation before constructing the deployed V2 app."""
import os
import re
from pathlib import Path

V1_ROOT = Path('/opt/voice-checkin-game')
MODULES = ('game', 'speech_client', 'records', 'rankings', 'storage', 'task_policy',
           'task_management', 'assignments', 'checkins', 'friendships')


def deployment_settings():
    root_value = os.environ.get('VOICE_CHECKIN_V2_ROOT', '')
    if not root_value or not Path(root_value).is_absolute():
        raise RuntimeError('An absolute V2 deployment root is required')
    root = Path(root_value).resolve()
    if root == V1_ROOT or root.is_relative_to(V1_ROOT) or root == root.parent:
        raise RuntimeError('The V1 deployment root is forbidden')
    expected = (root / 'data' / 'game.sqlite').resolve()
    configured = os.environ.get('GAME_DATABASE', '')
    if not expected.is_relative_to(root) or not configured or Path(configured).resolve() != expected:
        raise RuntimeError('V2 must use its own data/game.sqlite')
    revision = os.environ.get('VOICE_CHECKIN_REVISION', '')
    if not re.fullmatch(r'[0-9a-f]{7,40}', revision):
        raise RuntimeError('A source revision is required')
    if os.environ.get('SPEECH_URL') != 'http://127.0.0.1:18181':
        raise RuntimeError('Use the verified loopback speech service')
    for name in MODULES:
        if not Path(__file__).with_name(name + '.py').is_file():
            raise RuntimeError('Missing V2 module: ' + name)
    return expected, revision


def create_app():
    expected, revision = deployment_settings()
    import game
    if Path(game.DATABASE).resolve() != expected:
        raise RuntimeError('A different game database was already imported')
    if not game.WECHAT_APP_ID or not game.WECHAT_APP_SECRET:
        raise RuntimeError('WeChat server credentials are not configured')

    @game.app.middleware('http')
    async def release_headers(request, call_next):
        response = await call_next(request)
        response.headers['X-Voice-Checkin-Version'] = 'v2'
        response.headers['X-Voice-Checkin-Revision'] = revision
        return response

    return game.app
