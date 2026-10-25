# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
"""公开声控打卡游戏 API。

身份由微信 code2Session 的 OpenID 确定，玩家会话用于后续请求。
发布阶段检查咒语内容安全；打卡阶段依次验证版本、位置、录音和咒语。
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
from typing import Annotated
from uuid import uuid4

import httpx
from fastapi import FastAPI, Depends, File, Form, Header, HTTPException, Query, Request, Response, UploadFile
from fastapi import Path as ApiPath
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from PIL import Image, ImageOps, UnidentifiedImageError

from speech_client import verify_audio as verify_speech_audio
from records import player_records
from rankings import RANK_LIMIT, ranking_rows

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
    """按当前结构建立不存在的表；保留已存数据，不在启动时重置玩家或任务。"""
    if not DATABASE.startswith("file:"):
        Path(DATABASE).parent.mkdir(parents=True, exist_ok=True)
    with database() as db:
        # OpenID 唯一；任务版本用于编辑冲突；同一玩家在同一任务下成功一次。
        db.executescript("""
            CREATE TABLE IF NOT EXISTS players (
                id INTEGER PRIMARY KEY,
                nickname TEXT NOT NULL,
                token TEXT NOT NULL UNIQUE,
                openid TEXT NOT NULL UNIQUE
            );
            CREATE TABLE IF NOT EXISTS friendships (
                low_id INTEGER NOT NULL REFERENCES players(id),
                high_id INTEGER NOT NULL REFERENCES players(id),
                requester_id INTEGER NOT NULL REFERENCES players(id),
                status TEXT NOT NULL CHECK(status IN ('pending', 'accepted')),
                created_at TEXT NOT NULL,
                PRIMARY KEY(low_id, high_id),
                CHECK(low_id < high_id),
                CHECK(requester_id IN (low_id, high_id))
            );
            CREATE TABLE IF NOT EXISTS avatars (
                player_id INTEGER PRIMARY KEY REFERENCES players(id),
                image BLOB NOT NULL,
                version INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS tasks (
                id INTEGER PRIMARY KEY,
                creator_id INTEGER NOT NULL REFERENCES players(id),
                place_name TEXT NOT NULL,
                address TEXT NOT NULL,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                spell TEXT NOT NULL,
                created_at TEXT NOT NULL,
                closed_at TEXT,
                version INTEGER NOT NULL DEFAULT 1,
                radius INTEGER NOT NULL DEFAULT 10,
                max_success_count INTEGER NOT NULL DEFAULT 1,
                deadline TEXT
            );
            CREATE TABLE IF NOT EXISTS checkins (
                id INTEGER PRIMARY KEY,
                task_id INTEGER NOT NULL REFERENCES tasks(id),
                player_id INTEGER NOT NULL REFERENCES players(id),
                transcript TEXT NOT NULL,
                reason TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(task_id, player_id)
            );
        """)
        # 在原数据库中升级结构，保留玩家、任务、头像与成功记录的编号及内容。
        db.execute("BEGIN IMMEDIATE")
        columns = {row["name"] for row in db.execute("PRAGMA table_info(tasks)")}
        for name, definition in (("radius", "INTEGER NOT NULL DEFAULT 10"),
                                 ("max_success_count", "INTEGER NOT NULL DEFAULT 1"), ("deadline", "TEXT")):
            if name not in columns:
                db.execute(f"ALTER TABLE tasks ADD COLUMN {name} {definition}")
        single_task_index = any(
            row["unique"] and [column["name"] for column in db.execute(f"PRAGMA index_info('{row['name']}')")] == ["task_id"]
            for row in db.execute("PRAGMA index_list(checkins)")
        )
        if single_task_index:
            db.execute("ALTER TABLE checkins RENAME TO checkins_single")
            db.execute("""CREATE TABLE checkins (
                id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id),
                player_id INTEGER NOT NULL REFERENCES players(id), transcript TEXT NOT NULL,
                reason TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(task_id, player_id))""")
            db.execute("INSERT INTO checkins SELECT * FROM checkins_single")
            db.execute("DROP TABLE checkins_single")
        db.execute("CREATE INDEX IF NOT EXISTS checkins_player_records ON checkins(player_id, id DESC)")
        db.execute("CREATE INDEX IF NOT EXISTS tasks_creator ON tasks(creator_id)")
        db.execute("CREATE INDEX IF NOT EXISTS friendships_high ON friendships(high_id)")


@asynccontextmanager
async def lifespan(app):
    """启动接收请求前准备数据库，推理模型由独立语音服务管理。"""
    init_database()
    yield


app = FastAPI(title="BIT 声控打卡", lifespan=lifespan)
ResourceId = Annotated[int, ApiPath(gt=0, le=9007199254740991)]


@app.exception_handler(sqlite3.Error)
async def database_error(request: Request, error: sqlite3.Error):
    code = getattr(error, "sqlite_errorcode", 0) & 255
    if code in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
        return JSONResponse(status_code=503, content={"detail": "数据服务繁忙，请稍后重试"},
                            headers={"Retry-After": "1"})
    return JSONResponse(status_code=500, content={"detail": "数据服务异常，请稍后重试"})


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

    返回业务所需的编号和昵称，OpenID 与 token 不混入公开任务资料。
    """
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "请先通过微信登录")
    with database() as db:
        row = db.execute("SELECT id, nickname FROM players WHERE token = ?", (authorization[7:],)).fetchone()
    if row is None:
        raise HTTPException(401, "登录状态已失效，请重新登录")
    return dict(row)


