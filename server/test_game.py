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
        self.client = TestClient(game.app).__enter__()
        self.alice = self.client.post("/api/players", json={"nickname": "甲"}).json()
        self.bob = self.client.post("/api/players", json={"nickname": "乙"}).json()
        self.header = {"Authorization": "Bearer " + self.alice["token"]}
        self.bob_header = {"Authorization": "Bearer " + self.bob["token"]}
        self.body = {"place_name": "测试地点", "address": "测试地址", "latitude": 0, "longitude": 0, "spell": "芝麻开门"}
        self.task = self.client.post("/api/tasks", json=self.body, headers=self.header).json()

    def tearDown(self):
        self.client.__exit__(None, None, None)
        self.anchor.close()

    def checkin(self, header=None, **position):
        return self.client.post("/api/tasks/" + str(self.task["id"]) + "/checkins",
                                headers=header or self.bob_header,
                                data={"latitude": "0", "longitude": "0", "accuracy": "5", **position},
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

    def test_default_development_nickname(self):
        player = self.client.post("/api/players", json={"nickname": ""}).json()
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
        game.complete_task(self.task["id"], self.bob, "芝麻开门", "一致")
        with self.assertRaises(HTTPException) as error:
            game.complete_task(self.task["id"], self.alice, "芝麻开门", "一致")
        self.assertEqual(error.exception.status_code, 409)
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM checkins").fetchone()[0], 1)

    def test_record_failure_rolls_back_task_close(self):
        with self.assertRaises(sqlite3.IntegrityError):
            game.complete_task(self.task["id"], {"id": 999, "nickname": "无效"}, "芝麻开门", "一致")
        self.assertEqual(game.find_task(self.task["id"])["status"], "open")

    def test_my_counts_and_records(self):
        game.complete_task(self.task["id"], self.bob, "芝麻开门", "一致")
        alice = self.client.get("/api/me", headers=self.header).json()
        bob = self.client.get("/api/me", headers=self.bob_header).json()
        self.assertEqual(alice["published_count"], 1)
        self.assertEqual(bob["completed_count"], 1)

    def test_records_include_other_tasks_at_same_place(self):
        other = self.client.post("/api/tasks", json={**self.body, "spell": "一路顺风"}, headers=self.header).json()
        game.complete_task(other["id"], self.alice, "一路顺风", "一致")
        detail = self.client.get("/api/tasks/" + str(self.task["id"])).json()
        self.assertEqual(detail["records"][0]["task_id"], other["id"])

    def test_request_size_limit(self):
        response = self.client.post("/api/players", content=b"x" * (game.MAX_AUDIO_BYTES + 1))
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


if __name__ == "__main__":
    unittest.main()
