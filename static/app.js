// OmniDub 全场景实时同传工作台前端核心逻辑

const $ = (id) => document.getElementById(id);
const i18n = () => window.OmniI18n;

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
  pipelinesReady: false,
  isSwitchingLang: false,
  hasError: false,
  hasEnvKey: false,
  configData: null,
  uplinkPackets: 0,
  startTs: 0,
  timerId: null,
  speechCueTs: 0,
  awaitingTranslation: false,
  totalTranslatedChars: 0,
  detectedSrcLang: 'AUTO',
  targetLang: 'cmn-CN',
  activeModel: 'gemini-4-live-translate',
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

/** 根据当前 UI 语言刷新下拉菜单选项、密钥徽标与动态提示 */
function refreshLocalizedOptions() {
  if (!state.configData) return;
  const data = state.configData;

  const modelSelect = $('modelSelect');
  const prevModel = modelSelect.value || data.default_model;
  modelSelect.innerHTML = data.models
    .map((m) => `<option value="${m.id}">${i18n().getModelLabel(m.id, m.label)}</option>`)
    .join('');
  modelSelect.value = prevModel;

  const langSelect = $('langSelect');
  const prevLang = langSelect.value || state.targetLang || data.default_language;
  langSelect.innerHTML = data.languages
    .map((l) => `<option value="${l.code}">${i18n().getLanguageLabel(l.code, l.label)}</option>`)
    .join('');
  langSelect.value = prevLang;
  state.targetLang = langSelect.value;

  const loopbackSelect = $('loopbackSelect');
  const prevDevice = loopbackSelect.value;
  const devices = data.loopback_devices || [];
  if (devices.length > 0) {
    loopbackSelect.innerHTML = devices
      .map(
        (d) =>
          `<option value="${d.index}">${d.is_default ? i18n().t('defaultDevicePrefix') : ''}${d.name}</option>`
      )
      .join('');
    if (prevDevice) {
      loopbackSelect.value = prevDevice;
    } else if (data.default_loopback_index != null) {
      loopbackSelect.value = String(data.default_loopback_index);
    }
  } else {
    loopbackSelect.innerHTML = `<option value="">${i18n().t('noLoopbackDevice')}</option>`;
  }

  const keyBadge = $('keyBadge');
  if (state.hasEnvKey) {
    keyBadge.textContent = i18n().t('keyReady');
    keyBadge.classList.remove('missing');
  } else {
    keyBadge.textContent = i18n().t('keyMissing');
    keyBadge.classList.add('missing');
  }

  updateLangMetric();
  updateStatsMetric();

  if (state.mode === 'system') {
    $('audioStageTitle').textContent = i18n().t('audioStageSysTitle');
    $('audioStageSub').textContent = $('toggleAntiEcho').checked
      ? i18n().t('audioStageSysAntiEchoSub')
      : i18n().t('audioStageSysOpenSub');
  } else if (state.mode === 'mic') {
    $('audioStageTitle').textContent = i18n().t('audioStageMicTitle');
    $('audioStageSub').textContent = i18n().t('audioStageMicSub');
  }

  if (state.running) {
    const modeTag = getModeTag(state.mode);
    setStatus('live', `${modeTag}${i18n().t('liveSuffix')} · ${state.activeModel}`);
  } else if (!state.hasError) {
    setStatus('idle', i18n().t('statusIdle'));
  }
}

/** 切换界面语言（中文 <-> English） */
function toggleUiLang() {
  const nextLang = i18n().getLang() === 'zh' ? 'en' : 'zh';
  i18n().applyDom(nextLang);
  refreshLocalizedOptions();
}

/** 初始化配置下拉菜单、密钥状态与本机系统内录声卡 */
async function initConfig() {
  try {
    const res = await fetch('/api/config');
    const data = await res.json();
    state.configData = data;
    state.hasEnvKey = Boolean(data.has_env_key);
    state.targetLang = data.default_language;
    refreshLocalizedOptions();
  } catch (err) {
    setStatus('error', `${i18n().t('statusCfgError')}${err.message}`);
  }
}

