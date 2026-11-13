# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""Successful history with server-side visibility before counting and paging."""
from task_policy import VISIBLE, default_task_title
PAGE_SIZE = 20


def player_records(db, player_id, before=None, viewer_id=None):
    viewer = player_id if viewer_id is None else viewer_id
    params = {'player': player_id, 'viewer': viewer, 'before': before, 'limit': PAGE_SIZE + 1}
    totals = db.execute('SELECT COUNT(*) AS checkin_count, COUNT(DISTINCT task_id) AS completed_task_count FROM checkins WHERE player_id = :player', params).fetchone()
    base = ' FROM checkins c JOIN tasks t ON t.id = c.task_id WHERE c.player_id = :player AND ' + VISIBLE
    visible_total = db.execute('SELECT COUNT(*)' + base, params).fetchone()[0]
    rows = db.execute('SELECT c.id, c.task_id, t.title, t.created_at AS task_created_at, t.place_name, t.spell, c.created_at, c.ordinal, c.task_version, t.deleted_at'
        + base + ' AND (:before IS NULL OR c.id < :before) ORDER BY c.id DESC LIMIT :limit', params).fetchall()
    visible = rows[:PAGE_SIZE]
    return {**dict(totals), 'visible_record_count': visible_total,
            'records': [{**dict(row), 'title': row['title'] or default_task_title(row['task_created_at'])} for row in visible],
            'next_cursor': visible[-1]['id'] if len(rows) > PAGE_SIZE else None}
