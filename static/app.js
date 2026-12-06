// Gemini 4 Live Translate 全场景实时同传工作台前端核心逻辑

const $ = (id) => document.getElementById(id);

const state = {
  ws: null,
  mode: null, // 'tab' | 'system' | 'file' | 'mic'
  mediaStream: null,
  fileObjectUrl: null,
  captureCtx: null,
  inputGainNode: null,
  localMonitorGainNode: null,
  workletNode: null,
  playCtx: null,
  outputGainNode: null,
  nextPlayTime: 0,
  running: false,
  hasError: false,
  uplinkPackets: 0,
  startTs: 0,
  timerId: null,
  speechCueTs: 0,
  awaitingTranslation: false,
  totalTranslatedChars: 0,
  detectedSrcLang: 'AUTO',
  targetLang: 'cmn-CN',
  turns: [],
  activeTurn: null,
};

/** 重建左侧 video 元素，彻底规避 createMediaElementSource 重复绑定报错 */
function resetVideoElement() {
  const oldEl = $('previewVideo');
  const freshEl = document.createElement('video');
  freshEl.id = 'previewVideo';
  freshEl.className = 'preview-video hidden';
  freshEl.playsInline = true;
  oldEl.replaceWith(freshEl);
  return freshEl;
}

/** 初始化配置下拉菜单、密钥状态与本机系统内录声卡 */
async function initConfig() {
  try {
    const res = await fetch('/api/config');
    const data = await res.json();

    const modelSelect = $('modelSelect');
    modelSelect.innerHTML = data.models
      .map((m) => `<option value="${m.id}">${m.label}</option>`)
      .join('');
    modelSelect.value = data.default_model;

    const langSelect = $('langSelect');
    langSelect.innerHTML = data.languages
      .map((l) => `<option value="${l.code}">${l.label}</option>`)
      .join('');
    langSelect.value = data.default_language;
    state.targetLang = data.default_language;
    updateLangMetric();

    const loopbackSelect = $('loopbackSelect');
    const devices = data.loopback_devices || [];
    if (devices.length > 0) {
      loopbackSelect.innerHTML = devices
        .map(
          (d) =>
            `<option value="${d.index}">${d.is_default ? '★ [默认] ' : ''}${d.name}</option>`
        )
        .join('');
      if (data.default_loopback_index != null) {
        loopbackSelect.value = String(data.default_loopback_index);
      }
    } else {
      loopbackSelect.innerHTML = '<option value="">未检测到 WASAPI 内录设备</option>';
    }

    const keyBadge = $('keyBadge');
    if (data.has_env_key) {
      keyBadge.textContent = '环境变量 Key 已就绪';
      keyBadge.classList.remove('missing');
    } else {
      keyBadge.textContent = '未检测到 Key · 请在设置填入';
      keyBadge.classList.add('missing');
    }
  } catch (err) {
    setStatus('error', `配置加载失败: ${err.message}`);
  }
}

/** 更新顶部运行状态 */
function setStatus(mode, text) {
  const pill = $('statusPill');
  pill.className = `status-pill ${mode}`;
  pill.title = text;
  $('statusText').textContent = text;
}

