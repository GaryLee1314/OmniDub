"""Windows WASAPI 系统全局音频内录采集模块（免虚拟声卡）。"""

from __future__ import annotations

import asyncio
import threading
from typing import Any

import numpy as np
import pyaudiowpatch as pyaudio

TARGET_RATE = 16000
CHUNK_SAMPLES = 1600  # 每 100ms 打包一次 (1600 * 2 = 3200 bytes)


def list_loopback_devices() -> dict[str, Any]:
    """枚举当前系统可用的 WASAPI 环回输出设备并标记默认设备。"""
    devices: list[dict[str, Any]] = []
    default_index: int | None = None

    with pyaudio.PyAudio() as p:
        try:
            default_dev = p.get_default_wasapi_loopback()
            default_index = int(default_dev["index"])
        except Exception:
            default_index = None

        for idx in range(p.get_device_count()):
            info = p.get_device_info_by_index(idx)
            if not info.get("isLoopbackDevice"):
                continue
            devices.append(
                {
                    "index": int(info["index"]),
                    "name": str(info["name"]),
                    "sample_rate": int(info["defaultSampleRate"]),
                    "channels": max(1, int(info["maxInputChannels"])),
                    "is_default": int(info["index"]) == default_index,
                }
            )

    return {"default_index": default_index, "devices": devices}


class SystemLoopbackCapturer:
    """后台采集指定 WASAPI 环回设备音频，混音并重采样为 16kHz 16-bit 单声道 PCM。"""

    def __init__(
        self,
        loop: asyncio.AbstractEventLoop,
        out_queue: asyncio.Queue[tuple[bytes, float] | None],
        device_index: int | None = None,
        gain: float = 1.0,
    ) -> None:
        self._loop = loop
        self._out_queue = out_queue
        self._device_index = device_index
        self._gain = max(0.1, float(gain))
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()
        self._pcm_buf = np.empty(0, dtype=np.int16)
        self._rms_acc = 0.0
        self._rms_cnt = 0
        self.device_name: str = ""
        self.error: str | None = None

    def set_gain(self, gain: float) -> None:
        """动态调整后端输入增益。"""
        self._gain = max(0.1, min(6.0, float(gain)))

    def start(self) -> None:
        """启动采集线程。"""
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """通知采集线程退出并等待收尾。"""
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)

    def _enqueue(self, item: tuple[bytes, float] | None) -> None:
        """线程安全地向事件循环投递音频帧。"""
        if self._loop.is_closed():
            return
        self._loop.call_soon_threadsafe(self._put_nonblocking, item)

    def _put_nonblocking(self, item: tuple[bytes, float] | None) -> None:
        if self._out_queue.full():
            try:
                self._out_queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            self._out_queue.put_nowait(item)
        except asyncio.QueueFull:
            pass

    def _run(self) -> None:
        """打开 WASAPI Loopback 流并按每 100ms 输出 16kHz PCM 分片。"""
        try:
            with pyaudio.PyAudio() as p:
                if self._device_index is not None:
                    dev_info = p.get_device_info_by_index(int(self._device_index))
                else:
                    dev_info = p.get_default_wasapi_loopback()

                self.device_name = str(dev_info["name"])
                src_rate = int(dev_info["defaultSampleRate"])
                channels = max(1, int(dev_info["maxInputChannels"]))
                frames_per_buf = max(256, int(src_rate * 0.02))  # 每 ~20ms 回调一次

                def callback(in_data: bytes, frame_count: int, time_info: Any, status: int) -> tuple[None, int]:
                    if self._stop_event.is_set():
                        return (None, pyaudio.paComplete)
                    if in_data:
                        self._process_chunk(in_data, src_rate, channels)
                    return (None, pyaudio.paContinue)

                stream = p.open(
                    format=pyaudio.paInt16,
                    channels=channels,
                    rate=src_rate,
                    frames_per_buffer=frames_per_buf,
                    input=True,
                    input_device_index=int(dev_info["index"]),
                    stream_callback=callback,
                )
                stream.start_stream()

                while not self._stop_event.is_set() and stream.is_active():
                    self._stop_event.wait(0.1)

                try:
                    stream.stop_stream()
                    stream.close()
                except Exception:
                    pass
        except Exception as exc:
            self.error = f"系统内录启动失败: {exc}"
        finally:
            self._enqueue(None)

    def _process_chunk(self, raw_bytes: bytes, src_rate: int, channels: int) -> None:
        """将原始交错声道 Int16 PCM 转为单声道、重采样到 16kHz 并分片投递。"""
        samples = np.frombuffer(raw_bytes, dtype=np.int16)
        if samples.size == 0:
            return

        if channels > 1:
            valid = (samples.size // channels) * channels
            mono = samples[:valid].reshape(-1, channels).astype(np.float32).mean(axis=1)
        else:
            mono = samples.astype(np.float32)

        # 应用可调输入增益并做归一化防止整型溢出
        mono = (mono / 32768.0) * self._gain
        mono = np.clip(mono, -1.0, 1.0)

        if src_rate != TARGET_RATE and mono.size > 1:
            out_len = max(1, int(round(mono.size * TARGET_RATE / src_rate)))
            x_old = np.linspace(0.0, 1.0, num=mono.size, endpoint=False)
            x_new = np.linspace(0.0, 1.0, num=out_len, endpoint=False)
            resampled = np.interp(x_new, x_old, mono)
        else:
            resampled = mono

        pcm_i16 = (resampled * 32767.0).astype(np.int16)
        rms = float(np.sqrt(np.mean(resampled * resampled))) if resampled.size else 0.0

        with self._lock:
            self._pcm_buf = np.concatenate([self._pcm_buf, pcm_i16])
            self._rms_acc += rms
            self._rms_cnt += 1

            while self._pcm_buf.size >= CHUNK_SAMPLES:
                chunk = self._pcm_buf[:CHUNK_SAMPLES]
                self._pcm_buf = self._pcm_buf[CHUNK_SAMPLES:]
                avg_rms = self._rms_acc / max(1, self._rms_cnt)
                self._rms_acc = 0.0
                self._rms_cnt = 0
                self._enqueue((chunk.tobytes(), float(avg_rms)))
