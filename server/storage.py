# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""Transactional SQLite schema upgrade and permanent task deletion migration."""
SCHEMA_VERSION = 2

PLAYERS = """CREATE TABLE IF NOT EXISTS players (
    id INTEGER PRIMARY KEY, nickname TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
    openid TEXT NOT NULL UNIQUE, signature TEXT NOT NULL DEFAULT '')"""
FRIENDS = """CREATE TABLE IF NOT EXISTS friendships (
    low_id INTEGER NOT NULL REFERENCES players(id), high_id INTEGER NOT NULL REFERENCES players(id),
    requester_id INTEGER NOT NULL REFERENCES players(id),
    status TEXT NOT NULL CHECK(status IN ('pending', 'accepted')), created_at TEXT NOT NULL,
    PRIMARY KEY(low_id, high_id), CHECK(low_id < high_id), CHECK(requester_id IN (low_id, high_id)))"""
AVATARS = """CREATE TABLE IF NOT EXISTS avatars (
    player_id INTEGER PRIMARY KEY REFERENCES players(id), image BLOB NOT NULL,
    version INTEGER NOT NULL DEFAULT 1)"""
TASKS = """CREATE TABLE tasks (
    id INTEGER PRIMARY KEY, creator_id INTEGER NOT NULL REFERENCES players(id),
    place_name TEXT NOT NULL, address TEXT NOT NULL, latitude REAL NOT NULL,
    longitude REAL NOT NULL, spell TEXT NOT NULL, created_at TEXT NOT NULL, closed_at TEXT,
    version INTEGER NOT NULL DEFAULT 1, radius INTEGER NOT NULL DEFAULT 10,
    participant_limit INTEGER NOT NULL DEFAULT 1, deadline TEXT,
    visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public', 'directed')),
    allow_repeat INTEGER NOT NULL DEFAULT 0 CHECK(allow_repeat IN (0, 1)),
    deleted_at TEXT, close_reason TEXT, title TEXT NOT NULL DEFAULT '')"""
ASSIGNMENTS = """CREATE TABLE IF NOT EXISTS task_assignments (
    task_id INTEGER NOT NULL REFERENCES tasks(id), player_id INTEGER NOT NULL REFERENCES players(id),
    source TEXT NOT NULL CHECK(source IN ('public', 'directed')),
    state TEXT NOT NULL CHECK(state IN ('pending', 'accepted', 'rejected', 'cancelled')),
    created_at TEXT NOT NULL, responded_at TEXT, PRIMARY KEY(task_id, player_id))"""
CHECKINS = """CREATE TABLE checkins (
    id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id),
    player_id INTEGER NOT NULL REFERENCES players(id), transcript TEXT NOT NULL,
    reason TEXT NOT NULL, created_at TEXT NOT NULL,
    ordinal INTEGER NOT NULL DEFAULT 1 CHECK(ordinal > 0),
    task_version INTEGER NOT NULL DEFAULT 1 CHECK(task_version > 0), request_id TEXT,
    UNIQUE(task_id, player_id, ordinal), UNIQUE(player_id, request_id),
    FOREIGN KEY(task_id, player_id) REFERENCES task_assignments(task_id, player_id))"""


def notify(db, recipient_id, kind, title, content, timestamp, actor_id=None, task_id=None):
    db.execute("""INSERT INTO notifications(recipient_id, kind, title, content, created_at, actor_id, task_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)""", (recipient_id, kind, title, content, timestamp, actor_id, task_id))


