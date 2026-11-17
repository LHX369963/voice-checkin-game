# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""游戏与语音服务的 HTTP 契约；所有必需验证通过后才返回可保存的结果。"""
import httpx
from fastapi import HTTPException
from audio import recording_limit_seconds


def verify_audio(raw, spell, speech_url):
    max_seconds = recording_limit_seconds(spell)
    try:
        with httpx.Client(base_url=speech_url, timeout=60, trust_env=False) as speech:
            response = speech.post("/v1/audio/transcriptions",
                                   data={"max_seconds": str(max_seconds)},
                                   files={"file": ("recording.mp3", raw, "audio/mpeg")})
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict) or not isinstance(payload.get("text"), str):
                raise HTTPException(502, "语音转写服务返回格式异常，请重试")
            transcript = payload["text"].strip()
            if not transcript:
                raise HTTPException(400, "没有识别到清晰人声，请重新念咒")
            if len(transcript) > 500:
                raise HTTPException(400, "录音内容过长，请缩短后重新念咒")
            response = speech.post("/judge", data={"spell": spell, "transcript": transcript})
            response.raise_for_status()
            result = response.json()
        if not isinstance(result, dict):
            raise HTTPException(502, "语音核对服务返回格式异常，请重试")
        if result.get("source") not in ("exact", "phonetic", "model") or type(result.get("match")) is not bool:
            raise HTTPException(503, "语音核对模型暂不可用，请稍后重试")
        reason = result.get("reason", "咒语匹配" if result["match"] else "请重新念咒")
        if not isinstance(reason, str) or not reason.strip() or len(reason) > 500:
            raise HTTPException(502, "语音核对服务返回格式异常，请重试")
        if not result["match"]:
            raise HTTPException(400, f"咒语未匹配：{reason}")
        return transcript, reason
    except httpx.TimeoutException:
        raise HTTPException(504, "语音识别超时，请重试") from None
    except httpx.HTTPStatusError as error:
        status, detail = {
            400: (400, "录音无法识别或格式不符合要求，请重新录制"),
            413: (413, "录音过大，请缩短后重试"),
            429: (503, "语音服务繁忙，请稍后重试"),
            503: (503, "语音服务暂不可用，请稍后重试"),
            504: (504, "语音识别超时，请重试"),
        }.get(error.response.status_code, (502, "语音服务返回异常，请在设置中检查基础验证"))
        raise HTTPException(status, detail) from None
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "语音服务返回异常，请在设置中检查基础验证") from None
