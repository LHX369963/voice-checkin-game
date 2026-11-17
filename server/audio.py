# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""录音属性校验与有界内存解码；不保存上传文件，不加载识别模型。"""
import json
import subprocess

import numpy as np
from fastapi import HTTPException

MAX_AUDIO_BYTES = 2 * 1024 * 1024
MAX_AUDIO_SECONDS = 60
MIN_AUDIO_SECONDS = 5
MAX_SPELL_LENGTH = 20


def recording_limit_seconds(spell: str) -> int:
    return min(MAX_SPELL_LENGTH, max(MIN_AUDIO_SECONDS, len((spell or "").strip())))


def run_audio_tool(command, raw):
    try:
        result = subprocess.run(command, input=raw, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=15)
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail="录音处理超时，请重新录制") from None
    except OSError:
        raise HTTPException(status_code=503, detail="录音处理服务暂不可用，请稍后重试") from None
    if result.returncode != 0:
        raise HTTPException(status_code=400, detail="录音格式无法解码，请重新录制")
    return result.stdout


def check_audio_tools():
    for name in ("ffmpeg", "ffprobe"):
        if not run_audio_tool([name, "-version"], b""):
            raise RuntimeError("录音处理程序未正常启动")


def decode_audio(raw, max_seconds=MAX_AUDIO_SECONDS):
    if not raw:
        raise HTTPException(status_code=400, detail="录音为空")
    if len(raw) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="录音超过 2 MB 限制")
    probed = run_audio_tool([
        "ffprobe", "-v", "error", "-select_streams", "a",
        "-show_entries", "stream=codec_name,sample_rate,channels,bit_rate:format=format_name",
        "-of", "json", "-i", "pipe:0"
    ], raw)
    try:
        metadata = json.loads(probed)
    except (ValueError, TypeError):
        raise HTTPException(status_code=502, detail="录音格式检测响应无效，请重试") from None
    if (not isinstance(metadata, dict) or not isinstance(metadata.get("streams"), list)
            or not isinstance(metadata.get("format"), dict)):
        raise HTTPException(status_code=502, detail="录音格式检测响应无效，请重试")
    streams = metadata["streams"]
    stream = streams[0] if len(streams) == 1 and isinstance(streams[0], dict) else {}
    if (metadata["format"].get("format_name") != "mp3" or stream.get("codec_name") != "mp3"
            or str(stream.get("sample_rate")) != "16000" or type(stream.get("channels")) is not int
            or stream["channels"] != 1 or str(stream.get("bit_rate")) != "24000"):
        raise HTTPException(status_code=400, detail="录音须为 16 kHz 单声道、24 kbps MP3，请重新录制")
    decode_window = MAX_AUDIO_SECONDS if max_seconds >= MAX_AUDIO_SECONDS else min(MAX_AUDIO_SECONDS, max_seconds + 2)
    decoded = run_audio_tool([
        "ffmpeg", "-nostdin", "-loglevel", "error", "-f", "mp3", "-i", "pipe:0",
        "-t", str(decode_window), "-ar", "16000", "-ac", "1", "-f", "f32le", "pipe:1"
    ], raw)
    if not decoded:
        raise HTTPException(status_code=400, detail="录音格式无法解码，请重新录制")
    try:
        audio = np.frombuffer(decoded, dtype="<f4").copy()
    except ValueError:
        raise HTTPException(status_code=502, detail="录音解码结果无效，请重试") from None
    if not np.isfinite(audio).all():
        raise HTTPException(status_code=502, detail="录音解码结果无效，请重试")
    if max_seconds < MAX_AUDIO_SECONDS and len(audio) > (max_seconds + 1) * 16000:
        raise HTTPException(status_code=400, detail=f"录音超过 {max_seconds} 秒上限，请重新录制")
    return audio
