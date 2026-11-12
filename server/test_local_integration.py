# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-27
"""Sandbox isolation and migration checks against an exclusively owned file."""
import os
import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient
import game
import storage
import local_integration as local


class SandboxTests(unittest.TestCase):
    def test_inherited_settings_are_replaced_before_game_import(self):
        with patch.dict(os.environ, {"GAME_DATABASE": "untrusted.sqlite", "SPEECH_URL": "https://invalid.example",
                                    "WECHAT_APP_ID": "synthetic", "WECHAT_APP_SECRET": "synthetic"}):
            local.configure_environment()
            self.assertEqual(os.environ["GAME_DATABASE"], str(local.DATABASE))
            self.assertEqual(os.environ["SPEECH_URL"], "http://127.0.0.1:1")
            self.assertEqual(os.environ["WECHAT_APP_SECRET"], "")
            self.assertEqual(os.environ["WECHAT_APP_ID"], "")

    def test_loaded_game_cannot_be_retrofitted_with_mocks(self):
        original = game.verify_audio
        with self.assertRaises(RuntimeError):
            local.create_app(lambda: None)
        self.assertIs(game.verify_audio, original)

    def test_mock_boundaries_reject_real_codes_and_audio(self):
        self.assertEqual(local.mock_identity('integration-bob'), 'local-sandbox-integration-bob')
        with self.assertRaises(HTTPException) as error:
            local.mock_identity('not-an-integration-code')
        self.assertEqual(error.exception.status_code, 400)
        self.assertEqual(local.mock_audio(b'integration:success', 'spell')[0], 'spell')
        for audio, status in ((b'real audio', 400), (b'integration:reject', 400), (b'integration:unavailable', 503)):
            with self.subTest(audio=audio), self.assertRaises(HTTPException) as error:
                local.mock_audio(audio, 'spell')
            self.assertEqual(error.exception.status_code, status)


class FileMigrationTests(unittest.TestCase):
    def setUp(self):
        self.path = Path(__file__).parent / 'data' / 'integration-migration.sqlite'
        self.path.parent.mkdir(exist_ok=True)
        self.path.open('xb').close()
        self.addCleanup(self.path.unlink)
        substitute = patch.object(game, 'DATABASE', str(self.path))
        substitute.start()
        self.addCleanup(substitute.stop)

    def legacy(self, single=False):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(storage.PLAYERS)
            db.execute('''CREATE TABLE tasks(id INTEGER PRIMARY KEY, creator_id INTEGER NOT NULL REFERENCES players(id),
                place_name TEXT NOT NULL, address TEXT NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL,
                spell TEXT NOT NULL, created_at TEXT NOT NULL, closed_at TEXT, version INTEGER NOT NULL DEFAULT 1,
                radius INTEGER NOT NULL DEFAULT 10, max_success_count INTEGER NOT NULL DEFAULT 1, deadline TEXT)''')
            db.execute('''CREATE TABLE checkins(id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id),
                player_id INTEGER NOT NULL REFERENCES players(id), transcript TEXT NOT NULL, reason TEXT NOT NULL,
                created_at TEXT NOT NULL, UNIQUE(''' + ('task_id' if single else 'task_id, player_id') + '))')
            db.execute("INSERT INTO players VALUES (1, 'audit', 'synthetic-file-session', 'synthetic-file-openid')")
            db.execute("""INSERT INTO tasks VALUES (7, 1, 'place', 'address', 0, 0, 'spell',
                '2020-01-01T00:00:00+00:00', '2020-01-02T00:00:00+00:00', 3, 50, 2, NULL)""")
            db.execute("INSERT INTO checkins VALUES (19, 7, 1, 'original transcript', 'original reason', '2020-01-02T00:00:00+00:00')")
        return self.snapshot()

    def snapshot(self):
        with closing(sqlite3.connect(self.path)) as db:
            return {name: db.execute('SELECT * FROM ' + name).fetchall() for name in ('tasks', 'checkins')}

    def check_migrated_api(self, single):
        original = self.legacy(single)
        with TestClient(game.app) as client:
            headers = {'Authorization': 'Bearer synthetic-file-session', 'X-Client-Protocol': '2'}
            for metric in ('completed_tasks', 'checkins'):
                result = client.get('/api/rankings?metric=' + metric, headers=headers)
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json()['my_rank']['score'], 1)
        # Re-open through the real lifespan to verify persistent, idempotent migration.
        with TestClient(game.app) as client:
            self.assertEqual(client.get('/api/me', headers=headers).json()['records'][0]['id'], 19)
        with game.database() as db:
            record = db.execute('SELECT * FROM checkins').fetchone()
            self.assertEqual(tuple(record)[:6], original['checkins'][0])
            self.assertEqual((record['ordinal'], record['task_version'], record['request_id']), (1, 3, None))
            task = db.execute('SELECT * FROM tasks').fetchone()
            self.assertEqual((task['participant_limit'], task['radius'], task['closed_at']), (2, 50, original['tasks'][0][8]))
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 2)
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            self.assertEqual(db.execute('SELECT COUNT(*) FROM task_assignments').fetchone()[0], 1)

    def test_single_task_legacy_file_survives_real_startup_and_restart(self):
        self.check_migrated_api(True)

    def test_per_player_legacy_file_survives_real_startup_and_restart(self):
        self.check_migrated_api(False)

    def test_failed_ddl_rolls_back_persistent_file_and_can_retry(self):
        original = self.legacy()
        with patch.object(storage, 'CHECKINS', 'INVALID CREATE TABLE'), self.assertRaises(sqlite3.Error):
            game.init_database()
        self.assertEqual(self.snapshot(), original)
        with game.database() as db:
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 0)
            self.assertIn('max_success_count', storage.columns(db, 'tasks'))
            self.assertNotIn('participant_limit', storage.columns(db, 'tasks'))
            self.assertFalse(db.execute("SELECT 1 FROM sqlite_master WHERE name IN ('checkins_legacy', 'task_assignments')").fetchall())
        game.init_database()
        with game.database() as db:
            self.assertEqual(db.execute('SELECT id FROM checkins').fetchone()[0], 19)


if __name__ == '__main__':
    unittest.main()