/** 格式化时长 mm:ss */
function formatClock(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(sec / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

/** 更新右上角语种流向和统计 */
function updateLangMetric() {
  const dstShort = state.targetLang.toUpperCase();
  $('metricLang').textContent = `${state.detectedSrcLang} → ${dstShort}`;
}

function updateStatsMetric() {
  const elapsed = state.startTs ? Date.now() - state.startTs : 0;
  $('metricStats').textContent = `${formatClock(elapsed)} · ${state.totalTranslatedChars} 字`;
}

/** 统一启动同传会话（mode: 'tab' | 'system' | 'file' | 'mic'） */
async function startSession(mode, localFile = null) {
  if (state.running) {
    await stopSession();
  }

  state.mode = mode;
  state.targetLang = $('langSelect').value;
  state.detectedSrcLang = 'AUTO';
  state.hasError = false;
  state.uplinkPackets = 0;
  updateLangMetric();

  // 在点击手势中预先创建并激活 AudioContext，避免异步回调中被浏览器挂起
  try {
    state.captureCtx = new AudioContext();
    await state.captureCtx.resume();
    state.playCtx = new AudioContext();
    await state.playCtx.resume();
  } catch (ctxErr) {
    console.warn('预创建 AudioContext 失败，将延后重试:', ctxErr);
  }

  const videoEl = resetVideoElement();

  try {
    if (mode === 'tab') {
      setStatus('connecting', '请求网页 / 屏幕音频授权...');
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30 } },
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      if (stream.getAudioTracks().length === 0) {
        stream.getTracks().forEach((t) => t.stop());
        setStatus('error', '未共享音频，请重新勾选“同时共享音频”');
        return;
      }

      state.mediaStream = stream;
      videoEl.muted = true;
      videoEl.controls = false;
      videoEl.srcObject = stream;
      videoEl.classList.remove('hidden');
      videoEl.play().catch(() => {});
      $('emptyStage').classList.add('hidden');
      $('audioStage').classList.add('hidden');

      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        stopSession(false);
      });
    } else if (mode === 'file') {
      if (!localFile) return;
      setStatus('connecting', `加载本地文件: ${localFile.name}`);
      state.fileObjectUrl = URL.createObjectURL(localFile);
      videoEl.src = state.fileObjectUrl;
      videoEl.muted = false;
      videoEl.controls = true;
      videoEl.autoplay = true;
      videoEl.classList.remove('hidden');
      $('emptyStage').classList.add('hidden');
      $('audioStage').classList.add('hidden');
      $('localMonitorWrap').classList.remove('hidden');
      await videoEl.play().catch(() => {});
    } else if (mode === 'system') {
      setStatus('connecting', '正在启动 Windows 系统全局音频内录...');
      $('emptyStage').classList.add('hidden');
      $('audioStage').classList.remove('hidden');
      $('audioStageTitle').textContent = 'Windows 系统全局音频内录中';
      $('audioStageSub').textContent = $('toggleAntiEcho').checked
        ? '防回声已启用：已自动静音同传语音，请观看双语字幕流（或取消防回声并切分输出设备）'
        : '全系统音频直采中：正在将本机播放声音实时同传为中文语音与字幕';
    } else if (mode === 'mic') {
      setStatus('connecting', '请求麦克风权限...');
      state.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      $('emptyStage').classList.add('hidden');
      $('audioStage').classList.remove('hidden');
      $('audioStageTitle').textContent = '麦克风实时拾音同传中';
      $('audioStageSub').textContent = '请正常说话，Gemini 4 Live Translate 正在实时口语同传';
    }

    if ($('toggleOverlay').checked) {
      $('overlaySubtitle').classList.remove('hidden');
    }

    // 建立 WebSocket 连接
    setStatus('connecting', '正在连接 Gemini 4 Live...');
    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${wsProto}//${location.host}/ws/translate`);
    ws.binaryType = 'arraybuffer';
    state.ws = ws;

    ws.onopen = () => {
      const startPayload = {
        type: 'start',
        model: $('modelSelect').value,
        target_lang: state.targetLang,
        api_key: $('apiKeyInput').value.trim(),
        echo_target_language: true,
        system_instruction: $('instructionInput').value.trim(),
        source_mode: mode === 'system' ? 'system' : 'browser',
        device_index: $('loopbackSelect').value ? Number($('loopbackSelect').value) : null,
        input_gain: parseFloat($('inputGain').value),
      };
      ws.send(JSON.stringify(startPayload));
    };

    ws.onmessage = async (event) => {
      if (event.data instanceof ArrayBuffer) {
        playPcm24k(event.data);
        return;
      }
      const msg = JSON.parse(event.data);
      handleControlMessage(msg);
    };

    ws.onerror = () => {
      state.hasError = true;
      setStatus('error', 'WebSocket 连接出错');
    };

    ws.onclose = () => {
      if (state.running) {
        if (!state.hasError) {
          setStatus('error', '实时连接已断开，请重试或检查后台日志');
        }
        stopSession(true);
      }
    };
  } catch (err) {
    setStatus('error', `启动失败: ${err.message}`);
    await stopSession(true);
  }
}

