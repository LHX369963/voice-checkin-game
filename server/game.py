# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-14
"""公开声控打卡任务；开发玩家身份，首位成功者完成任务。"""

import math
import os
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

import httpx
from fastapi import FastAPI, Depends, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

DATABASE = os.getenv("GAME_DATABASE", "/opt/voice-checkin-game/data/game.sqlite")
SPEECH_URL = os.getenv("SPEECH_URL", "http://127.0.0.1:18181").rstrip("/")
MAX_AUDIO_BYTES = 2 * 1024 * 1024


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
                token TEXT NOT NULL UNIQUE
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
                closed_at TEXT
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
    if int(length) > MAX_AUDIO_BYTES:
        return JSONResponse(status_code=413, content={"detail": "请求超过 2 MB 限制"})
    return await call_next(request)


def now():
    return datetime.now(timezone.utc).isoformat()


def current_player(authorization: str | None = Header(default=None)):
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "请先创建玩家身份")
    with database() as db:
        row = db.execute("SELECT id, nickname FROM players WHERE token = ?", (authorization[7:],)).fetchone()
    if row is None:
        raise HTTPException(401, "玩家身份已失效，请在“我的”重新创建身份")
    return dict(row)


class Nickname(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    nickname: str = Field(default="", max_length=20)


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


TASK_SELECT = """
    SELECT t.*, p.nickname AS creator_name, c.player_id AS winner_id,
           w.nickname AS winner_name
    FROM tasks t JOIN players p ON p.id = t.creator_id
    LEFT JOIN checkins c ON c.task_id = t.id
    LEFT JOIN players w ON w.id = c.player_id
"""


def task_value(row):
    return {"id": row["id"], "creator_id": row["creator_id"], "creator_name": row["creator_name"],
            "place_name": row["place_name"], "address": row["address"],
            "latitude": row["latitude"], "longitude": row["longitude"], "spell": row["spell"],
            "created_at": row["created_at"], "closed_at": row["closed_at"],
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
    return {"ok": True, "identity_mode": "development", "completion_rule": "first_success"}


@app.post("/api/players", status_code=201)
def create_player(body: Nickname):
    token = uuid4().hex
    with database() as db:
        player_id = db.execute("INSERT INTO players(nickname, token) VALUES (?, ?)", (body.nickname, token)).lastrowid
        nickname = body.nickname or f"玩家{player_id}"
        db.execute("UPDATE players SET nickname = ? WHERE id = ?", (nickname, player_id))
    return {"id": player_id, "nickname": nickname, "token": token}


@app.get("/api/me")
def me(player=Depends(current_player)):
    with database() as db:
        published = db.execute("SELECT COUNT(*) FROM tasks WHERE creator_id = ?", (player["id"],)).fetchone()[0]
        records = db.execute("""
            SELECT c.id, c.task_id, t.place_name, t.spell, c.created_at
            FROM checkins c JOIN tasks t ON t.id = c.task_id
            WHERE c.player_id = ? ORDER BY c.id DESC
        """, (player["id"],)).fetchall()
    return {**player, "published_count": published, "completed_count": len(records),
            "records": [dict(row) for row in records]}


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
        if result.get("source") not in ("exact", "model") or type(result.get("match")) is not bool:
            raise HTTPException(503, "语音核对模型暂不可用，请稍后重试")
        if not result["match"]:
            raise HTTPException(400, f"咒语未匹配：{result.get('reason', '请重新念咒')}")
        return transcript, str(result.get("reason", "咒语匹配"))
    except httpx.TimeoutException:
        raise HTTPException(504, "语音识别超时，请重试") from None
    except (httpx.HTTPError, KeyError, ValueError):
        raise HTTPException(502, "语音服务返回异常，请在设置中检查基础验证") from None


def complete_task(task_id, player, transcript, reason):
    completed_at = now()
    with database() as db:
        updated = db.execute("UPDATE tasks SET closed_at = ? WHERE id = ? AND closed_at IS NULL", (completed_at, task_id))
        if updated.rowcount != 1:
            raise HTTPException(409, "这项任务已被其他玩家完成")
        record_id = db.execute("""
            INSERT INTO checkins(task_id, player_id, transcript, reason, created_at) VALUES (?, ?, ?, ?, ?)
        """, (task_id, player["id"], transcript, reason, completed_at)).lastrowid
    return {"id": record_id, "task_id": task_id, "player_id": player["id"],
            "nickname": player["nickname"], "created_at": completed_at}


@app.post("/api/tasks/{task_id}/checkins")
def checkin(task_id: int, file: UploadFile = File(...), latitude: float = Form(...),
            longitude: float = Form(...), accuracy: float = Form(...), player=Depends(current_player)):
    task = find_task(task_id)
    if task["status"] == "completed":
        raise HTTPException(409, "这项任务已经结束")
    assess_position(latitude, longitude, accuracy, task)
    raw = file.file.read(MAX_AUDIO_BYTES + 1)
    if not raw or len(raw) > MAX_AUDIO_BYTES:
        raise HTTPException(400, "录音为空或过大，请重新录制")
    transcript, reason = verify_audio(raw, task["spell"])
    record = complete_task(task_id, player, transcript, reason)
    return {"record": record, "task": find_task(task_id)}