def optional_player(authorization: str | None = Header(default=None)):
    """游客可浏览，携带会话时同时返回当前玩家的任务完成状态。"""
    return current_player(authorization) if authorization else None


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
        friend = db.execute("""SELECT p.id, p.nickname, a.version FROM players p
            LEFT JOIN avatars a ON a.player_id = p.id WHERE p.id = ?""", (other_id,)).fetchone()
        records = player_records(db, other_id, before)
    return {"id": friend["id"], "nickname": friend["nickname"],
            "avatar_url": avatar_url(other_id, friend["version"]) if friend["version"] else "",
            **records}


@app.post("/api/friends", status_code=201)
def request_friend(body: FriendInput, player=Depends(current_player)):
    """一个玩家对共享一条关系；反向申请需由接收者明确接受。"""
    if body.player_id == player["id"]:
        raise HTTPException(400, "无法添加自己为好友")
    low, high = sorted((player["id"], body.player_id))
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT id FROM players WHERE id = ?", (body.player_id,)).fetchone():
            raise HTTPException(404, "玩家不存在，请重新搜索")
        existing = db.execute("SELECT status, requester_id FROM friendships WHERE low_id = ? AND high_id = ?",
                              (low, high)).fetchone()
        if existing:
            message = "你们已经是好友" if existing["status"] == "accepted" else (
                "已发送申请，请等待对方处理" if existing["requester_id"] == player["id"] else "对方已申请，请在收到的申请中处理")
            raise HTTPException(409, message)
        db.execute("INSERT INTO friendships VALUES (?, ?, ?, 'pending', ?)", (low, high, player["id"], now()))
    return {"status": "pending"}


@app.patch("/api/friends/{other_id}")
def decide_friend(other_id: ResourceId, body: FriendDecision, player=Depends(current_player)):
    low, high = sorted((player["id"], other_id))
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT status, requester_id FROM friendships WHERE low_id = ? AND high_id = ?",
                         (low, high)).fetchone()
        if not row or row["status"] != "pending":
            raise HTTPException(409, "申请已处理或不存在，请刷新")
        if row["requester_id"] == player["id"]:
            raise HTTPException(403, "请由接收者处理申请")
        if body.accept:
            db.execute("UPDATE friendships SET status = 'accepted' WHERE low_id = ? AND high_id = ?", (low, high))
        else:
            db.execute("DELETE FROM friendships WHERE low_id = ? AND high_id = ?", (low, high))
    return {"status": "accepted" if body.accept else "rejected"}


@app.delete("/api/friends/{other_id}")
def remove_friend(other_id: ResourceId, player=Depends(current_player)):
    """任一好友可解除关系，申请发起者可撤回待处理申请。"""
    low, high = sorted((player["id"], other_id))
    with database() as db:
        deleted = db.execute("""DELETE FROM friendships WHERE low_id = ? AND high_id = ?
            AND (status = 'accepted' OR requester_id = ?)""", (low, high, player["id"]))
        if deleted.rowcount != 1:
            raise HTTPException(409, "关系已变化，请刷新")
    return {"status": "removed"}


class Nickname(BaseModel):
    """个人资料写入边界：去首尾空白，限制长度，并拒绝额外字段。"""
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    nickname: str = Field(default="", max_length=20)


