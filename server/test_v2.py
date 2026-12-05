# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""V2 route contracts with real SQLite and mocked external identity/speech."""
import sqlite3
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
import test_game
import test_concurrency
import game
import storage
from threading import Event


class V2Tests(unittest.TestCase):
    setUp = test_game.GameTests.setUp
    tearDown = test_game.GameTests.tearDown

    def header_for(self, player=None):
        return {'Authorization': 'Bearer ' + (player or self.alice)['token'], 'X-Client-Protocol': '2'}

    def friend(self, player):
        self.assertEqual(self.client.post('/api/friends', headers=self.header, json={'player_id': player['id']}).status_code, 201)
        self.assertEqual(self.client.patch('/api/friends/' + str(self.alice['id']), headers=self.header_for(player), json={'accept': True}).status_code, 200)

    def create(self, **changes):
        response = self.client.post('/api/tasks', headers=self.header_for(), json={**self.body, **changes})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    def test_task_title_defaults_to_publish_time_and_custom_title_round_trips(self):
        with patch.object(game, 'now', return_value='2026-11-13T11:16:57+00:00'):
            for title in (None, '', '   '):
                task = self.create(**({} if title is None else {'title': title}))
                self.assertEqual(task['title'], '打卡任务20261113191657')
        task = self.create(title=' 校园晚间打卡 ')
        self.assertEqual(task['title'], '校园晚间打卡')
        detail = self.client.get(f"/api/tasks/{task['id']}", headers=self.header_for()).json()['task']
        self.assertEqual(detail['title'], '校园晚间打卡')
        self.assertEqual(detail['place_name'], self.body['place_name'])
        listing = self.client.get('/api/tasks?scope=available', headers=self.header_for()).json()['tasks']
        self.assertEqual(next(item for item in listing if item['id'] == task['id'])['title'], '校园晚间打卡')
        with game.database() as db:
            self.assertEqual(db.execute('SELECT title FROM tasks WHERE id = ?', (task['id'],)).fetchone()[0], '校园晚间打卡')
            db.execute("UPDATE tasks SET title = '', created_at = '2026-11-13T11:16:57+00:00' WHERE id = ?", (task['id'],))
        legacy = self.client.get(f"/api/tasks/{task['id']}", headers=self.header_for()).json()['task']
        self.assertEqual(legacy['title'], '打卡任务20261113191657')

    def test_edit_title_preserves_place_and_original_default_name(self):
        task = self.create(title='原始标题')
        path = f"/api/tasks/{task['id']}"
        for title in ('修改后的标题', None, ''):
            response = self.client.patch(path, headers=self.header_for(), json={**self.body,
                'version': task['version'], **({} if title is None else {'title': title})})
            self.assertEqual(response.status_code, 200, response.text)
            updated = response.json()
            self.assertEqual(updated['title'], game.task_policy.default_task_title(task['created_at']) if title == '' else '修改后的标题')
            self.assertEqual(updated['place_name'], self.body['place_name'])
            self.assertEqual(updated['created_at'], task['created_at'])
            task = updated

    def test_task_title_validation_and_moderation_precede_write(self):
        self.moderation.reset_mock()
        response = self.client.post('/api/tasks', headers=self.header_for(), json={**self.body, 'title': '名' * 101})
        self.assertEqual(response.status_code, 422)
        self.moderation.assert_not_called()
        task = self.create(title='校园晚间打卡')
        self.moderation.assert_called_once_with(self.body['spell'] + '\n校园晚间打卡', self.alice['id'])
        self.moderation.reset_mock()
        response = self.client.patch(f"/api/tasks/{task['id']}", headers=self.header_for(),
            json={**self.body, 'title': '修改后的标题', 'version': task['version']})
        self.assertEqual(response.status_code, 200)
        self.moderation.assert_called_once_with(self.body['spell'] + '\n修改后的标题', self.alice['id'])

    def directed(self, players=None, **changes):
        players = players or [self.bob]
        for player in players:
            self.friend(player)
        return self.create(visibility='directed', recipient_ids=[p['id'] for p in players], **changes)

    def decision(self, task, decision='accepted', player=None, **changes):
        return self.client.patch(f"/api/tasks/{task['id']}/assignment", headers=self.header_for(player or self.bob),
            json={'decision': decision, 'version': task['version'], **changes})

    def success(self, task, key='recording', player=None, **changes):
        with patch.object(game, 'verify_audio', return_value=('芝麻开门', '一致')) as speech:
            result = self.client.post(f"/api/tasks/{task['id']}/checkins", headers=self.header_for(player or self.bob),
                data={'latitude': 0, 'longitude': 0, 'accuracy': 5, 'version': task['version'], 'request_id': key, **changes},
                files={'file': ('recording.mp3', b'audio', 'audio/mpeg')})
        return result, speech

    def notifications(self, player=None, suffix=''):
        response = self.client.get('/api/notifications' + suffix, headers=self.header_for(player))
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def test_notification_welcome_is_created_once_and_private(self):
        self.assertEqual(self.client.get('/api/notifications').status_code, 401)
        messages = self.notifications()['items']
        self.assertEqual([item['kind'] for item in messages], ['welcome'])
        self.client.post('/api/login', json={'code': 'alice'})
        game.init_database()
        self.assertEqual(len(self.notifications()['items']), 1)
        message_id = messages[0]['id']
        self.assertEqual(self.client.patch(f'/api/notifications/{message_id}/read', headers=self.header_for(self.bob)).status_code, 404)
        for _ in range(2):
            result = self.client.patch(f'/api/notifications/{message_id}/read', headers=self.header_for())
            self.assertEqual(result.json()['unread_count'], 0)
        self.assertIsNotNone(self.notifications()['items'][0]['read_at'])
        self.assertNotIn('token', str(messages))
        self.assertNotIn('recipient_id', str(messages))

    def test_notification_friend_events_and_failed_request(self):
        self.friend(self.bob)
        alice = self.notifications()['items']
        bob = self.notifications(self.bob)['items']
        self.assertEqual(alice[0]['kind'], 'friend_accepted')
        self.assertEqual(alice[0]['actor_id'], self.bob['id'])
        self.assertEqual(bob[0]['kind'], 'friend_request')
        self.assertIn(self.alice['nickname'], bob[0]['content'])
        self.assertEqual(self.client.post('/api/friends', headers=self.header_for(), json={'player_id': self.bob['id']}).status_code, 409)
        self.assertEqual(len(self.notifications(self.bob)['items']), len(bob))

    def test_notification_pagination_and_read_cutoff(self):
        with game.database() as db:
            for number in range(25):
                storage.notify(db, self.alice['id'], 'announcement', str(number), '内容', game.now())
        first = self.notifications()
        self.assertEqual(len(first['items']), 20)
        second = self.notifications(suffix='?before=' + str(first['next_before']))
        self.assertEqual(len(second['items']), 6)
        self.assertIsNone(second['next_before'])
        self.assertFalse({x['id'] for x in first['items']} & {x['id'] for x in second['items']})
        with game.database() as db:
            storage.notify(db, self.alice['id'], 'announcement', '新消息', '内容', game.now())
        result = self.client.patch('/api/notifications/read', headers=self.header_for(), json={'through_id': first['items'][0]['id']})
        self.assertEqual(result.json()['unread_count'], 1)
        self.assertEqual(self.client.get('/api/notifications/count', headers=self.header_for()).json()['unread_count'], 1)
        self.assertEqual(self.notifications(self.bob)['unread_count'], 1)
        self.assertEqual(self.client.patch('/api/notifications/read', headers=self.header_for(), json={'through_id': 0}).status_code, 422)

    def test_notification_task_events_are_idempotent_and_survive_deletion(self):
        task = self.directed(allow_repeat=True)
        invitation = self.notifications(self.bob)['items'][0]
        self.assertEqual(invitation['kind'], 'task_invitation')
        self.assertEqual(invitation['task_id'], task['id'])
        # Editing the same recipients does not resend the invitation.
        updated = self.client.patch(f"/api/tasks/{task['id']}", headers=self.header_for(),
            json={**self.body, 'allow_repeat': True, 'visibility': 'directed', 'recipient_ids': [self.bob['id']], 'version': task['version']}).json()
        self.assertEqual(sum(x['kind'] == 'task_invitation' for x in self.notifications(self.bob)['items']), 1)
        for _ in range(2):
            self.assertEqual(self.decision(updated).status_code, 200)
            response, _ = self.success(updated, key='notification-checkin')
            self.assertEqual(response.status_code, 200, response.text)
        kinds = [x['kind'] for x in self.notifications()['items']]
        self.assertEqual(kinds.count('task_response'), 1)
        self.assertEqual(kinds.count('task_checkin'), 1)
        self.assertEqual(self.client.delete(f"/api/tasks/{updated['id']}?version={updated['version']}", headers=self.header_for()).status_code, 200)
        deleted = next(x for x in self.notifications(self.bob)['items'] if x['kind'] == 'task_invitation')
        self.assertFalse(deleted['task_exists'])
        self.assertEqual(deleted['id'], invitation['id'])

    def test_notification_writes_roll_back_with_business_transaction(self):
        with self.assertRaises(RuntimeError):
            with game.database() as db:
                db.execute('BEGIN IMMEDIATE')
                game.friendships.request(db, self.alice['id'], self.bob['id'], game.now())
                raise RuntimeError('rollback')
        self.assertEqual([x['kind'] for x in self.notifications(self.bob)['items']], ['welcome'])
        self.assertEqual(self.client.get('/api/friends', headers=self.header_for(self.bob)).json()['incoming'], [])

    def test_protocol_and_capabilities(self):
        health = self.client.get('/api/health').json()
        self.assertEqual(health['protocols'], [1, 2])
        self.assertIn('rankings', health['capabilities'])
        result = self.client.post('/api/tasks', headers=self.header, json={**self.body, 'allow_repeat': True})
        self.assertEqual(result.json()['code'], 'UPGRADE_REQUIRED')
        self.assertEqual(self.client.get('/api/tasks?scope=received').status_code, 401)

    def test_directed_acceptance_and_repeat_decisions(self):
        task = self.directed()
        self.assertEqual(task['participant_limit'], 1)
        self.assertFalse(task['can_checkin'])
        self.assertEqual(self.success(task)[0].status_code, 409)
        received = self.client.get('/api/tasks?scope=received', headers=self.header_for(self.bob)).json()
        self.assertEqual(received['pending_count'], 1)
        self.assertEqual(received['tasks'][0]['assignment_state'], 'pending')
        self.assertEqual(self.decision(task).status_code, 200)
        self.assertEqual(self.decision(task).status_code, 200)
        self.assertEqual(self.decision(task, 'rejected').status_code, 409)
        result, _ = self.success(task)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['task']['status'], 'closed')
        self.assertEqual(result.json()['record']['ordinal'], 1)
        assignments = self.client.get(f"/api/tasks/{task['id']}/assignments", headers=self.header_for()).json()
        self.assertEqual(assignments['assignments'][0]['checkin_count'], 1)

    def test_directed_multiple_recipients_reserved_slots_and_rejection(self):
        third = self.client.post('/api/login', json={'code': 'third'}).json()
        task = self.directed([self.bob, third])
        self.decision(task)
        self.assertEqual(self.success(task)[0].json()['task']['status'], 'active')
        self.assertEqual(self.decision(task, 'rejected', third).json()['task']['status'], 'closed')
        self.assertEqual(self.decision(task, player=third).status_code, 409)
        listing = self.client.get(f"/api/tasks/{task['id']}/assignments", headers=self.header_for(self.bob))
        self.assertEqual(listing.status_code, 403)

    def test_invalid_recipients_roll_back_whole_publish(self):
        for recipients in ([], [self.alice['id']], [self.bob['id']], [self.bob['id'], self.bob['id']], [9999], [True]):
            response = self.client.post('/api/tasks', headers=self.header_for(), json={**self.body, 'visibility': 'directed', 'recipient_ids': recipients})
            self.assertEqual(response.status_code, 422)
        with game.database() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM tasks').fetchone()[0], 1)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM task_assignments').fetchone()[0], 0)

    def test_private_content_filtered_from_all_reads_counts_and_pages(self):
        third = self.client.post('/api/login', json={'code': 'third'}).json()
        task = self.directed()
        self.decision(task)
        self.success(task)
        for path in (f"/api/tasks/{task['id']}", f"/api/tasks/{task['id']}/records", f"/api/tasks/{task['id']}/assignments"):
            self.assertEqual(self.client.get(path, headers=self.header_for(third)).status_code, 404)
        for scope in ('public', 'available'):
            response = self.client.get('/api/tasks?scope=' + scope, headers=self.header_for(third)).json()
            self.assertNotIn(task['id'], [t['id'] for t in response['tasks']])
        place = self.client.get(f"/api/tasks/{self.task['id']}/records?scope=task", headers=self.header_for(third)).json()
        self.assertEqual((place['records'], place['visible_record_count'], place['next_cursor']), ([], 0, None))
        self.client.post('/api/friends', headers=self.bob_header, json={'player_id': third['id']})
        self.client.patch('/api/friends/' + str(self.bob['id']), headers=self.header_for(third), json={'accept': True})
        profile = self.client.get('/api/friends/' + str(self.bob['id']) + '/profile', headers=self.header_for(third)).json()
        self.assertEqual(profile['records'], [])
        self.assertEqual((profile['visible_record_count'], profile['checkin_count'], profile['completed_task_count']), (0, 1, 1))

    def test_unfriend_cancels_pending_but_preserves_accepted_and_history(self):
        first = self.directed()
        second = self.create(visibility='directed', recipient_ids=[self.bob['id']], allow_repeat=True)
        self.decision(second)
        self.client.delete('/api/friends/' + str(self.bob['id']), headers=self.header)
        self.assertEqual(self.client.get(f"/api/tasks/{first['id']}", headers=self.header_for(self.bob)).status_code, 404)
        self.assertEqual(self.success(second)[0].status_code, 200)
        with game.database() as db:
            self.assertEqual(db.execute('SELECT state FROM task_assignments WHERE task_id = ?', (first['id'],)).fetchone()[0], 'cancelled')

    def test_edit_freeze_after_accept_or_reject_and_version_checks(self):
        for decision in ('accepted', 'rejected'):
            task = self.directed() if decision == 'accepted' else self.create(visibility='directed', recipient_ids=[self.bob['id']])
            self.decision(task, decision)
            edited = self.client.patch(f"/api/tasks/{task['id']}", headers=self.header_for(), json={**self.body, 'version': task['version'], 'visibility': 'directed', 'recipient_ids': [self.bob['id']]})
            self.assertEqual(edited.status_code, 409)

    def test_edit_before_response_updates_invitations_and_rejects_type_change(self):
        task = self.directed()
        body = {**self.body, 'version': 1, 'visibility': 'directed', 'recipient_ids': [self.bob['id']], 'radius': 1000}
        result = self.client.patch(f"/api/tasks/{task['id']}", headers=self.header_for(), json=body)
        self.assertEqual((result.status_code, result.json()['version']), (200, 2))
        self.assertEqual(self.decision(task).status_code, 409)
        result = self.client.patch(f"/api/tasks/{task['id']}", headers=self.header_for(), json={**body, 'version': 2, 'visibility': 'public', 'recipient_ids': []})
        self.assertEqual(result.status_code, 409)

    def test_repeat_counts_ordinals_limits_and_both_rankings(self):
        task = self.create(allow_repeat=True, participant_limit=1)
        for index in range(1, 4):
            response, _ = self.success(task, 'recording-' + str(index))
            self.assertEqual(response.status_code, 200, response.text)
            value = response.json()
            self.assertEqual(value['record']['ordinal'], index)
            self.assertEqual((value['task']['participant_count'], value['task']['checkin_count'], value['task']['my_checkin_count']), (1, index, index))
            self.assertEqual(value['task']['status'], 'active')
            self.assertIs(value['task']['can_checkin'], True)
        self.assertEqual(self.success(task, 'alice', self.alice)[0].status_code, 409)
        for metric, score in (('completed_tasks', 1), ('checkins', 3)):
            ranking = self.client.get('/api/rankings?metric=' + metric, headers=self.header_for(self.bob)).json()
            self.assertEqual((ranking['my_rank']['score'], ranking['metric']), (score, metric))
        profile = self.client.get('/api/me', headers=self.header_for(self.bob)).json()
        self.assertEqual((profile['completed_task_count'], profile['checkin_count']), (1, 3))

    def test_own_and_friend_history_include_task_title_and_original_publish_time(self):
        self.friend(self.bob)
        task = self.create(title='校园晚间打卡', allow_repeat=True)
        for key in ('first-title-record', 'second-title-record'):
            self.assertEqual(self.success(task, key)[0].status_code, 200)
        endpoints = [('/api/me', self.header_for(self.bob)),
                     (f"/api/friends/{self.bob['id']}/profile", self.header_for())]
        for path, headers in endpoints:
            result = self.client.get(path, headers=headers).json()
            self.assertEqual(len(result['records']), 2)
            for record in result['records']:
                self.assertEqual(record['title'], '校园晚间打卡')
                self.assertEqual(record['place_name'], self.body['place_name'])
                self.assertEqual(record['task_created_at'], task['created_at'])
        with game.database() as db:
            db.execute("UPDATE tasks SET title = '', created_at = '2026-11-13T11:16:57+00:00' WHERE id = ?", (task['id'],))
        deleted = self.client.delete(f"/api/tasks/{task['id']}?version={task['version']}", headers=self.header_for())
        self.assertEqual(deleted.status_code, 200)
        for path, headers in endpoints:
            result = self.client.get(path, headers=headers).json()
            self.assertEqual(result['records'], [])
            self.assertEqual((result['completed_task_count'], result['checkin_count']), (0, 0))

    def test_idempotency_replay_precedes_closed_state_and_does_not_call_speech(self):
        task = self.create()
        first, _ = self.success(task)
        replay, speech = self.success(task)
        self.assertEqual(first.json()['record'], replay.json()['record'])
        speech.assert_not_called()
        conflict, _ = self.success(task, version=2)
        self.assertEqual(conflict.json()['code'], 'IDEMPOTENCY_CONFLICT')
        other = self.create()
        self.assertEqual(self.success(other)[0].json()['code'], 'IDEMPOTENCY_CONFLICT')
        recovered = self.client.get('/api/checkins/by-request/recording', headers=self.header_for(self.bob))
        self.assertEqual(recovered.json()['record'], first.json()['record'])
        self.assertEqual(self.client.get('/api/checkins/by-request/recording', headers=self.header_for()).status_code, 404)
        self.assertEqual(self.success(task, request_id='')[0].status_code, 422)

    def test_close_preserves_history_and_delete_revokes_all_task_scores(self):
        self.friend(self.bob)
        task = self.create(allow_repeat=True, participant_limit=2)
        for key in ('first', 'second', 'third'):
            self.assertEqual(self.success(task, key)[0].status_code, 200)
        self.assertEqual(self.success(task, 'creator', self.alice)[0].status_code, 200)
        other = self.create()
        self.assertEqual(self.success(other, 'other')[0].status_code, 200)
        path = f"/api/tasks/{task['id']}"
        self.assertEqual(self.client.delete(path + '?version=1', headers=self.header_for(self.bob)).status_code, 403)
        closed = self.client.post(path + '/close', headers=self.header_for(), json={'version': 1})
        self.assertEqual(closed.json()['task']['version'], 2)
        history = self.client.get('/api/me', headers=self.header_for(self.bob)).json()
        self.assertEqual((history['checkin_count'], history['completed_task_count']), (4, 2))
        self.assertEqual(self.success(task, 'new')[0].status_code, 409)
        self.assertEqual(self.client.delete(path + '?version=1', headers=self.header_for()).status_code, 409)
        deleted = self.client.delete(path + '?version=2', headers=self.header_for())
        self.assertEqual(deleted.json(), {'deleted': True})
        for headers in (self.header_for(), self.header_for(self.bob)):
            for scope in ('public', 'mine', 'received', 'available'):
                listing = self.client.get('/api/tasks?scope=' + scope, headers=headers).json()
                self.assertNotIn(task['id'], [item['id'] for item in listing['tasks']])
            for suffix in ('', '/records', '/assignments'):
                self.assertEqual(self.client.get(path + suffix, headers=headers).status_code, 404)
        for endpoint, headers in (('/api/me', self.header_for(self.bob)),
                (f"/api/friends/{self.bob['id']}/profile", self.header_for())):
            history = self.client.get(endpoint, headers=headers).json()
            self.assertEqual((history['checkin_count'], history['completed_task_count']), (1, 1))
            self.assertEqual([row['task_id'] for row in history['records']], [other['id']])
        creator = self.client.get('/api/me', headers=self.header_for()).json()
        self.assertEqual((creator['checkin_count'], creator['completed_task_count']), (0, 0))
        self.assertEqual(creator['published_count'], 2)
        for metric in ('completed_tasks', 'checkins'):
            ranking = self.client.get('/api/rankings?metric=' + metric, headers=self.header_for(self.bob)).json()
            self.assertEqual(ranking['my_rank']['score'], 1)
        place = self.client.get(f"/api/tasks/{other['id']}/records?scope=task", headers=self.header_for(self.bob)).json()
        self.assertEqual([row['task_id'] for row in place['records']], [other['id']])
        self.assertEqual(self.client.get('/api/checkins/by-request/first', headers=self.header_for(self.bob)).status_code, 404)
        self.assertEqual(self.client.delete(path + '?version=2', headers=self.header_for()).status_code, 404)
        with game.database() as db:
            for table in ('checkins', 'task_assignments'):
                self.assertEqual(db.execute('SELECT COUNT(*) FROM ' + table + ' WHERE task_id = ?', (task['id'],)).fetchone()[0], 0)
        fresh = self.create()
        self.assertGreater(fresh['id'], other['id'])
        self.assertEqual(self.client.get(path, headers=self.header_for()).status_code, 404)
        self.assertEqual(self.client.delete(f"/api/tasks/{fresh['id']}?version=1", headers=self.header_for()).status_code, 200)
        self.assertGreater(self.create()['id'], fresh['id'])

    def test_delete_clears_pending_invitations(self):
        task = self.directed()
        received = self.client.get('/api/tasks?scope=received', headers=self.header_for(self.bob)).json()
        self.assertEqual(received['pending_count'], 1)
        result = self.client.delete(f"/api/tasks/{task['id']}?version=1", headers=self.header_for())
        self.assertEqual(result.status_code, 200)
        received = self.client.get('/api/tasks?scope=received', headers=self.header_for(self.bob)).json()
        self.assertEqual(received['pending_count'], 0)
        self.assertEqual(received['tasks'], [])

    def test_delete_failure_rolls_back_records_and_assignments(self):
        task = self.create(allow_repeat=True)
        self.assertEqual(self.success(task)[0].status_code, 200)
        with self.assertRaises(sqlite3.IntegrityError), game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            db.execute("CREATE TRIGGER reject_task_delete BEFORE DELETE ON tasks BEGIN SELECT RAISE(ABORT, 'delete failed'); END")
            current = game.task_policy.read(db, task['id'], self.alice['id'], game.now(), game.avatar_url)
            game.task_management.finish(db, current, self.alice['id'], 1, game.now(), delete=True)
        with game.database() as db:
            self.assertIsNotNone(db.execute('SELECT 1 FROM tasks WHERE id = ?', (task['id'],)).fetchone())
            for table in ('checkins', 'task_assignments'):
                self.assertEqual(db.execute('SELECT COUNT(*) FROM ' + table + ' WHERE task_id = ?', (task['id'],)).fetchone()[0], 1)
        history = self.client.get('/api/me', headers=self.header_for(self.bob)).json()
        self.assertEqual(history['checkin_count'], 1)

    def test_delete_during_speech_prevents_recreating_records(self):
        task = self.create(allow_repeat=True)
        def delete(*args):
            result = self.client.delete(f"/api/tasks/{task['id']}?version=1", headers=self.header_for())
            self.assertEqual(result.status_code, 200)
            return ('芝麻开门', '一致')
        with patch.object(game, 'verify_audio', side_effect=delete):
            response = self.client.post(f"/api/tasks/{task['id']}/checkins", headers=self.header_for(self.bob),
                data={'latitude': 0, 'longitude': 0, 'accuracy': 5, 'version': 1, 'request_id': 'deleted-during-speech'}, files={'file': ('r.mp3', b'audio')})
        self.assertEqual(response.status_code, 404)
        self.assertEqual(self.client.get('/api/me', headers=self.header_for(self.bob)).json()['checkin_count'], 0)


    def test_expiry_during_speech_prevents_write(self):
        task = self.create(allow_repeat=True)
        def expire(*args):
            with game.database() as db:
                db.execute('UPDATE tasks SET deadline = ? WHERE id = ?', ((datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat(), task['id']))
            return ('芝麻开门', '一致')
        with patch.object(game, 'verify_audio', side_effect=expire):
            response = self.client.post(f"/api/tasks/{task['id']}/checkins", headers=self.header_for(self.bob),
                data={'latitude': 0, 'longitude': 0, 'accuracy': 5, 'version': 1, 'request_id': 'expired'}, files={'file': ('r.mp3', b'audio')})
        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.client.get('/api/me', headers=self.header_for(self.bob)).json()['checkin_count'], 0)

    def test_record_time_and_deadline_check_use_one_transaction_timestamp(self):
        task = self.create(allow_repeat=True)
        with game.database() as db:
            db.execute("UPDATE tasks SET deadline = '2099-01-01T00:00:01+00:00' WHERE id = ?", (task['id'],))
        before = '2099-01-01T00:00:00+00:00'
        with patch.object(game, 'now', side_effect=[before, '2099-01-01T00:00:02+00:00']) as clock:
            record = game.complete_task(task, self.bob, '芝麻开门', '一致', 'deadline-boundary')
        self.assertEqual(record['created_at'], before)
        self.assertEqual(clock.call_count, 1)

    def test_distinct_task_default_and_legacy_cumulative_ranking_diverge(self):
        repeat = self.create(allow_repeat=True)
        for index in range(3):
            self.assertEqual(self.success(repeat, 'repeat-' + str(index))[0].status_code, 200)
        for index in range(2):
            task = self.create()
            self.assertEqual(self.success(task, 'task-' + str(index), self.alice)[0].status_code, 200)
        new = self.client.get('/api/rankings', headers=self.header_for()).json()
        old = self.client.get('/api/rankings', headers=self.header).json()
        self.assertEqual(new['players'][0]['id'], self.alice['id'])
        bob = next(row for row in new['players'] if row['id'] == self.bob['id'])
        self.assertEqual((bob['score'], bob['completed_count'], bob['checkin_count']), (1, 3, 3))
        self.assertEqual(old['players'][0]['id'], self.bob['id'])
        self.assertEqual(old['players'][0]['completed_count'], 3)

    def test_pending_directed_edit_removes_old_recipient_access(self):
        third = self.client.post('/api/login', json={'code': 'third'}).json()
        task = self.directed([self.bob, third])
        result = self.client.patch(f"/api/tasks/{task['id']}", headers=self.header_for(), json={
            **self.body, 'version': 1, 'visibility': 'directed', 'recipient_ids': [third['id']]})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()['participant_limit'], 1)
        self.assertEqual(self.client.get(f"/api/tasks/{task['id']}", headers=self.header_for(self.bob)).status_code, 404)
        self.assertEqual(self.decision(result.json(), player=third).status_code, 200)

    def test_one_rejection_freezes_active_task_and_many_publishers_can_assign_same_player(self):
        third = self.client.post('/api/login', json={'code': 'third'}).json()
        task = self.directed([self.bob, third])
        self.assertEqual(self.decision(task, 'rejected').json()['task']['status'], 'active')
        original = self.client.get(f"/api/tasks/{task['id']}", headers=self.header_for()).json()['task']
        self.assertFalse(original['can_edit'])
        other = self.client.post('/api/tasks', headers=self.header_for(self.bob), json={**self.body, 'visibility': 'directed', 'recipient_ids': [self.alice['id']]}).json()
        self.assertEqual(self.decision(other, player=self.alice).status_code, 200)
        self.assertEqual(self.success(other, player=self.alice)[0].status_code, 200)

    def seed_history(self):
        with game.database() as db:
            for index in range(120):
                visibility = 'public' if index % 2 == 0 else 'directed'
                task = db.execute("""INSERT INTO tasks(creator_id, place_name, address, latitude, longitude, spell,
                    created_at, visibility, allow_repeat) VALUES (?, '批量地点', '', 0, 0, '芝麻开门', ?, ?, 1)""",
                    (self.alice['id'], game.now(), visibility)).lastrowid
                db.execute("INSERT INTO task_assignments VALUES (?, ?, ?, 'accepted', ?, ?)",
                           (task, self.bob['id'], visibility, game.now(), game.now()))
                db.executemany("""INSERT INTO checkins(task_id, player_id, transcript, reason, created_at, ordinal, request_id)
                    VALUES (?, ?, '芝麻开门', '一致', ?, ?, ?)""", [(task, self.bob['id'], game.now(), n, f'seed-{task}-{n}') for n in range(1, 6)])

    def test_mixed_visibility_pagination_never_leaks_hidden_rows_or_cursor_counts(self):
        self.seed_history()
        third = self.client.post('/api/login', json={'code': 'third'}).json()
        self.client.post('/api/friends', headers=self.bob_header, json={'player_id': third['id']})
        self.client.patch('/api/friends/' + str(self.bob['id']), headers=self.header_for(third), json={'accept': True})
        path = '/api/friends/' + str(self.bob['id']) + '/profile'
        ids, cursor = [], None
        for page in range(15):
            result = self.client.get(path, params={} if cursor is None else {'before': cursor}, headers=self.header_for(third)).json()
            self.assertEqual((result['visible_record_count'], result['checkin_count'], result['completed_task_count']), (300, 600, 120))
            self.assertEqual(len(result['records']), 20)
            ids.extend(row['id'] for row in result['records'])
            cursor = result['next_cursor']
        self.assertIsNone(cursor)
        self.assertEqual(len(set(ids)), 300)
        self.assertEqual(ids, sorted(ids, reverse=True))
        available = self.client.get('/api/tasks?scope=available', headers=self.header_for(third)).json()['tasks']
        self.assertEqual(len(available), 61)
        task = next(item for item in available if item['id'] != self.task['id'])
        records = self.client.get(f"/api/tasks/{task['id']}/records?scope=task", headers=self.header_for(third)).json()
        self.assertEqual(records['visible_record_count'], 5)
        self.assertEqual(len(records['records']), 5)
        mine = self.client.get(f"/api/tasks/{task['id']}/records?scope=mine", headers=self.header_for(third)).json()
        self.assertEqual((mine['records'], mine['visible_record_count']), ([], 0))


