# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
"""公开声控打卡任务；微信登录，首位成功者完成任务。"""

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
from uuid import uuid4

import httpx
from fastapi import FastAPI, Depends, File, Form, Header, HTTPException, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from PIL import Image, ImageOps, UnidentifiedImageError

DATABASE = os.getenv("GAME_DATABASE", "/opt/voice-checkin-game/data/game.sqlite")
SPEECH_URL = os.getenv("SPEECH_URL", "http://127.0.0.1:18181").rstrip("/")
WECHAT_APP_ID = os.getenv("WECHAT_APP_ID", "")
WECHAT_APP_SECRET = os.getenv("WECHAT_APP_SECRET", "")
MAX_UPLOAD_BYTES = 2 * 1024 * 1024
_wechat_access_token = ""
_wechat_token_expires_at = 0
_wechat_token_lock = Lock()
# 微信服务端接口的请求地址包含凭证，禁止输出 HTTP 客户端请求日志。
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)


@contextmanager
def database():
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
        db.executescript("""
            CREATE TABLE IF NOT EXISTS players (
                id INTEGER PRIMARY KEY,
                nickname TEXT NOT NULL,
                token TEXT NOT NULL UNIQUE,
                openid TEXT NOT NULL UNIQUE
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
                version INTEGER NOT NULL DEFAULT 1
            );
            CREATE TABLE IF NOT EXISTS checkins (
                id INTEGER PRIMARY KEY,
                task_id INTEGER NOT NULL UNIQUE REFERENCES tasks(id),
                player_id INTEGER NOT NULL REFERENCES players(id),
                transcript TEXT NOT NULL,
                reason TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
        """)


@asynccontextmanager
async def lifespan(app):
    init_database()
    yield


app = FastAPI(title="BIT 声控打卡", lifespan=lifespan)


@app.middleware("http")
async def limit_body(request: Request, call_next):
    length = request.headers.get("content-length", "0")
    if not length.isdecimal():
        return JSONResponse(status_code=400, content={"detail": "请求长度无效"})
    if int(length) > MAX_UPLOAD_BYTES:
        return JSONResponse(status_code=413, content={"detail": "请求超过 2 MB 限制"})
    started = perf_counter()
    response = await call_next(request)
    timing = response.headers.get("Server-Timing", "")
    response.headers["Server-Timing"] = (timing + ", " if timing else "") + f"total;dur={(perf_counter() - started) * 1000:.1f}"
    return response


def now():
    return datetime.now(timezone.utc).isoformat()


def current_player(authorization: str | None = Header(default=None)):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "请先通过微信登录")
    with database() as db:
        row = db.execute("SELECT id, nickname FROM players WHERE token = ?", (authorization[7:],)).fetchone()
    if row is None:
        raise HTTPException(401, "登录状态已失效，请重新登录")
    return dict(row)


