# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""Task mutations; callers own moderation and transaction boundaries."""
from datetime import datetime
from fastapi import HTTPException
from assignments import replace_pending, validate_recipients
from task_policy import default_task_title, require_edit


def fields(body, timestamp):
    if body.deadline and body.deadline <= datetime.fromisoformat(timestamp):
        raise HTTPException(422, '截止时间已到，请重新选择未来的截止时间')
    return (body.place_name, body.address, body.latitude, body.longitude, body.spell, body.radius,
            len(body.recipient_ids) if body.visibility == 'directed' else body.participant_limit,
            body.deadline.isoformat() if body.deadline else None, int(body.allow_repeat))


def create(db, body, player_id, timestamp):
    validate_recipients(db, player_id, body.visibility, body.recipient_ids)
    values = fields(body, timestamp)
    task_id = db.execute('''UPDATE task_sequence
        SET value = MAX(value, (SELECT COALESCE(MAX(id), 0) FROM tasks)) + 1
        RETURNING value''').fetchone()[0]
    db.execute("""INSERT INTO tasks(id, place_name, address, latitude, longitude, spell, radius,
        participant_limit, deadline, allow_repeat, creator_id, created_at, visibility, title)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (task_id, *values, player_id, timestamp, body.visibility, body.title or default_task_title(timestamp)))
    if body.visibility == 'directed':
        replace_pending(db, task_id, body.recipient_ids, timestamp)
    return task_id


def edit(db, task, body, player_id, timestamp):
    require_edit(task, player_id, body.version)
    if task['visibility'] != body.visibility:
        raise HTTPException(409, '发布后任务类型固定')
    validate_recipients(db, player_id, body.visibility, body.recipient_ids)
    values = fields(body, timestamp)
    title = (body.title or default_task_title(task['created_at'])) if 'title' in body.model_fields_set else task['title']
    db.execute("""UPDATE tasks SET place_name = ?, address = ?, latitude = ?, longitude = ?, spell = ?,
        radius = ?, participant_limit = ?, deadline = ?, allow_repeat = ?, title = ?, version = version + 1
        WHERE id = ?""", (*values, title, task['id']))
    if body.visibility == 'directed':
        replace_pending(db, task['id'], body.recipient_ids, timestamp)


def finish(db, task, player_id, version, timestamp, delete=False):
    if task['creator_id'] != player_id:
        raise HTTPException(403, '当前玩家无法管理这项任务')
    if task['version'] != version or (not delete and task['lifecycle'] != 'active'):
        raise HTTPException(409, '任务已更新或结束，请刷新')
    if delete:
        db.execute('DELETE FROM checkins WHERE task_id = ?', (task['id'],))
        db.execute('DELETE FROM task_assignments WHERE task_id = ?', (task['id'],))
        db.execute('DELETE FROM tasks WHERE id = ?', (task['id'],))
        return
    db.execute("UPDATE tasks SET closed_at = ?, close_reason = 'manual', version = version + 1 WHERE id = ?", (timestamp, task['id']))
    db.execute("UPDATE task_assignments SET state = 'cancelled', responded_at = ? WHERE task_id = ? AND state = 'pending'", (timestamp, task['id']))
