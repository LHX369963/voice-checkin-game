# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
"""运行：python -B -m unittest test_game；数据库使用内存。"""
import sqlite3
import unittest
from io import BytesIO
from datetime import datetime, timedelta, timezone
from contextlib import closing
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch

import httpx
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image

import game


class GameTests(unittest.TestCase):
    """真实 API 路由配合内存数据库，微信与语音边界由 mock 控制。"""
    def setUp(self):
        # anchor 保持共享内存数据库存活，不会创建或修改服务运行中的数据库文件。
        game.DATABASE = "file:voice-checkin-test?mode=memory&cache=shared"
        self.anchor = sqlite3.connect(game.DATABASE, uri=True)
        self.exchange = patch.object(game, "exchange_wechat_code", side_effect=lambda code: "openid-" + code)
        self.exchange.start()
        self.addCleanup(self.exchange.stop)
        self.moderation_patch = patch.object(game, "check_spell")
        self.moderation = self.moderation_patch.start()
        self.addCleanup(self.moderation_patch.stop)
        # 业务回归隔离词库变化，实际内容拦截由 ContentModerationTests 验证。
        local_moderation = patch.object(game, "check_content")
        local_moderation.start()
        self.addCleanup(local_moderation.stop)
        self.client = TestClient(game.app).__enter__()
        self.alice = self.client.post("/api/login", json={"code": "alice"}).json()
        self.bob = self.client.post("/api/login", json={"code": "bob"}).json()
        self.header = {"Authorization": "Bearer " + self.alice["token"]}
        self.bob_header = {"Authorization": "Bearer " + self.bob["token"]}
        for player, header, nickname in ((self.alice, self.header, "甲"), (self.bob, self.bob_header, "乙")):
            self.client.patch("/api/me", headers=header, json={"nickname": nickname})
            player["nickname"] = nickname
        self.body = {"place_name": "测试地点", "address": "测试地址", "latitude": 0, "longitude": 0, "spell": "芝麻开门"}
        self.task = self.client.post("/api/tasks", json=self.body, headers=self.header).json()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.anchor.close()

    def checkin(self, header=None, **position):
        """按真实 multipart 协议提交测试音频、坐标、精度及录音版本。"""
        return self.client.post("/api/tasks/" + str(self.task["id"]) + "/checkins",
                                headers=header or self.bob_header,
                                data={"latitude": "0", "longitude": "0", "accuracy": "5", "version": self.task["version"], **position},
                                files={"file": ("recording.mp3", b"audio", "audio/mpeg")})

    def avatar(self, color="red", header=None, raw=None, **data):
        """在内存中生成图片，测试上传、转换和覆盖，不创建本地图片文件。"""
        if raw is None:
            output = BytesIO()
            Image.new("RGB", (12, 12), color).save(output, format="PNG")
            raw = output.getvalue()
        return self.client.post("/api/me/avatar", headers=header or self.header, data=data,
                                files={"file": ("avatar.png", raw, "image/png")})

    def test_rankings_require_identity_and_have_explicit_empty_state(self):
        self.assertEqual(self.client.get('/api/rankings').status_code, 401)
        response = self.client.get('/api/rankings', headers=self.header)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {'players': [], 'my_rank': None, 'total_count': 0, 'limit': 10})

    def test_rankings_use_success_counts_stable_ties_and_current_profiles(self):
        with game.database() as db:
            db.execute('UPDATE tasks SET participant_limit = 2 WHERE id = ?', (self.task['id'],))
        with patch.object(game, 'verify_audio', return_value=('芝麻开门', '一致')):
            self.assertEqual(self.checkin().status_code, 200)
        result = self.client.get('/api/rankings', headers=self.header).json()
        self.assertEqual([(row['id'], row['completed_count'], row['rank']) for row in result['players']],
                         [(self.bob['id'], 1, 1)])
        self.assertIsNone(result['my_rank'])
        self.client.patch('/api/me', headers=self.bob_header, json={'nickname': '榜单新昵称'})
        avatar = self.avatar(header=self.bob_header).json()['avatar_url']
        with patch.object(game, 'verify_audio', return_value=('芝麻开门', '一致')):
            self.assertEqual(self.checkin(self.header).status_code, 200)
        result = self.client.get('/api/rankings', headers=self.bob_header).json()
        self.assertEqual([row['id'] for row in result['players']], [self.alice['id'], self.bob['id']])
        self.assertEqual(result['my_rank']['rank'], 2)
        self.assertEqual(result['my_rank']['nickname'], '榜单新昵称')
        self.assertEqual(result['my_rank']['avatar_url'], avatar)
        self.assertNotIn('token', str(result))
        self.assertNotIn('openid', str(result))
        second = self.client.post('/api/tasks', headers=self.bob_header, json=self.body).json()
        with patch.object(game, 'verify_audio', return_value=('芝麻开门', '一致')):
            self.assertEqual(self.client.post(f"/api/tasks/{second['id']}/checkins", headers=self.bob_header,
                data={'latitude': 0, 'longitude': 0, 'accuracy': 5, 'version': second['version']},
                files={'file': ('recording.mp3', b'audio', 'audio/mpeg')}).status_code, 200)
        result = self.client.get('/api/rankings', headers=self.bob_header).json()
        self.assertEqual([(row['id'], row['completed_count']) for row in result['players']],
                         [(self.bob['id'], 2), (self.alice['id'], 1)])

    def test_rankings_bound_list_and_keep_personal_rank_outside_top_10(self):
        with game.database() as db:
            db.execute('UPDATE tasks SET participant_limit = 55, closed_at = ? WHERE id = ?', (game.now(), self.task['id']))
            for index in range(55):
                player_id = db.execute('INSERT INTO players(nickname, token, openid) VALUES (?, ?, ?)',
                                       (f'玩家{index}', f'local-token-{index}', f'local-id-{index}')).lastrowid
                db.execute("INSERT INTO task_assignments VALUES (?, ?, 'public', 'accepted', ?, ?)", (self.task['id'], player_id, game.now(), game.now()))
                db.execute("INSERT INTO checkins(task_id, player_id, transcript, reason, created_at) VALUES (?, ?, ?, ?, ?)",
                           (self.task['id'], player_id, '芝麻开门', '一致', game.now()))
            last_player = db.execute('SELECT token FROM players WHERE id = ?', (player_id,)).fetchone()
        result = self.client.get('/api/rankings', headers={'Authorization': 'Bearer ' + last_player['token']}).json()
        self.assertEqual(len(result['players']), 10)
        self.assertEqual(result['total_count'], 55)
        self.assertEqual(result['my_rank']['rank'], 55)
        self.assertEqual(result['my_rank']['completed_count'], 1)
        self.assertEqual(result['players'][-1]['rank'], 10)
        for metric in ('completed_tasks', 'checkins'):
            result = self.client.get('/api/rankings?metric=' + metric, headers={
                'Authorization': 'Bearer ' + last_player['token'], 'X-Client-Protocol': '2'}).json()
            self.assertEqual((result['limit'], len(result['players'])), (10, 10))
            self.assertEqual([row['rank'] for row in result['players']], list(range(1, 11)))
            self.assertEqual(result['my_rank']['rank'], 55)


    def test_friend_request_accept_remove_and_restore_identity(self):
        path = '/api/friends/' + str(self.alice['id'])
        self.assertEqual(self.client.post('/api/friends', headers=self.header,
                                         json={'player_id': self.bob['id']}).status_code, 201)
        self.assertEqual(self.client.get('/api/friends', headers=self.header).json()['outgoing'][0]['id'], self.bob['id'])
        incoming = self.client.get('/api/friends', headers=self.bob_header).json()['incoming']
        self.assertEqual(incoming[0]['id'], self.alice['id'])
        self.assertNotIn('token', str(incoming))
        self.assertNotIn('openid', str(incoming))
        self.assertEqual(self.client.patch(path, headers=self.bob_header, json={'accept': True}).status_code, 200)
        self.client.patch('/api/me', headers=self.header, json={'nickname': '新好友名字'})
        avatar = self.avatar().json()['avatar_url']
        game.init_database()
        restored = self.client.post('/api/login', json={'code': 'bob'}).json()
        friends = self.client.get('/api/friends', headers={'Authorization': 'Bearer ' + restored['token']}).json()['friends']
        self.assertEqual(friends[0]['nickname'], '新好友名字')
        self.assertEqual(friends[0]['avatar_url'], avatar)
        self.assertEqual(self.client.delete(path, headers=self.bob_header).status_code, 200)
        self.assertEqual(self.client.get('/api/friends', headers=self.header).json()['friends'], [])

    def test_friend_permissions_duplicates_rejection_and_withdrawal(self):
        post = lambda value, header=self.header: self.client.post('/api/friends', headers=header, json={'player_id': value})
        self.assertEqual(self.client.get('/api/friends').status_code, 401)
        self.assertEqual(self.client.post('/api/friends', json={'player_id': self.bob['id']}).status_code, 401)
        self.assertEqual(post(self.alice['id']).status_code, 400)
        self.assertEqual(post(999999).status_code, 404)
        self.assertEqual(post(True).status_code, 422)
        self.assertEqual(post(self.bob['id']).status_code, 201)
        self.assertEqual(post(self.bob['id']).status_code, 409)
        self.assertEqual(post(self.alice['id'], self.bob_header).status_code, 409)
        bob_path = '/api/friends/' + str(self.bob['id'])
        alice_path = '/api/friends/' + str(self.alice['id'])
        self.assertEqual(self.client.patch(bob_path, headers=self.header, json={'accept': True}).status_code, 403)
        third = self.client.post('/api/login', json={'code': 'third'}).json()
        third_header = {'Authorization': 'Bearer ' + third['token']}
        self.assertEqual(self.client.patch(alice_path, headers=third_header, json={'accept': True}).status_code, 409)
        self.assertEqual(self.client.delete(alice_path, headers=third_header).status_code, 409)
        self.assertEqual(self.client.patch(alice_path, headers=self.bob_header, json={'accept': False}).status_code, 200)
        self.assertEqual(post(self.bob['id']).status_code, 201)
        self.assertEqual(self.client.delete(bob_path, headers=self.header).status_code, 200)
        self.assertEqual(self.client.get('/api/friends', headers=self.bob_header).json()['incoming'], [])
        self.assertEqual(post(self.bob['id']).status_code, 201)
        self.client.patch(alice_path, headers=self.bob_header, json={'accept': True})
        self.assertEqual(post(self.bob['id']).status_code, 409)
        self.assertEqual(self.client.patch(alice_path, headers=self.bob_header, json={'accept': False}).status_code, 409)

    def test_player_search_by_nickname_and_relationship(self):
        path = '/api/players/search'
        self.assertEqual(self.client.get(path, params={'q': '甲'}).status_code, 401)
        self.assertEqual(self.client.get(path, params={'q': ' '}, headers=self.header).status_code, 422)
        self.client.patch('/api/me', headers=self.bob_header, json={'nickname': '中文好友'})
        third = self.client.post('/api/login', json={'code': 'same-name'}).json()
        self.client.patch('/api/me', headers={'Authorization': 'Bearer ' + third['token']}, json={'nickname': '中文同学'})
        result = self.client.get(path, params={'q': '中文'}, headers=self.header).json()
        self.assertEqual([p['id'] for p in result['players']], [self.bob['id'], third['id']])
        self.assertEqual(result['players'][0]['relationship'], 'none')
        self.assertNotIn('token', str(result))
        self.assertNotIn('openid', str(result))
        self.assertEqual(self.client.get(path, params={'q': '%'}, headers=self.header).json()['players'], [])
        self.assertEqual(self.client.get(path, params={'q': '甲'}, headers=self.header).json()['players'], [])
        self.client.post('/api/friends', headers=self.header, json={'player_id': self.bob['id']})
        result = self.client.get(path, params={'q': '中文'}, headers=self.header).json()
        self.assertEqual(result['players'][0]['relationship'], 'outgoing')
        self.assertEqual(self.client.get(path, params={'q': '甲'}, headers=self.bob_header).json()['players'][0]['relationship'], 'incoming')
        self.client.patch('/api/friends/' + str(self.alice['id']), headers=self.bob_header, json={'accept': True})
        self.assertEqual(self.client.get(path, params={'q': '中文'}, headers=self.header).json()['players'][0]['relationship'], 'friends')

    def test_friend_profile_permissions_records_and_removal(self):
        path = '/api/friends/' + str(self.bob['id']) + '/profile'
        self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.get(path, headers=self.header).status_code, 403)
        self.client.post('/api/friends', headers=self.header, json={'player_id': self.bob['id']})
        self.assertEqual(self.client.get(path, headers=self.header).status_code, 403)
        self.client.patch('/api/friends/' + str(self.alice['id']), headers=self.bob_header, json={'accept': True})
        empty = self.client.get(path, headers=self.header).json()
        self.assertEqual(empty['records'], [])
        self.assertEqual(empty['completed_count'], 0)
        with patch.object(game, 'verify_audio', return_value=('芝麻开门', '匹配')):
            self.assertEqual(self.checkin().status_code, 200)
        avatar = self.avatar(header=self.bob_header).json()['avatar_url']
        self.client.patch('/api/me', headers=self.bob_header, json={'nickname': '好友新昵称'})
        result = self.client.get(path, headers=self.header).json()
        self.assertEqual(result['nickname'], '好友新昵称')
        self.assertEqual(result['avatar_url'], avatar)
        self.assertEqual(result['completed_count'], 1)
        self.assertEqual(result['records'][0]['task_id'], self.task['id'])
        self.assertEqual(result['records'][0]['place_name'], self.body['place_name'])
        for secret in ['token', 'openid', 'transcript', 'reason']:
            self.assertNotIn(secret, str(result))
        self.client.delete('/api/friends/' + str(self.alice['id']), headers=self.bob_header)
        self.assertEqual(self.client.get(path, headers=self.header).status_code, 403)

    def test_friend_profile_cursor_pagination_and_other_players(self):
        self.client.post('/api/friends', headers=self.header, json={'player_id': self.bob['id']})
        self.client.patch('/api/friends/' + str(self.alice['id']), headers=self.bob_header, json={'accept': True})
        with game.database() as db:
            for i in range(23):
                task = db.execute('INSERT INTO tasks(creator_id, place_name, address, latitude, longitude, spell, created_at) VALUES (?, ?, ?, 0, 0, ?, ?)',
                                  (self.alice['id'], '地点', '', '咒语', game.now())).lastrowid
                db.execute("INSERT INTO task_assignments VALUES (?, ?, 'public', 'accepted', ?, ?)", (task, self.bob['id'], game.now(), game.now()))
                db.execute('INSERT INTO checkins(task_id, player_id, transcript, reason, created_at) VALUES (?, ?, ?, ?, ?)',
                           (task, self.bob['id'], '咒语', '匹配', game.now()))
        path = '/api/friends/' + str(self.bob['id']) + '/profile'
        first = self.client.get(path, headers=self.header).json()
        second = self.client.get(path, params={'before': first['next_cursor']}, headers=self.header).json()
        self.assertEqual(len(first['records']), 20)
        self.assertEqual(len(second['records']), 3)
        self.assertIsNone(second['next_cursor'])
        self.assertEqual(len({r['id'] for r in first['records'] + second['records']}), 23)
        self.assertEqual(first['completed_count'], 23)
        stranger = self.client.post('/api/login', json={'code': 'stranger'}).json()
        self.assertEqual(self.client.get(path, headers={'Authorization': 'Bearer ' + stranger['token']}).status_code, 403)
        self.assertEqual(self.client.get(path, params={'before': 0}, headers=self.header).status_code, 422)

    def test_public_listing_needs_no_player(self):
        response = self.client.get("/api/tasks")
        self.assertEqual(response.status_code, 200)
        task = response.json()["tasks"][0]
        self.assertEqual(task["status"], "open")
        self.assertNotIn("token", str(task))
        self.assertNotIn("assignee", task)
        self.assertEqual(task["creator_avatar_url"], "")

    def test_creation_and_identity_require_bearer(self):
        self.assertEqual(self.client.post("/api/tasks", json=self.body).status_code, 401)
        self.assertEqual(self.client.get("/api/me", headers={"Authorization": "Bearer unknown"}).status_code, 401)

    def test_default_player_nickname(self):
        player = self.client.post("/api/login", json={"code": "new-player"}).json()
        self.assertEqual(player["nickname"], "玩家" + str(player["id"]))

    def test_nickname_update(self):
        response = self.client.patch("/api/me", json={"nickname": "新昵称"}, headers=self.header)
        self.assertEqual(response.json()["nickname"], "新昵称")
        task = self.client.get("/api/tasks").json()["tasks"][0]
        self.assertEqual(task["creator_name"], "新昵称")

    def test_nickname_rejects_another_players_name_and_trims_whitespace(self):
        for nickname in ('乙', ' 乙 '):
            response = self.client.patch('/api/me', json={'nickname': nickname}, headers=self.header)
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.json()['code'], 'NICKNAME_TAKEN')
            self.assertEqual(response.json()['detail'], '昵称已被使用，请换一个昵称')
        self.assertEqual(self.client.get('/api/me', headers=self.header).json()['nickname'], '甲')
        response = self.client.patch('/api/me', json={'nickname': ' 甲 '}, headers=self.header)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['nickname'], '甲')

    def test_new_player_default_nickname_skips_occupied_names(self):
        next_id = self.bob['id'] + 1
        for nickname_id, headers in ((next_id, self.header), (next_id + 1, self.bob_header)):
            response = self.client.patch('/api/me', json={'nickname': f'玩家{nickname_id}'}, headers=headers)
            self.assertEqual(response.status_code, 200)
        response = self.client.post('/api/login', json={'code': 'new-default-name'})
        self.assertEqual(response.status_code, 200)
        player = response.json()
        self.assertEqual(player['nickname'], f'玩家{next_id + 2}')
        self.assertEqual(self.client.post('/api/login', json={'code': 'new-default-name'}).json(), player)
        self.assertEqual(self.client.get('/api/me', headers=self.header).json()['nickname'], f'玩家{next_id}')

    def test_parallel_nickname_updates_reserve_name_for_one_player(self):
        gate = Barrier(2)
        headers = [self.header, self.bob_header]
        def rename(header):
            gate.wait(timeout=10)
            return self.client.patch('/api/me', json={'nickname': '共同昵称'}, headers=header)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(rename, headers))
        for index, result in enumerate(results):
            if result.status_code == 503:
                results[index] = self.client.patch('/api/me', json={'nickname': '共同昵称'}, headers=headers[index])
        self.assertEqual(sorted(result.status_code for result in results), [200, 409])
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM players WHERE nickname = '共同昵称'").fetchone()[0], 1)

    def test_avatar_uses_authenticated_player_and_public_image(self):
        response = self.avatar(player_id=self.bob["id"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["id"], self.alice["id"])
        url = response.json()["avatar_url"]
        self.assertEqual(url, f"/api/players/{self.alice['id']}/avatar?version=1")
        image_response = self.client.get(url)
        self.assertEqual(image_response.status_code, 200)
        self.assertEqual(image_response.headers["content-type"], "image/jpeg")
        self.assertEqual(image_response.headers["cache-control"], "public, max-age=31536000, immutable")
        self.assertEqual(self.client.get(f"/api/players/{self.alice['id']}/avatar").headers["cache-control"], "no-store")
        self.assertEqual(image_response.headers["x-content-type-options"], "nosniff")
        with Image.open(BytesIO(image_response.content)) as image:
            self.assertEqual(image.size, (12, 12))
            self.assertEqual(image.format, "JPEG")
        self.assertEqual(self.client.get(f"/api/players/{self.bob['id']}/avatar").status_code, 404)
        me = self.client.get("/api/me", headers=self.header).json()
        self.assertEqual(me["avatar_url"], url)
        self.assertNotIn("image", me)
        self.assertNotIn("openid", me)

    def test_avatar_replacement_keeps_one_image_and_changes_display_version(self):
        first = self.avatar().json()["avatar_url"]
        previous = self.client.get(first).content
        second = self.avatar(color="blue").json()["avatar_url"]
        self.assertNotEqual(first, second)
        self.assertEqual(second.split("?")[0], first.split("?")[0])
        current = self.client.get(second).content
        self.assertNotEqual(current, previous)
        self.assertEqual(self.client.get(first).content, current)
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM avatars").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT version FROM avatars").fetchone()[0], 2)

    def test_avatar_persists_after_login_and_initialization(self):
        url = self.avatar().json()["avatar_url"]
        game.init_database()
        again = self.client.post("/api/login", json={"code": "alice"}).json()
        me = self.client.get("/api/me", headers={"Authorization": "Bearer " + again["token"]}).json()
        self.assertEqual(me["avatar_url"], url)
        self.assertEqual(self.client.get(url).status_code, 200)
        self.client.patch("/api/me", headers=self.header, json={"nickname": "新昵称"})
        self.assertEqual(self.client.get("/api/me", headers=self.header).json()["avatar_url"], url)

    def test_avatar_requires_login_and_cannot_write_another_players_image(self):
        self.assertEqual(self.avatar(header={"Authorization": "Bearer invalid"}).status_code, 401)
        self.assertEqual(self.client.post("/api/me/avatar", files={"file": ("avatar.jpg", b"image")}).status_code, 401)
        self.assertEqual(self.client.post(f"/api/players/{self.bob['id']}/avatar", headers=self.header,
                                          files={"file": ("avatar.jpg", b"image")}).status_code, 405)
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM avatars").fetchone()[0], 0)

    def test_bad_avatar_keeps_existing_image(self):
        url = self.avatar().json()["avatar_url"]
        previous = self.client.get(url).content
        for raw in (b"", b"not-an-image", b"<svg xmlns='http://www.w3.org/2000/svg'></svg>",
                    b"\x89PNG\r\n\x1a\ntruncated"):
            with self.subTest(raw=raw):
                self.assertEqual(self.avatar(raw=raw).status_code, 400)
                self.assertEqual(self.client.get(url).content, previous)
                self.assertEqual(self.client.get("/api/me", headers=self.header).json()["avatar_url"], url)

    def test_avatar_size_limit(self):
        self.assertEqual(self.avatar(raw=b"x" * (game.MAX_UPLOAD_BYTES + 1)).status_code, 413)
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM avatars").fetchone()[0], 0)

    def test_avatar_strips_original_photo_metadata(self):
        image = Image.new("RGB", (12, 12), "red")
        exif = Image.Exif()
        exif[270] = "private photo description"
        output = BytesIO()
        image.save(output, format="JPEG", exif=exif)
        response = self.avatar(raw=output.getvalue())
        self.assertEqual(response.status_code, 200)
        with Image.open(BytesIO(self.client.get(response.json()["avatar_url"]).content)) as stored:
            self.assertFalse(stored.getexif())

    def test_missing_avatar_uses_empty_url(self):
        self.assertEqual(self.client.get("/api/me", headers=self.header).json()["avatar_url"], "")
        self.assertEqual(self.client.get("/api/players/999/avatar").status_code, 404)

    def test_creator_avatar_is_available_in_all_task_responses(self):
        url = self.avatar().json()["avatar_url"]
        listed = self.client.get("/api/tasks").json()["tasks"][0]
        detail = self.client.get(f"/api/tasks/{self.task['id']}").json()["task"]
        created = self.client.post("/api/tasks", json=self.body, headers=self.header).json()
        edited = self.edit(spell="一路顺风").json()
        for task in (listed, detail, created, edited):
            with self.subTest(task=task["id"]):
                self.assertEqual(task["creator_avatar_url"], url)
                self.assertNotIn("image", task)
                self.assertNotIn("openid", task)
                self.assertNotIn("token", task)
        self.avatar(color="blue", header=self.bob_header)
        self.assertEqual(self.client.get(f"/api/tasks/{self.task['id']}").json()["task"]["creator_avatar_url"], url)

    def test_avatar_change_updates_open_and_completed_tasks_without_changing_task_state(self):
        first = self.avatar().json()["avatar_url"]
        other = self.client.post("/api/tasks", json=self.body, headers=self.header).json()
        game.complete_task(self.task, self.bob, "芝麻开门", "一致")
        completed = game.find_task(self.task["id"])
        second = self.avatar(color="blue").json()["avatar_url"]
        self.assertNotEqual(first, second)
        tasks = self.client.get("/api/tasks").json()["tasks"]
        self.assertEqual({task["id"] for task in tasks}, {self.task["id"], other["id"]})
        for task in tasks:
            self.assertEqual(task["creator_avatar_url"], second)
            self.assertEqual(task["version"], 1)
        self.assertEqual(game.find_task(self.task["id"])["closed_at"], completed["closed_at"])
        self.assertEqual(game.find_task(other["id"])["status"], "open")

    def test_successful_checkin_keeps_creator_avatar_in_response(self):
        url = self.avatar().json()["avatar_url"]
        with patch.object(game, "verify_audio", return_value=("芝麻开门", "一致")):
            response = self.checkin()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["task"]["creator_avatar_url"], url)

    def test_invalid_tasks_rejected(self):
        for change in ({"spell": " "}, {"spell": "字" * 21}, {"latitude": 91},
                       {"longitude": 181}, {"spell": "!!!"}, {"assignee_id": 2}):
            with self.subTest(change=change):
                self.assertEqual(self.client.post("/api/tasks", json={**self.body, **change}, headers=self.header).status_code, 422)

    def test_create_checks_spell_with_authenticated_player(self):
        self.moderation.assert_called_once_with("芝麻开门", self.alice["id"])
        self.assertNotIn("openid", self.client.get("/api/me", headers=self.header).json())

    def test_rejected_spell_or_unavailable_checker_never_creates_task(self):
        for status in (400, 401, 502, 503, 504):
            with self.subTest(status=status):
                self.moderation.side_effect = HTTPException(status, "内容安全检测未通过")
                response = self.client.post("/api/tasks", json=self.body, headers=self.header)
                self.assertEqual(response.status_code, status)
                self.assertEqual(len(self.client.get("/api/tasks").json()["tasks"]), 1)

    def test_invalid_or_unauthorized_creation_does_not_spend_moderation_quota(self):
        self.moderation.reset_mock()
        self.assertEqual(self.client.post("/api/tasks", json=self.body).status_code, 401)
        self.assertEqual(self.client.post("/api/tasks", json={**self.body, "spell": "!!!"}, headers=self.header).status_code, 422)
        self.moderation.assert_not_called()

    def test_checkin_does_not_repeat_spell_moderation(self):
        self.moderation.reset_mock()
        with patch.object(game, "verify_audio", return_value=("芝麻开门", "一致")):
            self.assertEqual(self.checkin().status_code, 200)
        self.moderation.assert_not_called()

    def test_missing_task(self):
        self.assertEqual(self.client.get("/api/tasks/999").status_code, 404)

    def test_invalid_resource_ids_are_rejected_before_database_access(self):
        for value in ("0", "-1", str(2 ** 80)):
            for path in (f"/api/tasks/{value}", f"/api/players/{value}/avatar", f"/api/friends/{value}/profile"):
                with self.subTest(path=path):
                    self.assertEqual(self.client.get(path, headers=self.header).status_code, 422)
        for version in (True, 1.5, 2 ** 80):
            self.assertEqual(self.edit(version=version).status_code, 422)

    def test_excessive_content_length_is_bounded_before_integer_conversion(self):
        response = self.client.post("/api/login", content=b"{}", headers={"content-length": "9" * 5000})
        self.assertEqual(response.status_code, 413)

    def test_any_player_can_win_and_task_ends(self):
        with patch.object(game, "verify_audio", return_value=("纸马开门", "读音一致")) as verify:
            result = self.checkin()
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json()["task"]["status"], "completed")
            self.assertEqual(result.json()["record"]["player_id"], self.bob["id"])
            self.assertEqual(len(result.json()["records"]), 1)
            self.assertEqual(result.json()["records"][0]["nickname"], "乙")
            self.assertIn("verify;dur=", result.headers["Server-Timing"])
            self.assertIn("database;dur=", result.headers["Server-Timing"])
            self.assertEqual(self.checkin(self.header).status_code, 409)
            self.assertEqual(self.checkin().status_code, 409)
            self.assertEqual(verify.call_count, 1)
        detail = self.client.get("/api/tasks/" + str(self.task["id"])).json()
        self.assertEqual(detail["task"]["success_count"], 1)
        self.assertEqual(len(detail["records"]), 1)
        self.assertNotIn("transcript", detail["records"][0])

    def test_outside_location_never_calls_stt(self):
        with patch.object(game, "verify_audio") as verify:
            self.assertEqual(self.checkin(latitude="1").status_code, 400)
            verify.assert_not_called()

    def test_accuracy_plus_ten_boundary(self):
        latitude = 14.9 / 6371008.8 * 180 / game.math.pi
        with patch.object(game, "verify_audio", return_value=("芝麻开门", "一致")):
            self.assertEqual(self.checkin(latitude=str(latitude), accuracy="5").status_code, 200)

    def test_invalid_accuracy_rejected(self):
        for accuracy in ("0", "-1", "nan", "inf"):
            with self.subTest(accuracy=accuracy), patch.object(game, "verify_audio") as verify:
                self.assertEqual(self.checkin(accuracy=accuracy).status_code, 422)
                verify.assert_not_called()

    def test_failed_spell_does_not_finish_task(self):
        with patch.object(game, "verify_audio", side_effect=HTTPException(400, "咒语未匹配")):
            self.assertEqual(self.checkin().status_code, 400)
        self.assertEqual(self.client.get("/api/tasks").json()["tasks"][0]["status"], "open")

    def test_completion_conditional_update_allows_one_record(self):
        game.complete_task(self.task, self.bob, "芝麻开门", "一致")
        with self.assertRaises(HTTPException) as error:
            game.complete_task(self.task, self.alice, "芝麻开门", "一致")
        self.assertEqual(error.exception.status_code, 409)
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM checkins").fetchone()[0], 1)

    def test_record_failure_rolls_back_task_close(self):
        with self.assertRaises(sqlite3.IntegrityError):
            game.complete_task(self.task, {"id": 999, "nickname": "无效"}, "芝麻开门", "一致")
        self.assertEqual(game.find_task(self.task["id"])["status"], "open")

    def test_my_counts_and_records(self):
        game.complete_task(self.task, self.bob, "芝麻开门", "一致")
        alice = self.client.get("/api/me", headers=self.header).json()
        bob = self.client.get("/api/me", headers=self.bob_header).json()
        self.assertEqual(alice["published_count"], 1)
        self.assertEqual(bob["completed_count"], 1)

    def test_my_record_pages_preserve_total_and_cursor_when_new_record_arrives(self):
        with game.database() as db:
            for index in range(23):
                task_id = db.execute("""INSERT INTO tasks(creator_id, place_name, address, latitude, longitude, spell, created_at)
                    VALUES (?, ?, '', 0, 0, '芝麻开门', ?)""", (self.alice["id"], f"地点{index}", game.now())).lastrowid
                db.execute("INSERT INTO task_assignments VALUES (?, ?, 'public', 'accepted', ?, ?)", (task_id, self.bob['id'], game.now(), game.now()))
                db.execute("INSERT INTO checkins(task_id, player_id, transcript, reason, created_at) VALUES (?, ?, '私有转写', '一致', ?)",
                           (task_id, self.bob["id"], game.now()))
        first = self.client.get("/api/me", headers=self.bob_header).json()
        self.assertEqual((len(first["records"]), first["completed_count"]), (20, 23))
        game.complete_task(self.task, self.bob, "芝麻开门", "一致")
        second = self.client.get("/api/me", headers=self.bob_header, params={"before": first["next_cursor"]}).json()
        self.assertEqual((len(second["records"]), second["completed_count"]), (3, 24))
        self.assertIsNone(second["next_cursor"])
        ids = [record["id"] for record in first["records"] + second["records"]]
        self.assertEqual(len(set(ids)), 23)
        self.assertEqual(ids, sorted(ids, reverse=True))
        self.assertEqual(self.client.get("/api/me", headers=self.header).json()["records"], [])
        self.assertNotIn("transcript", str(first["records"]))
        for before in (0, -1, 2 ** 80, "invalid"):
            self.assertEqual(self.client.get("/api/me", headers=self.bob_header, params={"before": before}).status_code, 422)

    def test_records_include_other_tasks_at_same_place(self):
        other = self.client.post("/api/tasks", json={**self.body, "spell": "一路顺风"}, headers=self.header).json()
        game.complete_task(other, self.alice, "一路顺风", "一致")
        detail = self.client.get("/api/tasks/" + str(self.task["id"])).json()
        self.assertEqual(detail["records"][0]["task_id"], other["id"])

    def test_multiple_players_complete_same_task_until_limit(self):
        self.task = self.edit(max_success_count=3).json()
        third = self.client.post("/api/login", json={"code": "charlie"}).json()
        third_header = {"Authorization": "Bearer " + third["token"]}
        with patch.object(game, "verify_audio", return_value=("芝麻开门", "一致")):
            first = self.checkin().json()
            self.assertEqual((first["task"]["status"], first["task"]["success_count"]), ("open", 1))
            self.assertTrue(first["task"]["my_checkin_at"])
            self.assertEqual(self.checkin(self.header).json()["task"]["status"], "open")
            last = self.checkin(third_header).json()
        self.assertEqual((last["task"]["status"], last["task"]["success_count"]), ("completed", 3))
        self.assertEqual({record["player_id"] for record in last["records"]}, {self.alice["id"], self.bob["id"], third["id"]})
        tasks = self.client.get("/api/tasks").json()["tasks"]
        self.assertEqual(len(tasks), 1)
        self.assertEqual(tasks[0]["success_count"], 3)

    def test_duplicate_player_is_rejected_before_speech_and_does_not_consume_slot(self):
        self.task = self.edit(max_success_count=3).json()
        with patch.object(game, "verify_audio", return_value=("芝麻开门", "一致")) as verify:
            self.assertEqual(self.checkin().status_code, 200)
            duplicate = self.checkin()
            self.assertEqual(duplicate.status_code, 409)
            self.assertIn("每名玩家", duplicate.json()["detail"])
            self.assertEqual(verify.call_count, 1)
        self.assertEqual(game.find_task(self.task["id"])["success_count"], 1)

    def test_last_slot_is_rechecked_after_another_player_finishes(self):
        self.task = self.edit(max_success_count=2).json()
        third = self.client.post("/api/login", json={"code": "charlie"}).json()
        game.complete_task(self.task, self.bob, "芝麻开门", "一致")
        def verify(raw, spell):
            game.complete_task(self.task, third, spell, "一致")
            return spell, "一致"
        with patch.object(game, "verify_audio", side_effect=verify):
            self.assertEqual(self.checkin(self.header).status_code, 409)
        task = game.find_task(self.task["id"])
        self.assertEqual((task["success_count"], task["status"]), (2, "completed"))
        self.assertIsNone(game.find_task(task["id"], self.alice["id"])["my_checkin_at"])

    def test_personal_completion_does_not_close_public_task(self):
        self.task = self.edit(max_success_count=2).json()
        game.complete_task(self.task, self.bob, "芝麻开门", "一致")
        for header, completed in (({}, False), (self.header, False), (self.bob_header, True)):
            listed = self.client.get("/api/tasks", headers=header).json()["tasks"][0]
            detail = self.client.get("/api/tasks/1", headers=header).json()["task"]
            for task in (listed, detail):
                self.assertEqual(task["status"], "open")
                self.assertEqual(bool(task["my_checkin_at"]), completed)

    def test_task_with_successful_records_is_locked_for_editing(self):
        self.task = self.edit(max_success_count=3).json()
        game.complete_task(self.task, self.bob, "芝麻开门", "一致")
        self.moderation.reset_mock()
        self.assertEqual(self.edit(spell="一路顺风", version=self.task["version"]).status_code, 409)
        self.moderation.assert_not_called()
        self.assertEqual(game.find_task(self.task["id"])["spell"], "芝麻开门")

    def test_task_rule_values_are_validated_before_moderation(self):
        self.moderation.reset_mock()
        for changes in ({"radius": 0}, {"radius": 1.5}, {"radius": True}, {"max_success_count": 0},
                        {"max_success_count": -1}, {"max_success_count": 1.5}, {"max_success_count": True},
                        {"max_success_count": 2 ** 63}, {"deadline": "2000-01-01T00:00:00Z"},
                        {"deadline": "2099-01-01T00:00:00"}):
            with self.subTest(changes=changes):
                self.assertEqual(self.client.post("/api/tasks", headers=self.header, json={**self.body, **changes}).status_code, 422)
        self.moderation.assert_not_called()

    def test_custom_radius_is_used_by_server(self):
        self.task = self.edit(radius=50).json()
        latitude = 54.9 / 6371008.8 * 180 / game.math.pi
        with patch.object(game, "verify_audio", return_value=("芝麻开门", "一致")) as verify:
            self.assertEqual(self.checkin(latitude=str(latitude + 0.00001)).status_code, 400)
            verify.assert_not_called()
            self.assertEqual(self.checkin(latitude=str(latitude)).status_code, 200)

    def test_expired_task_is_visible_and_cannot_call_speech(self):
        deadline = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
        self.task = self.edit(deadline=deadline).json()
        with patch.object(game, "now", return_value=(datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()):
            with patch.object(game, "verify_audio") as verify:
                self.assertEqual(self.checkin().status_code, 409)
                verify.assert_not_called()
            task = self.client.get("/api/tasks").json()["tasks"][0]
            self.assertEqual((task["status"], task["closed_at"]), ("expired", deadline))
            self.assertEqual(self.edit().status_code, 409)

    def test_deadline_is_rechecked_after_speech(self):
        deadline = datetime.now(timezone.utc) + timedelta(hours=1)
        self.task = self.edit(deadline=deadline.isoformat()).json()
        with patch.object(game, "verify_audio", return_value=("芝麻开门", "一致")):
            def clock():
                return (deadline + timedelta(seconds=1)).isoformat()
            with patch.object(game, "now", side_effect=[datetime.now(timezone.utc).isoformat(), clock()]):
                self.assertEqual(self.checkin().status_code, 409)
        self.assertEqual(game.find_task(self.task["id"])["success_count"], 0)

    def test_success_record_shows_current_avatar_without_transcript(self):
        avatar = self.avatar(header=self.bob_header).json()["avatar_url"]
        game.complete_task(self.task, self.bob, "私有识别结果", "一致")
        records = self.client.get("/api/tasks/1").json()["records"]
        self.assertEqual(records[0]["avatar_url"], avatar)
        self.assertNotIn("transcript", records[0])
        self.assertNotIn("openid", records[0])

    def test_existing_database_upgrade_preserves_completed_records(self):
        database = "file:voice-checkin-migration?mode=memory&cache=shared"
        with closing(sqlite3.connect(database, uri=True)) as anchor, patch.object(game, "DATABASE", database):
            anchor.executescript("""
                CREATE TABLE players(id INTEGER PRIMARY KEY, nickname TEXT NOT NULL, token TEXT NOT NULL UNIQUE, openid TEXT NOT NULL UNIQUE);
                CREATE TABLE tasks(id INTEGER PRIMARY KEY, creator_id INTEGER NOT NULL REFERENCES players(id), place_name TEXT NOT NULL,
                    address TEXT NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL, spell TEXT NOT NULL,
                    created_at TEXT NOT NULL, closed_at TEXT, version INTEGER NOT NULL DEFAULT 1);
                CREATE TABLE checkins(id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL UNIQUE REFERENCES tasks(id),
                    player_id INTEGER NOT NULL REFERENCES players(id), transcript TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL);
                INSERT INTO players VALUES (1, '甲', 'a', 'a'), (2, '乙', 'b', 'b');
                INSERT INTO tasks VALUES (1, 1, '原地点', '原地址', 0, 0, '芝麻开门', '2020-01-01T00:00:00+00:00', '2020-01-02T00:00:00+00:00', 1);
                INSERT INTO checkins VALUES (1, 1, 2, '芝麻开门', '一致', '2020-01-02T00:00:00+00:00');
            """)
            game.init_database()
            game.init_database()
            task = game.find_task(1)
            self.assertEqual((task["success_count"], task["max_success_count"], task["radius"], task["status"]), (1, 1, 10, "completed"))
            with game.database() as db:
                self.assertEqual(db.execute("SELECT transcript FROM checkins WHERE id = 1").fetchone()[0], "芝麻开门")
                # 同一序号受唯一约束；重复成功通过新序号分配。
                db.execute("INSERT INTO task_assignments VALUES (1, 1, 'public', 'accepted', ?, ?)", (game.now(), game.now()))
                db.execute("INSERT INTO checkins(task_id, player_id, transcript, reason, created_at) VALUES (1, 1, '芝麻开门', '一致', ?)", (game.now(),))
            with self.assertRaises(sqlite3.IntegrityError), game.database() as db:
                db.execute("INSERT INTO checkins(task_id, player_id, transcript, reason, created_at) VALUES (1, 1, '芝麻开门', '一致', ?)", (game.now(),))

    def test_request_size_limit(self):
        response = self.client.post("/api/login", content=b"x" * (game.MAX_UPLOAD_BYTES + 1))
        self.assertEqual(response.status_code, 413)

    def test_game_does_not_accept_rule_fallback(self):
        request = httpx.Request("POST", "http://speech/judge")
        transcribed = httpx.Response(200, json={"text": "芝麻开门"}, request=request)
        judged = httpx.Response(200, json={"match": True, "source": "fallback"}, request=request)
        with patch.object(game.httpx, "Client") as client:
            client.return_value.__enter__.return_value.post.side_effect = [transcribed, judged]
            with self.assertRaises(HTTPException) as error:
                game.verify_audio(b"audio", "芝麻开门")
            self.assertEqual(error.exception.status_code, 503)

    def test_game_accepts_exact_phonetic_match(self):
        request = httpx.Request("POST", "http://speech/judge")
        responses = [httpx.Response(200, json={"text": "纸马开门"}, request=request),
                     httpx.Response(200, json={"match": True, "source": "phonetic", "reason": "音节一致"}, request=request)]
        with patch.object(game.httpx, "Client") as client:
            client.return_value.__enter__.return_value.post.side_effect = responses
            self.assertEqual(game.verify_audio(b"audio", "芝麻开门"), ("纸马开门", "音节一致"))

    def test_upstream_audio_errors_keep_safe_actionable_status(self):
        request = httpx.Request('POST', 'http://speech/v1/audio/transcriptions')
        for upstream, expected in ((400, 400), (413, 413), (429, 503), (503, 503), (504, 504), (401, 502), (500, 502)):
            with self.subTest(upstream=upstream), patch.object(game.httpx, 'Client') as client:
                client.return_value.__enter__.return_value.post.return_value = httpx.Response(
                    upstream, json={'detail': 'private-server-error'}, request=request)
                with self.assertRaises(HTTPException) as error:
                    game.verify_audio(b'audio', '芝麻开门')
                self.assertEqual(error.exception.status_code, expected)
                self.assertNotIn('private', error.exception.detail)

    def test_malformed_speech_payload_never_creates_success(self):
        request = httpx.Request("POST", "http://speech/test")
        cases = [(payload, None, 502) for payload in (None, [], "text", {}, {"text": None}, {"text": 12})]
        cases += [({"text": "芝麻开门"}, payload, 502) for payload in (None, [], True, "matched")]
        cases += [({"text": "芝麻开门"}, {"match": True, "source": "exact", "reason": []}, 502),
                  ({"text": "咒" * 501}, None, 400)]
        for transcribed, judged, status in cases:
            with self.subTest(transcribed=transcribed, judged=judged):
                responses = [httpx.Response(200, json=transcribed, request=request),
                             httpx.Response(200, json=judged, request=request)]
                with patch.object(game.httpx, "Client") as client:
                    client.return_value.__enter__.return_value.post.side_effect = responses
                    response = self.checkin()
                self.assertEqual(response.status_code, status)
                self.assertEqual(game.find_task(self.task["id"])["success_count"], 0)

    def test_deadline_passing_during_moderation_cannot_create_task(self):
        deadline = datetime.now(timezone.utc) + timedelta(hours=1)
        with patch.object(game, "now", return_value=(deadline + timedelta(seconds=1)).isoformat()):
            response = self.client.post("/api/tasks", headers=self.header,
                                        json={**self.body, "deadline": deadline.isoformat()})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(len(self.client.get("/api/tasks").json()["tasks"]), 1)

    def test_deadline_passing_during_moderation_cannot_replace_valid_task(self):
        original = game.find_task(self.task["id"])
        deadline = datetime.now(timezone.utc) + timedelta(hours=1)
        with patch.object(game, "now", return_value=(deadline + timedelta(seconds=1)).isoformat()):
            response = self.edit(spell="一路顺风", deadline=deadline.isoformat())
        self.assertEqual(response.status_code, 422)
        self.assertEqual(game.find_task(self.task["id"]), original)

    def edit(self, header=None, **changes):
        return self.client.patch("/api/tasks/" + str(self.task["id"]), headers=header or self.header,
                                 json={**self.body, "version": self.task["version"], **changes})

    def test_creator_edits_location_and_spell_in_place(self):
        self.moderation.reset_mock()
        response = self.edit(place_name="新地点", latitude=1, longitude=2, address="新地址", spell="一路顺风")
        self.assertEqual(response.status_code, 200)
        changed = response.json()
        self.assertEqual(changed["id"], self.task["id"])
        self.assertEqual(changed["creator_id"], self.alice["id"])
        self.assertEqual(changed["created_at"], self.task["created_at"])
        self.assertEqual(changed["spell"], "一路顺风")
        self.assertEqual((changed["latitude"], changed["longitude"]), (1, 2))
        self.assertEqual(changed["version"], 2)
        self.assertEqual(self.client.get("/api/me", headers=self.header).json()["published_count"], 1)
        self.moderation.assert_called_once_with("一路顺风", self.alice["id"])

    def test_rejected_edit_preserves_content_and_version(self):
        original = game.find_task(self.task["id"])
        for status in (400, 401, 502, 503, 504):
            with self.subTest(status=status):
                self.moderation.side_effect = HTTPException(status, "内容安全检测未通过")
                self.assertEqual(self.edit(spell="另一句咒语", latitude=1).status_code, status)
                self.assertEqual(game.find_task(self.task["id"]), original)

    def test_invalid_edit_does_not_spend_moderation_quota(self):
        self.moderation.reset_mock()
        self.assertEqual(self.edit(self.bob_header).status_code, 403)
        self.assertEqual(self.edit(version=2).status_code, 409)
        game.complete_task(self.task, self.bob, "芝麻开门", "一致")
        self.assertEqual(self.edit().status_code, 409)
        self.moderation.assert_not_called()

    def test_task_change_during_moderation_does_not_overwrite_content(self):
        def change_version(spell, player_id):
            with game.database() as db:
                db.execute("UPDATE tasks SET version = version + 1 WHERE id = ?", (self.task["id"],))
        self.moderation.side_effect = change_version
        self.assertEqual(self.edit(spell="另一句咒语").status_code, 409)
        task = game.find_task(self.task["id"])
        self.assertEqual(task["spell"], "芝麻开门")
        self.assertEqual(task["version"], 2)

    def test_edit_requires_creator_and_valid_session(self):
        self.assertEqual(self.client.patch("/api/tasks/1", json={**self.body, "version": 1}).status_code, 401)
        self.assertEqual(self.edit(self.bob_header).status_code, 403)
        self.assertEqual(self.client.patch("/api/tasks/999", headers=self.header,
                                          json={**self.body, "version": 1}).status_code, 404)
        self.assertEqual(game.find_task(self.task["id"])["version"], 1)

    def test_edit_reuses_task_validation_and_requires_version(self):
        for changes in ({"latitude": 91}, {"spell": ""}, {"spell": "!!!"},
                        {"spell": "字" * 21}, {"creator_id": self.bob["id"]}, {"version": 0}):
            with self.subTest(changes=changes):
                self.assertEqual(self.edit(**changes).status_code, 422)
        self.assertEqual(self.client.patch("/api/tasks/1", json=self.body, headers=self.header).status_code, 422)

    def test_completed_task_cannot_change_and_record_is_preserved(self):
        game.complete_task(self.task, self.bob, "芝麻开门", "一致")
        self.assertEqual(self.edit(spell="一路顺风").status_code, 409)
        detail = self.client.get("/api/tasks/1").json()
        self.assertEqual(detail["task"]["spell"], "芝麻开门")
        self.assertEqual(detail["records"][0]["spell"], "芝麻开门")
        self.assertEqual(detail["records"][0]["player_id"], self.bob["id"])

    def test_stale_edit_cannot_overwrite_new_content(self):
        self.assertEqual(self.edit(spell="一路顺风").status_code, 200)
        self.assertEqual(self.edit(spell="第二次修改").status_code, 409)
        self.assertEqual(game.find_task(self.task["id"])["spell"], "一路顺风")

    def test_stale_recording_never_calls_speech_or_completes_task(self):
        self.edit(spell="一路顺风")
        with patch.object(game, "verify_audio") as verify:
            self.assertEqual(self.checkin().status_code, 409)
            verify.assert_not_called()
        self.assertEqual(game.find_task(self.task["id"])["status"], "open")

    def test_edit_during_speech_verification_invalidates_old_result(self):
        def verify(raw, spell):
            self.assertEqual(spell, "芝麻开门")
            self.assertEqual(self.edit(spell="一路顺风").status_code, 200)
            return "芝麻开门", "一致"
        with patch.object(game, "verify_audio", side_effect=verify):
            self.assertEqual(self.checkin().status_code, 409)
        self.assertEqual(game.find_task(self.task["id"])["status"], "open")
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM checkins").fetchone()[0], 0)

    def test_new_task_version_uses_new_location_and_spell(self):
        self.edit(latitude=1, spell="一路顺风")
        with patch.object(game, "verify_audio", return_value=("一路顺风", "一致")) as verify:
            self.assertEqual(self.checkin(version=2).status_code, 400)
            verify.assert_not_called()
            response = self.checkin(latitude="1", version=2)
            self.assertEqual(response.status_code, 200)
            verify.assert_called_once_with(b"audio", "一路顺风")

    def test_wechat_login_recovers_same_player_across_sessions(self):
        first = self.client.post("/api/login", json={"code": "alice"}).json()
        second = self.client.post("/api/login", json={"code": "alice"}).json()
        self.assertEqual(first, second)
        self.assertEqual(first["id"], self.alice["id"])
        self.assertEqual(first["identity_mode"], "wechat")
        self.assertEqual(set(first), {"id", "nickname", "token", "identity_mode"})
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM players").fetchone()[0], 2)

    def test_login_requires_code_and_rejects_client_identity(self):
        for body in ({}, {"code": " "}, {"code": "a" * 257}, {"code": "alice", "openid": "forged"}):
            with self.subTest(body=body):
                self.assertEqual(self.client.post("/api/login", json=body).status_code, 422)

    def test_login_as_another_wechat_account_never_moves_bound_data(self):
        result = self.client.post("/api/login", json={"code": "bob"}, headers=self.header)
        self.assertEqual(result.json()["id"], self.bob["id"])
        self.assertEqual(game.find_task(self.task["id"])["creator_id"], self.alice["id"])
        self.assertEqual(self.client.get("/api/me", headers=self.header).status_code, 200)

    def test_failed_wechat_validation_does_not_create_player(self):
        with patch.object(game, "exchange_wechat_code", side_effect=HTTPException(400, "登录凭证失效")):
            result = self.client.post("/api/login", json={"code": "bad"})
        self.assertEqual(result.status_code, 400)
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM players").fetchone()[0], 2)

    def test_player_requires_nonnull_and_unique_wechat_identity(self):
        for statement in (
            "INSERT INTO players(nickname, token) VALUES ('玩家', 'test-token')",
            "INSERT INTO players(nickname, token, openid) VALUES ('玩家', 'test-token', 'openid-alice')",
        ):
            with self.subTest(statement=statement), self.assertRaises(sqlite3.IntegrityError), game.database() as db:
                db.execute(statement)

    def test_database_initialization_keeps_current_data(self):
        game.init_database()
        game.init_database()
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM players").fetchone()[0], 2)
            self.assertEqual(db.execute("SELECT openid FROM players WHERE id = ?", (self.alice["id"],)).fetchone()[0], "openid-alice")
        self.assertEqual(game.find_task(self.task["id"])["creator_id"], self.alice["id"])


class WechatExchangeTests(unittest.TestCase):
    """独立覆盖 code2Session 参数、错误映射与凭证脱敏，不调用真实微信。"""
    def setUp(self):
        for name, value in (("WECHAT_APP_ID", "test-app-id"), ("WECHAT_APP_SECRET", "test-secret")):
            patcher = patch.object(game, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def exchange(self, payload):
        response = httpx.Response(200, json=payload,
                                  request=httpx.Request("GET", "https://api.weixin.qq.com/sns/jscode2session"))
        with patch.object(game.httpx, "Client") as client:
            client.return_value.__enter__.return_value.get.return_value = response
            result = game.exchange_wechat_code("native-code")
            params = client.return_value.__enter__.return_value.get.call_args.kwargs["params"]
            self.assertEqual(params["appid"], "test-app-id")
            self.assertEqual(params["secret"], "test-secret")
            self.assertEqual(params["js_code"], "native-code")
            self.assertEqual(params["grant_type"], "authorization_code")
            return result

    def test_server_exchanges_code_and_uses_openid(self):
        self.assertEqual(self.exchange({"openid": "test-openid", "session_key": "private-session"}), "test-openid")

    def test_wechat_errors_are_sanitized(self):
        for code, status in ((40029, 400), (40163, 400), (40125, 503), (40013, 503), (45011, 429), (-1, 502)):
            with self.subTest(code=code), self.assertRaises(HTTPException) as error:
                self.exchange({"errcode": code, "errmsg": "sensitive-provider-response"})
            self.assertEqual(error.exception.status_code, status)
            self.assertNotIn("sensitive", error.exception.detail)

    def test_malformed_provider_results_rejected(self):
        for payload in ({}, [], {"openid": ""}, {"openid": 1}):
            with self.subTest(payload=payload), self.assertRaises(HTTPException) as error:
                self.exchange(payload)
            self.assertEqual(error.exception.status_code, 502)

    def test_transport_failures_do_not_expose_request_credentials(self):
        for failure, status in ((httpx.ReadTimeout("test-secret"), 504), (httpx.ConnectError("test-secret"), 502)):
            with patch.object(game.httpx, "Client") as client:
                client.return_value.__enter__.return_value.get.side_effect = failure
                with self.assertRaises(HTTPException) as error:
                    game.exchange_wechat_code("native-code")
                self.assertEqual(error.exception.status_code, status)
                self.assertNotIn("test-secret", error.exception.detail)

    def test_missing_server_configuration_stops_login(self):
        with patch.object(game, "WECHAT_APP_SECRET", ""), self.assertRaises(HTTPException) as error:
            game.exchange_wechat_code("native-code")
        self.assertEqual(error.exception.status_code, 503)


class ContentSecurityTests(unittest.TestCase):
    """验证官方请求协议、凭证缓存与失败阻止写入，不消耗真实检测额度。"""
    def setUp(self):
        for name, value in (("DATABASE", "file:content-security-test?mode=memory&cache=shared"),
                            ("WECHAT_APP_ID", "test-app-id"), ("WECHAT_APP_SECRET", "test-secret"),
                            ("_wechat_access_token", ""), ("_wechat_token_expires_at", 0)):
            patcher = patch.object(game, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.anchor = sqlite3.connect(game.DATABASE, uri=True)
        self.addCleanup(self.anchor.close)
        game.init_database()
        with game.database() as db:
            db.execute("INSERT INTO players(id, nickname, token, openid) VALUES (1, '玩家', 'player-session', 'private-openid')")
        patcher = patch.object(game.httpx, "Client")
        self.factory = patcher.start()
        self.addCleanup(patcher.stop)
        self.client = self.factory.return_value.__enter__.return_value
        self.token = {"access_token": "private-access-token", "expires_in": 7200}
        self.passed = {"errcode": 0, "result": {"suggest": "pass", "label": 100}}

    def respond(self, *payloads):
        self.client.post.side_effect = [httpx.Response(200, json=payload,
                                                     request=httpx.Request("POST", "https://api.weixin.qq.com/test"))
                                        for payload in payloads]

    def test_official_request_uses_server_identity_and_spell(self):
        self.respond(self.token, self.passed)
        self.assertIsNone(game.check_spell("芝麻开门", 1))
        token_call, check_call = self.client.post.call_args_list
        self.assertEqual(token_call.args, ("https://api.weixin.qq.com/cgi-bin/stable_token",))
        self.assertEqual(token_call.kwargs["json"], {
            "grant_type": "client_credential", "appid": "test-app-id", "secret": "test-secret"})
        self.assertEqual(check_call.args, ("https://api.weixin.qq.com/wxa/msg_sec_check",))
        self.assertEqual(check_call.kwargs["params"], {"access_token": "private-access-token"})
        self.assertEqual(check_call.kwargs["json"], {
            "version": 2, "scene": 3, "openid": "private-openid", "content": "芝麻开门"})

    def test_token_cache_reuse_and_expiration(self):
        self.respond(self.token, self.passed, self.passed, self.token, self.passed)
        game.check_spell("芝麻开门", 1)
        game.check_spell("一路顺风", 1)
        self.assertEqual(self.client.post.call_count, 3)
        game._wechat_token_expires_at = 0
        game.check_spell("天天开心", 1)
        self.assertEqual(self.client.post.call_count, 5)

    def test_invalid_token_clears_cache_for_next_request(self):
        self.respond(self.token, {"errcode": 40001}, self.token, self.passed)
        with self.assertRaises(HTTPException) as error:
            game.check_spell("芝麻开门", 1)
        self.assertEqual(error.exception.status_code, 503)
        self.assertEqual(game._wechat_token_expires_at, 0)
        game.check_spell("芝麻开门", 1)
        self.assertEqual(self.client.post.call_count, 4)

    def test_risky_and_review_require_spell_change(self):
        for suggest in ("risky", "review"):
            with self.subTest(suggest=suggest):
                game._wechat_token_expires_at = 0
                self.respond(self.token, {"errcode": 0, "result": {"suggest": suggest}})
                with self.assertRaises(HTTPException) as error:
                    game.check_spell("测试咒语", 1)
                self.assertEqual(error.exception.status_code, 400)
                self.assertIn("请修改", error.exception.detail)

    def test_missing_or_invalid_verdict_never_passes(self):
        for payload in ({}, [], {"errcode": 0}, {"errcode": 0, "result": []},
                        {"errcode": 0, "result": {"suggest": "unknown"}},
                        {"result": {"suggest": "pass"}}):
            with self.subTest(payload=payload):
                game._wechat_token_expires_at = 0
                self.respond(self.token, payload)
                with self.assertRaises(HTTPException) as error:
                    game.check_spell("芝麻开门", 1)
                self.assertEqual(error.exception.status_code, 502)

    def test_provider_errors_are_sanitized_and_block_publication(self):
        for code, status in ((61010, 401), (40164, 503), (44991, 503), (45009, 503),
                             (45011, 503), (48001, 503), (-1, 503)):
            with self.subTest(code=code):
                game._wechat_token_expires_at = 0
                self.respond(self.token, {"errcode": code, "errmsg": "private-openid private-access-token"})
                with self.assertRaises(HTTPException) as error:
                    game.check_spell("芝麻开门", 1)
                self.assertEqual(error.exception.status_code, status)
                self.assertNotIn("private", error.exception.detail)

    def test_malformed_token_never_reaches_content_api(self):
        for payload in ({}, {"access_token": "", "expires_in": 7200},
                        {"access_token": 1, "expires_in": 7200},
                        {"access_token": "private", "expires_in": 0},
                        {"access_token": "private", "expires_in": True}):
            with self.subTest(payload=payload):
                self.client.post.reset_mock()
                self.respond(payload)
                with self.assertRaises(HTTPException) as error:
                    game.check_spell("芝麻开门", 1)
                self.assertEqual(error.exception.status_code, 502)
                self.assertEqual(self.client.post.call_count, 1)

    def test_transport_failures_hide_credentials(self):
        for failure, status in ((httpx.ReadTimeout("private-access-token"), 504),
                                (httpx.ConnectError("test-secret"), 502)):
            with self.subTest(status=status):
                self.client.post.side_effect = failure
                with self.assertRaises(HTTPException) as error:
                    game.check_spell("芝麻开门", 1)
                self.assertEqual(error.exception.status_code, status)
                self.assertNotIn("private", error.exception.detail)
                self.assertNotIn("test-secret", error.exception.detail)

    def test_missing_configuration_blocks_check(self):
        with patch.object(game, "WECHAT_APP_SECRET", ""), self.assertRaises(HTTPException) as error:
            game.check_spell("芝麻开门", 1)
        self.assertEqual(error.exception.status_code, 503)
        self.client.post.assert_not_called()


if __name__ == "__main__":
    unittest.main()
