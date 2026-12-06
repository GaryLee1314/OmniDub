import asyncio
import json
import os
from contextlib import suppress
from pathlib import Path
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from google import genai
from google.genai import types

from system_audio import SystemLoopbackCapturer, list_loopback_devices

# 项目根目录与静态资源目录
BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"

# 可选实时同传模型列表
SUPPORTED_MODELS = [
    {
        "id": "gemini-4-live-translate",
        "label": "Gemini 4 Live Translate（旗舰低延迟）",
    },
    {
        "id": "gemini-3.5-live-translate-preview",
        "label": "Gemini 3.5 Live Translate Preview",
    },
]

# 常用同传目标语言列表（BCP-47 代码）
TARGET_LANGUAGES = [
    {"code": "cmn-CN", "label": "简体中文 (cmn-CN)"},
    {"code": "en-US", "label": "English (en-US)"},
    {"code": "ja-JP", "label": "日本語 (ja-JP)"},
    {"code": "ko-KR", "label": "한국어 (ko-KR)"},
    {"code": "es-ES", "label": "Español (es-ES)"},
    {"code": "fr-FR", "label": "Français (fr-FR)"},
    {"code": "de-DE", "label": "Deutsch (de-DE)"},
]

app = FastAPI(title="OmniDub // Gemini 4 Live Translate 实时同传工作台")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def _get_env_api_key() -> str:
    """读取本地环境中的 Gemini API 密钥（去除首尾空白）。"""
    return os.environ.get("GEMINI_API_KEY", "").strip()


@app.get("/")
async def index() -> FileResponse:
    """返回实时同传工作台首页。"""
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/config")
async def get_config() -> dict[str, Any]:
    """返回前端初始化所需的模型列表、语言列表、密钥状态与本机内录声卡列表。"""
    audio_info = await asyncio.to_thread(list_loopback_devices)
    return {
        "has_env_key": bool(_get_env_api_key()),
        "models": SUPPORTED_MODELS,
        "languages": TARGET_LANGUAGES,
        "default_model": "gemini-4-live-translate",
        "default_language": "cmn-CN",
        "loopback_devices": audio_info["devices"],
        "default_loopback_index": audio_info["default_index"],
    }


def _build_live_config(
    target_lang: str,
    echo_target_language: bool = True,
    system_instruction: str = "",
    resume_handle: str | None = None,
) -> types.LiveConnectConfig:
    """构造支持滑动压缩与断点续传的 Gemini Live Translate 会话配置。"""
    resumption_cfg = (
        types.SessionResumptionConfig(handle=resume_handle)
        if resume_handle
        else types.SessionResumptionConfig()
    )
    kwargs: dict[str, Any] = {
        "response_modalities": ["AUDIO"],
        "translation_config": types.TranslationConfig(
            target_language_code=target_lang,
            echo_target_language=echo_target_language,
        ),
        "input_audio_transcription": types.AudioTranscriptionConfig(),
        "output_audio_transcription": types.AudioTranscriptionConfig(),
        # 启用上下文滑动窗口压缩，突破长视频连续语音流时长限制
        "context_window_compression": types.ContextWindowCompressionConfig(
            sliding_window=types.SlidingWindow()
        ),
        # 启用会话恢复句柄，支持断线后无感续传
        "session_resumption": resumption_cfg,
    }
    if system_instruction.strip():
        kwargs["system_instruction"] = types.Content(
            parts=[types.Part.from_text(text=system_instruction.strip())]
        )
    return types.LiveConnectConfig(**kwargs)


def _is_fatal_auth_or_quota_error(exc: Exception) -> bool:
    """判断是否为无法通过重连恢复的鉴权或配额耗尽错误。"""
    msg = str(exc).lower()
    return any(
        kw in msg
        for kw in (
            "api_key_invalid",
            "api key not valid",
            "permission_denied",
            "quota",
            "resource_exhausted",
            "403",
            "401",
            "invalid argument",
        )
    )