/** 获取当前输入模式的本地化短标签 */
function getModeTag(mode) {
  return (
    {
      tab: i18n().t('modeTagTab'),
      system: i18n().t('modeTagSystem'),
      file: i18n().t('modeTagFile'),
      mic: i18n().t('modeTagMic'),
    }[mode] || 'LIVE'
  );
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
  $('metricStats').textContent = `${formatClock(elapsed)} · ${state.totalTranslatedChars} ${i18n().t('charUnit')}`;
}

/** 建立与后端的 WebSocket 同传连接（支持冷启动与运行中语言热切换） */
function openTranslationSocket() {
  setStatus('connecting', i18n().t('statusConnecting'));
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
      source_mode: state.mode === 'system' ? 'system' : 'browser',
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
    if (state.ws !== ws) return;
    state.hasError = true;
    setStatus('error', i18n().t('statusWsError'));
  };

  ws.onclose = () => {
    if (state.ws !== ws || state.isSwitchingLang) return;
    if (state.running) {
      if (!state.hasError) {
        setStatus('error', i18n().t('statusDisconnected'));
      }
      stopSession(true);
    }
  };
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
  state.pipelinesReady = false;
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
      setStatus('connecting', i18n().t('statusReqTab'));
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
        setStatus('error', i18n().t('statusNoAudioTrack'));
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
      setStatus('connecting', `${i18n().t('statusLoadFile')}${localFile.name}`);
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
      setStatus('connecting', i18n().t('statusInitSystem'));
      $('emptyStage').classList.add('hidden');
      $('audioStage').classList.remove('hidden');
      $('audioStageTitle').textContent = i18n().t('audioStageSysTitle');
      $('audioStageSub').textContent = $('toggleAntiEcho').checked
        ? i18n().t('audioStageSysAntiEchoSub')
        : i18n().t('audioStageSysOpenSub');
    } else if (mode === 'mic') {
      setStatus('connecting', i18n().t('statusReqMic'));
      state.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      $('emptyStage').classList.add('hidden');
      $('audioStage').classList.remove('hidden');
      $('audioStageTitle').textContent = i18n().t('audioStageMicTitle');
      $('audioStageSub').textContent = i18n().t('audioStageMicSub');
    }

    if ($('toggleOverlay').checked) {
      $('overlaySubtitle').classList.remove('hidden');
    }

    openTranslationSocket();
  } catch (err) {
    setStatus('error', `${i18n().t('statusStartFail')}${err.message}`);
    await stopSession(true);
  }
}

/** 在不中断视频与共享权限的情况下热切换目标语言 */
async function hotSwitchTargetLanguage(newLang) {
  state.targetLang = newLang;
  updateLangMetric();
  if (!state.running || !state.ws) return;

  state.isSwitchingLang = true;
  state.speechCueTs = 0;
  state.awaitingTranslation = false;
  if (state.playCtx) {
    state.nextPlayTime = state.playCtx.currentTime;
  }
  setStatus('connecting', i18n().t('statusSwitchLang'));

  const oldWs = state.ws;
  state.ws = null;
  try {
    if (oldWs.readyState === WebSocket.OPEN) {
      oldWs.send(JSON.stringify({ type: 'stop' }));
    }
    oldWs.close();
  } catch (_) {}

  openTranslationSocket();
  state.isSwitchingLang = false;
}

