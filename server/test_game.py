# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
"""运行：python -B -m unittest test_game；数据库使用内存。"""
import sqlite3
import unittest
from unittest.mock import patch

import httpx
from fastapi import HTTPException
from fastapi.testclient import TestClient

import game


class GameTests(unittest.TestCase):
    def setUp(self):
        game.DATABASE = "file:voice-checkin-test?mode=memory&cache=shared"
        self.anchor = sqlite3.connect(game.DATABASE, uri=True)
        self.exchange = patch.object(game, "exchange_wechat_code", side_effect=lambda code: "openid-" + code)
        self.exchange.start()
        self.addCleanup(self.exchange.stop)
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
        return self.client.post("/api/tasks/" + str(self.task["id"]) + "/checkins",
                                headers=header or self.bob_header,
                                data={"latitude": "0", "longitude": "0", "accuracy": "5", "version": self.task["version"], **position},
                                files={"file": ("recording.mp3", b"audio", "audio/mpeg")})

    def test_public_listing_needs_no_player(self):
        response = self.client.get("/api/tasks")
        self.assertEqual(response.status_code, 200)
        task = response.json()["tasks"][0]
        self.assertEqual(task["status"], "open")
        self.assertNotIn("token", str(task))
        self.assertNotIn("assignee", task)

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

    def test_invalid_tasks_rejected(self):
        for change in ({"spell": " "}, {"spell": "字" * 21}, {"latitude": 91},
                       {"longitude": 181}, {"spell": "!!!"}, {"assignee_id": 2}):
            with self.subTest(change=change):
                self.assertEqual(self.client.post("/api/tasks", json={**self.body, **change}, headers=self.header).status_code, 422)

    def test_missing_task(self):
        self.assertEqual(self.client.get("/api/tasks/999").status_code, 404)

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
        self.assertEqual(detail["task"]["winner_name"], "乙")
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

    def test_records_include_other_tasks_at_same_place(self):
        other = self.client.post("/api/tasks", json={**self.body, "spell": "一路顺风"}, headers=self.header).json()
        game.complete_task(other, self.alice, "一路顺风", "一致")
        detail = self.client.get("/api/tasks/" + str(self.task["id"])).json()
        self.assertEqual(detail["records"][0]["task_id"], other["id"])

    def test_request_size_limit(self):
        response = self.client.post("/api/login", content=b"x" * (game.MAX_AUDIO_BYTES + 1))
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

    def edit(self, header=None, **changes):
        return self.client.patch("/api/tasks/" + str(self.task["id"]), headers=header or self.header,
                                 json={**self.body, "version": self.task["version"], **changes})

    def test_creator_edits_location_and_spell_in_place(self):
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
        self.assertEqual(detail["task"]["winner_id"], self.bob["id"])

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


if __name__ == "__main__":
    unittest.main()
