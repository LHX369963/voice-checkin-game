# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
"""声控打卡游戏 API。

基础登录入口由微信 code2Session 的 OpenID 确定身份；网页账号与设备登录由 web_runtime 适配。
玩家会话用于后续请求。
发布流程负责咒语内容检查；打卡阶段依次验证版本、位置、录音和咒语。
SQLite 事务控制成功名额和个人重复打卡，头像与业务记录共用现有数据库。
微信凭证从服务器环境加载，接口响应与日志不得暴露这些凭证。
"""

import logging
import math
import os
import sqlite3
import warnings
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from threading import Lock
from time import perf_counter
from typing import Annotated, Literal
from uuid import uuid4

import httpx
from fastapi import FastAPI, Depends, File, Form, Header, HTTPException, Query, Request, Response, UploadFile
from fastapi import Path as ApiPath
from fastapi.responses import JSONResponse
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from PIL import Image, ImageOps, UnidentifiedImageError

from speech_client import verify_audio as verify_speech_audio
from records import player_records
from rankings import RANK_LIMIT, ranking_rows
from storage import migrate
from content_moderation import check_content
import task_policy
import task_management
import assignments
import checkins
import friendships

DATABASE = os.getenv("GAME_DATABASE", "/opt/voice-checkin-game/data/game.sqlite")
# 游戏 API 与语音推理分进程运行，内部请求走本机回环地址。
SPEECH_URL = os.getenv("SPEECH_URL", "http://127.0.0.1:18181").rstrip("/")
WECHAT_APP_ID = os.getenv("WECHAT_APP_ID", "")
WECHAT_APP_SECRET = os.getenv("WECHAT_APP_SECRET", "")
MAX_UPLOAD_BYTES = 2 * 1024 * 1024
_wechat_access_token = ""
_wechat_token_expires_at = 0
# FastAPI 同步路由可由多线程执行，缓存刷新加锁以合并并发取凭证请求。
_wechat_token_lock = Lock()
# 微信服务端接口的请求地址包含凭证，禁止输出 HTTP 客户端请求日志。
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


@contextmanager
def database():
    """为一次数据库操作提供独立连接，正常退出提交，异常退出回滚并关闭。

    外键在每个 SQLite 连接上分别启用。file: URI 支持测试所用的共享内存数据库，
    业务服务默认使用环境变量指定的固定数据库文件。
    """
    connection = sqlite3.connect(DATABASE, uri=DATABASE.startswith("file:"))
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def init_database():
    if not DATABASE.startswith("file:"):
        Path(DATABASE).parent.mkdir(parents=True, exist_ok=True)
    with database() as db:
        migrate(db)


@asynccontextmanager
async def lifespan(app):
    """启动接收请求前准备数据库，推理模型由独立语音服务管理。"""
    init_database()
    yield


app = FastAPI(title="BIT 声控打卡", lifespan=lifespan)
ResourceId = Annotated[int, ApiPath(gt=0, le=9007199254740991)]


def client_protocol(value: str = Header(default='1', alias='X-Client-Protocol')):
    if value not in ('1', '2'):
        raise HTTPException(422, '客户端协议无效')
    return int(value)


def require_v2(protocol):
    if protocol != 2:
        raise HTTPException(409, {'code': 'UPGRADE_REQUIRED', 'detail': '请更新小程序后使用此功能'})


@app.exception_handler(StarletteHTTPException)
async def business_error(request, error):
    defaults = {401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 422: 'INVALID_INPUT', 503: 'BUSY'}
    body = error.detail if isinstance(error.detail, dict) else {'detail': error.detail}
    return JSONResponse(status_code=error.status_code, content={'code': defaults.get(error.status_code, 'REQUEST_FAILED'), **body}, headers=error.headers)


@app.exception_handler(RequestValidationError)
async def invalid_input(request, error):
    """保留结构化校验信息，用户提示去除校验框架附加的技术前缀。"""
    return JSONResponse(status_code=422, content={'code': 'INVALID_INPUT', 'detail': [
        {'loc': item['loc'], 'msg': item['msg'].removeprefix('Value error, '), 'type': item['type']}
        for item in error.errors()]})


@app.exception_handler(sqlite3.Error)
async def database_error(request: Request, error: sqlite3.Error):
    code = getattr(error, "sqlite_errorcode", 0) & 255
    if code in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
        return JSONResponse(status_code=503, content={"detail": "数据服务繁忙，请稍后重试", "code": "BUSY"},
                            headers={"Retry-After": "1"})
    return JSONResponse(status_code=500, content={"detail": "数据服务异常，请稍后重试", "code": "STORAGE_ERROR"})


@app.middleware("http")
async def limit_body(request: Request, call_next):
    """根据 Content-Length 预检查体积，并在响应头追加总处理耗时。

    上传处理函数另行限制实际读取量；Server-Timing 不包含客户端定位与网络传输。
    """
    length = request.headers.get("content-length", "0")
    if not length.isdecimal():
        return JSONResponse(status_code=400, content={"detail": "请求长度无效"})
    significant = length.lstrip("0") or "0"
    if len(significant) > len(str(MAX_UPLOAD_BYTES)) or int(significant) > MAX_UPLOAD_BYTES:
        return JSONResponse(status_code=413, content={"detail": "请求超过 2 MB 限制"})
    started = perf_counter()
    response = await call_next(request)
    timing = response.headers.get("Server-Timing", "")
    response.headers["Server-Timing"] = (timing + ", " if timing else "") + f"total;dur={(perf_counter() - started) * 1000:.1f}"
    return response