async def _safe_send_json(ws: WebSocket, payload: dict[str, Any]) -> None:
    """安全向前端发送 JSON 消息，忽略已关闭连接。"""
    with suppress(Exception):
        await ws.send_text(json.dumps(payload, ensure_ascii=False))


def _put_pcm_ring(queue: asyncio.Queue[bytes], pcm_bytes: bytes) -> None:
    """向有界环形队列写入音频帧，队满时丢弃最旧帧以保持实时低延迟。"""
    if queue.full():
        with suppress(asyncio.QueueEmpty):
            queue.get_nowait()
    with suppress(asyncio.QueueFull):
        queue.put_nowait(pcm_bytes)


@app.websocket("/ws/translate")
async def ws_translate(ws: WebSocket) -> None:
    """解耦前端音频接收与上游 Gemini 会话，支持 1006/1011 断线自动无感重连。"""
    await ws.accept()

    try:
        init_raw = await asyncio.wait_for(ws.receive_text(), timeout=15.0)
        init_msg = json.loads(init_raw)
    except Exception as exc:
        await _safe_send_json(ws, {"type": "error", "message": f"初始化参数无效: {exc}"})
        await ws.close()
        return

    if init_msg.get("type") != "start":
        await _safe_send_json(ws, {"type": "error", "message": "首条消息必须为 start 配置"})
        await ws.close()
        return

    api_key = str(init_msg.get("api_key") or "").strip() or _get_env_api_key()
    if not api_key:
        await _safe_send_json(
            ws,
            {"type": "error", "message": "未检测到 GEMINI_API_KEY，请在系统环境变量或设置中填写密钥"},
        )
        await ws.close()
        return

    model_id = str(init_msg.get("model") or "gemini-4-live-translate").strip()
    target_lang = str(init_msg.get("target_lang") or "cmn-CN").strip()
    echo_target = bool(init_msg.get("echo_target_language", True))
    system_instruction = str(init_msg.get("system_instruction") or "")
    source_mode = str(init_msg.get("source_mode") or "browser").strip()
    device_index = init_msg.get("device_index")
    initial_gain = float(init_msg.get("input_gain") or 1.0)

    client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
    stop_event = asyncio.Event()
    pcm_queue: asyncio.Queue[bytes] = asyncio.Queue(maxsize=25)
    capturer: SystemLoopbackCapturer | None = None
    ready_sent = False
    resume_handle: str | None = None

    async def client_ws_loop() -> None:
        """持续接收前端浏览器音频帧与控制指令。"""
        packet_count = 0
        try:
            while not stop_event.is_set():
                message = await ws.receive()
                if message.get("type") == "websocket.disconnect":
                    stop_event.set()
                    break

                raw_bytes = message.get("bytes")
                if raw_bytes and source_mode == "browser":
                    packet_count += 1
                    if packet_count == 1:
                        print(f"[Live] 首包浏览器音频到达 ({len(raw_bytes)} bytes)", flush=True)
                    _put_pcm_ring(pcm_queue, raw_bytes)
                    continue

                raw_text = message.get("text")
                if raw_text:
                    ctrl = json.loads(raw_text)
                    ctrl_type = ctrl.get("type")
                    if ctrl_type == "stop":
                        stop_event.set()
                        break
                    if ctrl_type == "set_gain" and capturer is not None:
                        capturer.set_gain(float(ctrl.get("gain", 1.0)))
        except WebSocketDisconnect:
            print(f"[Live] 客户端主动断开，浏览器上行包={packet_count}", flush=True)
            stop_event.set()
        except Exception as exc:
            print(f"[Live] 客户端连接异常: {type(exc).__name__}: {exc}", flush=True)
            stop_event.set()

    async def system_capture_loop() -> None:
        """系统全局内录模式：将 WASAPI 环回音频写入统一 PCM 队列。"""
        nonlocal capturer
        loop = asyncio.get_running_loop()
        sys_queue: asyncio.Queue[tuple[bytes, float] | None] = asyncio.Queue(maxsize=30)
        capturer = SystemLoopbackCapturer(
            loop=loop,
            out_queue=sys_queue,
            device_index=int(device_index) if device_index not in (None, "") else None,
            gain=initial_gain,
        )
        capturer.start()
        packet_count = 0
        try:
            while not stop_event.is_set():
                item = await sys_queue.get()
                if item is None:
                    if capturer.error:
                        await _safe_send_json(ws, {"type": "error", "message": capturer.error})
                    stop_event.set()
                    break
                pcm_bytes, rms = item
                packet_count += 1
                if packet_count == 1:
                    print(
                        f"[Live] 首包系统内录到达 ({len(pcm_bytes)} bytes, 设备={capturer.device_name})",
                        flush=True,
                    )
                _put_pcm_ring(pcm_queue, pcm_bytes)
                if packet_count % 2 == 1:
                    await _safe_send_json(
                        ws,
                        {
                            "type": "input_level",
                            "rms": round(rms, 4),
                            "packets": packet_count,
                            "device_name": capturer.device_name,
                        },
                    )
        except asyncio.CancelledError:
            pass
        finally:
            if capturer is not None:
                capturer.stop()

    async def gemini_session_loop() -> None:
        """管理 Gemini Live 会话生命周期，断线自动携带句柄无感重连。"""
        nonlocal ready_sent, resume_handle
        consecutive_failures = 0
        max_retries = 6

        while not stop_event.is_set():
            live_config = _build_live_config(
                target_lang=target_lang,
                echo_target_language=echo_target,
                system_instruction=system_instruction,
                resume_handle=resume_handle,
            )
            session_stop = asyncio.Event()
            had_traffic = False

            try:
                print(
                    f"[Live] 建立会话: model={model_id}, target_lang={target_lang}, "
                    f"source_mode={source_mode}, resume={bool(resume_handle)}",
                    flush=True,
                )
                async with client.aio.live.connect(model=model_id, config=live_config) as session:
                    consecutive_failures = 0
                    if not ready_sent:
                        ready_sent = True
                        await _safe_send_json(
                            ws,
                            {
                                "type": "ready",
                                "model": model_id,
                                "target_lang": target_lang,
                                "source_mode": source_mode,
                                "output_sample_rate": 24000,
                            },
                        )
                    else:
                        await _safe_send_json(
                            ws,
                            {
                                "type": "resumed",
                                "model": model_id,
                                "message": f"重连成功，继续同传 · {model_id}",
                            },
                        )

                    async def sender_loop() -> None:
                        nonlocal had_traffic
                        try:
                            while not stop_event.is_set() and not session_stop.is_set():
                                try:
                                    pcm_bytes = await asyncio.wait_for(pcm_queue.get(), timeout=0.5)
                                except asyncio.TimeoutError:
                                    continue
                                had_traffic = True
                                await session.send_realtime_input(
                                    audio=types.Blob(
                                        data=pcm_bytes,
                                        mime_type="audio/pcm;rate=16000",
                                    )
                                )
                        except asyncio.CancelledError:
                            pass
                        except Exception as exc:
                            print(f"[Live] 上行推流中断: {type(exc).__name__}: {exc}", flush=True)
                            session_stop.set()

                    async def receiver_loop() -> None:
                        nonlocal resume_handle, had_traffic
                        try:
                            while not stop_event.is_set() and not session_stop.is_set():
                                async for response in session.receive():
                                    if stop_event.is_set() or session_stop.is_set():
                                        break

                                    had_traffic = True
                                    # 实时刷新会话恢复句柄
                                    resumption = getattr(response, "session_resumption_update", None)
                                    if resumption and getattr(resumption, "resumable", False):
                                        new_h = getattr(resumption, "new_handle", None)
                                        if new_h:
                                            resume_handle = new_h

                                    if getattr(response, "go_away", None):
                                        print("[Live] 收到服务端 go_away，即将自动切换会话", flush=True)
                                        session_stop.set()
                                        break

                                    sc = getattr(response, "server_content", None)
                                    if not sc:
                                        continue

                                    in_tx = getattr(sc, "input_transcription", None)
                                    if in_tx and getattr(in_tx, "text", None):
                                        await _safe_send_json(
                                            ws,
                                            {
                                                "type": "input_transcript",
                                                "text": in_tx.text,
                                                "lang": getattr(in_tx, "language_code", None) or "",
                                            },
                                        )

                                    out_tx = getattr(sc, "output_transcription", None)
                                    if out_tx and getattr(out_tx, "text", None):
                                        await _safe_send_json(
                                            ws,
                                            {
                                                "type": "output_transcript",
                                                "text": out_tx.text,
                                                "lang": getattr(out_tx, "language_code", None) or target_lang,
                                            },
                                        )

                                    model_turn = getattr(sc, "model_turn", None)
                                    if model_turn and getattr(model_turn, "parts", None):
                                        for part in model_turn.parts:
                                            inline_data = getattr(part, "inline_data", None)
                                            if inline_data and getattr(inline_data, "data", None):
                                                await ws.send_bytes(inline_data.data)

                                    if getattr(sc, "turn_complete", False) or getattr(
                                        sc, "interrupted", False
                                    ):
                                        await _safe_send_json(
                                            ws,
                                            {
                                                "type": "turn_event",
                                                "turn_complete": bool(getattr(sc, "turn_complete", False)),
                                                "interrupted": bool(getattr(sc, "interrupted", False)),
                                            },
                                        )
                        except asyncio.CancelledError:
                            pass
                        except Exception as exc:
                            print(f"[Live] 下行接收中断: {type(exc).__name__}: {exc}", flush=True)
                            session_stop.set()

                    send_task = asyncio.create_task(sender_loop())
                    recv_task = asyncio.create_task(receiver_loop())
                    _, pending = await asyncio.wait(
                        {send_task, recv_task},
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    session_stop.set()
                    for task in pending:
                        task.cancel()
                    await asyncio.gather(*pending, return_exceptions=True)

            except Exception as exc:
                print(f"[Live] 会话连接异常: {type(exc).__name__}: {exc}", flush=True)
                if _is_fatal_auth_or_quota_error(exc):
                    await _safe_send_json(
                        ws,
                        {"type": "error", "message": f"鉴权或配额异常: {exc}"},
                    )
                    stop_event.set()
                    return

            if stop_event.is_set():
                return

            if had_traffic:
                consecutive_failures = 0
            else:
                consecutive_failures += 1
                # 若携旧句柄重连连续失败，下一次自动清空句柄开启全新会话
                if resume_handle and consecutive_failures >= 2:
                    print("[Live] 携句柄重连失败，清空句柄尝试新建会话", flush=True)
                    resume_handle = None

            if consecutive_failures >= max_retries:
                await _safe_send_json(
                    ws,
                    {"type": "error", "message": "网络连续波动重连失败，请检查代理或网络后重试"},
                )
                stop_event.set()
                return

            await _safe_send_json(
                ws,
                {
                    "type": "reconnecting",
                    "message": "网络短暂波动，正在自动无感重连...",
                },
            )
            await asyncio.sleep(0.5)

    tasks = {
        asyncio.create_task(client_ws_loop()),
        asyncio.create_task(gemini_session_loop()),
    }
    if source_mode == "system":
        tasks.add(asyncio.create_task(system_capture_loop()))

    try:
        _, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        stop_event.set()
        if capturer is not None:
            capturer.stop()
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
    finally:
        if capturer is not None:
            capturer.stop()
        with suppress(Exception):
            await ws.close()