class V2ConcurrencyTests(unittest.TestCase):
    setUp = test_concurrency.ConcurrentApiTests.setUp
    race = test_concurrency.ConcurrentApiTests.race

    def submit(self, key):
        return self.client.post(f"/api/tasks/{self.task['id']}/checkins", headers={**self.headers[1], 'X-Client-Protocol': '2'},
            data={'latitude': 0, 'longitude': 0, 'accuracy': 5, 'version': 1, 'request_id': key}, files={'file': ('r.mp3', b'audio')})

    def test_same_key_concurrent_and_restart(self):
        with game.database() as db:
            db.execute('UPDATE tasks SET allow_repeat = 1 WHERE id = ?', (self.task['id'],))
        with patch.object(game, 'verify_audio', return_value=('芝麻开门', '一致')):
            results = self.race([lambda: self.submit('same') for _ in range(6)])
        self.assertTrue(all(r.status_code == 200 for r in results), [r.text for r in results])
        self.assertEqual(len({r.json()['record']['id'] for r in results}), 1)
        game.init_database()
        with patch.object(game, 'verify_audio') as speech:
            self.assertEqual(self.submit('same').json()['record']['ordinal'], 1)
            speech.assert_not_called()

    def test_distinct_keys_concurrent_allocate_contiguous_ordinals(self):
        with game.database() as db:
            db.execute('UPDATE tasks SET allow_repeat = 1, participant_limit = 1 WHERE id = ?', (self.task['id'],))
        with patch.object(game, 'verify_audio', return_value=('芝麻开门', '一致')):
            results = self.race([lambda i=i: self.submit('key-' + str(i)) for i in range(6)])
        self.assertTrue(all(r.status_code == 200 for r in results), [r.text for r in results])
        self.assertEqual(sorted(r.json()['record']['ordinal'] for r in results), list(range(1, 7)))
        task = game.find_task(self.task['id'])
        self.assertEqual((task['participant_count'], task['checkin_count']), (1, 6))

    def test_accept_and_edit_are_serialized(self):
        self.client.post('/api/friends', headers=self.headers[0], json={'player_id': self.players[1]['id']})
        self.client.patch('/api/friends/' + str(self.players[0]['id']), headers=self.headers[1], json={'accept': True})
        creator = {**self.headers[0], 'X-Client-Protocol': '2'}
        receiver = {**self.headers[1], 'X-Client-Protocol': '2'}
        body = {'place_name': '地点', 'latitude': 0, 'longitude': 0, 'spell': '芝麻开门',
                'visibility': 'directed', 'recipient_ids': [self.players[1]['id']]}
        task = self.client.post('/api/tasks', headers=creator, json=body).json()
        path = f"/api/tasks/{task['id']}"
        results = self.race([
            lambda: self.client.patch(path, headers=creator, json={**body, 'version': 1, 'radius': 15}),
            lambda: self.client.patch(path + '/assignment', headers=receiver, json={'decision': 'accepted', 'version': 1})])
        self.assertEqual(sorted(result.status_code for result in results), [200, 409])

    def test_close_and_delete_during_speech_reject_new_success(self):
        for action in ('close', 'delete'):
            creator = {**self.headers[0], 'X-Client-Protocol': '2'}
            self.task = self.client.post('/api/tasks', headers=creator, json={
                'place_name': '地点', 'latitude': 0, 'longitude': 0, 'spell': '芝麻开门', 'allow_repeat': True}).json()
            started, release = Event(), Event()
            def speech(*args):
                started.set()
                if not release.wait(10):
                    raise AssertionError('speech release missing')
                return ('芝麻开门', '一致')
            from concurrent.futures import ThreadPoolExecutor
            with patch.object(game, 'verify_audio', side_effect=speech), ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(self.submit, action)
                try:
                    self.assertTrue(started.wait(10))
                    path = f"/api/tasks/{self.task['id']}"
                    result = self.client.post(path + '/close', headers=creator, json={'version': 1}) if action == 'close' else self.client.delete(path + '?version=1', headers=creator)
                    self.assertEqual(result.status_code, 200)
                finally:
                    release.set()
                self.assertEqual(pending.result(timeout=10).status_code, 404 if action == 'delete' else 409)
            with game.database() as db:
                self.assertEqual(db.execute('SELECT COUNT(*) FROM checkins WHERE task_id = ?', (self.task['id'],)).fetchone()[0], 0)