class LoginInput(BaseModel):
    """登录客户端提交微信临时 code，真实 OpenID 由服务端交换。"""
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    code: str = Field(min_length=1, max_length=256)


class TaskInput(BaseModel):
    """创建与编辑共用的地点、坐标和咒语约束；任意客户端都需通过此校验。"""
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    place_name: str = Field(min_length=1, max_length=100)
    address: str = Field(default="", max_length=300)
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)
    spell: str = Field(min_length=1, max_length=20)
    radius: int = Field(default=10, ge=1, le=9007199254740991, strict=True)
    max_success_count: int = Field(default=1, ge=1, le=9007199254740991, strict=True)
    deadline: datetime | None = None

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
        """排除纯空白和纯标点咒语，内容合规性另交微信官方接口检测。"""
        if not any(character.isalnum() for character in value):
            raise ValueError("咒语需要包含可朗读的文字")
        return value


class TaskUpdate(TaskInput):
    """编辑必须提交读取任务时的版本，防止较早的编辑覆盖新内容。"""
    version: int = Field(ge=1, le=9007199254740991, strict=True)


# 任务公共查询关联当前昵称与头像版本，避免复制资料快照或携带图片 BLOB。
TASK_SELECT = """
    SELECT t.*, p.nickname AS creator_name, a.version AS creator_avatar_version,
           (SELECT COUNT(*) FROM checkins c WHERE c.task_id = t.id) AS success_count,
           (SELECT c.created_at FROM checkins c WHERE c.task_id = t.id AND c.player_id = ?) AS my_checkin_at
    FROM tasks t JOIN players p ON p.id = t.creator_id
    LEFT JOIN avatars a ON a.player_id = t.creator_id
"""


def task_value(row):
    """生成公开任务对象，头像按当前版本取地址，不暴露账户凭证或图片原始内容。"""
    expired = bool(row["deadline"] and datetime.fromisoformat(row["deadline"]) <= datetime.fromisoformat(now()))
    status = "completed" if row["closed_at"] else "expired" if expired else "open"
    return {"id": row["id"], "creator_id": row["creator_id"], "creator_name": row["creator_name"],
            "creator_avatar_url": avatar_url(row["creator_id"], row["creator_avatar_version"]) if row["creator_avatar_version"] else "",
            "place_name": row["place_name"], "address": row["address"],
            "latitude": row["latitude"], "longitude": row["longitude"], "spell": row["spell"],
            "created_at": row["created_at"], "closed_at": row["closed_at"] or (row["deadline"] if expired else None),
            "version": row["version"], "status": status, "radius": row["radius"],
            "deadline": row["deadline"], "max_success_count": row["max_success_count"],
            "success_count": row["success_count"], "my_checkin_at": row["my_checkin_at"]}


def find_task(task_id, player_id=None):
    """统一的任务读取入口，使详情、发布、编辑及打卡响应使用相同字段。"""
    with database() as db:
        row = db.execute(TASK_SELECT + " WHERE t.id = ?", (player_id, task_id)).fetchone()
    if row is None:
        raise HTTPException(404, "任务不存在")
    return task_value(row)


def place_records(task):
    """同一地点按 GCJ-02 坐标保留六位小数归组，成功记录按 ID 倒序展示。

    返回昵称、咒语和时间等公共字段，数据库中的实际语音转写不在此接口公开。
    """
    with database() as db:
        rows = db.execute("""
            SELECT c.id, c.task_id, c.player_id, p.nickname, c.created_at, t.spell, t.place_name,
                   a.version AS avatar_version
            FROM checkins c JOIN players p ON p.id = c.player_id JOIN tasks t ON t.id = c.task_id
            LEFT JOIN avatars a ON a.player_id = c.player_id
            WHERE ROUND(t.latitude, 6) = ROUND(?, 6) AND ROUND(t.longitude, 6) = ROUND(?, 6)
            ORDER BY c.id DESC
        """, (task["latitude"], task["longitude"])).fetchall()
    return [{key: row[key] for key in ("id", "task_id", "player_id", "nickname", "created_at", "spell", "place_name")}
            | {"avatar_url": avatar_url(row["player_id"], row["avatar_version"]) if row["avatar_version"] else ""}
            for row in rows]


