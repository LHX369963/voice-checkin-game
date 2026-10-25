# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""本人及好友主页共用的成功记录查询；调用者负责身份与好友访问权限。"""
PAGE_SIZE = 20


def player_records(db, player_id, before=None):
    total = db.execute("SELECT COUNT(*) FROM checkins WHERE player_id = ?", (player_id,)).fetchone()[0]
    cursor_filter = " AND c.id < ?" if before is not None else ""
    parameters = (player_id, before, PAGE_SIZE + 1) if before is not None else (player_id, PAGE_SIZE + 1)
    rows = db.execute("""SELECT c.id, c.task_id, t.place_name, t.spell, c.created_at
        FROM checkins c JOIN tasks t ON t.id = c.task_id
        WHERE c.player_id = ?""" + cursor_filter + " ORDER BY c.id DESC LIMIT ?", parameters).fetchall()
    visible = rows[:PAGE_SIZE]
    return {"completed_count": total, "records": [dict(row) for row in visible],
            "next_cursor": visible[-1]["id"] if len(rows) > PAGE_SIZE else None}
