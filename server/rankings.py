# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""Stable distinct-task and cumulative-checkin rankings, including off-board self."""
RANK_LIMIT = 10


def ranking_rows(db, player_id, metric='checkins', page=1):
    score = 'completed_task_count' if metric == 'completed_tasks' else 'checkin_count'
    return db.execute('''
        WITH counts AS (
            SELECT p.id, p.nickname, a.version, COUNT(c.id) AS checkin_count,
                   COUNT(DISTINCT c.task_id) AS completed_task_count
            FROM players p JOIN checkins c ON c.player_id = p.id
            LEFT JOIN avatars a ON a.player_id = p.id GROUP BY p.id
        ), ranked AS (
            SELECT *, ''' + score + ''' AS score,
                ROW_NUMBER() OVER (ORDER BY ''' + score + ''' DESC, id) AS rank,
                COUNT(*) OVER () AS total_count FROM counts
        ) SELECT * FROM ranked WHERE (rank > ? AND rank <= ?) OR id = ? OR rank = 1 ORDER BY rank
    ''', ((page - 1) * RANK_LIMIT, page * RANK_LIMIT, player_id)).fetchall()