@app.get("/api/health")
def health():
    """轻量健康检查，便于区分游戏 API、微信身份模式及任务完成规则。"""
    return {"ok": True, "identity_mode": "wechat", "completion_rule": "success_limit"}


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
    """在任务写入前调用 msgSecCheck 2.0，论坛发布场景为 scene=3。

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
        raise HTTPException(400, "咒语未通过微信内容安全检测，请修改后再试")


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
            nickname = f"玩家{player_id}"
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
        records = player_records(db, player["id"], before)
    return {**player, "avatar_url": avatar_url(player["id"], avatar["version"]) if avatar else "",
            "published_count": published, **records}


@app.get("/api/rankings")
def rankings(player=Depends(current_player)):
    with database() as db:
        rows = ranking_rows(db, player["id"])
    values = [{"id": row["id"], "nickname": row["nickname"], "rank": row["rank"],
               "completed_count": row["completed_count"],
               "avatar_url": avatar_url(row["id"], row["version"]) if row["version"] else ""} for row in rows]
    return {"players": [value for value in values if value["rank"] <= RANK_LIMIT],
            "my_rank": next((value for value in values if value["id"] == player["id"]), None),
            "total_count": rows[0]["total_count"] if rows else 0, "limit": RANK_LIMIT}


def avatar_url(player_id, version):
    """固定头像接口附带显示版本触发图片更新，数据库始终覆盖同一条头像记录。"""
    return f"/api/players/{player_id}/avatar?version={version}"


def avatar_image(raw):
    """解码真实图片、校正 EXIF 方向，再转为不携带原照片元信息的 JPEG。

    接受 JPEG / PNG / WebP，拒绝无法解码内容和异常大像素图片。
    微信原生选择器负责组件内置内容安全检测，此处负责服务端图片格式处理。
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
def player_avatar(player_id: ResourceId):
    """公开展示选定的头像图片，避免 MIME 嗅探与 HTTP 缓存导致错误格式或旧头像。"""
    with database() as db:
        avatar = db.execute("SELECT image FROM avatars WHERE player_id = ?", (player_id,)).fetchone()
    if avatar is None:
        raise HTTPException(404, "玩家尚未设置头像")
    return Response(content=avatar["image"], media_type="image/jpeg",
                    headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


@app.patch("/api/me")
def rename(body: Nickname, player=Depends(current_player)):
    """保存本人昵称，头像和会话保持不变；原生昵称填写组件在前端提供便捷输入。"""
    if not body.nickname:
        raise HTTPException(422, "昵称不能为空")
    with database() as db:
        db.execute("UPDATE players SET nickname = ? WHERE id = ?", (body.nickname, player["id"]))
    return {"id": player["id"], "nickname": body.nickname}


@app.get("/api/tasks")
def list_tasks(player=Depends(optional_player)):
    """公开返回完整任务列表，距离与状态排序、可见批次由客户端处理。"""
    with database() as db:
        rows = db.execute(TASK_SELECT + " ORDER BY t.id DESC", (player["id"] if player else None,)).fetchall()
    return {"tasks": [task_value(row) for row in rows]}


@app.post("/api/tasks", status_code=201)
def create_task(body: TaskInput, player=Depends(current_player)):
    """先检测咒语，再建立公开任务；未指定任务接收者，任何玩家都可挑战。"""
    check_spell(body.spell, player["id"])
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        created_at = now()
        if body.deadline and body.deadline <= datetime.fromisoformat(created_at):
            raise HTTPException(422, "截止时间已到，请重新选择未来的截止时间")
        task_id = db.execute("""
            INSERT INTO tasks(creator_id, place_name, address, latitude, longitude, spell, created_at,
                              radius, max_success_count, deadline)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (player["id"], body.place_name, body.address, body.latitude, body.longitude, body.spell, created_at,
              body.radius, body.max_success_count, body.deadline.isoformat() if body.deadline else None)).lastrowid
    return find_task(task_id, player["id"])


@app.get("/api/tasks/{task_id}")
def task_detail(task_id: ResourceId, player=Depends(optional_player)):
    """任务详情与同地点成功记录在同一个响应中返回，减少页面额外网络请求。"""
    task = find_task(task_id, player["id"] if player else None)
    return {"task": task, "records": place_records(task)}


@app.patch("/api/tasks/{task_id}")
def edit_task(task_id: ResourceId, body: TaskUpdate, player=Depends(current_player)):
    """发布者编辑未结束任务；版本检查在内容检测前与数据库写入时各执行一次。"""
    task = find_task(task_id)
    if task["creator_id"] != player["id"]:
        raise HTTPException(403, "当前玩家无法编辑这项任务")
    if task["status"] != "open" or task["version"] != body.version or task["success_count"]:
        raise HTTPException(409, "任务已有成功记录、已更新或结束，请重新加载")
    check_spell(body.spell, player["id"])
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        updated_at = now()
        if body.deadline and body.deadline <= datetime.fromisoformat(updated_at):
            raise HTTPException(422, "截止时间已到，请重新选择未来的截止时间")
        # 内容检测期间他人可能完成或编辑任务，条件 UPDATE 再确认状态和版本。
        updated = db.execute("""
            UPDATE tasks SET place_name = ?, address = ?, latitude = ?, longitude = ?, spell = ?,
                radius = ?, max_success_count = ?, deadline = ?, version = version + 1
            WHERE id = ? AND creator_id = ? AND closed_at IS NULL AND version = ?
                AND (deadline IS NULL OR deadline > ?)
                AND NOT EXISTS (SELECT 1 FROM checkins WHERE task_id = tasks.id)
        """, (body.place_name, body.address, body.latitude, body.longitude, body.spell,
              body.radius, body.max_success_count, body.deadline.isoformat() if body.deadline else None,
              task_id, player["id"], body.version, updated_at))
        if updated.rowcount != 1:
            raise HTTPException(409, "任务已更新或结束，请重新加载后再编辑")
    return find_task(task_id, player["id"])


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


def complete_task(task, player, transcript, reason):
    """写事务内复核版本、截止时间、剩余名额与个人记录，达到上限后结束任务。

    语音推理在事务外进行；BEGIN IMMEDIATE 将名额检查和记录写入串行化，
    成功打卡不递增内容版本，其他玩家可继续使用同一版本争取剩余名额。
    """
    task_id = task["id"]
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        current = db.execute(TASK_SELECT + " WHERE t.id = ?", (player["id"], task_id)).fetchone()
        if current is None or current["version"] != task["version"] or task_value(current)["status"] != "open":
            raise HTTPException(409, "任务已更新或结束，请刷新后再打卡")
        if current["my_checkin_at"]:
            raise HTTPException(409, "你已完成这项任务，每名玩家可成功一次")
        if current["success_count"] >= current["max_success_count"]:
            raise HTTPException(409, "任务成功名额已满")
        completed_at = now()
        record_id = db.execute("""
            INSERT INTO checkins(task_id, player_id, transcript, reason, created_at) VALUES (?, ?, ?, ?, ?)
        """, (task_id, player["id"], transcript, reason, completed_at)).lastrowid
        if current["success_count"] + 1 == current["max_success_count"]:
            db.execute("UPDATE tasks SET closed_at = ? WHERE id = ?", (completed_at, task_id))
    return {"id": record_id, "task_id": task_id, "player_id": player["id"],
            "nickname": player["nickname"], "created_at": completed_at}


@app.post("/api/tasks/{task_id}/checkins")
def checkin(task_id: ResourceId, response: Response, file: UploadFile = File(...), latitude: float = Form(...),
            longitude: float = Form(...), accuracy: float = Form(...), version: int = Form(..., ge=1, le=9007199254740991),
            player=Depends(current_player)):
    """打卡完整链路：身份 → 任务状态/版本 → 位置 → 音频 → 语音核对 → 原子完成。

    最终响应携带新任务和地点记录；原始录音不建立持久档案，成功转写与说明保存在
    checkins 中。阶段耗时放在 Server-Timing，供客户端外的性能诊断使用。
    """
    task = find_task(task_id, player["id"])
    if task["status"] != "open":
        raise HTTPException(409, "这项任务已经结束")
    if task["my_checkin_at"]:
        raise HTTPException(409, "你已完成这项任务，每名玩家可成功一次")
    if task["version"] != version:
        raise HTTPException(409, "任务已更新，请刷新后再打卡")
    assess_position(latitude, longitude, accuracy, task)
    raw = file.file.read(MAX_UPLOAD_BYTES + 1)
    if not raw or len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(400, "录音为空或过大，请重新录制")
    started = perf_counter()
    transcript, reason = verify_audio(raw, task["spell"])
    verified_at = perf_counter()
    record = complete_task(task, player, transcript, reason)
    completed_task = find_task(task_id, player["id"])
    records = place_records(completed_task)
    response.headers["Server-Timing"] = f"verify;dur={(verified_at - started) * 1000:.1f}, database;dur={(perf_counter() - verified_at) * 1000:.1f}"
    return {"record": record, "task": completed_task, "records": records}
