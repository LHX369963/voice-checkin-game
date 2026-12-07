# AI-created: company=Google; model=Gemini 4 Carbon; agent=Antigravity; date=2026-11-30
"""网页与个人模式适配入口：提供账号与设备登录、录音转码、通知、管理功能及个人模式隔离。"""

import json
import base64
import hashlib
import hmac
import os
import re
import subprocess
import threading
import time
from pathlib import Path
from uuid import uuid4
from typing import Annotated, Literal

from fastapi import Depends, File, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from content_moderation import check_content

V1_ROOT = Path('/opt/voice-checkin-game')
USERNAME_PATTERN = re.compile(r'^[A-Za-z0-9_\-\u4e00-\u9fff]{2,20}$')
PRESET_SPELLS = (
    '今日打卡完成',
    '按时到达地点',
    '坚持运动打卡',
    '早起学习打卡',
    '目标地点打卡',
    '散步打卡成功',
)

WEB_ACCOUNTS_SQL = """CREATE TABLE IF NOT EXISTS web_accounts (
    username TEXT PRIMARY KEY,
    secret TEXT NOT NULL,
    player_id INTEGER NOT NULL UNIQUE REFERENCES players(id),
    created_at TEXT NOT NULL
)"""

WEB_DEVICE_ACCOUNTS_SQL = """CREATE TABLE IF NOT EXISTS web_device_accounts (
    device_code TEXT PRIMARY KEY,
    player_id INTEGER NOT NULL UNIQUE REFERENCES players(id),
    created_at TEXT NOT NULL
)"""


FEEDBACK_SQL = """CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY,
    player_id INTEGER NOT NULL REFERENCES players(id),
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
)"""


ADMIN_TASK_DELETIONS_SQL = """CREATE TABLE IF NOT EXISTS admin_task_deletions (
    id INTEGER PRIMARY KEY,
    admin_id INTEGER NOT NULL,
    task_id INTEGER NOT NULL,
    task_title TEXT NOT NULL,
    creator_id INTEGER NOT NULL,
    deleted_at TEXT NOT NULL
)"""


# 人工审查按资料字段共享队列；版本递增用于阻止并发审核和过期资料覆盖。
PROFILE_REVIEW_LABELS = {'avatar': '头像', 'username': '用户名', 'signature': '个性签名'}


class ProfileReviewInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    version: int = Field(gt=0, le=9007199254740991, strict=True)
    decision: Literal['approved', 'rejected']
    reason: str = Field(default='', max_length=200)
    source: Literal['pending', 'search'] = 'pending'

    @model_validator(mode='after')
    def rejection_reason(self):
        if self.decision == 'rejected' and not self.reason:
            raise ValueError('请选择或填写不通过原因')
        return self


def profile_review_is_automatic(item):
    """默认头像、纯数字访客昵称及空签名无需人工审查。"""
    return ((item['field'] == 'avatar' and not item['avatar_version'])
            or (item['field'] == 'username' and re.fullmatch(r'访客[0-9]+', item['nickname']) is not None)
            or (item['field'] == 'signature' and not item['signature'].strip()))


def migrate_profile_reviews(db):
    """资料变化与入队在同一数据库写入中完成，已有用户首次部署统一入队。"""
    db.execute("""CREATE TABLE IF NOT EXISTS profile_reviews (
        id INTEGER PRIMARY KEY, player_id INTEGER NOT NULL REFERENCES players(id),
        field TEXT NOT NULL CHECK(field IN ('avatar','username','signature')),
        version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'pending',
        updated_at TEXT NOT NULL, UNIQUE(player_id, field))""")
    db.execute("""CREATE TABLE IF NOT EXISTS profile_review_history (
        id INTEGER PRIMARY KEY, review_id INTEGER NOT NULL, version INTEGER NOT NULL,
        player_id INTEGER NOT NULL, field TEXT NOT NULL, decision TEXT NOT NULL,
        reason TEXT NOT NULL, admin_id INTEGER NOT NULL, reviewed_at TEXT NOT NULL,
        nickname TEXT NOT NULL, signature TEXT NOT NULL, avatar_image BLOB,
        avatar_version INTEGER NOT NULL DEFAULT 0)""")
    db.execute('CREATE INDEX IF NOT EXISTS profile_review_pending ON profile_reviews(status, updated_at DESC, id DESC)')
    db.execute('CREATE INDEX IF NOT EXISTS profile_review_admin ON profile_review_history(admin_id, id DESC)')
    timestamp = "strftime('%Y-%m-%dT%H:%M:%f+00:00', 'now')"
    # 系统默认资料自动通过，真实内容发生变化时重新进入共享待审队列。
    for field in PROFILE_REVIEW_LABELS:
        def automatic_condition(row):
            if field == 'avatar':
                return f'NOT EXISTS (SELECT 1 FROM avatars a WHERE a.player_id={row}.id)'
            if field == 'username':
                return f"({row}.nickname GLOB '访客[0-9]*' AND substr({row}.nickname,3) NOT GLOB '*[^0-9]*')"
            return f"trim({row}.signature)=''"
        status = f"CASE WHEN {automatic_condition('NEW')} THEN 'approved' ELSE 'pending' END"
        seed_status = f"CASE WHEN {automatic_condition('players')} THEN 'approved' ELSE 'pending' END"
        db.execute(f'DROP TRIGGER IF EXISTS review_new_{field}')
        enqueue = f"""INSERT INTO profile_reviews(player_id,field,status,updated_at)
            VALUES (NEW.id, '{field}', {status}, {timestamp})
            ON CONFLICT(player_id,field) DO UPDATE SET version=version+1, status=excluded.status, updated_at=excluded.updated_at;"""
        db.execute(f'CREATE TRIGGER review_new_{field} AFTER INSERT ON players BEGIN {enqueue} END')
        db.execute(f"""INSERT INTO profile_reviews(player_id,field,status,updated_at)
            SELECT id, ?, {seed_status}, {timestamp} FROM players WHERE true ON CONFLICT(player_id,field) DO NOTHING""", (field,))
        if field != 'avatar':
            column = 'nickname' if field == 'username' else 'signature'
            db.execute(f'DROP TRIGGER IF EXISTS review_change_{field}')
            db.execute(f"""CREATE TRIGGER review_change_{field}
                AFTER UPDATE OF {column} ON players WHEN OLD.{column} IS NOT NEW.{column}
                BEGIN {enqueue} END""")
        db.execute(f"""UPDATE profile_reviews SET status='approved', version=version+1
            WHERE field=? AND status!='approved'
            AND EXISTS (SELECT 1 FROM players p WHERE p.id=profile_reviews.player_id AND {automatic_condition('p')})""", (field,))
    for event in ['INSERT', 'UPDATE', 'DELETE']:
        row = 'OLD' if event == 'DELETE' else 'NEW'
        status = 'approved' if event == 'DELETE' else 'pending'
        db.execute(f'DROP TRIGGER IF EXISTS review_avatar_{event.lower()}')
        db.execute(f"""CREATE TRIGGER review_avatar_{event.lower()} AFTER {event} ON avatars BEGIN
            INSERT INTO profile_reviews(player_id,field,status,updated_at)
            VALUES ({row}.player_id,'avatar','{status}',{timestamp})
            ON CONFLICT(player_id,field) DO UPDATE SET version=version+1, status=excluded.status, updated_at=excluded.updated_at;
            END""")


class WebPasswordInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    old_password: str = Field(min_length=4, max_length=64)
    new_password: str = Field(min_length=4, max_length=64)


class AnnouncementInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    title: str = Field(min_length=1, max_length=100)
    content: str = Field(min_length=1, max_length=2000)
    audience: Literal['all', 'selected'] = 'all'
    recipient_ids: list[Annotated[int, Field(gt=0, le=9007199254740991, strict=True)]] = Field(default_factory=list)

    @field_validator('title', 'content')
    @classmethod
    def moderate_announcement_text(cls, value, info):
        check_content(value, '消息标题' if info.field_name == 'title' else '消息内容')
        return value

    @model_validator(mode='after')
    def valid_audience(self):
        if self.audience == 'selected' and not self.recipient_ids:
            raise ValueError('请填写接收用户 ID')
        if self.audience == 'all' and self.recipient_ids:
            raise ValueError('发送给所有用户时无需指定用户 ID')
        return self


class FeedbackInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    content: str = Field(min_length=1, max_length=1000)


class WebLoginInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    username: str = Field(min_length=2, max_length=20)
    password: str = Field(min_length=4, max_length=64)


class WebDeviceLoginInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    device_code: str = Field(min_length=8, max_length=64, pattern=r'^[A-Za-z0-9_\-]+$')


class WebIdLoginInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    player_id: int = Field(gt=0, le=9007199254740991, strict=True)
    password: str = Field(min_length=4, max_length=64)


class WebRegisterInput(WebLoginInput):
    confirm_password: str = Field(min_length=4, max_length=64)

    @model_validator(mode='after')
    def matching_passwords(self):
        if self.password != self.confirm_password:
            raise ValueError('两次输入的密码不一致')
        check_content(self.username, '用户名')
        return self


class WebProfileInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid')
    username: str = Field(min_length=2, max_length=20)
    signature: str = Field(default='', max_length=50)
    name_color: str | None = Field(default=None, pattern=r'^(?:|#[0-9a-fA-F]{6})$')

    @field_validator('username', 'signature')
    @classmethod
    def moderate_profile_text(cls, value, info):
        check_content(value, {'username': '用户名', 'signature': '个性签名'}[info.field_name])
        return value


ADMIN_IDS = frozenset(range(1, 6))


def migrate_web_appearance(db):
    fields = {row['name'] for row in db.execute('PRAGMA table_info(web_accounts)')}
    if 'name_color' not in fields:
        db.execute("ALTER TABLE web_accounts ADD COLUMN name_color TEXT NOT NULL DEFAULT ''")


def player_appearance(player_id, name_color=''):
    is_admin = player_id in ADMIN_IDS
    return {'is_admin': is_admin, 'name_color': name_color if is_admin else ''}


PASSWORD_ITERATIONS = 600000
PASSWORD_PATTERN = re.compile(r'pbkdf2_sha256[$]600000[$][0-9a-f]{32}[$][0-9a-f]{64}')


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    derived = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, PASSWORD_ITERATIONS)
    return f'pbkdf2_sha256${PASSWORD_ITERATIONS}${salt.hex()}${derived.hex()}'


def verify_password(password: str, stored: str) -> bool:
    if not PASSWORD_PATTERN.fullmatch(stored):
        return False
    _, iterations, salt, expected = stored.split('$')
    derived = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), bytes.fromhex(salt), int(iterations))
    return hmac.compare_digest(derived.hex(), expected)


def migrate_web_passwords(db):
    for account in db.execute('SELECT username, secret FROM web_accounts').fetchall():
        if not PASSWORD_PATTERN.fullmatch(account['secret']):
            db.execute('UPDATE web_accounts SET secret = ? WHERE username = ?',
                       (hash_password(account['secret']), account['username']))


ADMIN_DELETED_NOTICE_TITLE = '您发布的任务已被管理员删除'
FEEDBACK_RECEIVED_NOTICE_TITLE = '管理员已收到您的意见反馈'


def admin_task_deleted_text(task_title):
    """任务删除通知使用标题快照，不展示已失效的任务编号。"""
    return f'您发布的任务「{task_title}」已被管理员删除，相关打卡记录已清除。如有疑问，可通过「问题反馈」联系项目开发团队。'


def feedback_received_text(content):
    """反馈回执说明已送达开发团队，并保留用户提交的反馈原文。"""
    return f'您的意见反馈已成功送达项目开发团队，我们将查看并处理。感谢您的建议！\n\n反馈内容：{content}'


