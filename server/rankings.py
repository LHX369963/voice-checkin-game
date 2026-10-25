# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""成功打卡榜单：次数降序、玩家编号升序；前列与本人名次来自同一查询。"""
RANK_LIMIT = 50


def ranking_rows(db, player_id):
    return db.execute("""
        WITH counts AS (
            SELECT p.id, p.nickname, a.version, COUNT(c.id) AS completed_count
            FROM players p JOIN checkins c ON c.player_id = p.id
            LEFT JOIN avatars a ON a.player_id = p.id
            GROUP BY p.id
        ), ranked AS (
            SELECT *, ROW_NUMBER() OVER (ORDER BY completed_count DESC, id) AS rank,
                   COUNT(*) OVER () AS total_count FROM counts
        )
        SELECT * FROM ranked WHERE rank <= ? OR id = ? ORDER BY rank
    """, (RANK_LIMIT, player_id)).fetchall()
