/**
 * OmniDub 前端中英文双语字典与界面语言切换工具
 */
(function (global) {
  const STORAGE_KEY = 'omnidub_ui_lang';

  const MESSAGES = {
    zh: {
      pageTitle: 'OmniDub // Gemini 4 Live Translate 全场景实时同传台',
      statusIdle: '待机就绪',
      statusStopped: '已停止 · 待机就绪',
      labelModel: '模型',
      titleModel: '选择同传模型',
      labelTarget: '译为',
      titleTarget: '选择目标翻译语言',
      btnSwapLang: '中⇄英',
      titleSwapLang: '一键在中文 (cmn-CN) 与英文 (en-US) 间快速互切',
      btnTab: '网页 / 屏幕音频',
      titleTab: '支持任意网页标签页、应用窗口或整个屏幕音频',
      btnSystem: '系统全局内录',
      titleSystem: '免虚拟声卡直抓本机全部系统播放声音',
      btnFile: '本地文件',
      titleFile: '打开本地视频或音频文件一边播一边同传',
      btnMic: '麦克风',
      btnStop: '停止同传',
      btnExport: '导出',
      titleExport: '导出双语文本记录',
      btnClear: '清空',
      titleClear: '清空字幕流',
      btnSettings: '设置',
      titleSettings: '内录声卡、密钥与术语设置',
      btnUiLang: '中 / EN',
      titleUiLang: '切换界面显示语言 (中文 / English)',
      keyChecking: '检测密钥中...',
      keyReady: '环境变量 Key 已就绪',
      keyMissing: '未检测到 Key · 请在设置填入',
      cfgLoopbackLabel: '系统全局内录设备（WASAPI Loopback）',
      cfgApiKeyLabel: '自定义 Gemini API Key（留空自动读取环境变量）',
      cfgApiKeyPlaceholder: 'AIza...（可选覆盖）',
      cfgInstructionLabel: '领域术语 / 语境提示（System Instruction，可选）',
      cfgInstructionPlaceholder: '例如：这是一场 AI 科技分享，遇到专业术语请保持准确口语化表达',
      cfgToggleOverlay: '左侧画面底部显示悬浮字幕',
      cfgToggleAntiEcho: '系统内录自动静音同传防回声',
      cfgTitleAntiEcho: '系统全局内录与播放在同一台扬声器时，建议保持开启防止声音无限套娃',
      emptyBadge: 'UNIVERSAL LIVE TRANSLATION',
      emptyTitle: '全场景音视频实时同传工作台',
      guideTab:
        '<strong>网页 / 屏幕音频</strong>：捕获 YouTube、B 站、Netflix、网课、播客或「整个屏幕 + 系统音频」。',
      guideSystem:
        '<strong>系统全局内录</strong>：免装虚拟声卡，直抓本机声卡所有声音（PotPlayer、Zoom、微信语音、游戏等）。',
      guideFile:
        '<strong>本地音视频直拖</strong>：把 <code>.mp4 / .mkv / .mp3 / .wav</code> 文件直接拖到这里，支持原声调至 0% 纯听 AI 中文配音。',
      guideMic: '<strong>麦克风</strong>：直接采集现场人声对话实时翻译。',
      dropHint: '可直接将本地视频或音频文件拖拽到此区域开始实时同传',
      overlayInputDefault: '等待输入语音...',
      overlayOutputDefault: '实时同传译文将在此同步呈现',
      meterLabel: '输入电平',
      localMonitorLabel: '原声监听',
      localMonitorTitle: '调节本地视频/音频原声监听音量（设为 0% 可纯听 AI 配音而不影响识别）',
      inputGainLabel: 'AI 增益',
      inputGainTitle: '调整喂给 AI 的信号放大倍数',
      outputGainLabel: '同传音量',
      metricLatencyLabel: '同传响应延迟',
      metricLangLabel: '实时语种流向',
      metricStatsLabel: '运行时长 / 译文',
      streamTitle: '双语实时同传流',
      streamHintDefault: '支持任意音视频源实时流式翻译',
      transcriptPlaceholder:
        '选择任意网页、系统内录、本地文件或麦克风后，原文识别与目标语种译文将在此同步呈现。',
      audioStageSysTitle: 'Windows 系统全局音频内录中',
      audioStageSysAntiEchoSub:
        '防回声已启用：已自动静音同传语音，请观看双语字幕流（或取消防回声并切分输出设备）',
      audioStageSysOpenSub: '全系统音频直采中：正在将本机播放声音实时同传为目标语言语音与字幕',
      audioStageMicTitle: '麦克风实时拾音同传中',
      audioStageMicSub: '请正常说话，Gemini 4 Live Translate 正在实时口语同传',
      noLoopbackDevice: '未检测到 WASAPI 内录设备',
      defaultDevicePrefix: '★ [默认] ',
      statusReqTab: '请求网页 / 屏幕音频授权...',
      statusNoAudioTrack: '未共享音频，请重新勾选“同时共享音频”',
      statusLoadFile: '加载本地文件: ',
      statusInitSystem: '正在启动 Windows 系统全局音频内录...',
      statusReqMic: '请求麦克风权限...',
      statusConnecting: '正在连接 Gemini 4 Live...',
      statusWsError: 'WebSocket 连接出错',
      statusDisconnected: '实时连接已断开，请重试或检查后台日志',
      statusStartFail: '启动失败: ',
      statusSwitchLang: '正在切换目标语言并重连...',
      statusCfgError: '配置加载失败: ',
      modeTagTab: '网页/屏幕',
      modeTagSystem: '系统内录',
      modeTagFile: '本地文件',
      modeTagMic: '麦克风',
      liveSuffix: '同传中',
      sysStreamSilent: '系统内录推流中 ({n} 帧) · 当前系统无声音播放',
      sysStreamActive: '系统内录正常 ({n} 帧 · 电平 {pct}%)',
      browserStreamLow: '音频推流中 ({n} 帧) · 当前音量极低',
      browserStreamActive: '音频推流正常 ({n} 帧 · 电平 {pct}%)',
      charUnit: '字',
      exportEmpty: '当前还没有可导出的同传记录。',
      exportSrcPrefix: '原文：',
      exportDstPrefix: '译文：',
      models: {
        'gemini-4-live-translate': 'Gemini 4 Live Translate（旗舰低延迟）',
        'gemini-3.5-live-translate-preview': 'Gemini 3.5 Live Translate Preview',
      },
      languages: {
        'cmn-CN': '简体中文 (cmn-CN)',
        'en-US': 'English (en-US)',
        'ja-JP': '日本語 (ja-JP)',
        'ko-KR': '한국어 (ko-KR)',
        'es-ES': 'Español (es-ES)',
        'fr-FR': 'Français (fr-FR)',
        'de-DE': 'Deutsch (de-DE)',
      },
    },
    en: {
      pageTitle: 'OmniDub // Gemini 4 Live Translate Real-Time Dubbing Studio',
      statusIdle: 'Ready',
      statusStopped: 'Stopped · Ready',
      labelModel: 'Model',
      titleModel: 'Select Live Translate Model',
      labelTarget: 'To',
      titleTarget: 'Select Target Language',
      btnSwapLang: 'ZH⇄EN',
      titleSwapLang: 'Quick toggle between Chinese (cmn-CN) and English (en-US)',
      btnTab: 'Web / Screen',
      titleTab: 'Capture any browser tab, app window, or entire screen audio',
      btnSystem: 'System Audio',
      titleSystem: 'Capture all Windows system output directly without virtual cables',
      btnFile: 'Local Media',
      titleFile: 'Play local video or audio file with live AI dubbing & subtitles',
      btnMic: 'Microphone',
      btnStop: 'Stop',
      btnExport: 'Export',
      titleExport: 'Export bilingual transcript',
      btnClear: 'Clear',
      titleClear: 'Clear transcript feed',
      btnSettings: 'Settings',
      titleSettings: 'Audio device, API key & prompt settings',
      btnUiLang: '中 / EN',
      titleUiLang: 'Switch UI Language (中文 / English)',
      keyChecking: 'Checking Key...',
      keyReady: 'Env Key Ready',
      keyMissing: 'No Key · Set in Settings',
      cfgLoopbackLabel: 'System Audio Device (WASAPI Loopback)',
      cfgApiKeyLabel: 'Custom Gemini API Key (blank uses env variable)',
      cfgApiKeyPlaceholder: 'AIza... (optional override)',
      cfgInstructionLabel: 'Domain Glossary / System Instruction (Optional)',
      cfgInstructionPlaceholder: 'e.g., AI tech keynote; keep technical terms accurate and natural',
      cfgToggleOverlay: 'Show overlay subtitles on media view',
      cfgToggleAntiEcho: 'Mute AI voice on System Audio to avoid echo',
      cfgTitleAntiEcho: 'Keep enabled when system capture and playback share the same speaker',
      emptyBadge: 'UNIVERSAL LIVE TRANSLATION',
      emptyTitle: 'Universal Real-Time Dubbing Studio',
      guideTab:
        '<strong>Web / Screen</strong>: Capture YouTube, Bilibili, Netflix, lectures, podcasts, or full-screen system audio.',
      guideSystem:
        '<strong>System Audio</strong>: Capture all desktop sound directly (PotPlayer, Zoom, Discord, games) without virtual cables.',
      guideFile:
        '<strong>Local Media Drag & Drop</strong>: Drop <code>.mp4 / .mkv / .mp3 / .wav</code> here; mute original audio to 0% for pure AI dubbing.',
      guideMic: '<strong>Microphone</strong>: Live speech-to-speech interpretation from your mic.',
      dropHint: 'Drag and drop any local video or audio file here to start',
      overlayInputDefault: 'Waiting for speech input...',
      overlayOutputDefault: 'Live translated subtitles will appear here',
      meterLabel: 'Input Level',
      localMonitorLabel: 'Original Vol',
      localMonitorTitle: 'Adjust original media playback volume (0% for pure AI dubbing)',
      inputGainLabel: 'AI Gain',
      inputGainTitle: 'Boost signal sent to Gemini Live Translate',
      outputGainLabel: 'Dub Vol',
      metricLatencyLabel: 'Response Latency',
      metricLangLabel: 'Language Flow',
      metricStatsLabel: 'Duration / Output',
      streamTitle: 'Bilingual Live Stream',
      streamHintDefault: 'Real-time streaming translation for any media source',
      transcriptPlaceholder:
        'Pick a browser tab, system audio, local file, or mic to view live source transcripts and translations here.',
      audioStageSysTitle: 'Capturing Windows System Audio',
      audioStageSysAntiEchoSub:
        'Anti-echo enabled: AI playback is muted to prevent feedback; follow the live bilingual feed or route output to another device',
      audioStageSysOpenSub:
        'Streaming all desktop audio into Gemini 4 Live Translate for speech & subtitle output',
      audioStageMicTitle: 'Microphone Live Interpretation Active',
      audioStageMicSub: 'Speak naturally — Gemini 4 Live Translate is translating in real time',
      noLoopbackDevice: 'No WASAPI Loopback device found',
      defaultDevicePrefix: '★ [Default] ',
      statusReqTab: 'Requesting Web / Screen audio...',
      statusNoAudioTrack: 'No audio track shared; please check "Share tab/system audio"',
      statusLoadFile: 'Loading local media: ',
      statusInitSystem: 'Starting Windows System Audio loopback...',
      statusReqMic: 'Requesting microphone access...',
      statusConnecting: 'Connecting to Gemini 4 Live...',
      statusWsError: 'WebSocket connection error',
      statusDisconnected: 'Connection lost; please retry or check logs',
      statusStartFail: 'Start failed: ',
      statusSwitchLang: 'Switching target language & reconnecting...',
      statusCfgError: 'Failed to load config: ',
      modeTagTab: 'Web/Screen',
      modeTagSystem: 'System',
      modeTagFile: 'Local',
      modeTagMic: 'Mic',
      liveSuffix: 'Live',
      sysStreamSilent: 'System streaming ({n} frames) · Audio silent',
      sysStreamActive: 'System audio active ({n} frames · {pct}%)',
      browserStreamLow: 'Audio streaming ({n} frames) · Very low volume',
      browserStreamActive: 'Audio streaming ({n} frames · {pct}%)',
      charUnit: 'chars',
      exportEmpty: 'No translation records to export yet.',
      exportSrcPrefix: 'Source: ',
      exportDstPrefix: 'Translation: ',
      models: {
        'gemini-4-live-translate': 'Gemini 4 Live Translate (Flagship)',
        'gemini-3.5-live-translate-preview': 'Gemini 3.5 Live Translate Preview',
      },
      languages: {
        'cmn-CN': 'Chinese Simplified (cmn-CN)',
        'en-US': 'English (en-US)',
        'ja-JP': 'Japanese (ja-JP)',
        'ko-KR': 'Korean (ko-KR)',
        'es-ES': 'Spanish (es-ES)',
        'fr-FR': 'French (fr-FR)',
        'de-DE': 'German (de-DE)',
      },
    },
  };

  let currentLang = localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh';

  function getLang() {
    return currentLang;
  }

  function t(key, vars = null) {
    const dict = MESSAGES[currentLang] || MESSAGES.zh;
    let str = dict[key] ?? MESSAGES.zh[key] ?? key;
    if (vars && typeof str === 'string') {
      for (const [k, v] of Object.entries(vars)) {
        str = str.replaceAll(`{${k}}`, String(v));
      }
    }
    return str;
  }

  function getModelLabel(id, fallback) {
    return (MESSAGES[currentLang]?.models && MESSAGES[currentLang].models[id]) || fallback || id;
  }

  function getLanguageLabel(code, fallback) {
    return (
      (MESSAGES[currentLang]?.languages && MESSAGES[currentLang].languages[code]) ||
      fallback ||
      code
    );
  }

  function applyDom(lang) {
    currentLang = lang === 'en' ? 'en' : 'zh';
    localStorage.setItem(STORAGE_KEY, currentLang);
    document.documentElement.lang = currentLang === 'en' ? 'en' : 'zh-CN';
    document.title = t('pageTitle');

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key);
    });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => {
      const key = el.getAttribute('data-i18n-html');
      if (key) el.innerHTML = t(key);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) el.setAttribute('placeholder', t(key));
    });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const key = el.getAttribute('data-i18n-title');
      if (key) el.setAttribute('title', t(key));
    });

    const uiBtn = document.getElementById('btnUiLang');
    if (uiBtn) {
      uiBtn.innerHTML =
        currentLang === 'zh'
          ? '<span class="lang-active">中</span> / EN'
          : '中 / <span class="lang-active">EN</span>';
    }
  }

  global.OmniI18n = {
    getLang,
    t,
    getModelLabel,
    getLanguageLabel,
    applyDom,
  };
})(window);
