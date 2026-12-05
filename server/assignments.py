# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""Directed invitations and friend changes share the caller's write transaction."""
from fastapi import HTTPException
from task_policy import close_if_finished
from storage import notify


def validate_recipients(db, creator, visibility, recipients):
    if visibility == 'public':
        if recipients:
            raise HTTPException(422, '公开任务无需指定接收者')
        return
    if not recipients or len(recipients) != len(set(recipients)) or creator in recipients:
        raise HTTPException(422, '请选择互不重复的好友，接收者不能包含自己')
    for receiver in recipients:
        low, high = sorted((creator, receiver))
        if not db.execute("SELECT 1 FROM friendships WHERE low_id = ? AND high_id = ? AND status = 'accepted'", (low, high)).fetchone():
            raise HTTPException(422, '接收者必须为已接受的好友，请刷新好友列表')


def replace_pending(db, task_id, recipients, timestamp):
    # All invitations are still unanswered when editing is allowed.
    previous = {row[0] for row in db.execute('SELECT player_id FROM task_assignments WHERE task_id = ?', (task_id,))}
    db.execute('DELETE FROM task_assignments WHERE task_id = ?', (task_id,))
    db.executemany("INSERT INTO task_assignments VALUES (?, ?, 'directed', 'pending', ?, NULL)",
                   [(task_id, receiver, timestamp) for receiver in recipients])
    task = db.execute('SELECT creator_id, title FROM tasks WHERE id = ?', (task_id,)).fetchone()
    name = db.execute('SELECT nickname FROM players WHERE id = ?', (task['creator_id'],)).fetchone()[0]
    for receiver in recipients:
        if receiver not in previous:
            notify(db, receiver, 'task_invitation', '收到好友任务', f'{name} 向你发送了任务「{task["title"]}」。',
                   timestamp, actor_id=task['creator_id'], task_id=task_id)


def decide(db, task, player_id, decision, version, timestamp):
    row = db.execute('SELECT * FROM task_assignments WHERE task_id = ? AND player_id = ?', (task['id'], player_id)).fetchone()
    if task['visibility'] != 'directed' or not row:
        raise HTTPException(403, '当前玩家没有待处理邀请')
    if row['state'] == decision:
        return dict(row)
    if row['state'] != 'pending' or task['lifecycle'] != 'active' or task['version'] != version:
        raise HTTPException(409, '邀请或任务已变化，请刷新')
    db.execute('UPDATE task_assignments SET state = ?, responded_at = ? WHERE task_id = ? AND player_id = ?',
               (decision, timestamp, task['id'], player_id))
    name = db.execute('SELECT nickname FROM players WHERE id = ?', (player_id,)).fetchone()[0]
    action = '接受' if decision == 'accepted' else '拒绝'
    notify(db, task['creator_id'], 'task_response', '任务邀请有新回复', f'{name} {action}了任务「{task["title"]}」的邀请。',
           timestamp, actor_id=player_id, task_id=task['id'])
    close_if_finished(db, task['id'], timestamp)
    return {**dict(row), 'state': decision, 'responded_at': timestamp}


def cancel_between(db, first, second, timestamp):
    tasks = db.execute("""SELECT ta.task_id FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id
        WHERE ta.state = 'pending' AND ((t.creator_id = ? AND ta.player_id = ?) OR
        (t.creator_id = ? AND ta.player_id = ?))""", (first, second, second, first)).fetchall()
    for row in tasks:
        db.execute("""UPDATE task_assignments SET state = 'cancelled', responded_at = ?
            WHERE task_id = ? AND state = 'pending' AND player_id IN (?, ?)""", (timestamp, row['task_id'], first, second))
        close_if_finished(db, row['task_id'], timestamp)


def listing(db, task_id):
    return [dict(row) for row in db.execute("""SELECT ta.player_id, p.nickname, ta.state,
        ta.created_at, ta.responded_at, COUNT(c.id) AS checkin_count
        FROM task_assignments ta JOIN players p ON p.id = ta.player_id
        LEFT JOIN checkins c ON c.task_id = ta.task_id AND c.player_id = ta.player_id
        WHERE ta.task_id = ? GROUP BY ta.player_id ORDER BY ta.player_id""", (task_id,))]
