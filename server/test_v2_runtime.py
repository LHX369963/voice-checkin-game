# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
import os
import importlib.util
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from v2_runtime import deployment_settings


class DeploymentIsolationTests(unittest.TestCase):
    def settings(self, root):
        return {'VOICE_CHECKIN_V2_ROOT': str(root), 'GAME_DATABASE': str(root / 'data' / 'game.sqlite'),
                'VOICE_CHECKIN_REVISION': 'c459627', 'SPEECH_URL': 'http://127.0.0.1:18181'}

    def test_explicit_independent_database_and_revision_are_required(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env = self.settings(root)
            with patch.dict(os.environ, env):
                self.assertEqual(deployment_settings(), ((root / 'data' / 'game.sqlite').resolve(), 'c459627'))
            for field in env:
                with self.subTest(field=field), patch.dict(os.environ, {**env, field: ''}):
                    with self.assertRaises(RuntimeError):
                        deployment_settings()

    def test_v1_root_and_database_are_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            env = self.settings(Path(directory))
            for update in ({'GAME_DATABASE': '/opt/voice-checkin-game/data/game.sqlite'},
                           {'VOICE_CHECKIN_V2_ROOT': '/opt/voice-checkin-game'},
                           {'VOICE_CHECKIN_V2_ROOT': '/opt/voice-checkin-game/v2'}):
                with self.subTest(update=update), patch.dict(os.environ, {**env, **update}):
                    with self.assertRaises(RuntimeError):
                        deployment_settings()

    def test_symlink_cannot_send_writes_outside_the_v2_root(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            root = base / 'v2'
            root.mkdir()
            outside = base / 'outside'
            outside.mkdir()
            try:
                (root / 'data').symlink_to(outside, target_is_directory=True)
            except OSError as error:
                self.skipTest('Directory symlink unavailable: ' + str(error))
            with patch.dict(os.environ, self.settings(root)), self.assertRaises(RuntimeError):
                deployment_settings()

    def test_actual_factory_initializes_only_the_v2_database_and_marks_http_responses(self):
        code = '''from fastapi.testclient import TestClient
from v2_runtime import create_app
with TestClient(create_app()) as client:
    health = client.get('/api/health')
    assert health.status_code == 200
    assert health.headers['X-Voice-Checkin-Version'] == 'v2'
    assert health.headers['X-Voice-Checkin-Revision'] == 'c459627'
    assert 2 in health.json()['protocols']
    assert client.get('/api/rankings').status_code == 401
    assert client.post('/api/tasks', json={}).status_code == 401
'''
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'data').mkdir()
            env = {**os.environ, **self.settings(root), 'WECHAT_APP_ID': 'synthetic-app', 'WECHAT_APP_SECRET': 'synthetic-secret'}
            result = subprocess.run([sys.executable, '-B', '-c', code], cwd=Path(__file__).parent, env=env,
                                    capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue((root / 'data' / 'game.sqlite').is_file())

    def test_factory_refuses_to_start_without_server_credentials(self):
        code = '''from v2_runtime import create_app
try:
    create_app()
except RuntimeError as error:
    assert str(error) == 'WeChat server credentials are not configured'
else:
    raise AssertionError('Missing credential guard')
'''
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env = {**os.environ, **self.settings(root), 'WECHAT_APP_ID': '', 'WECHAT_APP_SECRET': ''}
            result = subprocess.run([sys.executable, '-B', '-c', code], cwd=Path(__file__).parent, env=env,
                                    capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse((root / 'data' / 'game.sqlite').exists())

    @unittest.skipUnless(sys.platform == 'linux', 'Linux listener lifecycle contract')
    def test_restart_port_probe_accepts_time_wait_but_rejects_an_active_listener(self):
        source = Path(__file__).parents[1] / 'scripts' / 'v2_service.py'
        spec = importlib.util.spec_from_file_location('v2_controller', source)
        controller = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(controller)
        with socket.socket() as listener:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            listener.bind(('127.0.0.1', 0))
            port = listener.getsockname()[1]
            listener.listen()
            with self.assertRaises(OSError):
                controller.ensure_port_available(port)
            with socket.create_connection(('127.0.0.1', port)) as client:
                peer, _ = listener.accept()
                peer.shutdown(socket.SHUT_WR)
                peer.close()
                self.assertEqual(client.recv(1), b'')
        controller.ensure_port_available(port)


if __name__ == '__main__':
    unittest.main()
