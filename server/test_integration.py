# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""游戏与语音两套真实 ASGI 路由通过 HTTP 报文集成；外部模型、定位与微信使用替身。"""
import sqlite3
import unittest
from unittest.mock import Mock, patch

import httpx
import numpy as np
from fastapi import HTTPException
from fastapi.testclient import TestClient
import game
import speech
import speech_client


class ServiceIntegrationTests(unittest.TestCase):
    def setUp(self):
        database = 'file:voice-checkin-integration?mode=memory&cache=shared'
        anchor = sqlite3.connect(database, uri=True)
        self.addCleanup(anchor.close)
        self.transcriber = Mock(return_value={'text': '纸马开门'})
        self.decode = Mock(return_value=np.zeros(16000, dtype=np.float32))
        for substitute in (patch.object(game, 'DATABASE', database),
                           patch.object(game, 'exchange_wechat_code', return_value='local-integration-player'),
                           patch.object(game, 'check_spell'), patch.object(game, 'check_content'),
                           patch.object(speech, 'check_audio_tools'),
                           patch.object(speech, 'load_models'), patch.object(speech, 'stt', self.transcriber),
                           patch.object(speech, 'decode_audio', self.decode), patch.object(speech, 'judge_model', None),
                           patch.object(speech, 'judge_tokenizer', None)):
            substitute.start()
            self.addCleanup(substitute.stop)
        self.game = TestClient(game.app).__enter__()
        self.addCleanup(self.game.__exit__, None, None, None)
        self.speech = TestClient(speech.app).__enter__()
        self.addCleanup(self.speech.__exit__, None, None, None)
        player = self.game.post('/api/login', json={'code': 'integration'}).json()
        self.headers = {'Authorization': 'Bearer ' + player['token']}
        self.task = self.game.post('/api/tasks', headers=self.headers, json={
            'place_name': '集成验证地点', 'latitude': 0, 'longitude': 0, 'spell': '芝麻开门'}).json()
        self.paths = []
        def forward(request):
            self.paths.append(request.url.path)
            response = self.speech.request(request.method, request.url.path, headers=dict(request.headers), content=request.content)
            return httpx.Response(response.status_code, headers=response.headers, content=response.content, request=request)
        client = httpx.Client
        substitute = patch.object(speech_client.httpx, 'Client', side_effect=lambda **kwargs:
                                  client(transport=httpx.MockTransport(forward), **kwargs))
        substitute.start()
        self.addCleanup(substitute.stop)

    def checkin(self):
        return self.game.post(f"/api/tasks/{self.task['id']}/checkins", headers=self.headers,
            data={'latitude': 0, 'longitude': 0, 'accuracy': 5, 'version': self.task['version']},
            files={'file': ('recording.mp3', b'local-recording', 'audio/mpeg')})

    def test_phonetic_match_flows_through_both_services_records_and_rankings(self):
        response = self.checkin()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.paths, ['/v1/audio/transcriptions', '/judge'])
        self.assertEqual(response.json()['task']['success_count'], 1)
        self.assertEqual(self.game.get('/api/me', headers=self.headers).json()['completed_count'], 1)
        self.assertEqual(self.game.get('/api/rankings', headers=self.headers).json()['my_rank']['completed_count'], 1)
        with game.database() as db:
            record = db.execute('SELECT transcript, reason FROM checkins').fetchone()
        self.assertEqual((record['transcript'], record['reason']), ('纸马开门', '按顺序核对，普通话音节一致'))

    def test_repeat_records_and_idempotent_replay_through_both_services(self):
        headers = {**self.headers, 'X-Client-Protocol': '2'}
        task = self.game.post('/api/tasks', headers=headers, json={
            'place_name': '重复集成地点', 'latitude': 0, 'longitude': 0, 'spell': '芝麻开门', 'allow_repeat': True}).json()
        records = []
        for key, ordinal in (('first', 1), ('second', 2), ('second', 2)):
            response = self.game.post(f"/api/tasks/{task['id']}/checkins", headers=headers,
                data={'latitude': 0, 'longitude': 0, 'accuracy': 5, 'version': task['version'], 'request_id': key},
                files={'file': ('recording.mp3', b'local-recording', 'audio/mpeg')})
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()['record']['ordinal'], ordinal)
            records.append(response.json()['record']['id'])
        self.assertEqual(records[1], records[2])
        self.assertEqual(self.paths, ['/v1/audio/transcriptions', '/judge'] * 2)
        profile = self.game.get('/api/me', headers=headers).json()
        self.assertEqual((profile['completed_task_count'], profile['checkin_count']), (1, 2))
        self.assertEqual(self.game.get('/api/rankings', headers=headers).json()['my_rank']['score'], 1)
        self.assertEqual(self.game.get('/api/rankings?metric=checkins', headers=headers).json()['my_rank']['score'], 2)
        deleted = self.game.delete(f"/api/tasks/{task['id']}?version=1", headers=headers)
        self.assertEqual(deleted.json(), {'deleted': True})
        for metric in ('completed_tasks', 'checkins'):
            ranking = self.game.get('/api/rankings?metric=' + metric, headers=headers).json()
            self.assertIsNone(ranking['my_rank'])
            self.assertEqual(ranking['players'], [])
        profile = self.game.get('/api/me', headers=headers).json()
        self.assertEqual((profile['completed_task_count'], profile['checkin_count']), (0, 0))
        self.assertEqual(profile['records'], [])

    def test_invalid_audio_never_reaches_judge_or_creates_record(self):
        self.decode.side_effect = HTTPException(400, 'private-probe-result')
        response = self.checkin()
        self.assertEqual(response.status_code, 400)
        self.assertNotIn('private', response.text)
        self.assertEqual(self.paths, ['/v1/audio/transcriptions'])
        self.assertEqual(game.find_task(self.task['id'])['success_count'], 0)

    def test_inference_unavailable_is_retryable_without_false_success(self):
        self.transcriber.side_effect = RuntimeError('private-model-error')
        response = self.checkin()
        self.assertEqual(response.status_code, 503)
        self.assertNotIn('private', response.text)
        self.assertEqual(game.find_task(self.task['id'])['success_count'], 0)
        self.transcriber.side_effect = None
        self.assertEqual(self.checkin().status_code, 200)
        self.assertEqual(game.find_task(self.task['id'])['success_count'], 1)


if __name__ == '__main__':
    unittest.main()
