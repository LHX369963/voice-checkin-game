# AI-created: company=OpenAI; model=unknown; agent=Codex; date=2026-10-26
"""经真实语音 API 验证解码、推理和规则契约；模型与 FFmpeg 使用替身。"""
import json
import subprocess
import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from unittest.mock import Mock, patch

import numpy as np
from fastapi.testclient import TestClient
from fastapi import HTTPException
import speech
import audio


class SpeechApiTests(unittest.TestCase):
    def setUp(self):
        self.transcriber = Mock(return_value={"text": "芝麻开门"})
        decoded = subprocess.CompletedProcess(["ffmpeg"], 0, np.zeros(16000, dtype="<f4").tobytes(), b"")
        self.decoder = Mock(return_value=decoded)
        self.metadata = {"streams": [{"codec_name": "mp3", "sample_rate": "16000", "channels": 1, "bit_rate": "24000"}],
                         "format": {"format_name": "mp3"}}
        self.probe = Mock(return_value=subprocess.CompletedProcess(["ffprobe"], 0, json.dumps(self.metadata).encode(), b""))
        def run(command, **kwargs):
            return (self.probe if command[0] == "ffprobe" else self.decoder)(command, **kwargs)
        for substitute in (patch.object(speech, "load_models"), patch.object(speech, "stt", self.transcriber),
                           patch.object(speech, "DEVICE", "cpu"), patch.object(speech, "judge_model", None),
                           patch.object(speech, "judge_tokenizer", None),
                           patch.object(audio.subprocess, "run", side_effect=run)):
            substitute.start()
            self.addCleanup(substitute.stop)
        self.client = TestClient(speech.app).__enter__()
        self.addCleanup(self.client.__exit__, None, None, None)
        self.transcriber.reset_mock()
        self.decoder.reset_mock()
        self.probe.reset_mock()

    def upload(self, raw=b"recorded-mp3"):
        return self.client.post("/v1/audio/transcriptions", files={"file": ("recording.mp3", raw, "audio/mpeg")})

    def test_transcription_uses_decoded_audio_and_reports_stages(self):
        self.transcriber.return_value = {"text": " 芝麻开门 "}
        response = self.upload()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"text": "芝麻开门"})
        self.assertIn("decode;dur=", response.headers["server-timing"])
        self.assertIn("stt;dur=", response.headers["server-timing"])
        inputs = self.transcriber.call_args.args[0]
        self.assertEqual(inputs["sampling_rate"], 16000)
        self.assertEqual(inputs["raw"].dtype, np.dtype("<f4"))
        self.assertEqual(len(inputs["raw"]), 16000)
        self.assertFalse(self.transcriber.call_args.kwargs["return_timestamps"])

    def test_long_recording_enables_whisper_timestamps(self):
        self.decoder.return_value.stdout = np.zeros(31 * 16000, dtype="<f4").tobytes()
        self.assertEqual(self.upload().status_code, 200)
        self.assertTrue(self.transcriber.call_args.kwargs["return_timestamps"])

    def test_recording_properties_are_verified_before_decoding(self):
        for changes in ({"codec_name": "pcm_s16le"}, {"sample_rate": "44100"}, {"channels": 2},
                        {"bit_rate": "128000"}, {"channels": True}, {"bit_rate": "N/A"}):
            with self.subTest(changes=changes):
                self.metadata['streams'][0] = {"codec_name": "mp3", "sample_rate": "16000", "channels": 1, "bit_rate": "24000", **changes}
                self.probe.return_value.stdout = json.dumps(self.metadata).encode()
                self.assertEqual(self.upload().status_code, 400)
                self.decoder.assert_not_called()
                self.transcriber.assert_not_called()
        self.metadata['format']['format_name'] = 'wav'
        self.probe.return_value.stdout = json.dumps(self.metadata).encode()
        self.assertEqual(self.upload().status_code, 400)

    def test_invalid_probe_payloads_never_reach_decoder(self):
        for raw in (b'not-json', b'null', b'[]', b'{}', b'{"streams":false,"format":{}}'):
            with self.subTest(raw=raw):
                self.probe.return_value.stdout = raw
                self.assertEqual(self.upload().status_code, 502)
                self.decoder.assert_not_called()

    def test_probe_errors_are_bounded_and_sanitized(self):
        self.probe.return_value.returncode = 1
        self.assertEqual(self.upload().status_code, 400)
        self.probe.return_value.returncode = 0
        for failure, status in ((subprocess.TimeoutExpired('private-command', 15), 504),
                                (FileNotFoundError('private-probe-path'), 503)):
            with self.subTest(status=status):
                self.probe.side_effect = failure
                response = self.upload()
                self.assertEqual(response.status_code, status)
                self.assertNotIn('private', response.text)
                self.decoder.assert_not_called()
                self.transcriber.assert_not_called()

    def test_empty_or_oversized_upload_never_decodes(self):
        self.assertEqual(self.upload(b"").status_code, 400)
        self.assertEqual(self.upload(b"x" * (speech.MAX_AUDIO_BYTES + 1)).status_code, 413)
        self.decoder.assert_not_called()
        self.probe.assert_not_called()
        self.transcriber.assert_not_called()

    def test_decoder_rejects_invalid_audio_before_inference(self):
        self.decoder.return_value.returncode = 1
        response = self.upload()
        self.assertEqual(response.status_code, 400)
        self.transcriber.assert_not_called()

    def test_decoder_failures_are_sanitized_and_retryable(self):
        for failure, status in ((subprocess.TimeoutExpired("private-command", 15), 504),
                                (FileNotFoundError("private-ffmpeg-path"), 503)):
            with self.subTest(status=status):
                self.decoder.side_effect = failure
                response = self.upload()
                self.assertEqual(response.status_code, status)
                self.assertNotIn("private", response.text)
                self.transcriber.assert_not_called()

    def test_invalid_decoded_samples_do_not_reach_model(self):
        for data in (b"x", np.array([float("nan")], dtype="<f4").tobytes()):
            with self.subTest(data=data):
                self.decoder.return_value.stdout = data
                self.assertEqual(self.upload().status_code, 502)
                self.transcriber.assert_not_called()

    def test_inference_failure_does_not_prevent_next_transcription(self):
        self.transcriber.side_effect = [RuntimeError("private-model-state"), {"text": "芝麻开门"}]
        failed = self.upload()
        self.assertEqual(failed.status_code, 503)
        self.assertNotIn("private", failed.text)
        self.assertEqual(self.upload().json(), {"text": "芝麻开门"})

    def test_malformed_or_empty_transcripts_are_rejected(self):
        for output, status in ((None, 502), ([], 502), ({}, 502), ({"text": 1}, 502),
                               ({"text": "  "}, 400), ({"text": "字" * 501}, 400)):
            with self.subTest(output=output):
                self.transcriber.return_value = output
                self.assertEqual(self.upload().status_code, status)

    def test_health_remains_responsive_during_inference(self):
        entered, release = Event(), Event()
        def transcribe(*args, **kwargs):
            entered.set()
            if not release.wait(timeout=10):
                raise RuntimeError("test inference was not released")
            return {"text": "芝麻开门"}
        self.transcriber.side_effect = transcribe
        with ThreadPoolExecutor(max_workers=2) as pool:
            pending = pool.submit(self.upload)
            try:
                self.assertTrue(entered.wait(timeout=3))
                response = pool.submit(self.client.get, "/health").result(timeout=2)
                self.assertEqual(response.status_code, 200)
                self.assertTrue(response.json()["ok"])
            finally:
                release.set()
                self.assertEqual(pending.result(timeout=5).status_code, 200)

    def test_text_and_phonetic_rules_accept_same_order_readings(self):
        for spell, transcript, source in (("ＡBC", "abc!", "exact"),
                                           ("芝麻开门", "纸马开门", "phonetic"),
                                           ("123", "一二三", "phonetic")):
            with self.subTest(spell=spell):
                response = self.client.post("/judge", data={"spell": spell, "transcript": transcript})
                self.assertEqual(response.status_code, 200)
                self.assertEqual((response.json()["match"], response.json()["source"]), (True, source))

    def test_unreadable_input_is_rejected_before_model(self):
        with patch.object(speech, "model_judge") as model:
            for spell, transcript in (("!!!", "芝麻开门"), ("芝麻开门", "   ")):
                response = self.client.post("/judge", data={"spell": spell, "transcript": transcript})
                self.assertEqual(response.status_code, 422)
            model.assert_not_called()

    def test_invalid_model_scores_never_become_trusted_verdicts(self):
        with patch.object(speech, "judge_model", object()), patch.object(speech, "judge_tokenizer", object()), patch("builtins.print"):
            for score in (float("nan"), float("inf"), -0.1, 1.1, True):
                with self.subTest(score=score), patch.object(speech, "model_judge", return_value=score):
                    response = self.client.post("/judge", data={"spell": "芝麻开门", "transcript": "门开麻芝"})
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.json()["source"], "fallback")

    def test_model_unavailable_is_explicitly_diagnostic(self):
        response = self.client.post("/judge", data={"spell": "芝麻开门", "transcript": "门开麻芝"})
        self.assertEqual(response.json()["source"], "fallback")
        self.assertFalse(response.json()["match"])

    def test_excessive_content_length_returns_413(self):
        response = self.client.post("/judge", content=b"", headers={"content-length": "9" * 5000})
        self.assertEqual(response.status_code, 413)

    def test_model_startup_failure_prevents_ready_service(self):
        with patch.object(speech, "load_models", side_effect=RuntimeError("test startup")):
            with self.assertRaisesRegex(RuntimeError, "test startup"), TestClient(speech.app):
                pass

    def test_missing_audio_tool_stops_startup_before_model_loading(self):
        with patch.object(audio.subprocess, 'run', side_effect=FileNotFoundError('private-path')), \
                patch.object(speech, 'load_models') as loader:
            with self.assertRaises(HTTPException) as error, TestClient(speech.app):
                pass
            self.assertEqual(error.exception.status_code, 503)
            self.assertNotIn('private', error.exception.detail)
            loader.assert_not_called()


    def test_spell_duration_limit_accepts_within_bound_and_rejects_overlong_audio(self):
        self.assertEqual(audio.recording_limit_seconds("开门"), 5)
        self.assertEqual(audio.recording_limit_seconds("北京理工大学良乡校区东区"), 12)
        self.assertEqual(audio.recording_limit_seconds("字" * 25), 20)
        self.decoder.return_value.stdout = np.zeros(6 * 16000, dtype="<f4").tobytes()
        ok = self.client.post("/v1/audio/transcriptions", data={"max_seconds": "5"},
                              files={"file": ("recording.mp3", b"recorded-mp3", "audio/mpeg")})
        self.assertEqual(ok.status_code, 200)
        self.decoder.return_value.stdout = np.zeros(7 * 16000, dtype="<f4").tobytes()
        over = self.client.post("/v1/audio/transcriptions", data={"max_seconds": "5"},
                                files={"file": ("recording.mp3", b"recorded-mp3", "audio/mpeg")})
        self.assertEqual(over.status_code, 400)
        self.transcriber.assert_called_once()


if __name__ == "__main__":
    unittest.main()