def migrate_notifications(db):
    db.execute("""CREATE TABLE IF NOT EXISTS announcements (
        id INTEGER PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL)""")
    db.execute("""CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT, recipient_id INTEGER NOT NULL REFERENCES players(id),
        kind TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL,
        actor_id INTEGER, task_id INTEGER, announcement_id INTEGER REFERENCES announcements(id), read_at TEXT,
        UNIQUE(recipient_id, announcement_id))""")
    db.execute("""UPDATE notifications SET kind = 'public_task_checkin'
        WHERE kind = 'task_checkin' AND task_id IN (SELECT id FROM tasks WHERE visibility = 'public')""")
    db.execute('CREATE INDEX IF NOT EXISTS notifications_inbox ON notifications(recipient_id, id DESC)')
    db.execute('CREATE INDEX IF NOT EXISTS notifications_unread ON notifications(recipient_id, id) WHERE read_at IS NULL')
    db.execute("DROP TRIGGER IF EXISTS player_welcome")
    db.execute("""CREATE TRIGGER player_welcome AFTER INSERT ON players BEGIN
        INSERT INTO notifications(recipient_id, kind, title, content, created_at)
        VALUES (NEW.id, 'welcome', '欢迎加入声控打卡', '叮咚！欢迎加入 BIT 声控打卡 🎉

你的校园冒险已开启！去附近找个任务，到达目的地，念出打卡咒语，用声音留下“我来过”的印记 🎤

想当任务发起人？发布一个任务，邀请好友来挑战。也可以接下好友的邀请，看看谁才是行动派！

准备好了吗？第一站，你说了算 ✨',
            strftime('%Y-%m-%dT%H:%M:%f+00:00', 'now'));
        END""")


def columns(db, table):
    return {row['name'] for row in db.execute('PRAGMA table_info(' + table + ')')}


def migrate_task_deletion(db):
    # 保留单调递增的任务编号，避免删除后的旧链接指向新任务。
    db.execute('CREATE TABLE IF NOT EXISTS task_sequence (id INTEGER PRIMARY KEY CHECK(id = 1), value INTEGER NOT NULL)')
    db.execute("""INSERT INTO task_sequence(id, value) SELECT 1, COALESCE(MAX(id), 0) FROM tasks
        WHERE true ON CONFLICT(id) DO UPDATE SET value = MAX(task_sequence.value, excluded.value)""")
    db.execute('DELETE FROM checkins WHERE task_id IN (SELECT id FROM tasks WHERE deleted_at IS NOT NULL)')
    db.execute('DELETE FROM task_assignments WHERE task_id IN (SELECT id FROM tasks WHERE deleted_at IS NOT NULL)')
    db.execute('DELETE FROM tasks WHERE deleted_at IS NOT NULL')


