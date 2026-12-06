# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""Record allocation and durable idempotency inside one serialized transaction."""
from fastapi import HTTPException
from storage import notify
from task_policy import close_if_finished, require_checkin


def record_value(row):
    return {key: row[key] for key in ('id', 'task_id', 'player_id', 'nickname', 'created_at', 'ordinal', 'task_version', 'request_id')}


def replay(db, player_id, request_id, task_id=None, version=None):
    if not request_id:
        return None
    row = db.execute("""SELECT c.*, p.nickname FROM checkins c JOIN players p ON p.id = c.player_id
        WHERE c.player_id = ? AND c.request_id = ?""", (player_id, request_id)).fetchone()
    if row and ((task_id is not None and row['task_id'] != task_id) or (version is not None and row['task_version'] != version)):
        raise HTTPException(409, {'code': 'IDEMPOTENCY_CONFLICT', 'detail': '提交标识已用于其他任务或版本'})
    return record_value(row) if row else None


def complete(db, task, player, transcript, reason, timestamp, request_id=None):
    previous = replay(db, player['id'], request_id, task['id'], task['version'])
    if previous:
        return previous
    require_checkin(task, task['version'])
    if task['visibility'] == 'public':
        db.execute("""INSERT OR IGNORE INTO task_assignments VALUES (?, ?, 'public', 'accepted', ?, ?)""",
                   (task['id'], player['id'], timestamp, timestamp))
    ordinal = db.execute('SELECT COALESCE(MAX(ordinal), 0) + 1 FROM checkins WHERE task_id = ? AND player_id = ?',
                         (task['id'], player['id'])).fetchone()[0]
    record_id = db.execute("""INSERT INTO checkins(task_id, player_id, transcript, reason, created_at, ordinal, task_version, request_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)""", (task['id'], player['id'], transcript, reason, timestamp,
                                             ordinal, task['version'], request_id)).lastrowid
    if task['creator_id'] != player['id']:
        kind = 'public_task_checkin' if task['visibility'] == 'public' else 'task_checkin'
        task_type = '公开任务' if task['visibility'] == 'public' else '好友定向任务'
        notify(db, task['creator_id'], kind, f'您的{task_type}有新打卡',
               f'{player["nickname"]} 打卡了您的{task_type}「{task["title"]}」（第 {ordinal} 次）。',
               timestamp, actor_id=player['id'], task_id=task['id'])
    close_if_finished(db, task['id'], timestamp)
    return {'id': record_id, 'task_id': task['id'], 'player_id': player['id'], 'nickname': player['nickname'],
            'created_at': timestamp, 'ordinal': ordinal, 'task_version': task['version'], 'request_id': request_id}