def now():
    """使用带 UTC 时区的 ISO 时间存储事件，客户端按设备本地时区展示。"""
    return datetime.now(timezone.utc).isoformat()


def current_player(authorization: str | None = Header(default=None)):
    """FastAPI 身份依赖：用游戏会话查询玩家，不接受客户端指定玩家 ID。

    返回业务所需的编号、昵称和个性签名，OpenID 与 token 不混入公开任务资料。
    """
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "请先通过微信登录")
    with database() as db:
        row = db.execute("SELECT id, nickname, signature FROM players WHERE token = ?", (authorization[7:],)).fetchone()
    if row is None:
        raise HTTPException(401, "登录状态已失效，请重新登录")
    return dict(row)


def optional_player(authorization: str | None = Header(default=None)):
    """游客可浏览，携带会话时同时返回当前玩家的任务完成状态。"""
    return current_player(authorization) if authorization else None


def wire_records(records):
    return {**records, 'completed_count': records['checkin_count']}


def unread_notifications(db, player_id):
    return db.execute('SELECT COUNT(*) FROM notifications WHERE recipient_id = ? AND read_at IS NULL', (player_id,)).fetchone()[0]


@app.get('/api/notifications/count')
def notification_count(player=Depends(current_player)):
    with database() as db:
        return {'unread_count': unread_notifications(db, player['id'])}


@app.get('/api/notifications')
def list_notifications(before: int | None = Query(default=None, gt=0, le=9007199254740991), player=Depends(current_player)):
    with database() as db:
        db.execute('BEGIN')
        visible = task_policy.VISIBLE.replace(':viewer', 'n.recipient_id')
        rows = db.execute("""SELECT n.*, EXISTS(SELECT 1 FROM tasks t WHERE t.id = n.task_id AND """ + visible + """) AS task_exists
            FROM notifications n WHERE n.recipient_id = ? AND (? IS NULL OR n.id < ?)
            ORDER BY n.id DESC LIMIT 21""", (player['id'], before, before)).fetchall()
        items = [{key: row[key] for key in ('id', 'kind', 'title', 'content', 'created_at', 'read_at', 'actor_id', 'task_id', 'task_exists')} for row in rows[:20]]
        return {'items': items, 'unread_count': unread_notifications(db, player['id']),
                'next_before': items[-1]['id'] if len(rows) > 20 else None}


class NotificationReadInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    through_id: int = Field(gt=0, le=9007199254740991, strict=True)


@app.patch('/api/notifications/read')
def read_notifications(body: NotificationReadInput, player=Depends(current_player)):
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        db.execute('UPDATE notifications SET read_at = ? WHERE recipient_id = ? AND id <= ? AND read_at IS NULL',
                   (now(), player['id'], body.through_id))
        return {'unread_count': unread_notifications(db, player['id'])}


@app.patch('/api/notifications/{notification_id}/read')
def read_notification(notification_id: ResourceId, player=Depends(current_player)):
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        updated = db.execute('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND recipient_id = ?',
                             (now(), notification_id, player['id']))
        if not updated.rowcount:
            raise HTTPException(404, '消息不存在')
        return {'unread_count': unread_notifications(db, player['id'])}


class FriendInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    player_id: int = Field(gt=0, le=9007199254740991, strict=True)


class FriendDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    accept: bool = Field(strict=True)


@app.get("/api/players/search")
def search_players(q: str = Query(min_length=1, max_length=20), player=Depends(current_player)):
    """按昵称字面包含匹配，返回最多20位玩家及当前关系。"""
    keyword = q.strip()
    if not keyword:
        raise HTTPException(422, "请输入玩家昵称")
    with database() as db:
        rows = db.execute("""
            SELECT p.id, p.nickname, a.version, f.status, f.requester_id
            FROM players p LEFT JOIN avatars a ON a.player_id = p.id
            LEFT JOIN friendships f ON f.low_id = min(p.id, ?) AND f.high_id = max(p.id, ?)
            WHERE p.id != ? AND instr(lower(p.nickname), lower(?)) > 0
            ORDER BY CASE WHEN p.nickname = ? THEN 0 ELSE 1 END, p.id LIMIT 21
        """, (player["id"], player["id"], player["id"], keyword, keyword)).fetchall()
    return {"has_more": len(rows) > 20, "players": [
        {"id": row["id"], "nickname": row["nickname"],
         "avatar_url": avatar_url(row["id"], row["version"]) if row["version"] else "",
         "relationship": "friends" if row["status"] == "accepted" else (
             "outgoing" if row["requester_id"] == player["id"] else "incoming") if row["status"] else "none"}
        for row in rows[:20]]}