/** 处理服务端控制、电平与字幕事件 */
function handleControlMessage(msg) {
  switch (msg.type) {
    case 'ready':
      state.running = true;
      state.startTs = Date.now();
      state.speechCueTs = 0;
      state.awaitingTranslation = false;
      $('btnCaptureTab').classList.add('hidden');
      $('btnCaptureSystem').classList.add('hidden');
      $('btnOpenFile').classList.add('hidden');
      $('btnCaptureMic').classList.add('hidden');
      $('btnStop').classList.remove('hidden');

      const modeTag = {
        tab: '网页/屏幕',
        system: '系统内录',
        file: '本地文件',
        mic: '麦克风',
      }[state.mode] || 'LIVE';
      setStatus('live', `${modeTag}同传中 · ${msg.model}`);
      state.timerId = setInterval(updateStatsMetric, 500);
      setupAudioPipelines();
      break;

    case 'input_level': {
      const pct = Math.min(100, Math.round((msg.rms || 0) * 380));
      $('inputMeter').style.width = `${pct}%`;
      if (msg.rms > 0.015 && !state.awaitingTranslation && state.speechCueTs === 0) {
        state.speechCueTs = performance.now();
      }
      if (msg.packets) {
        $('streamHint').textContent =
          pct === 0
            ? `系统内录推流中 (${msg.packets} 帧) · 当前系统无声音播放`
            : `系统内录正常 (${msg.packets} 帧 · 电平 ${pct}%)`;
      }
      break;
    }

    case 'input_transcript':
      onInputTranscript(msg.text, msg.lang);
      break;

    case 'output_transcript':
      onOutputTranscript(msg.text, msg.lang);
      break;

    case 'turn_event':
      if (msg.turn_complete && state.activeTurn) {
        state.activeTurn.el.classList.remove('active');
        state.activeTurn = null;
        state.awaitingTranslation = false;
      }
      break;

    case 'status':
    case 'reconnecting':
      setStatus('connecting', msg.message);
      break;

    case 'resumed':
      setStatus('live', msg.message || `同传运行中 · ${msg.model}`);
      break;

    case 'error':
      state.hasError = true;
      setStatus('error', msg.message);
      stopSession(true);
      break;
  }
}

