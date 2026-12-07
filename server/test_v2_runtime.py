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


class ContentModerationTests(unittest.TestCase):
    """真实保存接口使用隔离内存数据库，验证所有文本入口和反馈例外。"""
    def test_public_text_boundaries_and_feedback_exemption(self):
        code = r"""
import os
import sqlite3
os.environ['GAME_DATABASE'] = 'file:moderation-test?mode=memory&cache=shared'
os.environ.pop('WEB_GAME_DATABASE', None)
from content_moderation import check_content
from fastapi.testclient import TestClient
from web_runtime import create_app
# 按当前来源验证命中词条、单字边界和各保存入口。
blocked_texts = ['色情直播', '傻逼', '博彩开户', '出售冰毒', '代开发票', '出售手枪', '暴力推翻政府', '卖淫广告']
political_texts = ['打倒共产党', '推翻中国政府', '支持台湾独立', '支持香港独立', '法轮大法好', '法輪大法好', '九评共产党', '三退保平安']
for value in blocked_texts + political_texts + ['傻 逼', '傻。逼', '傻\u200b逼', 'ＦＵＣＫ', 'FuCk', '日', '妈', '爸', '操']:
    try:
        check_content(value, '测试字段')
    except ValueError:
        pass
    else:
        raise AssertionError('未拦截变体：' + value)
for value in ['北京理工大学良乡校区', '图书馆', '操场跑步', 'Java学习', 'David', '网络招聘活动', '禁毒宣传', '李明', '个人信息保护', '今日打卡完成', '妈妈生日快乐', '爸爸加油', '测试', '校园测试员', '政府', '政府管理学院', '政府文件', '香港', '香港大学', '台湾同学', '兼职招聘', '网络兼职', '银行卡', '国家安全教育', '中国共产党历史学习', '盘古', '广告代理']:
    check_content(value, '测试字段')
anchor = sqlite3.connect(os.environ['GAME_DATABASE'], uri=True)
with TestClient(create_app()) as client:
    import game
    register = {'username': '校园测试员', 'password': 'fuck1234', 'confirm_password': 'fuck1234'}
    for value in blocked_texts + political_texts:
        bad = client.post('/api/web/register', json={**register, 'username': value})
        assert bad.status_code == 422 and '用户名包含不适宜内容' in bad.text, bad.text
    player = client.post('/api/web/register', json=register)
    assert player.status_code == 201, player.text
    token = player.json()['token']
    headers = {'Authorization': 'Bearer ' + token, 'X-Client-Protocol': '2'}
    def rejected(response, label):
        assert response.status_code == 422 and label + '包含不适宜内容' in response.text, response.text
        assert all(not item['msg'].startswith('Value error') for item in response.json()['detail']), response.text
    for value in blocked_texts + political_texts:
        rejected(client.patch('/api/web/profile', headers=headers, json={'username': value}), '用户名')
        rejected(client.patch('/api/web/profile', headers=headers, json={'username': register['username'], 'signature': value}), '个性签名')
        rejected(client.patch('/api/me', headers=headers, json={'nickname': value}), '昵称')
        rejected(client.patch('/api/me', headers=headers, json={'nickname': '正常昵称', 'signature': value}), '个性签名')
    body = {'title': '校园散步', 'place_name': '图书馆', 'address': '北京理工大学良乡校区', 'latitude': 39.73, 'longitude': 116.17, 'spell': '今日打卡完成'}
    created = client.post('/api/tasks', headers=headers, json=body)
    assert created.status_code == 201, created.text
    task = created.json()
    for field, label in [('title','任务标题'), ('place_name','地点名称'), ('address','详细地址'), ('spell','打卡咒语')]:
        for value in blocked_texts + political_texts:
            invalid = {**body, field: value}
            rejected(client.post('/api/tasks', headers=headers, json=invalid), label)
            rejected(client.patch('/api/tasks/' + str(task['id']), headers=headers, json={**invalid, 'version': task['version']}), label)
            rejected(client.post('/api/tasks', headers=headers, json={**invalid, 'visibility': 'directed', 'recipient_ids': [player.json()['id']]}), label)
    good_edit = client.patch('/api/tasks/' + str(task['id']), headers=headers, json={**body, 'title': '操场跑步', 'version': task['version']})
    assert good_edit.status_code == 200, good_edit.text
    for value in blocked_texts + political_texts:
        rejected(client.post('/api/admin/announcements', headers=headers, json={'title': value, 'content': '正常内容'}), '消息标题')
        rejected(client.post('/api/admin/announcements', headers=headers, json={'title': '正常标题', 'content': value}), '消息内容')
    feedback = client.post('/api/feedback', headers=headers, json={'content': '举报以下内容：' + '、'.join(blocked_texts)})
    assert feedback.status_code == 201, feedback.text
    assert client.post('/api/web/login', json={'username': register['username'], 'password': register['password']}).status_code == 200
    with game.database() as db:
        assert db.execute('SELECT COUNT(*) FROM players').fetchone()[0] == 1
        assert db.execute('SELECT COUNT(*) FROM tasks').fetchone()[0] == 1
        assert db.execute('SELECT COUNT(*) FROM feedback').fetchone()[0] == 1
anchor.close()
"""
        result = subprocess.run([sys.executable, '-B', '-c', code], cwd=Path(__file__).parent,
                                capture_output=True, text=True, encoding='utf-8', timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__':
    unittest.main()