@app.get("/api/friends")
def list_friends(player=Depends(current_player)):
    """查询双方关系并关联当前昵称、头像，响应不包含会话或微信身份。"""
    with database() as db:
        rows = db.execute("""
            SELECT p.id, p.nickname, a.version, f.status, f.requester_id, f.created_at
            FROM friendships f JOIN players p
              ON p.id = CASE WHEN f.low_id = ? THEN f.high_id ELSE f.low_id END
            LEFT JOIN avatars a ON a.player_id = p.id
            WHERE f.low_id = ? OR f.high_id = ? ORDER BY f.created_at DESC, p.id
        """, (player["id"], player["id"], player["id"])).fetchall()
    result = {"friends": [], "incoming": [], "outgoing": []}
    for row in rows:
        group = "friends" if row["status"] == "accepted" else (
            "outgoing" if row["requester_id"] == player["id"] else "incoming")
        result[group].append({"id": row["id"], "nickname": row["nickname"],
                              "avatar_url": avatar_url(row["id"], row["version"]) if row["version"] else "",
                              "created_at": row["created_at"]})
    return result


@app.get("/api/friends/{other_id}/profile")
def friend_profile(other_id: ResourceId, before: int | None = Query(default=None, gt=0, le=9007199254740991), player=Depends(current_player)):
    """好友可查看成功记录；每次读取重新确认关系，记录按编号倒序分页。"""
    low, high = sorted((player["id"], other_id))
    with database() as db:
        # 同一个读事务内获取关系与记录，维持本次响应的一致性。
        db.execute("BEGIN")
        relation = db.execute("SELECT status FROM friendships WHERE low_id = ? AND high_id = ?", (low, high)).fetchone()
        if not relation or relation["status"] != "accepted":
            raise HTTPException(403, "成为好友后可查看打卡记录，关系可能已解除")
        friend = db.execute("""SELECT p.id, p.nickname, p.signature, a.version FROM players p
            LEFT JOIN avatars a ON a.player_id = p.id WHERE p.id = ?""", (other_id,)).fetchone()
        records = wire_records(player_records(db, other_id, before, viewer_id=player['id']))
    return {"id": friend["id"], "nickname": friend["nickname"], "signature": friend["signature"],
            "avatar_url": avatar_url(other_id, friend["version"]) if friend["version"] else "",
            **records}


@app.get("/api/players/{other_id}/profile")
def player_profile(other_id: ResourceId, before: int | None = Query(default=None, gt=0, le=9007199254740991), player=Depends(current_player)):
    """公开资料与查看者可见的记录，不返回账号凭证。"""
    with database() as db:
        db.execute('BEGIN')
        person = db.execute("""SELECT p.id, p.nickname, p.signature, a.version FROM players p
            LEFT JOIN avatars a ON a.player_id = p.id WHERE p.id = ?""", (other_id,)).fetchone()
        if person is None:
            raise HTTPException(404, '玩家不存在')
        low, high = sorted((player['id'], other_id))
        relation = db.execute('SELECT status, requester_id FROM friendships WHERE low_id = ? AND high_id = ?', (low, high)).fetchone()
        relationship = 'self' if other_id == player['id'] else 'none'
        if relation:
            relationship = 'friends' if relation['status'] == 'accepted' else ('outgoing' if relation['requester_id'] == player['id'] else 'incoming')
        records = wire_records(player_records(db, other_id, before, viewer_id=player['id']))
    return {'id': person['id'], 'nickname': person['nickname'], 'signature': person['signature'],
            'avatar_url': avatar_url(other_id, person['version']) if person['version'] else '',
            'relationship': relationship, **records}


@app.post("/api/friends", status_code=201)
def request_friend(body: FriendInput, player=Depends(current_player)):
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        friendships.request(db, player['id'], body.player_id, now())
    return {'status': 'pending'}


@app.patch('/api/friends/{other_id}')
def decide_friend(other_id: ResourceId, body: FriendDecision, player=Depends(current_player)):
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        friendships.decide(db, player['id'], other_id, body.accept, now())
    return {'status': 'accepted' if body.accept else 'rejected'}


@app.delete('/api/friends/{other_id}')
def remove_friend(other_id: ResourceId, player=Depends(current_player)):
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        friendships.remove(db, player['id'], other_id, now())
    return {'status': 'removed'}


class Nickname(BaseModel):
    """个人资料写入边界：去首尾空白，限制长度，并拒绝额外字段。"""
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    nickname: str = Field(default="", max_length=20)
    signature: str = Field(default="", max_length=50)

    @field_validator('nickname', 'signature')
    @classmethod
    def moderate_profile_text(cls, value, info):
        check_content(value, {'nickname': '昵称', 'signature': '个性签名'}[info.field_name])
        return value


class LoginInput(BaseModel):
    """登录客户端提交微信临时 code，真实 OpenID 由服务端交换。"""
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    code: str = Field(min_length=1, max_length=256)


