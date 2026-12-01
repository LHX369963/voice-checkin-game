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



class SharedLocationTests(unittest.TestCase):
    def test_personal_client_public_participation_and_private_history(self):
        code = r"""
import os
import sqlite3
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
os.environ['GAME_DATABASE'] = str(Path('game.py').resolve())
os.environ.pop('WEB_GAME_DATABASE', None)
import game
from web_runtime import create_app
init = game.init_database
anchor = sqlite3.connect('file:shared-location-test?mode=memory&cache=shared', uri=True)
def memory_init():
    game.DATABASE = 'file:shared-location-test?mode=memory&cache=shared'
    init()
game.init_database = memory_init
app = create_app()
with patch.object(game, 'exchange_wechat_code', side_effect=lambda code: 'test-' + code), TestClient(app) as client:
    players = [client.post('/api/login', json={'code': code}).json() for code in ('alice', 'bob', 'carol')]
    headers = [{'Authorization': 'Bearer ' + p['token'], 'X-Client-Protocol': '2', 'X-Client-Edition': 'personal'} for p in players]
    body = {'place_name': '测试地点', 'latitude': 0, 'longitude': 0, 'spell': '今日打卡完成', 'participant_limit': 2}
    created = client.post('/api/tasks', json=body, headers=headers[0])
    assert created.status_code == 201, created.text
    task = created.json()
    path = '/api/tasks/' + str(task['id'])
    assert task['visibility'] == 'public' and task['participant_limit'] == 2
    edited = client.patch(path, json={**body, 'version': task['version']}, headers=headers[0])
    assert edited.status_code == 200, edited.text
    task = edited.json()
    assert any(t['id'] == task['id'] for t in client.get('/api/tasks?scope=available', headers=headers[1]).json()['tasks'])
    assert client.get('/api/tasks?scope=mine', headers=headers[1]).json()['tasks'] == []
    detail = client.get(path, headers=headers[1]).json()['task']
    assert detail['can_checkin'] and not detail['can_edit']
    assert client.patch(path, json={**body, 'version': task['version']}, headers=headers[1]).status_code == 403
    assert client.post(path + '/close', json={'version': task['version']}, headers=headers[1]).status_code == 403
    assert client.delete(path + '?version=' + str(task['version']), headers=headers[1]).status_code == 403
    for payload in ({'spell': '自定义口令'}, {'visibility': 'directed', 'recipient_ids': [players[1]['id']]}):
        assert client.post('/api/tasks', json={**body, **payload}, headers=headers[0]).status_code == 422
    def checkin(who, key):
        with patch.object(game, 'verify_audio', return_value=('今日打卡完成', '一致')):
            return client.post(path + '/checkins', headers=headers[who],
                data={'latitude': 0, 'longitude': 0, 'accuracy': 5, 'version': task['version'], 'request_id': key},
                files={'file': ('recording.mp3', b'audio', 'audio/mpeg')})
    first = checkin(1, 'bob-first')
    assert first.status_code == 200, first.text
    assert len(first.json()['records']) == 1
    assert checkin(1, 'bob-duplicate').status_code == 409
    second = checkin(0, 'alice-first')
    assert second.status_code == 200, second.text
    assert len(second.json()['records']) == 1
    assert all(r['player_id'] == players[0]['id'] for r in second.json()['records'])
    assert checkin(2, 'carol-full').status_code == 409
    own = client.get(path + '/records', headers=headers[1]).json()
    assert own['visible_record_count'] == 1 and len(own['records']) == 1
    assert own['records'][0]['player_id'] == players[1]['id']
    replay = checkin(1, 'bob-first')
    assert replay.status_code == 200
    assert replay.json()['visible_record_count'] == 1
    profile = client.get('/api/me', headers=headers[1]).json()
    assert profile['checkin_count'] == 1 and len(profile['records']) == 1
    # Historical personal locations retain their original access rules.
    with game.database() as db:
        db.execute("UPDATE tasks SET visibility = 'directed' WHERE id = ?", (task['id'],))
        db.execute("INSERT OR REPLACE INTO task_assignments VALUES (?, ?, 'directed', 'accepted', ?, NULL)", (task['id'], players[0]['id'], game.now()))
    assert client.get(path, headers=headers[2]).status_code == 404
    assert client.get('/api/tasks?scope=available', headers=headers[2]).json()['tasks'] == []
    assert client.get(path, headers=headers[0]).json()['task']['visibility'] == 'directed'
    # Repeated personal records retain correct totals and pagination.
    repeated = client.post('/api/tasks', json={**body, 'allow_repeat': True}, headers=headers[0]).json()
    path = '/api/tasks/' + str(repeated['id'])
    task = repeated
    for n in range(22):
        result = checkin(1, 'repeat-' + str(n))
        assert result.status_code == 200, result.text
    detail = client.get(path, headers=headers[1]).json()
    assert detail['visible_record_count'] == 22 and len(detail['records']) == 20 and detail['next_cursor']
    page = client.get(path + '/records?before=' + str(detail['next_cursor']), headers=headers[1]).json()
    assert page['visible_record_count'] == 22 and len(page['records']) == 2 and page['next_cursor'] is None
anchor.close()
"""
        result = subprocess.run([sys.executable, '-B', '-c', code], cwd=Path(__file__).parent,
                                capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__':
    unittest.main()