def migrate(db):
    db.execute('BEGIN IMMEDIATE')
    version = db.execute('PRAGMA user_version').fetchone()[0]
    if version not in (0, SCHEMA_VERSION):
        raise RuntimeError('Unsupported database schema version')
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if 'players' in tables and 'signature' not in columns(db, 'players'):
        db.execute("ALTER TABLE players ADD COLUMN signature TEXT NOT NULL DEFAULT ''")
    original_task_fields = {'id', 'creator_id', 'place_name', 'address', 'latitude', 'longitude', 'spell',
                            'created_at', 'closed_at', 'version'}
    if version == SCHEMA_VERSION:
        if not {'players', 'tasks', 'checkins', 'task_assignments', 'friendships', 'avatars'} <= tables:
            raise RuntimeError('Incomplete V2 database')
        if not original_task_fields | {'radius', 'deadline', 'participant_limit', 'visibility', 'allow_repeat', 'deleted_at', 'close_reason'} <= columns(db, 'tasks'):
            raise RuntimeError('Incomplete V2 task schema')
        if not {'id', 'task_id', 'player_id', 'transcript', 'reason', 'created_at', 'ordinal', 'task_version', 'request_id'} <= columns(db, 'checkins'):
            raise RuntimeError('Incomplete V2 record schema')
        if not {'task_id', 'player_id', 'source', 'state', 'created_at', 'responded_at'} <= columns(db, 'task_assignments'):
            raise RuntimeError('Incomplete V2 participation schema')
        if 'title' not in columns(db, 'tasks'):
            db.execute("ALTER TABLE tasks ADD COLUMN title TEXT NOT NULL DEFAULT ''")
        migrate_task_deletion(db)
        migrate_notifications(db)
        return
    if tables:
        if not {'players', 'tasks', 'checkins'} <= tables or columns(db, 'checkins') != {
                'id', 'task_id', 'player_id', 'transcript', 'reason', 'created_at'}:
            raise RuntimeError('Unknown legacy database structure')
        task_columns = columns(db, 'tasks')
        if not original_task_fields <= task_columns or task_columns - original_task_fields - {'radius', 'max_success_count', 'deadline'}:
            raise RuntimeError('Unknown legacy task structure')
        unique_columns = [tuple(column['name'] for column in db.execute("PRAGMA index_info('" + row['name'].replace("'", "''") + "')"))
                          for row in db.execute('PRAGMA index_list(checkins)') if row['unique']]
        if unique_columns not in ([('task_id',)], [('task_id', 'player_id')]):
            raise RuntimeError('Unknown legacy success constraints')
    db.execute(PLAYERS)
    db.execute(FRIENDS)
    db.execute(AVATARS)
    if 'tasks' not in tables:
        db.execute(TASKS)
        db.execute(ASSIGNMENTS)
        db.execute(CHECKINS)
    else:
        old_tasks = [tuple(row) for row in db.execute('SELECT * FROM tasks ORDER BY id')]
        old_columns = [row['name'] for row in db.execute('PRAGMA table_info(tasks)')]
        old_records = [tuple(row) for row in db.execute('SELECT id, task_id, player_id, transcript, reason, created_at FROM checkins ORDER BY id')]
        task_columns = columns(db, 'tasks')
        if 'max_success_count' in task_columns:
            db.execute('ALTER TABLE tasks RENAME COLUMN max_success_count TO participant_limit')
        elif 'participant_limit' in task_columns:
            raise RuntimeError('Unversioned V2 database')
        else:
            db.execute('ALTER TABLE tasks ADD COLUMN participant_limit INTEGER NOT NULL DEFAULT 1')
        for name, definition in (
                ('radius', 'INTEGER NOT NULL DEFAULT 10'), ('deadline', 'TEXT'),
                ('visibility', "TEXT NOT NULL DEFAULT 'public'"),
                ('allow_repeat', 'INTEGER NOT NULL DEFAULT 0'), ('deleted_at', 'TEXT'), ('close_reason', 'TEXT'),
                ('title', "TEXT NOT NULL DEFAULT ''")):
            if name not in task_columns:
                db.execute('ALTER TABLE tasks ADD COLUMN ' + name + ' ' + definition)
        db.execute("UPDATE tasks SET close_reason = 'capacity' WHERE closed_at IS NOT NULL")
        db.execute(ASSIGNMENTS)
        db.execute("""INSERT INTO task_assignments(task_id, player_id, source, state, created_at, responded_at)
            SELECT task_id, player_id, 'public', 'accepted', MIN(created_at), MIN(created_at)
            FROM checkins GROUP BY task_id, player_id""")
        db.execute('ALTER TABLE checkins RENAME TO checkins_legacy')
        db.execute(CHECKINS)
        db.execute("""INSERT INTO checkins(id, task_id, player_id, transcript, reason, created_at, ordinal, task_version)
            SELECT c.id, c.task_id, c.player_id, c.transcript, c.reason, c.created_at, 1, t.version
            FROM checkins_legacy c JOIN tasks t ON t.id = c.task_id""")
        if old_records != [tuple(row) for row in db.execute('SELECT id, task_id, player_id, transcript, reason, created_at FROM checkins ORDER BY id')]:
            raise RuntimeError('Migration record preservation failed')
        projected = ', '.join('participant_limit' if name == 'max_success_count' else name for name in old_columns)
        if old_tasks != [tuple(row) for row in db.execute('SELECT ' + projected + ' FROM tasks ORDER BY id')]:
            raise RuntimeError('Migration task preservation failed')
        db.execute('DROP TABLE checkins_legacy')
    for statement in (
            'CREATE INDEX IF NOT EXISTS checkins_player_records ON checkins(player_id, id DESC)',
            'CREATE INDEX IF NOT EXISTS checkins_task_records ON checkins(task_id, id DESC)',
            'CREATE INDEX IF NOT EXISTS tasks_creator ON tasks(creator_id)',
            'CREATE INDEX IF NOT EXISTS tasks_place ON tasks(ROUND(latitude, 6), ROUND(longitude, 6))',
            'CREATE INDEX IF NOT EXISTS assignments_receiver ON task_assignments(player_id, state, task_id)',
            'CREATE INDEX IF NOT EXISTS friendships_high ON friendships(high_id)'):
        db.execute(statement)
    if db.execute('PRAGMA foreign_key_check').fetchone():
        raise RuntimeError('Migration foreign key check failed')
    migrate_task_deletion(db)
    migrate_notifications(db)
    db.execute('PRAGMA user_version = 2')