class TaskInput(BaseModel):
    """创建与编辑共用的地点、坐标和咒语约束；任意客户端都需通过此校验。"""
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    title: str = Field(default='', max_length=20)
    place_name: str = Field(min_length=1, max_length=100)
    address: str = Field(default="", max_length=300)
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)
    spell: str = Field(min_length=1, max_length=20)
    radius: int = Field(default=10, ge=1, le=9007199254740991, strict=True)
    max_success_count: int = Field(default=1, ge=1, le=9007199254740991, strict=True)
    participant_limit: int = Field(default=1, ge=1, le=9007199254740991, strict=True)
    visibility: Literal['public', 'directed'] = 'public'
    allow_repeat: bool = Field(default=False, strict=True)
    recipient_ids: list[Annotated[int, Field(gt=0, le=9007199254740991, strict=True)]] = Field(default_factory=list)
    deadline: datetime | None = None

    @field_validator('title', 'place_name', 'address', 'spell')
    @classmethod
    def moderate_task_text(cls, value, info):
        labels = {'title': '任务标题', 'place_name': '地点名称', 'address': '详细地址', 'spell': '打卡咒语'}
        check_content(value, labels[info.field_name])
        return value

    @model_validator(mode='after')
    def legacy_limit(self):
        if 'max_success_count' in self.model_fields_set:
            if 'participant_limit' in self.model_fields_set and self.participant_limit != self.max_success_count:
                raise ValueError('名额字段相互冲突')
            self.participant_limit = self.max_success_count
        return self

    @field_validator("deadline")
    @classmethod
    def future_deadline(cls, value):
        """截止时间包含时区，统一保存 UTC；未设置时任务没有时间限制。"""
        if value is not None:
            if value.tzinfo is None or value <= datetime.now(timezone.utc):
                raise ValueError("请选择带时区的未来截止时间")
            return value.astimezone(timezone.utc)
        return value

    @field_validator("spell")
    @classmethod
    def spoken_text(cls, value):
        """排除纯空白和纯标点咒语；发布流程中的内容检查由具体服务入口配置。"""
        if not any(character.isalnum() for character in value):
            raise ValueError("咒语需要包含可朗读的文字")
        return value


class TaskUpdate(TaskInput):
    """编辑必须提交读取任务时的版本，防止较早的编辑覆盖新内容。"""
    version: int = Field(ge=1, le=9007199254740991, strict=True)


def wire_task(task, protocol=1):
    value = dict(task)
    value.update(max_success_count=task['participant_limit'], success_count=task['participant_count'])
    value['status'] = task['lifecycle'] if protocol == 2 else {'active': 'open', 'closed': 'completed'}.get(task['lifecycle'], task['lifecycle'])
    return value


def find_task(task_id, player_id=None, protocol=1):
    with database() as db:
        return wire_task(task_policy.read(db, task_id, player_id, now(), avatar_url), protocol)


def place_records(task, player_id=None, before=None, scope='place', paginated=False):
    where = 'c.task_id = :task_id' if scope in ('task', 'mine') else 'ROUND(t.latitude, 6) = ROUND(:latitude, 6) AND ROUND(t.longitude, 6) = ROUND(:longitude, 6)'
    if scope == 'mine':
        where += ' AND c.player_id = :viewer'
    params = {'viewer': player_id, 'task_id': task['id'], 'latitude': task['latitude'], 'longitude': task['longitude'], 'before': before}
    base = '''FROM checkins c JOIN players p ON p.id = c.player_id JOIN tasks t ON t.id = c.task_id
        LEFT JOIN avatars a ON a.player_id = p.id WHERE ''' + where + ' AND ' + task_policy.VISIBLE
    with database() as db:
        db.execute('BEGIN')
        total = db.execute('SELECT COUNT(*) ' + base, params).fetchone()[0]
        rows = db.execute('''SELECT c.id, c.task_id, c.player_id, p.nickname, c.created_at, c.ordinal,
            c.task_version, t.spell, t.place_name, a.version AS avatar_version ''' + base
            + (' AND (:before IS NULL OR c.id < :before)' if paginated else '')
            + ' ORDER BY c.id DESC' + (' LIMIT 21' if paginated else ''), params).fetchall()
    visible = rows[:20] if paginated else rows
    records = [{key: row[key] for key in ('id', 'task_id', 'player_id', 'nickname', 'created_at', 'spell', 'place_name', 'ordinal', 'task_version')}
        | {'avatar_url': avatar_url(row['player_id'], row['avatar_version']) if row['avatar_version'] else ''} for row in visible]
    return {'records': records, 'visible_record_count': total, 'next_cursor': visible[-1]['id'] if paginated and len(rows) > 20 else None}


@app.get("/api/health")
def health():
    """轻量健康检查，便于区分游戏 API、微信身份模式及任务完成规则。"""
    return {"ok": True, "identity_mode": "wechat", "completion_rule": "participant_limit",
            "protocols": [1, 2], "capabilities": ['rankings', 'directed_tasks', 'task_management', 'repeat_checkins', 'idempotency']}


