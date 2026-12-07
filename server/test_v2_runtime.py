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
    payload = {'title': '校园通知', 'content': '公告内容\n第二行'}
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


class ProfileReviewTests(unittest.TestCase):
    """隔离内存数据库覆盖共享队列、资料变化、并发决定、重置及历史快照。"""
    def test_shared_review_lifecycle(self):
        code = r"""
import os,sqlite3,base64
from io import BytesIO
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
os.environ['GAME_DATABASE']='file:profile-review-test?mode=memory&cache=shared'
os.environ.pop('WEB_GAME_DATABASE',None)
from fastapi.testclient import TestClient
import game
from web_runtime import create_app
anchor=sqlite3.connect(os.environ['GAME_DATABASE'],uri=True)
game.init_database()
with game.database() as db:
    db.execute("INSERT INTO players(nickname,signature,token,openid) VALUES ('既有同学','热爱校园生活','admin_session','web:existing')")
with TestClient(create_app()) as client:
    admin={'id':1,'token':'admin_session'}
    people=[admin]+[client.post('/api/web/device-login',json={'device_code':f'review_device_{i}'}).json() for i in range(2,7)]
    headers=lambda p:{'Authorization':'Bearer '+p['token']}
    a=headers(admin)
    assert client.get('/api/admin/profile-reviews').status_code==401
    assert client.get('/api/admin/profile-reviews',headers=headers(people[5])).status_code==403
    registered=client.post('/api/web/register',json={'username':'校园同学7','password':'passphrase','confirm_password':'passphrase'})
    assert registered.status_code==201,registered.text
    target=registered.json(); h=headers(target); uid=target['id']
    def listing(view='pending',**query):
        response=client.get('/api/admin/profile-reviews',headers=a,params={'view':view,**query})
        assert response.status_code==200,response.text
        return response.json()
    def fields(): return {x['field']:x for x in listing('search',player_id=uid)['items']}
    def decide(item,who=admin,decision='approved',reason='',source='pending'):
        return client.post('/api/admin/profile-reviews/'+str(item['id']),headers=headers(who),json={'version':item['version'],'decision':decision,'reason':reason,'source':source})
    # 默认头像、系统访客昵称及空签名均自动通过，升级处理也不计入人工记录。
    defaults=listing('search',player_id=people[1]['id'])['items']
    assert all(x['status']=='approved' and x['auto_approved'] for x in defaults)
    with game.database() as db:
        db.execute("UPDATE profile_reviews SET status='pending' WHERE player_id=?", (people[1]['id'],))
    game.init_database()
    assert all(x['status']=='approved' for x in listing('search',player_id=people[1]['id'])['items'])
    assert decide(next(x for x in defaults if x['field']=='username'),source='search').status_code==409
    assert fields()['avatar']['auto_approved'] and fields()['avatar']['status']=='approved'
    assert decide(fields()['avatar'],source='search').status_code==409
    for i,person in enumerate(people[1:],2):
        result=client.patch('/api/me',headers=headers(person),json={'nickname':f'校园同学{i}','signature':'校园生活'})
        assert result.status_code==200,result.text
    # 恢复访客昵称后自动通过，再改为自定义昵称重新待审。
    guest=people[1]
    assert client.patch('/api/me',headers=headers(guest),json={'nickname':f"访客{guest['id']}"}).status_code==200
    assert next(x for x in listing('search',player_id=guest['id'])['items'] if x['field']=='username')['auto_approved']
    assert client.patch('/api/me',headers=headers(guest),json={'nickname':'校园同学2','signature':'校园生活'}).status_code==200
    first=listing(); second=listing(page=2)
    assert first['total_count']==13 and len(first['items'])==10 and len(second['items'])==3
    assert [(x['updated_at'],x['id']) for x in first['items']]==sorted([(x['updated_at'],x['id']) for x in first['items']],reverse=True)
    assert len(first['stats'])==5 and sum(x['count'] for x in first['stats'])==0
    empty=fields()['signature']; assert empty['status']=='approved'
    assert decide(empty,source='search').status_code==409
    assert listing('history')['total_count']==0
    # 部署升级会清理已有的空签名待审条目，并使旧版本失效。
    with game.database() as db:
        db.execute("UPDATE profile_reviews SET status='pending' WHERE id=?", (empty['id'],))
    game.init_database()
    assert fields()['signature']['status']=='approved' and fields()['signature']['version']>empty['version']
    assert listing()['total_count']==13 and listing('history')['total_count']==0
    stale=fields()['username']
    changed=client.patch('/api/web/profile',headers=h,json={'username':'校园同学8','signature':'热爱校园生活'})
    assert changed.status_code==200,changed.text
    fresh=fields(); assert fresh['username']['version']>stale['version'] and fresh['signature']['status']=='pending'
    assert len(fresh)==3
    assert decide(stale).status_code==409
    assert decide(fresh['username']).status_code==200
    assert decide(fresh['username'],people[1]).status_code==409
    approved=fields()['username']; assert approved['status']=='approved'
    assert decide(approved,people[1],decision='rejected',reason='冒用他人身份').status_code==409
    assert decide(approved,people[1],decision='rejected',source='search').status_code==422
    rejected=decide(approved,people[1],decision='rejected',reason='冒用他人身份',source='search')
    assert rejected.status_code==200,rejected.text
    assert decide(approved,people[1],decision='rejected',reason='冒用他人身份',source='search').status_code==409
    me=client.get('/api/me',headers=h).json(); new_name=me['nickname']
    assert new_name!='校园同学8' and new_name.startswith('同学')
    assert client.post('/api/web/login',json={'username':new_name,'password':'passphrase'}).status_code==200
    assert client.post('/api/web/login-id',json={'player_id':uid,'password':'passphrase'}).status_code==200
    assert client.post('/api/web/login',json={'username':'校园同学8','password':'passphrase'}).status_code==401
    assert decide(fields()['signature'],people[2],decision='rejected',reason='自定义：含有广告引流').status_code==200
    assert client.get('/api/me',headers=h).json()['signature']==''
    assert fields()['signature']['status']=='approved'
    image=BytesIO(); Image.new('RGB',(8,8),'red').save(image,'JPEG')
    upload=client.post('/api/me/avatar',headers=h,files={'file':('avatar.jpg',image.getvalue(),'image/jpeg')})
    assert upload.status_code==200,upload.text
    old_url=upload.json()['avatar_url']; old_version=int(old_url.split('=')[-1])
    avatar=fields()['avatar']; assert avatar['status']=='pending' and not avatar['auto_approved']
    assert decide(avatar,people[3],decision='rejected',reason='色情低俗').status_code==200
    assert client.get('/api/me',headers=h).json()['avatar_url']==''
    assert fields()['avatar']['status']=='approved' and fields()['avatar']['auto_approved']
    assert client.get('/api/players/'+str(uid)+'/avatar').status_code==404
    history=listing('history')['items']
    snapshot=next(x for x in history if x['field']=='avatar')
    assert snapshot['avatar_url'].startswith('data:image/jpeg;base64,')
    assert snapshot['nickname']==new_name and snapshot['signature']==''
    image2=BytesIO(); Image.new('RGB',(8,8),'blue').save(image2,'JPEG')
    upload2=client.post('/api/me/avatar',headers=h,files={'file':('avatar.jpg',image2.getvalue(),'image/jpeg')})
    assert upload2.status_code==200,upload2.text
    assert int(upload2.json()['avatar_url'].split('=')[-1])>old_version
    assert decide(fields()['avatar'],people[4]).status_code==200
    all_history=listing('history')
    assert [x['count'] for x in all_history['stats']]==[1,1,1,1,1]
    assert listing('history',admin_id=2)['total_count']==1
    assert len(listing('search',player_id=uid)['items'])==3
    notifications=client.get('/api/notifications',headers=h).json()['items']
    notices=[x for x in notifications if x['kind']=='profile_review_rejected']
    assert len(notices)==3 and all(x['actor_id'] in [2,3,4] for x in notices)
    assert any(new_name in x['content'] for x in notices)
    # 重启初始化不覆盖已审状态，也不会重复加入相同资料。
    before=fields(); game.init_database(); after=fields()
    assert {k:(v['version'],v['status']) for k,v in before.items()}=={k:(v['version'],v['status']) for k,v in after.items()}
    # 主动清空签名自动通过，不增加人工记录；再次填写后重新待审。
    assert client.patch('/api/me',headers=h,json={'nickname':new_name,'signature':'校园生活'}).status_code==200
    nonempty=fields()['signature']; assert nonempty['status']=='pending'
    assert client.patch('/api/me',headers=h,json={'nickname':new_name,'signature':'   '}).status_code==200
    assert fields()['signature']['status']=='approved'
    assert decide(nonempty).status_code==409
    assert listing('history')['total_count']==5
    assert client.patch('/api/me',headers=h,json={'nickname':new_name,'signature':'坚持运动'}).status_code==200
    concurrent=fields()['signature']
    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes=list(pool.map(lambda who:decide(concurrent,who).status_code,[people[0],people[1]]))
    assert sorted(outcomes)==[200,409],outcomes
    # 生成足够历史记录，核对分页上限和不可修改性。
    for item in listing()['items'][:6]:
        assert decide(item,people[4]).status_code==200
    paged=listing('history'); assert paged['total_count']==12 and len(paged['items'])==10
    assert len(listing('history',page=2)['items'])==2
    assert sum(x['count'] for x in paged['stats'])==12
    first_history=next(x for x in paged['items'] if x['id']==snapshot['id']) if any(x['id']==snapshot['id'] for x in paged['items']) else next(x for x in listing('history',page=2)['items'] if x['id']==snapshot['id'])
    assert first_history['avatar_url']==snapshot['avatar_url']
    assert client.patch('/api/admin/profile-reviews/'+str(avatar['id']),headers=a,json={}).status_code==405
    assert client.get('/api/admin/profile-reviews',headers=a,params={'view':'search','player_id':99999}).status_code==404
anchor.close()
"""
        result = subprocess.run([sys.executable, '-B', '-c', code], cwd=Path(__file__).parent,
                                capture_output=True, text=True, encoding='utf-8', timeout=45)
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == '__main__':
    unittest.main()