def migrate_web_notification_copy(db):
    """更新自动生成的旧通知文案，保留用户反馈原文、已读状态和消息时间。"""
    deleted = db.execute("""SELECT n.id, n.content,
        (SELECT d.task_title FROM admin_task_deletions d
         WHERE d.task_id = n.task_id AND d.admin_id = n.actor_id ORDER BY d.id DESC LIMIT 1) AS task_title
        FROM notifications n WHERE n.kind = 'admin_task_deleted'
        AND (n.title = '你发布的任务已被管理员删除' OR n.content LIKE '你发布的任务%')""").fetchall()
    for item in deleted:
        title = item['task_title']
        if title is None:
            match = re.search(r'任务“(.*?)”（任务 ID：\d+）', item['content'], re.S)
            title = match.group(1) if match else '原任务'
        db.execute('UPDATE notifications SET title = ?, content = ? WHERE id = ?',
                   (ADMIN_DELETED_NOTICE_TITLE, admin_task_deleted_text(title), item['id']))
    receipts = db.execute("""SELECT id, content FROM notifications WHERE kind = 'feedback_received'
        AND (title = '管理员已收到你的意见反馈' OR content LIKE '你的意见反馈%')""").fetchall()
    for item in receipts:
        _, separator, original = item['content'].partition('反馈内容：')
        content = feedback_received_text(original) if separator else '您的意见反馈已成功送达项目开发团队，我们将查看并处理。感谢您的建议！'
        db.execute('UPDATE notifications SET title = ?, content = ? WHERE id = ?',
                   (FEEDBACK_RECEIVED_NOTICE_TITLE, content, item['id']))
    # 按通知类型替换固定称呼片段，避免改动反馈、公告和姓名等用户填写的内容。
    replacements = [
        ('friend_request', ' 申请添加你为好友。', ' 申请添加您为好友。'),
        ('friend_accepted', ' 接受了你的好友申请。', ' 接受了您的好友申请。'),
        ('task_invitation', ' 向你发送了任务「', ' 向您发送了任务「'),
        ('welcome', '你的校园冒险已开启', '您的校园冒险已开启'),
        ('welcome', '第一站，你说了算', '第一站，您说了算'),
        ('task_checkin', ' 打卡了你的任务「', ' 打卡了您的任务「'),
        ('public_task_checkin', ' 打卡了你的任务「', ' 打卡了您的任务「'),
    ]
    db.execute("UPDATE notifications SET title = '您的任务有新打卡' WHERE kind IN ('task_checkin','public_task_checkin') AND title = '你的任务有新打卡'")
    for kind, old, new in replacements:
        db.execute('UPDATE notifications SET content = replace(content, ?, ?) WHERE kind = ? AND instr(content, ?) > 0',
                   (old, new, kind, old))
    # 根据通知类型补充任务范围，保留原有消息时间、已读状态与任务标题。
    for kind, task_type in [('public_task_checkin', '公开任务'), ('task_checkin', '好友定向任务')]:
        db.execute("UPDATE notifications SET title = ? WHERE kind = ? AND title = '您的任务有新打卡'",
                   (f'您的{task_type}有新打卡', kind))
        notices = db.execute('SELECT id, content FROM notifications WHERE kind = ?', (kind,)).fetchall()
        for notice in notices:
            content = notice['content'].replace(' 打卡了您的任务「', f' 打卡了您的{task_type}「', 1)
            if content != notice['content']:
                db.execute('UPDATE notifications SET content = ? WHERE id = ?', (content, notice['id']))


def normalize_browser_audio(raw: bytes) -> bytes:
    """将上传音频统一转换为语音服务要求的 16kHz 单声道 24kbps MP3。"""
    if not raw:
        raise HTTPException(status_code=400, detail='录音为空，请重新录制')
    try:
        result = subprocess.run(
            [
                'ffmpeg', '-nostdin', '-loglevel', 'error',
                '-i', 'pipe:0', '-vn', '-t', '65',
                '-ar', '16000', '-ac', '1',
                '-c:a', 'libmp3lame', '-b:a', '24k', '-write_xing', '0',
                '-f', 'mp3', 'pipe:1',
            ],
            input=raw,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=15,
        )
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail='录音转码超时，请重新录制') from None
    except OSError:
        raise HTTPException(status_code=503, detail='录音处理服务暂不可用，请稍后重试') from None
    if result.returncode != 0 or not result.stdout:
        raise HTTPException(status_code=400, detail='录音格式无法解码，请重新录制')
    return result.stdout


def sanitize_personal_task(task: dict) -> dict:
    cleaned = dict(task)
    cleaned['creator_name'] = ''
    cleaned['creator_avatar_url'] = ''
    cleaned['visibility'] = 'public'
    return cleaned


def sanitize_personal_record(record: dict) -> dict:
    cleaned = dict(record)
    cleaned['nickname'] = ''
    cleaned['avatar_url'] = ''
    return cleaned


