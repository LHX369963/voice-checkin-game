# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""Shared visibility, lifecycle and participation rules for every read/write path."""
from datetime import datetime, timedelta, timezone
from fastapi import HTTPException

VISIBLE = """t.deleted_at IS NULL AND (t.visibility = 'public' OR t.creator_id = :viewer OR EXISTS (
    SELECT 1 FROM task_assignments va WHERE va.task_id = t.id AND va.player_id = :viewer
    AND (va.state <> 'cancelled' OR EXISTS (SELECT 1 FROM checkins vc
        WHERE vc.task_id = t.id AND vc.player_id = :viewer))))"""
TASK_SELECT = """SELECT t.*, p.nickname AS creator_name, a.version AS creator_avatar_version,
    :viewer AS viewer_id,
    (SELECT COUNT(DISTINCT c.player_id) FROM checkins c WHERE c.task_id = t.id) AS participant_count,
    (SELECT COUNT(*) FROM checkins c WHERE c.task_id = t.id) AS checkin_count,
    (SELECT COUNT(*) FROM checkins c WHERE c.task_id = t.id AND c.player_id = :viewer) AS my_checkin_count,
    (SELECT MAX(c.created_at) FROM checkins c WHERE c.task_id = t.id AND c.player_id = :viewer) AS my_checkin_at,
    (SELECT state FROM task_assignments ta WHERE ta.task_id = t.id AND ta.player_id = :viewer) AS assignment_state,
    (SELECT COUNT(*) FROM task_assignments ta WHERE ta.task_id = t.id AND ta.state IN ('accepted', 'rejected') AND ta.responded_at IS NOT NULL) AS response_count
    FROM tasks t JOIN players p ON p.id = t.creator_id LEFT JOIN avatars a ON a.player_id = p.id"""


def default_task_title(timestamp):
    published = datetime.fromisoformat(timestamp).astimezone(timezone(timedelta(hours=8)))
    return '打卡任务' + published.strftime('%Y%m%d%H%M%S')


def value(row, timestamp, avatar_url):
    task = dict(row)
    task['title'] = task['title'] or default_task_title(task['created_at'])
    expired = bool(task['deadline'] and datetime.fromisoformat(task['deadline']) <= datetime.fromisoformat(timestamp))
    lifecycle = 'closed' if task['closed_at'] else 'expired' if expired else 'active'
    full = task['participant_count'] >= task['participant_limit']
    eligible = task['visibility'] == 'public' or task['assignment_state'] == 'accepted'
    task.update(lifecycle=lifecycle, is_full=full, allow_repeat=bool(task['allow_repeat']),
        can_checkin=bool(lifecycle == 'active' and eligible and (
            task['allow_repeat'] if task['my_checkin_count'] else not full)),
        can_edit=task['viewer_id'] == task['creator_id'] and lifecycle == 'active'
            and task['checkin_count'] == 0 and task['response_count'] == 0,
        creator_avatar_url=avatar_url(task['creator_id'], task['creator_avatar_version']) if task['creator_avatar_version'] else '')
    task['closed_at'] = task['closed_at'] or (task['deadline'] if expired else None)
    for name in ('viewer_id', 'creator_avatar_version', 'response_count', 'deleted_at'):
        task.pop(name)
    return task


def read(db, task_id, viewer, timestamp, avatar_url):
    row = db.execute(TASK_SELECT + ' WHERE t.id = :id AND ' + VISIBLE,
                     {'id': task_id, 'viewer': viewer}).fetchone()
    if row is None:
        raise HTTPException(404, '任务不存在或无权查看')
    return value(row, timestamp, avatar_url)


def require_checkin(task, version):
    if task['version'] != version:
        raise HTTPException(409, '任务已更新，请刷新后再打卡')
    if task['my_checkin_count'] and not task['allow_repeat']:
        raise HTTPException(409, '你已完成这项任务，每名玩家可成功一次')
    if not task['can_checkin']:
        raise HTTPException(409, '任务已结束、名额已满或当前玩家尚无打卡资格')


def require_edit(task, player_id, version):
    if task['creator_id'] != player_id:
        raise HTTPException(403, '当前玩家无法编辑这项任务')
    if not task['can_edit'] or task['version'] != version:
        raise HTTPException(409, '任务已被响应、已有成功记录、已更新或结束，请重新加载')


def close_if_finished(db, task_id, timestamp):
    task = db.execute('SELECT * FROM tasks WHERE id = ?', (task_id,)).fetchone()
    if task['allow_repeat'] or task['closed_at'] or task['deleted_at']:
        return
    if task['visibility'] == 'public':
        finished = db.execute('SELECT COUNT(DISTINCT player_id) FROM checkins WHERE task_id = ?', (task_id,)).fetchone()[0] >= task['participant_limit']
    else:
        finished = not db.execute("""SELECT 1 FROM task_assignments ta WHERE task_id = ?
            AND (state = 'pending' OR (state = 'accepted' AND NOT EXISTS (
                SELECT 1 FROM checkins c WHERE c.task_id = ta.task_id AND c.player_id = ta.player_id)))""", (task_id,)).fetchone()
    if finished:
        db.execute('UPDATE tasks SET closed_at = ?, close_reason = ? WHERE id = ?',
                   (timestamp, 'capacity' if task['visibility'] == 'public' else 'assignments_resolved', task_id))