def exchange_wechat_code(code):
    """用当前小程序 AppID / AppSecret 交换一次性 code，返回经过校验的 OpenID。

    微信 session_key 不保存或下发。网络错误和平台错误转换成固定业务提示，
    避免异常中包含请求地址、AppSecret 或微信原始响应。
    """
    if not WECHAT_APP_ID or not WECHAT_APP_SECRET:
        raise HTTPException(503, "服务器尚未配置微信登录凭证")
    try:
        with httpx.Client(timeout=10, trust_env=False) as client:
            response = client.get("https://api.weixin.qq.com/sns/jscode2session", params={
                "appid": WECHAT_APP_ID, "secret": WECHAT_APP_SECRET,
                "js_code": code, "grant_type": "authorization_code"})
            response.raise_for_status()
            result = response.json()
    except httpx.TimeoutException:
        raise HTTPException(504, "微信登录超时，请重试") from None
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "微信登录服务暂不可用，请稍后重试") from None
    if not isinstance(result, dict):
        raise HTTPException(502, "微信登录服务返回异常")
    error_code = result.get("errcode", 0)
    if error_code in (40029, 40163):
        raise HTTPException(400, "微信登录凭证已失效，请重试")
    if error_code in (40013, 40125):
        raise HTTPException(503, "服务器微信登录凭证配置无效")
    if error_code == 45011:
        raise HTTPException(429, "微信登录请求过于频繁，请稍后重试")
    if error_code != 0:
        raise HTTPException(502, "微信登录失败，请稍后重试")
    openid = result.get("openid")
    if not isinstance(openid, str) or not openid:
        raise HTTPException(502, "微信登录服务返回异常")
    return openid


def wechat_content_post(client, path, **options):
    """发送内容安全相关请求，统一处理网络、凭证、额度和访问记录过期错误。"""
    global _wechat_token_expires_at
    try:
        response = client.post("https://api.weixin.qq.com" + path, **options)
        response.raise_for_status()
        result = response.json()
    except httpx.TimeoutException:
        raise HTTPException(504, "微信内容安全检测超时，请稍后重试") from None
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "微信内容安全检测暂不可用，请稍后重试") from None
    if not isinstance(result, dict):
        raise HTTPException(502, "微信内容安全检测返回异常，请稍后重试")
    error_code = result.get("errcode", 0)
    if error_code in (40001, 40014, 42001):
        # 平台已判定凭证失效，下次操作重新取凭证，本次请求直接向用户报告失败。
        _wechat_token_expires_at = 0
    if error_code == 61010:
        raise HTTPException(401, "请重新通过微信登录后再发布咒语")
    if error_code == 40164:
        raise HTTPException(503, "微信内容安全接口需要配置服务器 IP 白名单")
    if error_code in (44991, 45009, 45011):
        raise HTTPException(503, "微信内容安全检测额度受限，请稍后重试")
    if error_code != 0:
        raise HTTPException(503, "微信内容安全检测暂不可用，请稍后重试")
    return result


def wechat_access_token(client):
    """按平台返回的有效期缓存稳定版 access_token，缓存属于当前服务进程。

    使用单调计时器，避免系统校时影响过期判定；普通取凭证模式不主动强制刷新。
    """
    global _wechat_access_token, _wechat_token_expires_at
    if not WECHAT_APP_ID or not WECHAT_APP_SECRET:
        raise HTTPException(503, "服务器尚未配置微信登录凭证")
    with _wechat_token_lock:
        started = perf_counter()
        if _wechat_access_token and started < _wechat_token_expires_at:
            return _wechat_access_token
        result = wechat_content_post(client, "/cgi-bin/stable_token", json={
            "grant_type": "client_credential", "appid": WECHAT_APP_ID, "secret": WECHAT_APP_SECRET})
        token, expires = result.get("access_token"), result.get("expires_in")
        if not isinstance(token, str) or not token or type(expires) is not int or expires <= 0:
            raise HTTPException(502, "微信内容安全调用凭证返回异常，请稍后重试")
        _wechat_access_token = token
        _wechat_token_expires_at = started + expires
        return token


def check_spell(spell, player_id):
    """在微信发布流程写入任务前调用 msgSecCheck 2.0，论坛发布场景为 scene=3。

    OpenID 从已登录玩家的数据库记录读取。pass 允许保存，risky / review 提示修改，
    检测失败也不写入任务。打卡链路不重复进行该检测。
    """
    with database() as db:
        openid = db.execute("SELECT openid FROM players WHERE id = ?", (player_id,)).fetchone()["openid"]
    with httpx.Client(timeout=10, trust_env=False) as client:
        token = wechat_access_token(client)
        result = wechat_content_post(client, "/wxa/msg_sec_check", params={"access_token": token},
                                    json={"version": 2, "scene": 3, "openid": openid, "content": spell})
    verdict = result.get("result")
    suggest = verdict.get("suggest") if isinstance(verdict, dict) else None
    if result.get("errcode") != 0 or suggest not in ("pass", "risky", "review"):
        raise HTTPException(502, "微信内容安全检测返回异常，请稍后重试")
    if suggest != "pass":
        raise HTTPException(400, "任务内容未通过微信内容安全检测，请修改后再试")


