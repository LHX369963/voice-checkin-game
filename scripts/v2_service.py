#!/usr/bin/env python3
# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
"""User-owned V2 process control; never controls a V1 or unrelated process."""
import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / 'runtime'
PID_FILE = RUNTIME / 'service.pid'
LOG_FILE = RUNTIME / 'service.log'
DATABASE = ROOT / 'data' / 'game.sqlite'
URL = 'http://127.0.0.1:18183'
ENV_FILE = Path('/opt/voice-checkin-game/.env')


def owned_process():
    if not PID_FILE.exists():
        return None
    pid = int(PID_FILE.read_text().strip())
    if pid <= 1:
        raise RuntimeError('Invalid V2 PID')
    process = Path('/proc') / str(pid)
    if not process.exists():
        return None
    try:
        cwd = (process / 'cwd').resolve(strict=True)
        command = (process / 'cmdline').read_bytes().split(b'\0')
    except FileNotFoundError:
        return None
    if cwd != ROOT / 'server' or b'v2_runtime:create_app' not in command or b'18183' not in command:
        raise RuntimeError('PID belongs to another process; no signal was sent')
    return pid


def health():
    with urllib.request.urlopen(URL + '/api/health', timeout=2) as response:
        data = json.load(response)
        if response.headers.get('X-Voice-Checkin-Version') != 'v2' or 2 not in data.get('protocols', []):
            raise RuntimeError('Unexpected service on the V2 port')
        return {**data, 'revision': response.headers.get('X-Voice-Checkin-Revision')}


def status():
    pid = owned_process()
    result = {'running': bool(pid), 'pid': pid, 'root': str(ROOT), 'database': str(DATABASE), 'url': URL}
    if pid:
        result['health'] = health()
    return result


def ensure_port_available(port=18183):
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        probe.bind(('127.0.0.1', port))


def start():
    if sys.platform != 'linux' or ROOT == Path('/opt/voice-checkin-game') or ROOT.is_relative_to(Path('/opt/voice-checkin-game')):
        raise RuntimeError('Run this controller from an independent Linux V2 directory')
    if owned_process():
        return status()
    release = json.loads((ROOT / 'release.json').read_text())
    if release.get('version') != 'v2':
        raise RuntimeError('V2 release metadata is required')
    expected = DATABASE.resolve()
    if not expected.is_relative_to(ROOT):
        raise RuntimeError('The data directory escapes the V2 deployment')
    if not ENV_FILE.is_file() or not os.access(ENV_FILE, os.R_OK):
        raise RuntimeError('The server credential file is unavailable to the launcher')
    ensure_port_available()
    RUNTIME.mkdir(mode=0o700, exist_ok=True)
    DATABASE.parent.mkdir(mode=0o700, exist_ok=True)
    # The child shell loads server credentials; values never pass through this controller.
    command = '''set -eu
set +x
set -a
. "$1"
set +a
export GAME_DATABASE="$2" VOICE_CHECKIN_V2_ROOT="$3" VOICE_CHECKIN_REVISION="$4"
export SPEECH_URL=http://127.0.0.1:18181 PYTHONDONTWRITEBYTECODE=1
exec "$5" -B -m uvicorn v2_runtime:create_app --factory --host 127.0.0.1 --port 18183 --no-access-log
'''
    with LOG_FILE.open('ab') as log:
        child = subprocess.Popen(['bash', '--noprofile', '--norc', '-c', command, 'v2-launch', str(ENV_FILE),
            str(expected), str(ROOT), release['revision'], sys.executable], cwd=ROOT / 'server',
            stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    PID_FILE.write_text(str(child.pid))
    for _ in range(40):
        if child.poll() is not None:
            raise RuntimeError('V2 startup failed; inspect its dedicated service.log')
        try:
            result = status()
            if result['health']['revision'] != release['revision']:
                raise RuntimeError('The running source revision does not match the release')
            return result
        except (OSError, RuntimeError):
            time.sleep(0.25)
    child.terminate()
    child.wait(timeout=10)
    raise RuntimeError('V2 did not become ready; its new process was stopped')


def stop():
    pid = owned_process()
    if pid:
        os.kill(pid, signal.SIGTERM)
        for _ in range(80):
            if not owned_process():
                break
            time.sleep(0.25)
        else:
            raise RuntimeError('V2 has not stopped yet; no force kill was used')
    return status()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=('start', 'stop', 'status'))
    args = parser.parse_args()
    try:
        print(json.dumps({'status': 'PASS', **globals()[args.action]()}, ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'status': 'FAIL', 'detail': str(error)}, ensure_ascii=False))
        sys.exit(1)