/** 初始化前端音频采集与播放管线 */
async function setupAudioPipelines() {
  // 1. 播放管道（所有模式均需要，系统内录防回声时将音量置 0）
  const playCtx = state.playCtx || new AudioContext();
  state.playCtx = playCtx;
  if (playCtx.state === 'suspended') {
    await playCtx.resume();
  }
  const outGain = playCtx.createGain();
  const isSystemEchoGuarded = state.mode === 'system' && $('toggleAntiEcho').checked;
  outGain.gain.value = isSystemEchoGuarded ? 0 : parseFloat($('outputGain').value);
  outGain.connect(playCtx.destination);
  state.outputGainNode = outGain;
  state.nextPlayTime = playCtx.currentTime;

  // 若为后端系统全局内录模式，无需前端再采集推流
  if (state.mode === 'system') {
    return;
  }

  // 2. 浏览器采集管道（tab / file / mic）
  const captureCtx = state.captureCtx || new AudioContext();
  state.captureCtx = captureCtx;
  if (captureCtx.state === 'suspended') {
    await captureCtx.resume();
  }
  await captureCtx.audioWorklet.addModule(`/static/pcm-worklet.js?v=${Date.now()}`);

  let source;
  if (state.mode === 'file') {
    const videoEl = $('previewVideo');
    source = captureCtx.createMediaElementSource(videoEl);
    // 分出一路原声监听（默认 20%，支持用户调成 0% 纯听中文配音）
    const monitorGain = captureCtx.createGain();
    monitorGain.gain.value = parseFloat($('localMonitorGain').value);
    source.connect(monitorGain);
    monitorGain.connect(captureCtx.destination);
    state.localMonitorGainNode = monitorGain;
  } else {
    if (!state.mediaStream) return;
    source = captureCtx.createMediaStreamSource(state.mediaStream);
  }

  const gainNode = captureCtx.createGain();
  gainNode.gain.value = parseFloat($('inputGain').value);
  state.inputGainNode = gainNode;

  const compressor = captureCtx.createDynamicsCompressor();
  compressor.threshold.value = -10;
  compressor.ratio.value = 6;

  const workletNode = new AudioWorkletNode(captureCtx, 'pcm-16k-processor');
  state.workletNode = workletNode;

  const silentSink = captureCtx.createGain();
  silentSink.gain.value = 0;

  workletNode.port.onmessage = (e) => {
    const { pcm, rms } = e.data;
    const pct = Math.min(100, Math.round(rms * 380));
    $('inputMeter').style.width = `${pct}%`;

    if (rms > 0.015 && !state.awaitingTranslation && state.speechCueTs === 0) {
      state.speechCueTs = performance.now();
    }

    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(pcm);
      state.uplinkPackets += 1;
      if (state.uplinkPackets % 10 === 1) {
        $('streamHint').textContent =
          pct === 0
            ? `音频推流中 (${state.uplinkPackets} 帧) · 当前音量极低`
            : `音频推流正常 (${state.uplinkPackets} 帧 · 电平 ${pct}%)`;
      }
    }
  };

  source.connect(gainNode);
  gainNode.connect(compressor);
  compressor.connect(workletNode);
  workletNode.connect(silentSink);
  silentSink.connect(captureCtx.destination);
}

/** 无缝队列播放 24kHz 16-bit Little-Endian 单声道 PCM 音频 */
function playPcm24k(arrayBuffer) {
  const playCtx = state.playCtx;
  if (!playCtx || !state.outputGainNode) return;
  if (playCtx.state === 'suspended') {
    playCtx.resume();
  }

  if (state.speechCueTs > 0 && !state.awaitingTranslation) {
    const latency = Math.round(performance.now() - state.speechCueTs);
    if (latency > 80 && latency < 10000) {
      $('metricLatency').textContent = `${(latency / 1000).toFixed(2)}s`;
    }
    state.awaitingTranslation = true;
  }

  const int16 = new Int16Array(arrayBuffer);
  if (int16.length === 0) return;

  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }

  const audioBuf = playCtx.createBuffer(1, float32.length, 24000);
  audioBuf.copyToChannel(float32, 0);

  const src = playCtx.createBufferSource();
  src.buffer = audioBuf;
  src.connect(state.outputGainNode);

  const now = playCtx.currentTime;
  if (state.nextPlayTime < now) {
    state.nextPlayTime = now + 0.06;
  }
  src.start(state.nextPlayTime);
  state.nextPlayTime += audioBuf.duration;
}

/** 确保存在当前活跃的双语字幕卡片 */
function ensureActiveTurn(srcLang) {
  if (state.activeTurn && state.activeTurn.dst.length < 180) {
    return state.activeTurn;
  }
  if (state.activeTurn) {
    state.activeTurn.el.classList.remove('active');
  }

  const list = $('transcriptList');
  const placeholder = list.querySelector('.transcript-placeholder');
  if (placeholder) placeholder.remove();

  const elapsed = state.startTs ? formatClock(Date.now() - state.startTs) : '00:00';
  const card = document.createElement('article');
  card.className = 'turn-card active';
  card.innerHTML = `
    <div class="turn-meta">
      <span class="turn-badge">${(srcLang || state.detectedSrcLang || 'LIVE').toUpperCase()}</span>
      <span>${elapsed}</span>
    </div>
    <div class="turn-src"></div>
    <div class="turn-dst"></div>
  `;
  list.appendChild(card);
  list.scrollTop = list.scrollHeight;

  const turn = {
    time: elapsed,
    srcLang: srcLang || 'AUTO',
    src: '',
    dst: '',
    el: card,
    srcEl: card.querySelector('.turn-src'),
    dstEl: card.querySelector('.turn-dst'),
    badgeEl: card.querySelector('.turn-badge'),
  };
  state.turns.push(turn);
  state.activeTurn = turn;
  return turn;
}