@app.post("/api/login")
def login(body: LoginInput):
    """同一微信用户复用同一玩家和游戏会话，清缓存或换设备后资料仍可恢复。"""
    openid = exchange_wechat_code(body.code)
    with database() as db:
        # 读取身份与创建玩家处于同一写事务，防止并发首次登录竞争创建记录。
        db.execute("BEGIN IMMEDIATE")
        player = db.execute("SELECT id, nickname, token FROM players WHERE openid = ?", (openid,)).fetchone()
        if player is None:
            token = uuid4().hex
            player_id = db.execute("INSERT INTO players(nickname, token, openid) VALUES (?, ?, ?)", ("", token, openid)).lastrowid
            nickname_id = player_id
            nickname = f"玩家{nickname_id}"
            while db.execute("SELECT 1 FROM players WHERE nickname = ?", (nickname,)).fetchone():
                nickname_id += 1
                nickname = f"玩家{nickname_id}"
            db.execute("UPDATE players SET nickname = ? WHERE id = ?", (nickname, player_id))
            player = {"id": player_id, "nickname": nickname, "token": token}
    return {**dict(player), "identity_mode": "wechat"}


@app.get("/api/me")
def me(before: int | None = Query(default=None, gt=0, le=9007199254740991), player=Depends(current_player)):
    """返回当前玩家资料、公开头像地址、统计及本人成功记录，不返回私有 OpenID。"""
    with database() as db:
        db.execute("BEGIN")
        avatar = db.execute("SELECT version FROM avatars WHERE player_id = ?", (player["id"],)).fetchone()
        published = db.execute("SELECT COUNT(*) FROM tasks WHERE creator_id = ?", (player["id"],)).fetchone()[0]
        records = wire_records(player_records(db, player["id"], before))
    return {**player, "avatar_url": avatar_url(player["id"], avatar["version"]) if avatar else "",
            "published_count": published, **records}


@app.get("/api/rankings")
def rankings(metric: Literal['completed_tasks', 'checkins'] | None = None, page: Annotated[int, Query(ge=1)] = 1,
             protocol=Depends(client_protocol), player=Depends(current_player)):
    metric = metric or ('completed_tasks' if protocol == 2 else 'checkins')
    with database() as db:
        rows = ranking_rows(db, player["id"], metric, page)
    values = [{"id": row["id"], "nickname": row["nickname"], "rank": row["rank"],
               "completed_count": row["checkin_count"],
               **({'completed_task_count': row['completed_task_count'], 'checkin_count': row['checkin_count'], 'score': row['score']} if protocol == 2 else {}),
               "avatar_url": avatar_url(row["id"], row["version"]) if row["version"] else ""} for row in rows]
    return {"players": [value for value in values if (page - 1) * RANK_LIMIT < value["rank"] <= page * RANK_LIMIT],
            "my_rank": next((value for value in values if value["id"] == player["id"]), None),
            "total_count": rows[0]["total_count"] if rows else 0, "limit": RANK_LIMIT,
            **({'metric': metric} if protocol == 2 else {})}


def avatar_url(player_id, version):
    """固定头像接口附带显示版本触发图片更新，数据库始终覆盖同一条头像记录。"""
    return f"/api/players/{player_id}/avatar?version={version}"


def avatar_image(raw):
    """解码真实图片、校正 EXIF 方向，再转为不携带原照片元信息的 JPEG。

    接受 JPEG / PNG / WebP，拒绝无法解码内容和异常大像素图片。
    本函数统一处理网页与小程序上传的图片格式；微信选择器自身的检测由组件负责。
    """
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(raw), formats=("JPEG", "PNG", "WEBP")) as image:
                image.load()
                image = ImageOps.exif_transpose(image)
                output = BytesIO()
                image.convert("RGB").save(output, format="JPEG")
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise HTTPException(400, "头像图片无效，请重新选择 JPG、PNG 或 WebP 图片") from None
    return output.getvalue()


@app.post("/api/me/avatar")
def upload_avatar(file: UploadFile = File(...), player=Depends(current_player)):
    """从身份依赖确定头像所有者，限制输入和转换后体积，覆盖每名玩家的一条记录。"""
    raw = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "头像图片超过 2 MB 限制")
    image = avatar_image(raw)
    if len(image) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "头像图片超过 2 MB 限制")
    with database() as db:
        avatar = db.execute("""
            INSERT INTO avatars(player_id, image) VALUES (?, ?)
            ON CONFLICT(player_id) DO UPDATE SET image = excluded.image, version = avatars.version + 1
            RETURNING version
        """, (player["id"], image)).fetchone()
    return {"id": player["id"], "avatar_url": avatar_url(player["id"], avatar["version"])}


@app.get("/api/players/{player_id}/avatar")
def player_avatar(player_id: ResourceId, version: int | None = Query(default=None)):
    """公开展示选定的头像图片，携带当前版本号时允许客户端与边缘节点长期缓存。"""
    with database() as db:
        avatar = db.execute("SELECT image, version FROM avatars WHERE player_id = ?", (player_id,)).fetchone()
    if avatar is None:
        raise HTTPException(404, "玩家尚未设置头像")
    cache_control = "public, max-age=31536000, immutable" if version == avatar["version"] else "no-store"
    return Response(content=avatar["image"], media_type="image/jpeg",
                    headers={"Cache-Control": cache_control, "X-Content-Type-Options": "nosniff"})


