# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""真实 API 与固定隔离 SQLite 文件的并发契约；测试结束删除本次创建的单个数据库。"""
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

from fastapi.testclient import TestClient
import game


class ConcurrentApiTests(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).parent / "data" / "test.sqlite"
        path.parent.mkdir(exist_ok=True)
        # 独占创建，已有同名文件时停止，避免接触未知数据。
        path.open("xb").close()
        self.addCleanup(path.unlink)
        for substitute in (patch.object(game, "DATABASE", str(path)),
                           patch.object(game, "exchange_wechat_code", side_effect=lambda code: "test-" + code),
                           patch.object(game, "check_spell"), patch.object(game, "check_content")):
            substitute.start()
            self.addCleanup(substitute.stop)
        self.client = TestClient(game.app).__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.players = [self.client.post("/api/login", json={"code": str(index)}).json() for index in range(6)]
        self.headers = [{"Authorization": "Bearer " + player["token"]} for player in self.players]
        self.task = self.client.post("/api/tasks", headers=self.headers[0], json={
            "place_name": "测试地点", "latitude": 0, "longitude": 0, "spell": "芝麻开门", "max_success_count": 3
        }).json()

    def race(self, actions):
        gate = Barrier(len(actions))
        def run(action):
            gate.wait(timeout=10)
            return action()
        with ThreadPoolExecutor(max_workers=len(actions)) as pool:
            return list(pool.map(run, actions))

    def checkin(self, index):
        return self.client.post(f"/api/tasks/{self.task['id']}/checkins", headers=self.headers[index],
                                data={"latitude": 0, "longitude": 0, "accuracy": 5, "version": self.task["version"]},
                                files={"file": ("recording.mp3", b"audio", "audio/mpeg")})

    def test_parallel_login_keeps_one_identity(self):
        results = self.race([lambda: self.client.post("/api/login", json={"code": "same-player"}) for _ in range(6)])
        self.assertTrue(all(result.status_code == 200 for result in results))
        self.assertEqual(len({result.json()["id"] for result in results}), 1)
        self.assertEqual(len({result.json()["token"] for result in results}), 1)

    def test_opposite_friend_requests_create_one_pending_relation(self):
        results = self.race([
            lambda: self.client.post("/api/friends", headers=self.headers[0], json={"player_id": self.players[1]["id"]}),
            lambda: self.client.post("/api/friends", headers=self.headers[1], json={"player_id": self.players[0]["id"]})])
        self.assertEqual(sorted(result.status_code for result in results), [201, 409])
        with game.database() as db:
            rows = db.execute("SELECT status FROM friendships").fetchall()
        self.assertEqual([row["status"] for row in rows], ["pending"])

    def test_parallel_successes_never_exceed_last_slots(self):
        gate = Barrier(6)
        def verify(raw, spell):
            gate.wait(timeout=10)
            return spell, "一致"
        with patch.object(game, "verify_audio", side_effect=verify):
            results = self.race([lambda index=index: self.checkin(index) for index in range(6)])
        self.assertEqual(sorted(result.status_code for result in results), [200, 200, 200, 409, 409, 409])
        current = game.find_task(self.task["id"])
        self.assertEqual((current["success_count"], current["status"]), (3, "completed"))
        with game.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(DISTINCT player_id) FROM checkins").fetchone()[0], 3)

    def test_parallel_duplicate_player_uses_one_slot(self):
        gate = Barrier(2)
        def verify(raw, spell):
            gate.wait(timeout=10)
            return spell, "一致"
        with patch.object(game, "verify_audio", side_effect=verify):
            results = self.race([lambda: self.checkin(0), lambda: self.checkin(0)])
        self.assertEqual(sorted(result.status_code for result in results), [200, 409])
        current = game.find_task(self.task["id"])
        self.assertEqual((current["success_count"], current["status"]), (1, "open"))

    def test_sqlite_busy_returns_retryable_error_without_success(self):
        connect = sqlite3.connect
        with game.database() as held:
            held.execute("BEGIN IMMEDIATE")
            with patch.object(game.sqlite3, "connect", side_effect=lambda *args, **kwargs: connect(*args, timeout=0, **kwargs)), \
                    patch.object(game, "verify_audio", return_value=("芝麻开门", "一致")):
                response = self.checkin(0)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.headers["retry-after"], "1")
        self.assertEqual(game.find_task(self.task["id"])["success_count"], 0)
        with patch.object(game, "verify_audio", return_value=("芝麻开门", "一致")):
            self.assertEqual(self.checkin(0).status_code, 200)

    def test_update_failure_rolls_back_inserted_success_record(self):
        with game.database() as db:
            db.execute("UPDATE tasks SET participant_limit = 1 WHERE id = ?", (self.task["id"],))
            db.execute("""CREATE TRIGGER reject_close BEFORE UPDATE OF closed_at ON tasks
                BEGIN SELECT RAISE(ABORT, 'test storage failure'); END""")
        with patch.object(game, "verify_audio", return_value=("芝麻开门", "一致")):
            response = self.checkin(0)
        self.assertEqual(response.status_code, 500)
        self.assertNotIn("test storage failure", response.text)
        self.assertEqual(game.find_task(self.task["id"])["success_count"], 0)
        self.assertEqual(game.find_task(self.task["id"])["status"], "open")


if __name__ == "__main__":
    unittest.main()