/** 收到原文语音转录 */
function onInputTranscript(text, lang) {
  if (lang && lang !== state.detectedSrcLang) {
    state.detectedSrcLang = lang.toUpperCase();
    updateLangMetric();
  }
  if (state.speechCueTs === 0) {
    state.speechCueTs = performance.now();
  }

  const turn = ensureActiveTurn(lang);
  if (lang) {
    turn.srcLang = lang.toUpperCase();
    turn.badgeEl.textContent = turn.srcLang;
  }
  turn.src += text;
  turn.srcEl.textContent = turn.src.trim();
  $('overlayInput').textContent = turn.src.trim().slice(-140);
  $('transcriptList').scrollTop = $('transcriptList').scrollHeight;
}

/** 收到实时同传译文 */
function onOutputTranscript(text, lang) {
  if (state.speechCueTs > 0 && !state.awaitingTranslation) {
    const latency = Math.round(performance.now() - state.speechCueTs);
    if (latency > 80 && latency < 10000) {
      $('metricLatency').textContent = `${(latency / 1000).toFixed(2)}s`;
    }
    state.awaitingTranslation = true;
  }

  const turn = ensureActiveTurn(state.detectedSrcLang);
  turn.dst += text;
  turn.dstEl.textContent = turn.dst.trim();

  state.totalTranslatedChars += text.replace(/\s+/g, '').length;
  updateStatsMetric();

  $('overlayOutput').textContent = turn.dst.trim().slice(-120);
  $('transcriptList').scrollTop = $('transcriptList').scrollHeight;

  if (/[。！？.!?]\s*$/.test(text) && turn.dst.length >= 45) {
    turn.el.classList.remove('active');
    state.activeTurn = null;
    state.speechCueTs = 0;
    state.awaitingTranslation = false;
  }
}

/** 停止当前实时同传与资源清理 */
async function stopSession(preserveErrorStatus = false) {
  state.running = false;
  state.mode = null;
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }

  if (state.ws) {
    try {
      if (state.ws.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({ type: 'stop' }));
      }
      state.ws.close();
    } catch (_) {}
    state.ws = null;
  }

  if (state.workletNode) {
    try {
      state.workletNode.disconnect();
    } catch (_) {}
    state.workletNode = null;
  }
  state.localMonitorGainNode = null;
  state.inputGainNode = null;

  if (state.captureCtx) {
    await state.captureCtx.close().catch(() => {});
    state.captureCtx = null;
  }
  if (state.playCtx) {
    await state.playCtx.close().catch(() => {});
    state.playCtx = null;
  }
  if (state.mediaStream) {
    state.mediaStream.getTracks().forEach((t) => t.stop());
    state.mediaStream = null;
  }
  if (state.fileObjectUrl) {
    URL.revokeObjectURL(state.fileObjectUrl);
    state.fileObjectUrl = null;
  }

  resetVideoElement();
  $('emptyStage').classList.remove('hidden');
  $('audioStage').classList.add('hidden');
  $('overlaySubtitle').classList.add('hidden');
  $('localMonitorWrap').classList.add('hidden');
  $('inputMeter').style.width = '0%';
  $('streamHint').textContent = '支持任意音视频源实时流式翻译';

  $('btnStop').classList.add('hidden');
  $('btnCaptureTab').classList.remove('hidden');
  $('btnCaptureSystem').classList.remove('hidden');
  $('btnOpenFile').classList.remove('hidden');
  $('btnCaptureMic').classList.remove('hidden');

  if (state.activeTurn) {
    state.activeTurn.el.classList.remove('active');
    state.activeTurn = null;
  }

  if (!preserveErrorStatus) {
    setStatus('idle', '已停止 · 待机就绪');
  }
}