class MigrationTests(unittest.TestCase):
    def test_existing_v2_database_adds_title_without_changing_task_data(self):
        db = sqlite3.connect(':memory:')
        db.row_factory = sqlite3.Row
        self.addCleanup(db.close)
        with db:
            storage.migrate(db)
            db.execute('ALTER TABLE tasks DROP COLUMN title')
            db.execute("INSERT INTO players(id, nickname, token, openid) VALUES (1, '甲', 'a', 'a')")
            db.execute("""INSERT INTO tasks(id, creator_id, place_name, address, latitude, longitude, spell, created_at)
                VALUES (7, 1, '地点', '地址', 0, 0, '芝麻开门', '2026-11-13T11:16:57+00:00')""")
        original = tuple(db.execute('SELECT * FROM tasks').fetchone())
        with db:
            storage.migrate(db)
        row = db.execute('SELECT * FROM tasks').fetchone()
        self.assertEqual(tuple(row)[:-1], original)
        self.assertEqual(row['title'], '')
        with db:
            storage.migrate(db)
        self.assertEqual(tuple(db.execute('SELECT * FROM tasks').fetchone()), tuple(row))

    def test_deleted_task_migration_purges_records_and_preserves_id_sequence(self):
        db = self.legacy()
        with db:
            storage.migrate(db)
            db.execute("UPDATE tasks SET deleted_at = '2026-01-01T00:00:00+00:00' WHERE id = 7")
            db.execute('DROP TABLE task_sequence')
        with db:
            storage.migrate(db)
        for table in ('tasks', 'checkins', 'task_assignments'):
            self.assertEqual(db.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0], 0)
        self.assertEqual(db.execute('SELECT value FROM task_sequence').fetchone()[0], 7)
        self.assertFalse(db.execute('PRAGMA foreign_key_check').fetchall())
        with db:
            storage.migrate(db)
        self.assertEqual(db.execute('SELECT value FROM task_sequence').fetchone()[0], 7)

    def legacy(self, single=False):
        db = sqlite3.connect(':memory:')
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys = ON')
        self.addCleanup(db.close)
        db.execute(storage.PLAYERS)
        db.execute('''CREATE TABLE tasks(id INTEGER PRIMARY KEY, creator_id INTEGER NOT NULL REFERENCES players(id),
            place_name TEXT NOT NULL, address TEXT NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL,
            spell TEXT NOT NULL, created_at TEXT NOT NULL, closed_at TEXT, version INTEGER NOT NULL DEFAULT 1,
            radius INTEGER NOT NULL DEFAULT 10, max_success_count INTEGER NOT NULL DEFAULT 1, deadline TEXT)''')
        db.execute('''CREATE TABLE checkins(id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id),
            player_id INTEGER NOT NULL REFERENCES players(id), transcript TEXT NOT NULL, reason TEXT NOT NULL,
            created_at TEXT NOT NULL, UNIQUE(''' + ('task_id' if single else 'task_id, player_id') + '))')
        db.execute("INSERT INTO players(id, nickname, token, openid) VALUES (1, '甲', 'a', 'a'), (2, '乙', 'b', 'b')")
        db.execute("INSERT INTO tasks VALUES (7, 1, '地点', '地址', 0, 0, '芝麻开门', '2020-01-01T00:00:00+00:00', '2020-01-02T00:00:00+00:00', 3, 50, 2, NULL)")
        db.execute("INSERT INTO checkins VALUES (19, 7, 2, '原始转写', '原始原因', '2020-01-02T00:00:00+00:00')")
        db.commit()
        return db

    def test_both_legacy_constraints_preserve_every_old_value_and_ids(self):
        for single in (True, False):
            db = self.legacy(single)
            original = tuple(db.execute('SELECT * FROM checkins').fetchone())
            with db:
                storage.migrate(db)
            record = db.execute('SELECT * FROM checkins').fetchone()
            self.assertEqual(tuple(record)[:6], original)
            self.assertEqual((record['ordinal'], record['task_version'], record['request_id']), (1, 3, None))
            task = db.execute('SELECT * FROM tasks').fetchone()
            self.assertEqual((task['participant_limit'], task['radius'], task['visibility'], task['allow_repeat']), (2, 50, 'public', 0))
            self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 2)
            self.assertFalse(db.execute('PRAGMA foreign_key_check').fetchall())
            with db:
                storage.migrate(db)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM checkins').fetchone()[0], 1)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM task_assignments').fetchone()[0], 1)

    def test_failure_after_table_rename_rolls_back_columns_rows_and_version(self):
        db = self.legacy()
        original_tasks = [tuple(row) for row in db.execute('SELECT * FROM tasks')]
        original_records = [tuple(row) for row in db.execute('SELECT * FROM checkins')]
        with patch.object(storage, 'CHECKINS', 'INVALID CREATE TABLE'), self.assertRaises(sqlite3.Error), db:
            storage.migrate(db)
        self.assertEqual([tuple(row) for row in db.execute('SELECT * FROM tasks')], original_tasks)
        self.assertEqual([tuple(row) for row in db.execute('SELECT * FROM checkins')], original_records)
        self.assertIn('max_success_count', storage.columns(db, 'tasks'))
        self.assertNotIn('participant_limit', storage.columns(db, 'tasks'))
        self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 0)
        self.assertFalse(db.execute("SELECT 1 FROM sqlite_master WHERE name IN ('checkins_legacy', 'task_assignments')").fetchall())
        with db:
            storage.migrate(db)
        self.assertEqual(db.execute('SELECT id FROM checkins').fetchone()[0], 19)

    def test_unknown_schema_stops_without_modifications(self):
        task_db = self.legacy()
        task_db.execute('ALTER TABLE tasks ADD COLUMN unexpected TEXT')
        task_db.commit()
        with self.assertRaises(RuntimeError), task_db:
            storage.migrate(task_db)
        self.assertIn('max_success_count', storage.columns(task_db, 'tasks'))
        db = self.legacy()
        db.execute('ALTER TABLE checkins ADD COLUMN unexpected TEXT')
        db.commit()
        with self.assertRaises(RuntimeError), db:
            storage.migrate(db)
        self.assertIn('max_success_count', storage.columns(db, 'tasks'))
        self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 0)
        db.execute('PRAGMA user_version = 8')
        with self.assertRaises(RuntimeError), db:
            storage.migrate(db)

    def test_foreign_key_failure_rolls_back_migration(self):
        db = self.legacy()
        db.execute('PRAGMA foreign_keys = OFF')
        db.execute("INSERT INTO checkins VALUES (20, 999, 2, '孤立', '一致', '2020-01-01')")
        db.commit()
        db.execute('PRAGMA foreign_keys = ON')
        with self.assertRaises((RuntimeError, sqlite3.IntegrityError)), db:
            storage.migrate(db)
        self.assertEqual(db.execute('SELECT COUNT(*) FROM checkins').fetchone()[0], 2)
        self.assertIn('max_success_count', storage.columns(db, 'tasks'))