class Nickname(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    nickname: str = Field(default="", max_length=20)


class LoginInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    code: str = Field(min_length=1, max_length=256)


class TaskInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    place_name: str = Field(min_length=1, max_length=100)
    address: str = Field(default="", max_length=300)
    latitude: float = Field(ge=-90, le=90, allow_inf_nan=False)
    longitude: float = Field(ge=-180, le=180, allow_inf_nan=False)
    spell: str = Field(min_length=1, max_length=20)

    @field_validator("spell")
    @classmethod
    def spoken_text(cls, value):
        if not any(character.isalnum() for character in value):
            raise ValueError("咒语需要包含可朗读的文字")
        return value


class TaskUpdate(TaskInput):
    version: int = Field(ge=1)


TASK_SELECT = """
    SELECT t.*, p.nickname AS creator_name, c.player_id AS winner_id,
           w.nickname AS winner_name, a.version AS creator_avatar_version
    FROM tasks t JOIN players p ON p.id = t.creator_id
    LEFT JOIN avatars a ON a.player_id = t.creator_id
    LEFT JOIN checkins c ON c.task_id = t.id
    LEFT JOIN players w ON w.id = c.player_id
"""


def task_value(row):
    return {"id": row["id"], "creator_id": row["creator_id"], "creator_name": row["creator_name"],
            "creator_avatar_url": avatar_url(row["creator_id"], row["creator_avatar_version"]) if row["creator_avatar_version"] else "",
            "place_name": row["place_name"], "address": row["address"],
            "latitude": row["latitude"], "longitude": row["longitude"], "spell": row["spell"],
            "created_at": row["created_at"], "closed_at": row["closed_at"], "version": row["version"],
            "status": "completed" if row["closed_at"] else "open",
            "winner_id": row["winner_id"], "winner_name": row["winner_name"]}


def find_task(task_id):
    with database() as db:
        row = db.execute(TASK_SELECT + " WHERE t.id = ?", (task_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "任务不存在")
    return task_value(row)


def place_records(task):
    with database() as db:
        rows = db.execute("""
            SELECT c.id, c.task_id, c.player_id, p.nickname, c.created_at, t.spell, t.place_name
            FROM checkins c JOIN players p ON p.id = c.player_id JOIN tasks t ON t.id = c.task_id
            WHERE ROUND(t.latitude, 6) = ROUND(?, 6) AND ROUND(t.longitude, 6) = ROUND(?, 6)
            ORDER BY c.id DESC
        """, (task["latitude"], task["longitude"])).fetchall()
    return [dict(row) for row in rows]


@app.get("/api/health")
def health():
    return {"ok": True, "identity_mode": "wechat", "completion_rule": "first_success"}


def exchange_wechat_code(code):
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
    openid = exchange_wechat_code(body.code)
    with database() as db:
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
def me(player=Depends(current_player)):
    with database() as db:
        avatar = db.execute("SELECT version FROM avatars WHERE player_id = ?", (player["id"],)).fetchone()
        published = db.execute("SELECT COUNT(*) FROM tasks WHERE creator_id = ?", (player["id"],)).fetchone()[0]
        records = db.execute("""
            SELECT c.id, c.task_id, t.place_name, t.spell, c.created_at
            FROM checkins c JOIN tasks t ON t.id = c.task_id
            WHERE c.player_id = ? ORDER BY c.id DESC
        """, (player["id"],)).fetchall()
    return {**player, "avatar_url": avatar_url(player["id"], avatar["version"]) if avatar else "",
            "published_count": published, "completed_count": len(records),
            "records": [dict(row) for row in records]}


def avatar_url(player_id, version):
    return f"/api/players/{player_id}/avatar?version={version}"


def avatar_image(raw):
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
def player_avatar(player_id: int):
    with database() as db:
        avatar = db.execute("SELECT image FROM avatars WHERE player_id = ?", (player_id,)).fetchone()
    if avatar is None:
        raise HTTPException(404, "玩家尚未设置头像")
    return Response(content=avatar["image"], media_type="image/jpeg",
                    headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


@app.patch("/api/me")
def rename(body: Nickname, player=Depends(current_player)):
    if not body.nickname:
        raise HTTPException(422, "昵称不能为空")
    with database() as db:
        db.execute("UPDATE players SET nickname = ? WHERE id = ?", (body.nickname, player["id"]))
    return {"id": player["id"], "nickname": body.nickname}


@app.get("/api/tasks")
def list_tasks():
    with database() as db:
        rows = db.execute(TASK_SELECT + " ORDER BY t.id DESC").fetchall()
    return {"tasks": [task_value(row) for row in rows]}


@app.post("/api/tasks", status_code=201)
def create_task(body: TaskInput, player=Depends(current_player)):
    check_spell(body.spell, player["id"])
    with database() as db:
        task_id = db.execute("""
            INSERT INTO tasks(creator_id, place_name, address, latitude, longitude, spell, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (player["id"], body.place_name, body.address, body.latitude, body.longitude, body.spell, now())).lastrowid
    return find_task(task_id)


@app.get("/api/tasks/{task_id}")
def task_detail(task_id: int):
    task = find_task(task_id)
    return {"task": task, "records": place_records(task)}


@app.patch("/api/tasks/{task_id}")
def edit_task(task_id: int, body: TaskUpdate, player=Depends(current_player)):
    task = find_task(task_id)
    if task["creator_id"] != player["id"]:
        raise HTTPException(403, "当前玩家无法编辑这项任务")
    if task["status"] != "open" or task["version"] != body.version:
        raise HTTPException(409, "任务已更新或结束，请重新加载后再编辑")
    check_spell(body.spell, player["id"])
    with database() as db:
        updated = db.execute("""
            UPDATE tasks SET place_name = ?, address = ?, latitude = ?, longitude = ?, spell = ?, version = version + 1
            WHERE id = ? AND creator_id = ? AND closed_at IS NULL AND version = ?
        """, (body.place_name, body.address, body.latitude, body.longitude, body.spell,
              task_id, player["id"], body.version))
        if updated.rowcount != 1:
            raise HTTPException(409, "任务已更新或结束，请重新加载后再编辑")
    return find_task(task_id)


def assess_position(latitude, longitude, accuracy, task):
    if not all(math.isfinite(number) for number in (latitude, longitude, accuracy)) or accuracy <= 0:
        raise HTTPException(422, "未提供有效定位精度，请重新定位")
    if abs(latitude) > 90 or abs(longitude) > 180:
        raise HTTPException(422, "定位坐标无效")
    lat1, lat2 = math.radians(latitude), math.radians(task["latitude"])
    delta_lat = lat2 - lat1
    delta_lon = math.radians(task["longitude"] - longitude)
    haversine = math.sin(delta_lat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(delta_lon / 2) ** 2
    distance = 2 * 6371008.8 * math.asin(math.sqrt(min(1, max(0, haversine))))
    if distance > accuracy + 10:
        raise HTTPException(400, "尚未到达任务地点，请靠近后再打卡")


def verify_audio(raw, spell):
    try:
        with httpx.Client(base_url=SPEECH_URL, timeout=60, trust_env=False) as speech:
            response = speech.post("/v1/audio/transcriptions", files={"file": ("recording.mp3", raw, "audio/mpeg")})
            response.raise_for_status()
            transcript = response.json()["text"].strip()
            if not transcript:
                raise HTTPException(400, "没有识别到清晰人声，请重新念咒")
            response = speech.post("/judge", data={"spell": spell, "transcript": transcript})
            response.raise_for_status()
            result = response.json()
        if result.get("source") not in ("exact", "phonetic", "model") or type(result.get("match")) is not bool:
            raise HTTPException(503, "语音核对模型暂不可用，请稍后重试")
        if not result["match"]:
            raise HTTPException(400, f"咒语未匹配：{result.get('reason', '请重新念咒')}")
        return transcript, str(result.get("reason", "咒语匹配"))
    except httpx.TimeoutException:
        raise HTTPException(504, "语音识别超时，请重试") from None
    except (httpx.HTTPError, KeyError, ValueError):
        raise HTTPException(502, "语音服务返回异常，请在设置中检查基础验证") from None


def complete_task(task, player, transcript, reason):
    task_id = task["id"]
    completed_at = now()
    with database() as db:
        updated = db.execute("UPDATE tasks SET closed_at = ? WHERE id = ? AND closed_at IS NULL AND version = ?",
                             (completed_at, task_id, task["version"]))
        if updated.rowcount != 1:
            raise HTTPException(409, "任务已更新或结束，请刷新后再打卡")
        record_id = db.execute("""
            INSERT INTO checkins(task_id, player_id, transcript, reason, created_at) VALUES (?, ?, ?, ?, ?)
        """, (task_id, player["id"], transcript, reason, completed_at)).lastrowid
    return {"id": record_id, "task_id": task_id, "player_id": player["id"],
            "nickname": player["nickname"], "created_at": completed_at}


@app.post("/api/tasks/{task_id}/checkins")
def checkin(task_id: int, response: Response, file: UploadFile = File(...), latitude: float = Form(...),
            longitude: float = Form(...), accuracy: float = Form(...), version: int = Form(..., ge=1),
            player=Depends(current_player)):
    task = find_task(task_id)
    if task["status"] == "completed":
        raise HTTPException(409, "这项任务已经结束")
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
    completed_task = find_task(task_id)
    records = place_records(completed_task)
    response.headers["Server-Timing"] = f"verify;dur={(verified_at - started) * 1000:.1f}, database;dur={(perf_counter() - verified_at) * 1000:.1f}"
    return {"record": record, "task": completed_task, "records": records}