/** 处理服务端控制、电平与字幕事件 */
function handleControlMessage(msg) {
  switch (msg.type) {
    case 'ready':
      state.running = true;
      state.activeModel = msg.model || $('modelSelect').value;
      if (!state.startTs) {
        state.startTs = Date.now();
      }
      state.speechCueTs = 0;
      state.awaitingTranslation = false;
      $('btnCaptureTab').classList.add('hidden');
      $('btnCaptureSystem').classList.add('hidden');
      $('btnOpenFile').classList.add('hidden');
      $('btnCaptureMic').classList.add('hidden');
      $('btnStop').classList.remove('hidden');

      setStatus('live', `${getModeTag(state.mode)}${i18n().t('liveSuffix')} · ${state.activeModel}`);
      if (!state.timerId) {
        state.timerId = setInterval(updateStatsMetric, 500);
      }
      if (!state.pipelinesReady) {
        state.pipelinesReady = true;
        setupAudioPipelines();
      }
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
            ? i18n().t('sysStreamSilent', { n: msg.packets })
            : i18n().t('sysStreamActive', { n: msg.packets, pct });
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
      setStatus('live', msg.message || `${getModeTag(state.mode)}${i18n().t('liveSuffix')} · ${state.activeModel}`);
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

  if (state.mode === 'system') {
    return;
  }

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
            ? i18n().t('browserStreamLow', { n: state.uplinkPackets })
            : i18n().t('browserStreamActive', { n: state.uplinkPackets, pct });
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
  state.pipelinesReady = false;
  state.startTs = 0;
  if (state.timerId) {
    clearInterval(state.timerId);
    state.timerId = null;
  }

  if (state.ws) {
    const oldWs = state.ws;
    state.ws = null;
    try {
      if (oldWs.readyState === WebSocket.OPEN) {
        oldWs.send(JSON.stringify({ type: 'stop' }));
      }
      oldWs.close();
    } catch (_) {}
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
  $('streamHint').textContent = i18n().t('streamHintDefault');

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
    state.hasError = false;
    setStatus('idle', i18n().t('statusStopped'));
  }
}

/** 导出双语文本记录为 TXT 文件 */
function exportTranscripts() {
  if (state.turns.length === 0) {
    alert(i18n().t('exportEmpty'));
    return;
  }
  const srcPrefix = i18n().t('exportSrcPrefix');
  const dstPrefix = i18n().t('exportDstPrefix');
  const lines = state.turns.map(
    (t) => `[${t.time}] (${t.srcLang} -> ${state.targetLang})\n${srcPrefix}${t.src.trim()}\n${dstPrefix}${t.dst.trim()}\n`
  );
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `omnidub-transcript-${Date.now()}.txt`;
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
  $('overlayInput').textContent = i18n().t('overlayInputDefault');
  $('overlayOutput').textContent = i18n().t('overlayOutputDefault');
  $('transcriptList').innerHTML = `<div class="transcript-placeholder" data-i18n="transcriptPlaceholder">${i18n().t('transcriptPlaceholder')}</div>`;
}

// 事件绑定
window.addEventListener('DOMContentLoaded', () => {
  i18n().applyDom(i18n().getLang());
  initConfig();

  $('btnCaptureTab').addEventListener('click', () => startSession('tab'));
  $('btnCaptureSystem').addEventListener('click', () => startSession('system'));
  $('btnOpenFile').addEventListener('click', () => $('fileInput').click());
  $('btnCaptureMic').addEventListener('click', () => startSession('mic'));
  $('btnStop').addEventListener('click', () => stopSession(false));
  $('btnExport').addEventListener('click', exportTranscripts);
  $('btnClear').addEventListener('click', clearTranscripts);
  $('btnUiLang').addEventListener('click', toggleUiLang);
  $('btnSettings').addEventListener('click', () => {
    $('settingsDrawer').classList.toggle('hidden');
  });

  // 一键在中文 (cmn-CN) 与英文 (en-US) 间互切目标语言
  $('btnSwapLang').addEventListener('click', () => {
    const nextTarget = $('langSelect').value === 'cmn-CN' ? 'en-US' : 'cmn-CN';
    $('langSelect').value = nextTarget;
    hotSwitchTargetLanguage(nextTarget);
  });

  $('langSelect').addEventListener('change', (e) => {
    hotSwitchTargetLanguage(e.target.value);
  });

  $('fileInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) {
      startSession('file', file);
      e.target.value = '';
    }
  });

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
    if (
      file &&
      (file.type.startsWith('video/') ||
        file.type.startsWith('audio/') ||
        /\.(mkv|mp4|webm|mov|mp3|wav|m4a|flac)$/i.test(file.name))
    ) {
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
      refreshLocalizedOptions();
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
});
