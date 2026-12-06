# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""Friend relation mutations, including pending task invitation cancellation."""
from fastapi import HTTPException
from assignments import cancel_between
from storage import notify


def request(db, player_id, receiver_id, timestamp):
    if receiver_id == player_id:
        raise HTTPException(400, '无法添加自己为好友')
    low, high = sorted((player_id, receiver_id))
    if not db.execute('SELECT id FROM players WHERE id = ?', (receiver_id,)).fetchone():
        raise HTTPException(404, '玩家不存在，请重新搜索')
    existing = db.execute('SELECT status, requester_id FROM friendships WHERE low_id = ? AND high_id = ?', (low, high)).fetchone()
    if existing:
        message = '双方已经是好友' if existing['status'] == 'accepted' else (
            '已发送申请，请等待对方处理' if existing['requester_id'] == player_id else '对方已申请，请在收到的申请中处理')
        raise HTTPException(409, message)
    db.execute("INSERT INTO friendships VALUES (?, ?, ?, 'pending', ?)", (low, high, player_id, timestamp))
    name = db.execute('SELECT nickname FROM players WHERE id = ?', (player_id,)).fetchone()[0]
    notify(db, receiver_id, 'friend_request', '收到好友申请', f'{name} 申请添加您为好友。', timestamp, actor_id=player_id)


def decide(db, player_id, other_id, accept, timestamp):
    low, high = sorted((player_id, other_id))
    row = db.execute('SELECT status, requester_id FROM friendships WHERE low_id = ? AND high_id = ?', (low, high)).fetchone()
    if not row or row['status'] != 'pending':
        raise HTTPException(409, '申请已处理或不存在，请刷新')
    if row['requester_id'] == player_id:
        raise HTTPException(403, '请由接收者处理申请')
    if accept:
        db.execute("UPDATE friendships SET status = 'accepted' WHERE low_id = ? AND high_id = ?", (low, high))
        name = db.execute('SELECT nickname FROM players WHERE id = ?', (player_id,)).fetchone()[0]
        notify(db, other_id, 'friend_accepted', '好友申请已通过', f'{name} 接受了您的好友申请。', timestamp, actor_id=player_id)
    else:
        db.execute('DELETE FROM friendships WHERE low_id = ? AND high_id = ?', (low, high))


def remove(db, player_id, other_id, timestamp):
    low, high = sorted((player_id, other_id))
    deleted = db.execute("""DELETE FROM friendships WHERE low_id = ? AND high_id = ?
        AND (status = 'accepted' OR requester_id = ?)""", (low, high, player_id))
    if deleted.rowcount != 1:
        raise HTTPException(409, '关系已变化，请刷新')
    cancel_between(db, player_id, other_id, timestamp)