@app.patch("/api/me")
def rename(body: Nickname, player=Depends(current_player)):
    """保存本人昵称及可选个性签名，保留头像与会话；网页登录名由网页资料接口更新。"""
    if not body.nickname:
        raise HTTPException(422, "昵称不能为空")
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        if db.execute('SELECT 1 FROM players WHERE nickname = ? AND id != ?',
                      (body.nickname, player['id'])).fetchone():
            raise HTTPException(409, {'code': 'NICKNAME_TAKEN', 'detail': '昵称已被使用，请换一个昵称'})
        signature = body.signature if 'signature' in body.model_fields_set else player.get('signature', '')
        db.execute("UPDATE players SET nickname = ?, signature = ? WHERE id = ?", (body.nickname, signature, player["id"]))
    return {"id": player["id"], "nickname": body.nickname, "signature": signature}


@app.get("/api/tasks")
def list_tasks(scope: Literal['public', 'mine', 'received', 'available'] = 'public',
               protocol=Depends(client_protocol), player=Depends(optional_player)):
    viewer = player['id'] if player else None
    if scope != 'public' and not player:
        raise HTTPException(401, '请先通过微信登录')
    filters = [task_policy.VISIBLE]
    if protocol == 1:
        filters.extend(["t.visibility = 'public'", 't.allow_repeat = 0'])
    if scope == 'public':
        filters.append("t.visibility = 'public'")
    elif scope == 'mine':
        filters.append('t.creator_id = :viewer')
    elif scope == 'received':
        filters.append("t.visibility = 'directed' AND EXISTS (SELECT 1 FROM task_assignments ta WHERE ta.task_id = t.id AND ta.player_id = :viewer)")
    with database() as db:
        db.execute('BEGIN')
        rows = db.execute(task_policy.TASK_SELECT + ' WHERE ' + ' AND '.join(filters) + ' ORDER BY t.id DESC', {'viewer': viewer}).fetchall()
        pending = db.execute("""SELECT COUNT(*) FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id
            WHERE ta.player_id = ? AND ta.state = 'pending' AND t.deleted_at IS NULL AND t.closed_at IS NULL
            AND (t.deadline IS NULL OR t.deadline > ?)""", (viewer, now())).fetchone()[0]
    return {'tasks': [wire_task(task_policy.value(row, now(), avatar_url), protocol) for row in rows],
            **({'pending_count': pending} if protocol == 2 else {})}


def validate_protocol(body, protocol):
    if body.visibility != 'public' or body.allow_repeat:
        require_v2(protocol)


@app.post('/api/tasks', status_code=201)
def create_task(body: TaskInput, protocol=Depends(client_protocol), player=Depends(current_player)):
    validate_protocol(body, protocol)
    check_spell(body.spell + ('\n' + body.title if body.title else ''), player['id'])
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        task_id = task_management.create(db, body, player['id'], now())
    return find_task(task_id, player['id'], protocol)


@app.get('/api/tasks/{task_id}')
def task_detail(task_id: ResourceId, protocol=Depends(client_protocol), player=Depends(optional_player)):
    viewer = player['id'] if player else None
    task = find_task(task_id, viewer, protocol)
    return {'task': task, **place_records(task, viewer, scope='task' if protocol == 2 else 'place', paginated=protocol == 2)}


@app.get('/api/tasks/{task_id}/records')
def task_records(task_id: ResourceId, scope: Literal['task', 'mine'] = 'task',
                 before: int | None = Query(default=None, gt=0, le=9007199254740991),
                 player=Depends(current_player)):
    task = find_task(task_id, player['id'], 2)
    return place_records(task, player['id'], before, scope, True)


@app.patch('/api/tasks/{task_id}')
def edit_task(task_id: ResourceId, body: TaskUpdate, protocol=Depends(client_protocol), player=Depends(current_player)):
    validate_protocol(body, protocol)
    with database() as db:
        initial = task_policy.read(db, task_id, player['id'], now(), avatar_url)
        if initial['visibility'] != 'public' or initial['allow_repeat']:
            require_v2(protocol)
        task_policy.require_edit(initial, player['id'], body.version)
    check_spell(body.spell + ('\n' + body.title if body.title else ''), player['id'])
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        timestamp = now()
        current = task_policy.read(db, task_id, player['id'], timestamp, avatar_url)
        task_management.edit(db, current, body, player['id'], timestamp)
    return find_task(task_id, player['id'], protocol)


class TaskVersion(BaseModel):
    model_config = ConfigDict(extra='forbid')
    version: int = Field(ge=1, le=9007199254740991, strict=True)


class AssignmentDecision(TaskVersion):
    decision: Literal['accepted', 'rejected']


@app.get('/api/tasks/{task_id}/assignments')
def task_assignments(task_id: ResourceId, player=Depends(current_player)):
    with database() as db:
        task = task_policy.read(db, task_id, player['id'], now(), avatar_url)
        if task['creator_id'] != player['id']:
            raise HTTPException(403, '参与名单由发布者查看')
        return {'assignments': assignments.listing(db, task_id)}


@app.patch('/api/tasks/{task_id}/assignment')
def decide_assignment(task_id: ResourceId, body: AssignmentDecision, protocol=Depends(client_protocol), player=Depends(current_player)):
    require_v2(protocol)
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        timestamp = now()
        task = task_policy.read(db, task_id, player['id'], timestamp, avatar_url)
        assignment = assignments.decide(db, task, player['id'], body.decision, body.version, timestamp)
    return {'assignment': assignment, 'task': find_task(task_id, player['id'], protocol)}