def create_app():
    if os.environ.get('WEB_GAME_DATABASE'):
        os.environ['GAME_DATABASE'] = os.environ['WEB_GAME_DATABASE']
    configured = os.environ.get('GAME_DATABASE', '')
    if not configured:
        raise RuntimeError('GAME_DATABASE is required')
    db_path = Path(configured).resolve()
    if db_path == V1_ROOT or db_path.is_relative_to(V1_ROOT):
        raise RuntimeError('V1 database path is forbidden')
    speech_url = os.environ.get('SPEECH_URL', 'http://127.0.0.1:18181').rstrip('/')
    revision = os.environ.get('VOICE_CHECKIN_REVISION', 'web')

    import game
    import task_management
    import task_policy

    if Path(game.DATABASE).resolve() != db_path:
        raise RuntimeError('A different game database was already imported')

    original_init_database = game.init_database
    original_check_spell = game.check_spell
    original_health = game.health
    original_list_tasks = game.list_tasks
    original_create_task = game.create_task
    original_task_detail = game.task_detail
    original_edit_task = game.edit_task
    original_delete_task = game.delete_task
    original_me = game.me
    original_player_profile = game.player_profile

    def init_web_database():
        original_init_database()
        with game.database() as db:
            db.execute(WEB_ACCOUNTS_SQL)
            db.execute(WEB_DEVICE_ACCOUNTS_SQL)
            db.execute(FEEDBACK_SQL)
            db.execute(ADMIN_TASK_DELETIONS_SQL)
            migrate_profile_reviews(db)
            migrate_web_appearance(db)
            migrate_web_passwords(db)
            migrate_web_notification_copy(db)
            db.execute("""DELETE FROM notifications WHERE kind = 'announcement'
                AND julianday(created_at) < (
                    SELECT MIN(julianday(registered.created_at)) FROM (
                        SELECT created_at FROM web_accounts WHERE player_id = notifications.recipient_id
                        UNION ALL
                        SELECT created_at FROM web_device_accounts WHERE player_id = notifications.recipient_id
                    ) AS registered
                )""")

    def check_spell_mixed(spell, player_id):
        with game.database() as db:
            row = db.execute('SELECT openid FROM players WHERE id = ?', (player_id,)).fetchone()
        openid = row['openid'] if row else ''
        if openid.startswith('web:'):
            return
        original_check_spell(spell, player_id)

    def verify_audio_mixed(raw, spell):
        try:
            return game.verify_speech_audio(raw, spell, speech_url)
        except HTTPException as error:
            if error.status_code != 400 or '格式' not in str(error.detail):
                raise
            mp3_bytes = normalize_browser_audio(raw)
            return game.verify_speech_audio(mp3_bytes, spell, speech_url)

    game.init_database = init_web_database
    game.check_spell = check_spell_mixed
    game.verify_audio = verify_audio_mixed
    init_web_database()

    def is_personal(edition: str | None) -> bool:
        return (edition or '').strip().lower() == 'personal'

    def personal_task_read(task_id: int, player_id: int, protocol: int = 2) -> dict:
        with game.database() as db:
            raw = task_policy.read(db, task_id, player_id, game.now(), game.avatar_url)
        if raw['creator_id'] != player_id:
            raise HTTPException(status_code=404, detail='打卡项不存在')
        return sanitize_personal_task(game.wire_task(raw, protocol))

    def personal_list_tasks(
        scope: str = 'public',
        protocol=Depends(game.client_protocol),
        player=Depends(game.optional_player),
        edition: str | None = Header(default=None, alias='X-Client-Edition'),
    ):
        if not is_personal(edition):
            return original_list_tasks(scope=scope, protocol=protocol, player=player)
        if not player:
            raise HTTPException(status_code=401, detail='请先通过微信登录')
        with game.database() as db:
            db.execute('BEGIN')
            rows = db.execute(
                task_policy.TASK_SELECT + ' WHERE t.deleted_at IS NULL AND t.creator_id = :viewer ORDER BY t.id DESC',
                {'viewer': player['id']},
            ).fetchall()
        tasks = [
            sanitize_personal_task(game.wire_task(task_policy.value(row, game.now(), game.avatar_url), protocol))
            for row in rows
        ]
        return {'tasks': tasks, 'pending_count': 0}

    def personal_create_task(
        body: game.TaskInput,
        protocol=Depends(game.client_protocol),
        player=Depends(game.current_player),
        edition: str | None = Header(default=None, alias='X-Client-Edition'),
    ):
        if not is_personal(edition):
            return original_create_task(body=body, protocol=protocol, player=player)
        if body.spell not in PRESET_SPELLS:
            raise HTTPException(status_code=422, detail='请选择内置固定打卡口令')
        timestamp = game.now()
        values = task_management.fields(body, timestamp)
        place_name, address, lat, lon, spell, radius, _, deadline_iso, allow_repeat = values
        with game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            task_id = db.execute('''UPDATE task_sequence
                SET value = MAX(value, (SELECT COALESCE(MAX(id), 0) FROM tasks)) + 1
                RETURNING value''').fetchone()[0]
            db.execute(
                """INSERT INTO tasks(id, place_name, address, latitude, longitude, spell, radius,
                participant_limit, deadline, allow_repeat, creator_id, created_at, visibility, title)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 'directed', ?)""",
                (task_id, place_name, address, lat, lon, spell, radius, deadline_iso, allow_repeat,
                 player['id'], timestamp, place_name[:100]),
            )
            db.execute(
                "INSERT INTO task_assignments VALUES (?, ?, 'directed', 'accepted', ?, NULL)",
                (task_id, player['id'], timestamp),
            )
        return personal_task_read(task_id, player['id'], protocol)

    def personal_task_detail(
        task_id: game.ResourceId,
        protocol=Depends(game.client_protocol),
        player=Depends(game.optional_player),
        edition: str | None = Header(default=None, alias='X-Client-Edition'),
    ):
        if not is_personal(edition):
            return original_task_detail(task_id=task_id, protocol=protocol, player=player)
        if not player:
            raise HTTPException(status_code=401, detail='请先通过微信登录')
        task = personal_task_read(task_id, player['id'], protocol)
        rec_data = game.place_records(task, player['id'], scope='mine', paginated=True)
        rec_data['records'] = [sanitize_personal_record(r) for r in rec_data['records']]
        return {'task': task, **rec_data}

    def personal_edit_task(
        task_id: game.ResourceId,
        body: game.TaskUpdate,
        protocol=Depends(game.client_protocol),
        player=Depends(game.current_player),
        edition: str | None = Header(default=None, alias='X-Client-Edition'),
    ):
        if not is_personal(edition):
            return original_edit_task(task_id=task_id, body=body, protocol=protocol, player=player)
        if body.spell not in PRESET_SPELLS:
            raise HTTPException(status_code=422, detail='请选择内置固定打卡口令')
        with game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            timestamp = game.now()
            current = task_policy.read(db, task_id, player['id'], timestamp, game.avatar_url)
            task_policy.require_edit(current, player['id'], body.version)
            values = task_management.fields(body, timestamp)
            place_name, address, lat, lon, spell, radius, _, deadline_iso, allow_repeat = values
            db.execute(
                """UPDATE tasks SET place_name = ?, address = ?, latitude = ?, longitude = ?, spell = ?,
                radius = ?, participant_limit = 1, deadline = ?, allow_repeat = ?, title = ?, version = version + 1
                WHERE id = ?""",
                (place_name, address, lat, lon, spell, radius, deadline_iso, allow_repeat, place_name[:100], task_id),
            )
        return personal_task_read(task_id, player['id'], protocol)

    def personal_me(
        before: int | None = Query(default=None, gt=0, le=9007199254740991),
        player=Depends(game.current_player),
        edition: str | None = Header(default=None, alias='X-Client-Edition'),
    ):
        result = original_me(before=before, player=player)
        if not is_personal(edition):
            with game.database() as db:
                account = db.execute('SELECT username, name_color FROM web_accounts WHERE player_id = ?', (player['id'],)).fetchone()
            return {**result, **({'username': account['username']} if account else {}), **player_appearance(player['id'], account['name_color'] if account else '')}
        with game.database() as db:
            db.execute('BEGIN')
            own_tasks = db.execute(
                'SELECT COUNT(*) FROM tasks WHERE creator_id = ? AND deleted_at IS NULL',
                (player['id'],),
            ).fetchone()[0]
            own_completed = db.execute(
                '''SELECT COUNT(DISTINCT c.task_id) FROM checkins c JOIN tasks t ON t.id = c.task_id
                WHERE c.player_id = ? AND t.creator_id = ? AND t.deleted_at IS NULL''',
                (player['id'], player['id']),
            ).fetchone()[0]
            own_checkins = db.execute(
                '''SELECT COUNT(*) FROM checkins c JOIN tasks t ON t.id = c.task_id
                WHERE c.player_id = ? AND t.creator_id = ? AND t.deleted_at IS NULL''',
                (player['id'], player['id']),
            ).fetchone()[0]
            rows = db.execute(
                '''SELECT c.id, c.task_id, c.player_id, c.created_at, c.ordinal, c.task_version,
                t.spell, t.place_name, t.title
                FROM checkins c JOIN tasks t ON t.id = c.task_id
                WHERE c.player_id = :pid AND t.creator_id = :pid AND t.deleted_at IS NULL
                AND (:before IS NULL OR c.id < :before)
                ORDER BY c.id DESC LIMIT 21''',
                {'pid': player['id'], 'before': before},
            ).fetchall()
        visible = rows[:20]
        records = [
            {
                'id': r['id'],
                'task_id': r['task_id'],
                'player_id': r['player_id'],
                'nickname': '',
                'avatar_url': '',
                'created_at': r['created_at'],
                'ordinal': r['ordinal'],
                'task_version': r['task_version'],
                'spell': r['spell'],
                'place_name': r['place_name'],
                'title': r['title'] or r['place_name'],
            }
            for r in visible
        ]
        return {
            'id': player['id'],
            'nickname': f"编号 {player['id']}",
            'avatar_url': '',
            'published_count': own_tasks,
            'completed_task_count': own_completed,
            'checkin_count': own_checkins,
            'completed_count': own_checkins,
            'visible_record_count': own_checkins,
            'records': records,
            'next_cursor': visible[-1]['id'] if len(rows) > 20 else None,
        }

    def web_player_profile(other_id: game.ResourceId, before: int | None = Query(default=None, gt=0, le=9007199254740991), player=Depends(game.current_player)):
        result = original_player_profile(other_id, before=before, player=player)
        with game.database() as db:
            account = db.execute('SELECT name_color FROM web_accounts WHERE player_id = ?', (other_id,)).fetchone()
        return {**result, **player_appearance(other_id, account['name_color'] if account else '')}

    def web_delete_task(
        task_id: game.ResourceId,
        version: int = Query(ge=1, le=9007199254740991),
        protocol=Depends(game.client_protocol),
        player=Depends(game.current_player),
        edition: str | None = Header(default=None, alias='X-Client-Edition'),
    ):
        if is_personal(edition) or player['id'] not in ADMIN_IDS:
            return original_delete_task(task_id=task_id, version=version, protocol=protocol, player=player)
        game.require_v2(protocol)
        with game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            timestamp = game.now()
            task = task_policy.read(db, task_id, player['id'], timestamp, game.avatar_url)
            task_management.finish(db, task, task['creator_id'], version, timestamp, delete=True)
            db.execute(
                'INSERT INTO admin_task_deletions(admin_id, task_id, task_title, creator_id, deleted_at) VALUES (?, ?, ?, ?, ?)',
                (player['id'], task['id'], task['title'], task['creator_id'], timestamp),
            )
            # 管理员删除他人任务后通知发布者，消息、删除记录和任务删除一起提交。
            if task['creator_id'] != player['id']:
                db.execute(
                    'INSERT INTO notifications(recipient_id, kind, title, content, created_at, actor_id, task_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
                    (task['creator_id'], 'admin_task_deleted', ADMIN_DELETED_NOTICE_TITLE,
                     admin_task_deleted_text(task['title']),
                     timestamp, player['id'], task['id']),
                )
        return {'deleted': True}

    def reviewed_avatar_upload(file: UploadFile = File(...), player=Depends(game.current_player)):
        raw = file.file.read(game.MAX_UPLOAD_BYTES + 1)
        if len(raw) > game.MAX_UPLOAD_BYTES:
            raise HTTPException(413, '头像图片超过 2 MB 限制')
        image = game.avatar_image(raw)
        if len(image) > game.MAX_UPLOAD_BYTES:
            raise HTTPException(413, '头像图片超过 2 MB 限制')
        with game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            historical = db.execute('SELECT COALESCE(MAX(avatar_version),0) FROM profile_review_history WHERE player_id=?', (player['id'],)).fetchone()[0]
            current = db.execute('SELECT version FROM avatars WHERE player_id=?', (player['id'],)).fetchone()
            version = max(historical, current['version'] if current else 0) + 1
            db.execute("""INSERT INTO avatars(player_id,image,version) VALUES (?,?,?)
                ON CONFLICT(player_id) DO UPDATE SET image=excluded.image, version=excluded.version""", (player['id'],image,version))
        return {'id': player['id'], 'avatar_url': game.avatar_url(player['id'],version)}

    route_overrides = {
        ('/api/me/avatar', 'POST'): reviewed_avatar_upload,
        ('/api/tasks', 'GET'): personal_list_tasks,
        ('/api/tasks', 'POST'): personal_create_task,
        ('/api/tasks/{task_id}', 'GET'): personal_task_detail,
        ('/api/tasks/{task_id}', 'PATCH'): personal_edit_task,
        ('/api/tasks/{task_id}', 'DELETE'): web_delete_task,
        ('/api/me', 'GET'): personal_me,
        ('/api/players/{other_id}/profile', 'GET'): web_player_profile,
    }

    for index, route in enumerate(list(game.app.router.routes)):
        path = getattr(route, 'path', None)
        methods = getattr(route, 'methods', set()) or set()
        if path == '/api/health':
            def web_health():
                base = original_health()
                caps = list(base.get('capabilities', []))
                if 'web_auth' not in caps:
                    caps.append('web_auth')
                return {**base, 'capabilities': caps}
            route.endpoint = web_health
            route.dependant.call = web_health
            continue
        for (target_path, target_method), handler in route_overrides.items():
            if path == target_path and target_method in methods:
                status_code = getattr(route, 'status_code', 200)
                game.app.router.routes.remove(route)
                game.app.add_api_route(target_path, handler, methods=[target_method], status_code=status_code)

    @game.app.post('/api/web/device-login')
    def web_device_login(body: WebDeviceLoginInput):
        device_code = body.device_code.strip()
        timestamp = game.now()
        with game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            existing = db.execute(
                'SELECT player_id FROM web_device_accounts WHERE device_code = ?',
                (device_code,),
            ).fetchone()
            if existing is not None:
                player = db.execute(
                    'SELECT id, nickname, token FROM players WHERE id = ?',
                    (existing['player_id'],),
                ).fetchone()
                if player is not None:
                    account = db.execute(
                        'SELECT username, name_color FROM web_accounts WHERE player_id = ?',
                        (player['id'],),
                    ).fetchone()
                    return {
                        **dict(player),
                        'username': account['username'] if account else player['nickname'],
                        'created': False,
                        'guest': account is None,
                        'identity_mode': 'web',
                        **player_appearance(player['id'], account['name_color'] if account else ''),
                    }
            token = uuid4().hex
            openid = f'web:device:{uuid4().hex}'
            player_id = db.execute(
                'INSERT INTO players(nickname, token, openid) VALUES (?, ?, ?)',
                ('', token, openid),
            ).lastrowid
            nickname = f'访客{player_id}'
            suffix = player_id
            while db.execute('SELECT 1 FROM players WHERE nickname = ?', (nickname,)).fetchone():
                suffix += 1
                nickname = f'访客{suffix}'
            db.execute('UPDATE players SET nickname = ? WHERE id = ?', (nickname, player_id))
            db.execute(
                'INSERT OR REPLACE INTO web_device_accounts(device_code, player_id, created_at) VALUES (?, ?, ?)',
                (device_code, player_id, timestamp),
            )
            db.execute("UPDATE notifications SET created_at = ? WHERE recipient_id = ? AND kind = 'welcome'",
                       (timestamp, player_id))
        return {
            'id': player_id,
            'nickname': nickname,
            'token': token,
            'username': nickname,
            'created': True,
            'guest': True,
            'identity_mode': 'web',
            **player_appearance(player_id),
        }

    @game.app.post('/api/web/login')
    def web_login(body: WebLoginInput):
        username_key = body.username.strip()
        with game.database() as db:
            account = db.execute('SELECT username, secret, player_id, name_color FROM web_accounts WHERE username = ? COLLATE BINARY', (username_key,)).fetchone()
            if account is None or not verify_password(body.password, account['secret']):
                raise HTTPException(status_code=401, detail='用户名或密码不正确')
            player = db.execute('SELECT id, nickname, token FROM players WHERE id = ?', (account['player_id'],)).fetchone()
        return {**dict(player), 'username': account['username'], 'created': False, 'identity_mode': 'web', **player_appearance(player['id'], account['name_color'])}

    @game.app.post('/api/web/login-id')
    def web_id_login(body: WebIdLoginInput):
        with game.database() as db:
            account = db.execute('SELECT username, secret, name_color FROM web_accounts WHERE player_id = ?', (body.player_id,)).fetchone()
            if account is None or not verify_password(body.password, account['secret']):
                raise HTTPException(status_code=401, detail='ID或密码不正确')
            player = db.execute('SELECT id, nickname, token FROM players WHERE id = ?', (body.player_id,)).fetchone()
        return {**dict(player), 'username': account['username'], 'created': False, 'identity_mode': 'web', **player_appearance(player['id'], account['name_color'])}

    register_rate_limit = int(os.environ.get('REGISTER_RATE_LIMIT', '5'))
    register_rate_window = int(os.environ.get('REGISTER_RATE_WINDOW_SECONDS', '60'))
    register_attempts: dict[str, list[float]] = {}
    register_lock = threading.Lock()

    def client_ip(request: Request) -> str:
        real_ip = (request.headers.get('x-real-ip') or '').strip()
        if real_ip:
            return real_ip
        forwarded = (request.headers.get('x-forwarded-for') or '').strip()
        if forwarded:
            return forwarded.split(',')[-1].strip()
        return request.client.host if request.client else 'unknown'

    def enforce_register_rate_limit(request: Request):
        if register_rate_limit <= 0 or register_rate_window <= 0:
            return
        ip = client_ip(request)
        now = time.monotonic()
        cutoff = now - register_rate_window
        with register_lock:
            recent = [t for t in register_attempts.get(ip, []) if t > cutoff]
            if len(recent) >= register_rate_limit:
                retry_after = max(1, int(recent[0] + register_rate_window - now) + 1)
                register_attempts[ip] = recent
                raise HTTPException(
                    status_code=429,
                    detail='注册过于频繁，请 1 分钟后再试',
                    headers={'Retry-After': str(retry_after)},
                )
            recent.append(now)
            register_attempts[ip] = recent

    @game.app.post('/api/web/register', status_code=201)
    def web_register(body: WebRegisterInput, request: Request):
        enforce_register_rate_limit(request)
        raw_name = body.username.strip()
        if not USERNAME_PATTERN.fullmatch(raw_name):
            raise HTTPException(status_code=422, detail='用户名需为 2 至 20 位中文、字母、数字、下划线或连字符')
        username_key = raw_name
        timestamp = game.now()
        with game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            if db.execute('SELECT 1 FROM web_accounts WHERE username = ? COLLATE BINARY', (username_key,)).fetchone():
                raise HTTPException(status_code=409, detail='用户名已被使用，请更换用户名')
            token = uuid4().hex
            openid = f'web:{uuid4().hex}'
            player_id = db.execute(
                'INSERT INTO players(nickname, token, openid) VALUES (?, ?, ?)',
                ('', token, openid),
            ).lastrowid
            preferred = raw_name
            if db.execute('SELECT 1 FROM players WHERE nickname = ?', (preferred,)).fetchone() is None:
                nickname = preferred
            else:
                nickname_id = player_id
                nickname = f'玩家{nickname_id}'
                while db.execute('SELECT 1 FROM players WHERE nickname = ?', (nickname,)).fetchone():
                    nickname_id += 1
                    nickname = f'玩家{nickname_id}'
            db.execute('UPDATE players SET nickname = ? WHERE id = ?', (nickname, player_id))
            db.execute(
                'INSERT INTO web_accounts(username, secret, player_id, created_at) VALUES (?, ?, ?, ?)',
                (raw_name, hash_password(body.password), player_id, timestamp),
            )
            db.execute("UPDATE notifications SET created_at = ? WHERE recipient_id = ? AND kind = 'welcome'",
                       (timestamp, player_id))
        return {
            'id': player_id,
            'nickname': nickname,
            'token': token,
            'username': raw_name,
            'created': True,
            'identity_mode': 'web',
            **player_appearance(player_id),
        }

    @game.app.patch('/api/web/profile')
    def update_web_profile(body: WebProfileInput, player=Depends(game.current_player)):
        if body.name_color is not None and player['id'] not in ADMIN_IDS:
            raise HTTPException(status_code=403, detail='管理员可以设置用户名颜色')
        raw_name = body.username.strip()
        if not USERNAME_PATTERN.fullmatch(raw_name):
            raise HTTPException(status_code=422, detail='用户名需为 2 至 20 位中文、字母、数字、下划线或连字符')
        username_key = raw_name
        nickname = raw_name
        with game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            account = db.execute('SELECT name_color FROM web_accounts WHERE player_id = ?', (player['id'],)).fetchone()
            if account is None:
                raise HTTPException(status_code=400, detail='当前账号不支持修改网页用户名')
            if db.execute('SELECT 1 FROM web_accounts WHERE username = ? COLLATE BINARY AND player_id != ?', (username_key, player['id'])).fetchone():
                raise HTTPException(status_code=409, detail='用户名已被使用，请更换用户名')
            if db.execute('SELECT 1 FROM players WHERE nickname = ? AND id != ?', (nickname, player['id'])).fetchone():
                raise HTTPException(status_code=409, detail='显示名称已被使用，请更换用户名')
            name_color = body.name_color.lower() if body.name_color is not None else account['name_color']
            db.execute('UPDATE web_accounts SET username = ?, name_color = ? WHERE player_id = ?', (raw_name, name_color, player['id']))
            db.execute('UPDATE players SET nickname = ?, signature = ? WHERE id = ?',
                       (nickname, body.signature, player['id']))
        return {'id': player['id'], 'username': raw_name, 'nickname': nickname, 'signature': body.signature, **player_appearance(player['id'], name_color)}

    @game.app.patch('/api/web/password')
    def change_web_password(body: WebPasswordInput, player=Depends(game.current_player)):
        with game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            account = db.execute('SELECT secret FROM web_accounts WHERE player_id = ?', (player['id'],)).fetchone()
            if account is None:
                raise HTTPException(status_code=400, detail='当前账号不支持修改网页密码')
            if not verify_password(body.old_password, account['secret']):
                raise HTTPException(status_code=400, detail='原密码不正确')
            if body.old_password == body.new_password:
                raise HTTPException(status_code=400, detail='新密码不能与原密码相同')
            token = uuid4().hex
            db.execute('UPDATE web_accounts SET secret = ? WHERE player_id = ?', (hash_password(body.new_password), player['id']))
            db.execute('UPDATE players SET token = ? WHERE id = ?', (token, player['id']))
        return {'token': token}

    @game.app.post('/api/admin/announcements', status_code=201)
    def publish_announcement(body: AnnouncementInput, player=Depends(game.current_player)):
        if player['id'] not in ADMIN_IDS:
            raise HTTPException(403, '需要管理员身份')
        timestamp = game.now()
        with game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            # 先校验完整接收集合，任何 ID 无效时整条消息都不写入。
            recipients = sorted(set(body.recipient_ids))
            if body.audience == 'selected':
                missing = [pid for pid in recipients if db.execute('SELECT 1 FROM players WHERE id = ?', (pid,)).fetchone() is None]
                if missing:
                    raise HTTPException(422, '以下用户 ID 不存在：' + '、'.join(map(str, missing)))
            announcement_id = db.execute('INSERT INTO announcements(title, content, created_at) VALUES (?, ?, ?)',
                                         (body.title, body.content, timestamp)).lastrowid
            if body.audience == 'all':
                cursor = db.execute("""INSERT INTO notifications(recipient_id, kind, title, content, created_at, announcement_id)
                    SELECT id, 'announcement', ?, ?, ?, ? FROM players""", (body.title, body.content, timestamp, announcement_id))
                recipient_count = cursor.rowcount
            else:
                db.executemany("""INSERT INTO notifications(recipient_id, kind, title, content, created_at, announcement_id)
                    VALUES (?, 'announcement', ?, ?, ?, ?)""",
                    [(pid, body.title, body.content, timestamp, announcement_id) for pid in recipients])
                recipient_count = len(recipients)
        return {'id': announcement_id, 'recipient_count': recipient_count}

    def require_reviewer(player):
        if player['id'] not in ADMIN_IDS:
            raise HTTPException(403, '管理员可以审查用户资料')

    def review_preview(row, historical=False):
        item = dict(row)
        image = item.pop('avatar_image', None)
        if historical:
            item['avatar_url'] = 'data:image/jpeg;base64,' + base64.b64encode(image).decode('ascii') if image else ''
        else:
            item['avatar_url'] = game.avatar_url(item['player_id'], item['avatar_version']) if item['avatar_version'] else ''
            item['auto_approved'] = profile_review_is_automatic(item)
        return item

    @game.app.get('/api/admin/profile-reviews')
    def profile_reviews(
        view: Literal['pending', 'history', 'search'] = 'pending',
        page: int = Query(default=1, ge=1, le=9007199254740991),
        player_id: int | None = Query(default=None, gt=0, le=9007199254740991),
        admin_id: int | None = Query(default=None, ge=1, le=5),
        player=Depends(game.current_player),
    ):
        require_reviewer(player)
        with game.database() as db:
            db.execute('BEGIN')
            counts = dict(db.execute('SELECT admin_id,COUNT(*) FROM profile_review_history GROUP BY admin_id').fetchall())
            names = dict(db.execute('SELECT id,nickname FROM players WHERE id BETWEEN 1 AND 5').fetchall())
            stats = [{'id': aid, 'nickname': names.get(aid, f'管理员 {aid}'), 'count': counts.get(aid, 0)} for aid in sorted(ADMIN_IDS)]
            if view == 'history':
                where = ' WHERE 1=1'
                args = []
                if player_id is not None:
                    where += ' AND h.player_id=?'; args.append(player_id)
                if admin_id is not None:
                    where += ' AND h.admin_id=?'; args.append(admin_id)
                total = db.execute('SELECT COUNT(*) FROM profile_review_history h' + where, args).fetchone()[0]
                rows = db.execute("""SELECT h.*, a.nickname AS admin_name FROM profile_review_history h
                    LEFT JOIN players a ON a.id=h.admin_id""" + where + ' ORDER BY h.id DESC LIMIT 10 OFFSET ?', [*args, (page-1)*10]).fetchall()
            else:
                if view == 'search' and player_id is None:
                    raise HTTPException(422, '请输入需要审查的用户 ID')
                where = " WHERE r.status='pending'" if view == 'pending' else ' WHERE r.player_id=?'
                args = [] if view == 'pending' else [player_id]
                total = db.execute('SELECT COUNT(*) FROM profile_reviews r' + where, args).fetchone()[0]
                if view == 'search' and not total:
                    raise HTTPException(404, '未找到该用户')
                rows = db.execute("""SELECT r.*, p.nickname, p.signature,
                    COALESCE(a.version,0) AS avatar_version FROM profile_reviews r
                    JOIN players p ON p.id=r.player_id LEFT JOIN avatars a ON a.player_id=p.id""" + where +
                    ' ORDER BY r.updated_at DESC,r.id DESC LIMIT 10 OFFSET ?', [*args,(page-1)*10]).fetchall()
        return {'items': [review_preview(row, view == 'history') for row in rows], 'total_count': total, 'page_size': 10, 'stats': stats}

    @game.app.post('/api/admin/profile-reviews/{review_id}')
    def decide_profile_review(review_id: game.ResourceId, body: ProfileReviewInput, player=Depends(game.current_player)):
        require_reviewer(player)
        with game.database() as db:
            db.execute('BEGIN IMMEDIATE')
            item = db.execute("""SELECT r.*,p.nickname,p.signature,a.image AS avatar_image,
                COALESCE(a.version,0) AS avatar_version FROM profile_reviews r
                JOIN players p ON p.id=r.player_id LEFT JOIN avatars a ON a.player_id=p.id WHERE r.id=?""", (review_id,)).fetchone()
            if item is None:
                raise HTTPException(404, '审查条目不存在')
            if item['version'] != body.version or (body.source == 'pending' and item['status'] != 'pending'):
                raise HTTPException(409, '资料已更新或已被审查，请刷新后重试')
            if profile_review_is_automatic(item):
                raise HTTPException(409, '该项资料已自动通过，无需人工审查')
            timestamp = game.now()
            db.execute("""INSERT INTO profile_review_history(review_id,version,player_id,field,decision,reason,
                admin_id,reviewed_at,nickname,signature,avatar_image,avatar_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                (review_id,body.version,item['player_id'],item['field'],body.decision,body.reason if body.decision=='rejected' else '',
                 player['id'],timestamp,item['nickname'],item['signature'],item['avatar_image'],item['avatar_version']))
            if body.decision == 'rejected':
                if item['field'] == 'avatar':
                    db.execute('DELETE FROM avatars WHERE player_id=?', (item['player_id'],))
                    action = '头像已恢复为默认头像'
                elif item['field'] == 'signature':
                    db.execute("UPDATE players SET signature='' WHERE id=?", (item['player_id'],))
                    action = '个性签名已清除'
                else:
                    while True:
                        nickname = '同学' + uuid4().hex[:8]
                        try:
                            check_content(nickname, '用户名')
                        except ValueError:
                            continue
                        if not db.execute('SELECT 1 FROM players WHERE nickname=?', (nickname,)).fetchone() and not db.execute('SELECT 1 FROM web_accounts WHERE username=? COLLATE BINARY', (nickname,)).fetchone():
                            break
                    db.execute('UPDATE players SET nickname=? WHERE id=?', (nickname,item['player_id']))
                    db.execute('UPDATE web_accounts SET username=? WHERE player_id=?', (nickname,item['player_id']))
                    action = f'用户名已更改为「{nickname}」，您可以使用新用户名或用户 ID 登录'
                label = PROFILE_REVIEW_LABELS[item['field']]
                db.execute("""INSERT INTO notifications(recipient_id,kind,title,content,created_at,actor_id)
                    VALUES (?,'profile_review_rejected','您的资料未通过审查',?,?,?)""",
                    (item['player_id'], f'您的{label}未通过人工审查。原因：{body.reason}。{action}。如有疑问，可通过问题反馈联系项目开发团队。',timestamp,player['id']))
            # 通过和驳回均推进版本，确保任意来源的重复决定只能成功一次。
            status = 'approved' if item['field'] in ('avatar', 'signature') and body.decision == 'rejected' else body.decision
            db.execute('UPDATE profile_reviews SET status=?,version=version+1 WHERE id=?', (status,review_id))
        return {'reviewed': True, 'decision': body.decision}

    @game.app.get('/api/admin/records')
    def admin_records(
        kind: str = Query(default='feedback', pattern='^(feedback|deletions)$'),
        page: int = Query(default=1, ge=1, le=9007199254740991),
        player=Depends(game.current_player),
    ):
        if player['id'] not in ADMIN_IDS:
            raise HTTPException(status_code=403, detail='管理员可以查看管理记录')
        page_size = 10
        with game.database() as db:
            db.execute('BEGIN')
            if kind == 'feedback':
                total = db.execute('SELECT COUNT(*) FROM feedback').fetchone()[0]
                rows = db.execute(
                    """SELECT f.id, f.player_id, p.nickname, f.content, f.created_at
                    FROM feedback f LEFT JOIN players p ON p.id = f.player_id
                    ORDER BY f.id DESC LIMIT ? OFFSET ?""", (page_size, (page - 1) * page_size),
                ).fetchall()
            else:
                total = db.execute('SELECT COUNT(*) FROM admin_task_deletions').fetchone()[0]
                rows = db.execute(
                    """SELECT d.id, d.admin_id, a.nickname AS admin_name, d.task_id, d.task_title,
                    d.creator_id, c.nickname AS creator_name, d.deleted_at
                    FROM admin_task_deletions d LEFT JOIN players a ON a.id = d.admin_id
                    LEFT JOIN players c ON c.id = d.creator_id
                    ORDER BY d.id DESC LIMIT ? OFFSET ?""", (page_size, (page - 1) * page_size),
                ).fetchall()
        return {'items': [dict(row) for row in rows], 'total_count': total, 'page': page, 'page_size': page_size}

    @game.app.post('/api/feedback', status_code=201)
    def submit_feedback(body: FeedbackInput, player=Depends(game.current_player)):
        timestamp = game.now()
        with game.database() as db:
            feedback_id = db.execute('INSERT INTO feedback(player_id, content, created_at) VALUES (?, ?, ?)',
                                     (player['id'], body.content, timestamp)).lastrowid
            # 回执表示反馈已送达项目开发团队，不表示管理员已经阅读或完成处理。
            db.execute(
                'INSERT INTO notifications(recipient_id, kind, title, content, created_at) VALUES (?, ?, ?, ?, ?)',
                (player['id'], 'feedback_received', FEEDBACK_RECEIVED_NOTICE_TITLE,
                 feedback_received_text(body.content), timestamp),
            )
        return {'id': feedback_id}

    @game.app.middleware('http')
    async def release_and_personal_guard(request: Request, call_next):
        if is_personal(request.headers.get('X-Client-Edition')):
            path = request.url.path
            if (path.startswith('/api/friends') or path.startswith('/api/players')
                    or path.startswith('/api/rankings') or path == '/api/me/avatar'
                    or (path == '/api/me' and request.method == 'PATCH')):
                return JSONResponse(status_code=404, content={'code': 'NOT_FOUND', 'detail': '内容不存在'})
        response = await call_next(request)
        if is_personal(request.headers.get('X-Client-Edition')) and response.status_code == 200:
            path = request.url.path
            if path.endswith('/checkins') or path.startswith('/api/checkins/by-request/') or path.endswith('/records'):
                chunks = [chunk async for chunk in response.body_iterator]
                raw_body = b''.join(chunks)
                data = json.loads(raw_body)
                if isinstance(data.get('task'), dict):
                    data['task'] = sanitize_personal_task(data['task'])
                if isinstance(data.get('record'), dict):
                    data['record'] = sanitize_personal_record(data['record'])
                if isinstance(data.get('records'), list):
                    player_id = data.get('record', {}).get('player_id') or data.get('task', {}).get('creator_id')
                    own_recs = [
                        sanitize_personal_record(r) for r in data['records']
                        if not player_id or r.get('player_id') == player_id
                    ]
                    data['records'] = own_recs
                    data['visible_record_count'] = len(own_recs)
                headers = dict(response.headers)
                headers.pop('content-length', None)
                response = JSONResponse(status_code=response.status_code, content=data, headers=headers)
        response.headers['X-Voice-Checkin-Version'] = 'v2'
        response.headers['X-Voice-Checkin-Revision'] = revision
        return response

    return game.app
