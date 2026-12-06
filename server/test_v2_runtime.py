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


class AnnouncementTests(unittest.TestCase):
    def test_admin_broadcast_and_newcomer_delivery(self):
        code = r"""
import os
import sqlite3
os.environ['GAME_DATABASE'] = 'file:announcement-test?mode=memory&cache=shared'
os.environ.pop('WEB_GAME_DATABASE', None)
from fastapi.testclient import TestClient
from web_runtime import create_app
anchor = sqlite3.connect(os.environ['GAME_DATABASE'], uri=True)
with TestClient(create_app()) as client:
    players = [client.post('/api/web/device-login', json={'device_code': f'device_000{i}'}).json() for i in range(6)]
    headers = lambda p: {'Authorization': 'Bearer ' + p['token']}
    import game
    for player in players:
        with game.database() as db:
            registered_at = db.execute('SELECT created_at FROM web_device_accounts WHERE player_id = ?', (player['id'],)).fetchone()[0]
        welcome = next(x for x in client.get('/api/notifications', headers=headers(player)).json()['items'] if x['kind'] == 'welcome')
        assert welcome['created_at'] == registered_at
    payload = {'title': '系统公告', 'content': '公告内容\n第二行'}
    assert client.post('/api/admin/announcements', json=payload).status_code == 401
    assert client.post('/api/admin/announcements', headers=headers(players[5]), json=payload).status_code == 403
    assert client.post('/api/admin/announcements', headers=headers(players[0]), json={'title': ' ', 'content': '内容'}).status_code == 422
    assert client.post('/api/admin/announcements', headers=headers(players[0]), json=payload).status_code == 201
    for player in players:
        items = client.get('/api/notifications', headers=headers(player)).json()['items']
        assert sum(x['kind'] == 'announcement' for x in items) == 1
        assert items[0]['content'] == payload['content']
    newcomer = client.post('/api/web/device-login', json={'device_code': 'device_newcomer'}).json()
    items = client.get('/api/notifications', headers=headers(newcomer)).json()['items']
    assert [x['kind'] for x in items] == ['welcome']
    client.post('/api/web/device-login', json={'device_code': 'device_newcomer'})
    assert len(client.get('/api/notifications', headers=headers(newcomer)).json()['items']) == 1
    import game
    with game.database() as db:
        announcement = db.execute('SELECT * FROM announcements ORDER BY id LIMIT 1').fetchone()
        db.execute("INSERT INTO notifications(recipient_id, kind, title, content, created_at, announcement_id) VALUES (?, 'announcement', ?, ?, ?, ?)",
            (newcomer['id'], announcement['title'], announcement['content'], announcement['created_at'], announcement['id']))
    game.init_database()
    assert [x['kind'] for x in client.get('/api/notifications', headers=headers(newcomer)).json()['items']] == ['welcome']
    assert sum(x['kind'] == 'announcement' for x in client.get('/api/notifications', headers=headers(players[0])).json()['items']) == 1
    assert client.post('/api/admin/announcements', headers=headers(players[0]), json={'title': '新公告', 'content': '注册后发布'}).status_code == 201
    items = client.get('/api/notifications', headers=headers(newcomer)).json()['items']
    assert sorted(x['kind'] for x in items) == ['announcement', 'welcome']
    assert next(x for x in items if x['kind'] == 'announcement')['title'] == '新公告'
    from unittest.mock import patch
    timestamp = '2030-01-01T01:02:03.456789+00:00'
    with patch.object(game, 'now', return_value=timestamp), patch('web_runtime.hash_password', return_value='test-secret'):
        registered = client.post('/api/web/register', json={'username': 'welcome_time', 'password': 'test-password', 'confirm_password': 'test-password'})
    assert registered.status_code == 201, registered.text
    player = registered.json()
    welcome = next(x for x in client.get('/api/notifications', headers=headers(player)).json()['items'] if x['kind'] == 'welcome')
    with game.database() as db:
        assert db.execute('SELECT created_at FROM web_accounts WHERE player_id = ?', (player['id'],)).fetchone()[0] == timestamp
    assert welcome['created_at'] == timestamp
    guest_welcome = next(x for x in client.get('/api/notifications', headers=headers(newcomer)).json()['items'] if x['kind'] == 'welcome')
    client.post('/api/web/device-login', json={'device_code': 'device_newcomer'})
    assert next(x for x in client.get('/api/notifications', headers=headers(newcomer)).json()['items'] if x['kind'] == 'welcome')['created_at'] == guest_welcome['created_at']
anchor.close()
"""
        result = subprocess.run([sys.executable, '-B', '-c', code], cwd=Path(__file__).parent,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)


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

    def test_register_rate_limit_blocks_sixth_request_per_ip_per_minute(self):
        code = '''from fastapi.testclient import TestClient
from web_runtime import create_app

client = TestClient(create_app())
for i in range(5):
    res = client.post('/api/web/register', json={'username': f'rl_user_{i}', 'password': 'test-password', 'confirm_password': 'test-password'}, headers={'X-Forwarded-For': '36.110.14.169'})
    assert res.status_code == 201, res.text

blocked = client.post('/api/web/register', json={'username': 'rl_user_5', 'password': 'test-password', 'confirm_password': 'test-password'}, headers={'X-Forwarded-For': '36.110.14.169'})
assert blocked.status_code == 429, blocked.text
assert int(blocked.headers.get('Retry-After', '0')) >= 1

spoofed = client.post('/api/web/register', json={'username': 'rl_user_spoof', 'password': 'test-password', 'confirm_password': 'test-password'}, headers={'X-Forwarded-For': '198.51.100.1, 36.110.14.169'})
assert spoofed.status_code == 429, spoofed.text

other_ip = client.post('/api/web/register', json={'username': 'rl_user_other', 'password': 'test-password', 'confirm_password': 'test-password'}, headers={'X-Forwarded-For': '36.110.14.187'})
assert other_ip.status_code == 201, other_ip.text
'''
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            env = {**os.environ, **self.settings(root)}
            result = subprocess.run([sys.executable, '-B', '-c', code], cwd=Path(__file__).parent, env=env,
                                    capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__':
    unittest.main()