@app.post('/api/tasks/{task_id}/close')
def close_task(task_id: ResourceId, body: TaskVersion, protocol=Depends(client_protocol), player=Depends(current_player)):
    require_v2(protocol)
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        timestamp = now()
        task = task_policy.read(db, task_id, player['id'], timestamp, avatar_url)
        task_management.finish(db, task, player['id'], body.version, timestamp)
    return {'task': find_task(task_id, player['id'], protocol)}


@app.delete('/api/tasks/{task_id}')
def delete_task(task_id: ResourceId, version: int = Query(ge=1, le=9007199254740991),
                protocol=Depends(client_protocol), player=Depends(current_player)):
    require_v2(protocol)
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        timestamp = now()
        task = task_policy.read(db, task_id, player['id'], timestamp, avatar_url)
        task_management.finish(db, task, player['id'], version, timestamp, delete=True)
    return {'deleted': True}


def assess_position(latitude, longitude, accuracy, task):
    """与前端相同的 Haversine 判定：距离不超过报告精度加任务半径。

    坐标与精度来自客户端，服务器重复计算业务边界，但未提供设备位置防伪。
    """
    if not all(math.isfinite(number) for number in (latitude, longitude, accuracy)) or accuracy <= 0:
        raise HTTPException(422, "未提供有效定位精度，请重新定位")
    if abs(latitude) > 90 or abs(longitude) > 180:
        raise HTTPException(422, "定位坐标无效")
    lat1, lat2 = math.radians(latitude), math.radians(task["latitude"])
    delta_lat = lat2 - lat1
    delta_lon = math.radians(task["longitude"] - longitude)
    haversine = math.sin(delta_lat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(delta_lon / 2) ** 2
    distance = 2 * 6371008.8 * math.asin(math.sqrt(min(1, max(0, haversine))))
    if distance > accuracy + task["radius"]:
        raise HTTPException(400, "尚未到达任务地点，请靠近后再打卡")


def verify_audio(raw, spell):
    """沿用游戏配置调用独立语音 HTTP 边界，拒绝诊断回退与异常响应。"""
    return verify_speech_audio(raw, spell, SPEECH_URL)


def complete_task(task, player, transcript, reason, request_id=None):
    with database() as db:
        db.execute('BEGIN IMMEDIATE')
        previous = checkins.replay(db, player['id'], request_id, task['id'], task['version'])
        if previous:
            return previous
        timestamp = now()
        current = task_policy.read(db, task['id'], player['id'], timestamp, avatar_url)
        task_policy.require_checkin(current, task['version'])
        return checkins.complete(db, current, player, transcript, reason, timestamp, request_id)


def checkin_result(record, player_id, protocol):
    task = find_task(record['task_id'], player_id, protocol)
    return {'record': record, 'task': task, **place_records(task, player_id,
        scope='task' if protocol == 2 else 'place', paginated=protocol == 2)}


@app.get('/api/checkins/by-request/{request_id}')
def checkin_by_request(request_id: Annotated[str, ApiPath(min_length=1, max_length=128, pattern='^[A-Za-z0-9_-]+$')],
                       protocol=Depends(client_protocol), player=Depends(current_player)):
    require_v2(protocol)
    with database() as db:
        record = checkins.replay(db, player['id'], request_id)
    if record is None:
        raise HTTPException(404, '尚未查到成功结果，可使用原提交标识重试')
    return checkin_result(record, player['id'], protocol)


@app.post('/api/tasks/{task_id}/checkins')
def checkin(task_id: ResourceId, response: Response, file: UploadFile = File(...), latitude: float = Form(...),
            longitude: float = Form(...), accuracy: float = Form(...), version: int = Form(..., ge=1, le=9007199254740991),
            request_id: str | None = Form(default=None, min_length=1, max_length=128, pattern='^[A-Za-z0-9_-]+$'),
            protocol=Depends(client_protocol), player=Depends(current_player)):
    if protocol == 2 and not request_id:
        raise HTTPException(422, '缺少录音提交标识')
    with database() as db:
        previous = checkins.replay(db, player['id'], request_id, task_id, version)
        task = task_policy.read(db, task_id, player['id'], now(), avatar_url)
    if previous:
        return checkin_result(previous, player['id'], protocol)
    if task['visibility'] != 'public' or task['allow_repeat']:
        require_v2(protocol)
    task_policy.require_checkin(task, version)
    assess_position(latitude, longitude, accuracy, task)
    raw = file.file.read(MAX_UPLOAD_BYTES + 1)
    if not raw or len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(400, '录音为空或过大，请重新录制')
    started = perf_counter()
    transcript, reason = verify_audio(raw, task['spell'])
    verified_at = perf_counter()
    record = complete_task(task, player, transcript, reason, request_id)
    result = checkin_result(record, player['id'], protocol)
    response.headers['Server-Timing'] = f'verify;dur={(verified_at - started) * 1000:.1f}, database;dur={(perf_counter() - verified_at) * 1000:.1f}'
    return result