/** 导出双语文本记录为 TXT 文件 */
function exportTranscripts() {
  if (state.turns.length === 0) {
    alert('当前还没有可导出的同传记录。');
    return;
  }
  const lines = state.turns.map(
    (t) => `[${t.time}] (${t.srcLang} -> ${state.targetLang})\n原文：${t.src.trim()}\n译文：${t.dst.trim()}\n`
  );
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `gemini4-live-translate-${Date.now()}.txt`;
  a.click();
  URL.revokeObjectURL(url);
}

/** 清空字幕流与统计 */
function clearTranscripts() {
  state.turns = [];
  state.activeTurn = null;
  state.totalTranslatedChars = 0;
  $('metricLatency').textContent = '--';
  updateStatsMetric();
  $('overlayInput').textContent = '等待输入语音...';
  $('overlayOutput').textContent = '实时同传译文将在此同步呈现';
  $('transcriptList').innerHTML =
    '<div class="transcript-placeholder">选择任意网页、系统内录、本地文件或麦克风后，原文识别与目标语种译文将在此同步呈现。</div>';
}

// 事件绑定
window.addEventListener('DOMContentLoaded', () => {
  initConfig();

  $('btnCaptureTab').addEventListener('click', () => startSession('tab'));
  $('btnCaptureSystem').addEventListener('click', () => startSession('system'));
  $('btnOpenFile').addEventListener('click', () => $('fileInput').click());
  $('btnCaptureMic').addEventListener('click', () => startSession('mic'));
  $('btnStop').addEventListener('click', () => stopSession(false));
  $('btnExport').addEventListener('click', exportTranscripts);
  $('btnClear').addEventListener('click', clearTranscripts);
  $('btnSettings').addEventListener('click', () => {
    $('settingsDrawer').classList.toggle('hidden');
  });

  $('fileInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) {
      startSession('file', file);
      e.target.value = '';
    }
  });

  // 支持将本地视频/音频直接拖拽到左侧舞台
  const stageBox = $('stageBox');
  stageBox.addEventListener('dragover', (e) => {
    e.preventDefault();
    stageBox.classList.add('dragover');
  });
  stageBox.addEventListener('dragleave', () => {
    stageBox.classList.remove('dragover');
  });
  stageBox.addEventListener('drop', (e) => {
    e.preventDefault();
    stageBox.classList.remove('dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file && (file.type.startsWith('video/') || file.type.startsWith('audio/') || /\.(mkv|mp4|webm|mov|mp3|wav|m4a|flac)$/i.test(file.name))) {
      startSession('file', file);
    }
  });

  $('toggleOverlay').addEventListener('change', (e) => {
    if (state.running) {
      $('overlaySubtitle').classList.toggle('hidden', !e.target.checked);
    }
  });

  $('toggleAntiEcho').addEventListener('change', (e) => {
    if (state.running && state.mode === 'system' && state.outputGainNode) {
      state.outputGainNode.gain.value = e.target.checked ? 0 : parseFloat($('outputGain').value);
    }
  });

  $('localMonitorGain').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    $('localMonitorVal').textContent = `${Math.round(val * 100)}%`;
    if (state.localMonitorGainNode) {
      state.localMonitorGainNode.gain.value = val;
    }
  });

  $('inputGain').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    $('inputGainVal').textContent = `${val.toFixed(1)}x`;
    if (state.inputGainNode) {
      state.inputGainNode.gain.value = val;
    }
    if (state.mode === 'system' && state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ type: 'set_gain', gain: val }));
    }
  });

  $('outputGain').addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    $('outputGainVal').textContent = `${Math.round(val * 100)}%`;
    const isSystemEchoGuarded = state.mode === 'system' && $('toggleAntiEcho').checked;
    if (state.outputGainNode && !isSystemEchoGuarded) {
      state.outputGainNode.gain.value = val;
    }
  });

  $('langSelect').addEventListener('change', (e) => {
    state.targetLang = e.target.value;
    updateLangMetric();
  });
});
