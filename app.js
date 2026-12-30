(function () {
  'use strict';

  const SETTINGS_KEY = 'laotan_prompter_settings_v1';
  const SCRIPTS_KEY = 'laotan_prompter_scripts_v1';
  const LAYOUT_KEY = 'laotan_prompter_layout_v1';
  const WORDS_PER_MIN = 220;
  const AUTO_HIDE_IDLE_MS = 3000;
  const AUTO_HIDE_PLAY_MS = 1200;

  const DEFAULT_SCRIPT = {
    id: 'demo-1',
    title: '试机口播示例稿',
    body: `大家好，这是一段用于测试提词器滚动效果的示例口播稿。

你可以一边念一边感受语速是否舒服，字号是否清晰，背景透明度是否便于同时看到镜头里的自己。

户外拍摄时，阳光往往很强。深色半透明底配上白色描边字，能让你在强光下仍然读得清楚。

试着把滚动速度调慢一点，找到最自然的节奏。每句话之间，稍微停顿半拍，观众会更容易跟上你的表达。

这是一段稍长的内容，用来检验长文滚动是否顺滑，手指拖动快进回退是否跟手。

如果整体感觉不错，就可以换上你自己的真实稿件，开始正式录制。

记住：录制的视频只保存相机原始画面，提词文字不会烧进视频里，你可以安心对着镜头念稿。

祝拍摄顺利，表达自然，一条过！`,
  };

  const DEFAULT_SETTINGS = {
    speed: 60,
    fontSize: 32,
    bgOpacity: 0,
    bgTransparentV5: true,
    textOpacity: 100,
    textWidth: 85,
    lineHeight: 1.55,
    countdown: 5,
    mirrorFrontPreview: true,
    mirrorFrontRecord: true,
    audioDeviceId: 'auto',
    browserAudioProcess: false,
    autoHide: true,
    fitContain: false,
    focusGuide: true,
    mirrorText: false,
    wakeLock: false,
    mode: 'camera',
    facingMode: 'user',
    currentScriptId: DEFAULT_SCRIPT.id,
  };

  const $ = (sel) => document.querySelector(sel);
  const app = $('#app');
  const scrollEl = $('#scroll-viewport');
  const scriptDisplay = $('#script-display');
  const cameraPreview = $('#camera-preview');
  const recBadge = $('#rec-badge');
  const resBadge = $('#camera-res-badge');
  const micChip = $('#mic-chip');
  const recTimeEl = $('#rec-time');
  const recordBtn = $('#btn-record');
  const playBtn = $('#btn-play-pause');
  const speedPill = $('#speed-pill');
  const statsHint = $('#stats-hint');
  const prompterCard = $('#prompter-card');
  const focusGuideEl = $('#focus-guide');
  const cameraLayer = $('#camera-layer');
  const cameraBanner = $('#camera-error-banner');
  const cameraErrorText = $('#camera-error-text');

  let settings = loadSettings();
  let scriptsState = loadScripts();
  let layout = loadLayout();

  let cameraStream = null;
  let mediaRecorder = null;
  let recordedChunks = [];
  let recordMime = '';
  let recordExt = 'webm';
  let isRecording = false;
  let recStartTs = 0;
  let recTimerId = null;
  let previewObjectUrl = null;
  let previewFile = null;
  let mirrorPipeline = null;
  let recordedWasMirrored = false;
  let micAudioCtx = null;
  let micMeterRaf = null;
  let availableAudioInputs = [];
  let deviceChangeTimer = null;
  let cameraReqSeq = 0;
  let lastRecordedDurationSec = 0;
  let suppressPreviewAfterStop = false;

  let isPlaying = false;
  let virtualScrollTop = 0;
  let scrollRafId = null;
  let lastScrollFrameTs = null;
  let userScrolling = false;
  let scrollSyncTimeout = null;

  let wakeLockSentinel = null;
  let countdownTimer = null;
  let autoHideTimer = null;
  let toastTimer = null;
  let toastShownOnce = false;
  let activeDrawer = null;
  let isDraggingLayout = false;

  const padTop = () => $('#scroll-pad-top');
  const padBottom = () => $('#scroll-pad-bottom');

  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
      if (!JSON.parse(raw).bgTransparentV5) {
        parsed.bgOpacity = 0;
        parsed.bgTransparentV5 = true;
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(parsed));
      }
      return parsed;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (_) { /* ignore */ }
  }

  function loadScripts() {
    try {
      const raw = localStorage.getItem(SCRIPTS_KEY);
      if (!raw) {
        return { scripts: [{ ...DEFAULT_SCRIPT }], activeId: DEFAULT_SCRIPT.id };
      }
      const parsed = JSON.parse(raw);
      if (!parsed.scripts || !parsed.scripts.length) {
        return { scripts: [{ ...DEFAULT_SCRIPT }], activeId: DEFAULT_SCRIPT.id };
      }
      return parsed;
    } catch {
      return { scripts: [{ ...DEFAULT_SCRIPT }], activeId: DEFAULT_SCRIPT.id };
    }
  }

  let saveScriptsTimer = null;
  function saveScripts() {
    clearTimeout(saveScriptsTimer);
    saveScriptsTimer = setTimeout(() => {
      try {
        localStorage.setItem(SCRIPTS_KEY, JSON.stringify(scriptsState));
      } catch (_) { /* ignore */ }
    }, 280);
  }

  function loadLayout() {
    try {
      const raw = localStorage.getItem(LAYOUT_KEY);
      if (!raw) return { topPx: null, heightPx: null, topHugV5: true };
      const parsed = JSON.parse(raw);
      if (!parsed.topHugV5) {
        const next = { topPx: null, heightPx: null, topHugV5: true };
        localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
        return next;
      }
      return parsed;
    } catch {
      return { topPx: null, heightPx: null, topHugV5: true };
    }
  }

  function saveLayout() {
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch (_) { /* ignore */ }
  }

  function uid() {
    return 's-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function countChars(text) {
    return (text || '').replace(/\s/g, '').length;
  }

  function estimateMinutes(chars) {
    if (!chars) return 0;
    return chars / WORDS_PER_MIN;
  }

  function formatDuration(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  }

  function getActiveScript() {
    const found = scriptsState.scripts.find((s) => s.id === scriptsState.activeId);
    return found || scriptsState.scripts[0];
  }

  function isSecureCameraContext() {
    const host = location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') return true;
    return window.isSecureContext === true;
  }

  function pickRecorderMime() {
    const candidates = [
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      '',
    ];
    for (const mime of candidates) {
      if (mime === '' || (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime))) {
        return mime;
      }
    }
    return '';
  }

  function mimeToExt(mime) {
    if (mime && mime.indexOf('mp4') >= 0) return 'mp4';
    return 'webm';
  }

  function applyPrompterStyleVars() {
    prompterCard.style.setProperty('--card-bg-alpha', String(settings.bgOpacity / 100));
    prompterCard.style.setProperty('--text-opacity', String(settings.textOpacity / 100));
    prompterCard.style.setProperty('--font-size-px', settings.fontSize + 'px');
    prompterCard.style.setProperty('--line-height', String(settings.lineHeight));
    prompterCard.style.setProperty('--text-width-pct', settings.textWidth + '%');
    app.dataset.mirrorText = settings.mirrorText ? 'true' : 'false';
    app.dataset.focusGuide = settings.focusGuide ? 'true' : 'false';
    speedPill.textContent = settings.speed + ' px/s';
  }

  function applyCssVars() {
    applyPrompterStyleVars();
    syncSettingsUi();
    updateScrollPads();
  }

  function syncSettingsUi() {
    const map = [
      ['range-speed', 'val-speed', settings.speed, (v) => v],
      ['range-font', 'val-font', settings.fontSize, (v) => v],
      ['range-bg-opacity', 'val-bg-opacity', settings.bgOpacity, (v) => v],
      ['range-text-opacity', 'val-text-opacity', settings.textOpacity, (v) => v],
      ['range-text-width', 'val-text-width', settings.textWidth, (v) => v],
      ['range-line-height', 'val-line-height', settings.lineHeight, (v) => Number(v).toFixed(2)],
    ];
    map.forEach(([rangeId, valId, val, fmt]) => {
      const r = document.getElementById(rangeId);
      const v = document.getElementById(valId);
      if (r) r.value = String(val);
      if (v) v.textContent = fmt(val);
    });
    document.querySelectorAll('.chip-btn[data-countdown]').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.countdown) === settings.countdown);
    });
    const mfp = $('#toggle-mirror-front-preview');
    const mfr = $('#toggle-mirror-front-record');
    const bap = $('#toggle-browser-audio-process');
    const ah = $('#toggle-auto-hide');
    const fc = $('#toggle-fit-contain');
    const fg = $('#toggle-focus-guide');
    const mt = $('#toggle-mirror-text');
    const wl = $('#toggle-wake-lock');
    if (mfp) mfp.checked = settings.mirrorFrontPreview !== false;
    if (mfr) mfr.checked = settings.mirrorFrontRecord !== false;
    if (bap) bap.checked = !!settings.browserAudioProcess;
    if (ah) ah.checked = settings.autoHide !== false;
    if (fc) fc.checked = !!settings.fitContain;
    if (fg) fg.checked = settings.focusGuide;
    if (mt) mt.checked = settings.mirrorText;
    if (wl) wl.checked = settings.wakeLock;
  }

  function renderScriptToDisplay() {
    const script = getActiveScript();
    scriptDisplay.textContent = script.body || '';
    updateStats();
    updateScrollPads();
    resetScrollTop();
  }

  function updateStats() {
    const script = getActiveScript();
    const chars = countChars(script.body);
    const mins = estimateMinutes(chars);
    const minLabel = mins < 1 ? '不足 1 分钟' : '约 ' + mins.toFixed(1) + ' 分钟';
    statsHint.textContent = chars + ' 字 · ' + minLabel;
    const editorStats = $('#script-editor-stats');
    if (editorStats) {
      editorStats.textContent = chars + ' 字 · 预计口播 ' + minLabel;
    }
  }

  function updateScrollPads() {
    const h = scrollEl.clientHeight || window.innerHeight * 0.3;
    if (settings.mode === 'camera') {
      padTop().style.minHeight = Math.max(4, Math.floor(h * 0.05)) + 'px';
      padBottom().style.minHeight = Math.max(60, Math.floor(h * 0.50)) + 'px';
      return;
    }
    if (h < 500) {
      padTop().style.minHeight = Math.max(18, Math.floor(h * 0.14)) + 'px';
      padBottom().style.minHeight = Math.max(40, Math.floor(h * 0.24)) + 'px';
    } else {
      padTop().style.minHeight = Math.max(48, Math.floor(h * 0.18)) + 'px';
      padBottom().style.minHeight = Math.max(80, Math.floor(h * 0.30)) + 'px';
    }
  }

  function resetScrollTop() {
    virtualScrollTop = 0;
    if (scrollEl) scrollEl.scrollTop = 0;
  }

  function stopScrollLoop() {
    if (scrollRafId) cancelAnimationFrame(scrollRafId);
    scrollRafId = null;
    lastScrollFrameTs = null;
  }

  function scrollLoop(ts) {
    if (!isPlaying) {
      stopScrollLoop();
      return;
    }
    if (lastScrollFrameTs == null) lastScrollFrameTs = ts;
    const dt = (ts - lastScrollFrameTs) / 1000;
    lastScrollFrameTs = ts;
    if (!userScrolling && dt > 0 && dt < 0.5) {
      virtualScrollTop += settings.speed * dt;
      const max = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
      if (virtualScrollTop > max) virtualScrollTop = max;
      scrollEl.scrollTop = virtualScrollTop;
    }
    scrollRafId = requestAnimationFrame(scrollLoop);
  }

  function setPlaying(playing) {
    isPlaying = playing;
    playBtn.setAttribute('aria-pressed', playing ? 'true' : 'false');
    playBtn.textContent = playing ? '❚❚' : '▶';
    if (playing) {
      lastScrollFrameTs = null;
      scrollRafId = requestAnimationFrame(scrollLoop);
      scheduleAutoHide(AUTO_HIDE_PLAY_MS);
    } else {
      stopScrollLoop();
      revealUi(true);
    }
  }

  function onManualScroll() {
    virtualScrollTop = scrollEl.scrollTop;
    userScrolling = true;
    clearTimeout(scrollSyncTimeout);
    scrollSyncTimeout = setTimeout(() => {
      userScrolling = false;
    }, 120);
  }

  function setMode(mode) {
    settings.mode = mode;
    app.dataset.mode = mode;
    saveSettings();
    $('#mode-camera').classList.toggle('is-active', mode === 'camera');
    $('#mode-prompter').classList.toggle('is-active', mode === 'prompter');
    $('#mode-camera').setAttribute('aria-selected', mode === 'camera' ? 'true' : 'false');
    $('#mode-prompter').setAttribute('aria-selected', mode === 'prompter' ? 'true' : 'false');
    if (mode === 'prompter') {
      cancelCountdown();
      if (isRecording) {
        suppressPreviewAfterStop = true;
        stopRecording();
      } else {
        stopCamera();
      }
      cameraBanner.classList.add('hidden');
    } else {
      startCamera();
    }
    applyPrompterLayout();
  }

  function updateCameraResBadge() {
    if (!resBadge) return;
    if (settings.mode !== 'camera' || !cameraStream || isRecording) {
      resBadge.classList.add('hidden');
      return;
    }
    const track = cameraStream.getVideoTracks()[0];
    const s = track && typeof track.getSettings === 'function' ? track.getSettings() : {};
    const w = cameraPreview.videoWidth || s.width || 0;
    const h = cameraPreview.videoHeight || s.height || 0;
    const fps = s.frameRate ? Math.round(s.frameRate) : 0;
    if (w && h) {
      resBadge.textContent = w + '×' + h + (fps ? ' · ' + fps + 'fps' : '');
      resBadge.classList.remove('hidden');
    } else {
      resBadge.classList.add('hidden');
    }
  }

  const EXTERNAL_MIC_RE = /(hollyland|lark|dji|rode|boya|saramonic|shure|usb|wireless|external|lav|headset|airpods|type[- ]?c|lightning|猛玛|大疆|罗德|博雅)/i;
  const BUILTIN_MIC_RE = /(iphone|built[- ]?in|internal|内置|手机麦克风)/i;

  function isExternalMicLabel(label) {
    if (!label) return false;
    if (EXTERNAL_MIC_RE.test(label)) return true;
    return false;
  }

  function formatShortMicName(label) {
    if (!label) return '默认麦';
    const clean = label.replace(/\s*\([^)]*\)\s*/g, '').trim();
    return clean.length > 16 ? clean.slice(0, 15) + '…' : (clean || '默认麦');
  }

  function stopMicMeter() {
    if (micMeterRaf != null) {
      cancelAnimationFrame(micMeterRaf);
      micMeterRaf = null;
    }
    if (micAudioCtx) {
      try { micAudioCtx.close(); } catch (_) { /* ignore */ }
      micAudioCtx = null;
    }
    const fill = $('#mic-meter-fill');
    if (fill) fill.style.width = '0%';
  }

  function startMicMeter() {
    stopMicMeter();
    if (!cameraStream || activeDrawer !== 'settings' || isRecording) return;
    const audioTracks = cameraStream.getAudioTracks();
    if (!audioTracks.length) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      const ctx = new AC();
      micAudioCtx = ctx;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const src = ctx.createMediaStreamSource(new MediaStream([audioTracks[0]]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      const fill = $('#mic-meter-fill');
      const tick = () => {
        if (!micAudioCtx || activeDrawer !== 'settings' || isRecording) {
          stopMicMeter();
          return;
        }
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i += 1) {
          const v = Math.abs(buf[i] - 128) / 128;
          if (v > peak) peak = v;
        }
        if (fill) {
          const pct = Math.min(100, Math.round(peak * 180));
          fill.style.width = pct + '%';
        }
        micMeterRaf = requestAnimationFrame(tick);
      };
      micMeterRaf = requestAnimationFrame(tick);
    } catch (_) {
      stopMicMeter();
    }
  }

  function updateMicStatusUi() {
    const labelEl = $('#mic-active-label');
    const modeText = settings.browserAudioProcess ? '浏览器降噪' : '纯净原声';
    if (settings.mode !== 'camera' || !cameraStream) {
      if (labelEl) labelEl.textContent = '当前收音：未开启摄像头';
      if (micChip) micChip.classList.add('hidden');
      return;
    }
    const track = cameraStream.getAudioTracks()[0];
    if (!track) {
      if (labelEl) labelEl.textContent = '当前收音：无音频轨';
      if (micChip) micChip.classList.add('hidden');
      return;
    }
    const fullLabel = track.label || '系统默认麦克风';
    const shortName = formatShortMicName(fullLabel);
    if (labelEl) {
      labelEl.textContent = '当前收音：' + fullLabel + ' · ' + modeText;
    }
    if (micChip) {
      micChip.textContent = '收音：' + shortName + ' · ' + modeText;
      micChip.classList.toggle('hidden', isRecording);
    }
  }

  async function refreshAudioDevices(timeoutMs = 1500) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
    try {
      const devices = await Promise.race([
        navigator.mediaDevices.enumerateDevices(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('ENUM_TIMEOUT')), timeoutMs)),
      ]);
      availableAudioInputs = devices.filter((d) => d.kind === 'audioinput');
    } catch (_) {
      // Keep existing list on timeout instead of stalling camera startup
    }
    const sel = $('#select-audio-device');
    if (sel) {
      const prev = settings.audioDeviceId || 'auto';
      sel.innerHTML = '';
      const autoOpt = document.createElement('option');
      autoOpt.value = 'auto';
      autoOpt.textContent = '自动优先外接麦（猛玛/USB）';
      sel.appendChild(autoOpt);
      availableAudioInputs.forEach((d, idx) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        const name = d.label || ('麦克风 ' + (idx + 1));
        opt.textContent = isExternalMicLabel(name) ? '[外接] ' + name : name;
        sel.appendChild(opt);
      });
      const stillExists = prev === 'auto' || availableAudioInputs.some((d) => d.deviceId === prev);
      if (!stillExists) {
        settings.audioDeviceId = 'auto';
        saveSettings();
      }
      sel.value = settings.audioDeviceId || 'auto';
    }
    return availableAudioInputs;
  }

  function findPreferredExternalMic(inputs) {
    if (!inputs || !inputs.length) return null;
    const namedExternal = inputs.find((d) => isExternalMicLabel(d.label));
    if (namedExternal) return namedExternal;
    // If multiple devices exist with real labels and one isn't clearly built-in/default, prefer it
    if (inputs.length > 1) {
      const nonBuiltin = inputs.find((d) =>
        d.label && d.deviceId !== 'default' && d.deviceId !== 'communications' && !BUILTIN_MIC_RE.test(d.label)
      );
      if (nonBuiltin) return nonBuiltin;
    }
    return null;
  }

  function pickTargetAudioDeviceId(inputs) {
    const chosen = settings.audioDeviceId || 'auto';
    if (chosen !== 'auto') {
      const hit = inputs.find((d) => d.deviceId === chosen);
      if (hit) return hit.deviceId;
    }
    const ext = findPreferredExternalMic(inputs);
    return ext ? ext.deviceId : null;
  }

  function buildAudioConstraint(deviceId, strictDevice, useRaw) {
    const base = useRaw
      ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      : { echoCancellation: false, noiseSuppression: true, autoGainControl: true };
    if (deviceId) {
      base.deviceId = strictDevice ? { exact: deviceId } : { ideal: deviceId };
    }
    if (useRaw) {
      base.channelCount = { ideal: 1 };
    }
    return base;
  }

  function stopCamera() {
    stopMicMeter();
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch (_) { /* ignore */ }
      });
      cameraStream = null;
    }
    cameraPreview.srcObject = null;
    if (resBadge) resBadge.classList.add('hidden');
    if (micChip) micChip.classList.add('hidden');
  }

  async function startCamera(isAutoMicRetry) {
    const reqId = ++cameraReqSeq;
    stopCamera();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCameraError('当前浏览器不支持摄像头访问');
      return;
    }
    if (!isSecureCameraContext()) {
      showCameraError('摄像头需要在 HTTPS 或本机 localhost 环境下使用');
      return;
    }
    // Never block initial getUserMedia() behind enumerateDevices() on cold mobile start
    const preInputs = (availableAudioInputs.length > 0 || (settings.audioDeviceId && settings.audioDeviceId !== 'auto'))
      ? await refreshAudioDevices(1000)
      : [];
    if (reqId !== cameraReqSeq || settings.mode !== 'camera') return;
    const targetAudioId = pickTargetAudioDeviceId(preInputs);
    const useRaw = !settings.browserAudioProcess;

    const tiers = [];
    if (targetAudioId) {
      tiers.push({
        video: {
          facingMode: { ideal: settings.facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        },
        audio: buildAudioConstraint(targetAudioId, true, useRaw),
      });
      tiers.push({
        video: {
          facingMode: { ideal: settings.facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30 },
        },
        audio: buildAudioConstraint(targetAudioId, false, useRaw),
      });
    }
    tiers.push({
      video: {
        facingMode: { ideal: settings.facingMode },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
        frameRate: { ideal: 30 },
      },
      audio: buildAudioConstraint(null, false, useRaw),
    });
    tiers.push({
      video: {
        facingMode: settings.facingMode,
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
      audio: buildAudioConstraint(targetAudioId, false, useRaw),
    });
    tiers.push({
      video: { facingMode: settings.facingMode },
      audio: true,
    });

    let stream = null;
    let lastErr = null;
    for (const constraints of tiers) {
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
        break;
      } catch (err) {
        lastErr = err;
        if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
          break;
        }
      }
    }
    if (!stream) {
      if (reqId !== cameraReqSeq || settings.mode !== 'camera') return;
      const msg = lastErr && (lastErr.name === 'NotAllowedError' || lastErr.name === 'PermissionDeniedError')
        ? '摄像头或麦克风权限被拒绝，请在系统设置中允许访问'
        : '无法打开摄像头，请检查设备或权限';
      showCameraError(msg);
      return;
    }

    if (reqId !== cameraReqSeq || settings.mode !== 'camera') {
      stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) { /* ignore */ } });
      return;
    }

    // Re-enumerate after permission grant so iOS/Android reveal real device labels (e.g. LARK A2)
    const postInputs = await refreshAudioDevices();
    if (reqId !== cameraReqSeq || settings.mode !== 'camera') {
      stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) { /* ignore */ } });
      return;
    }
    if (!isAutoMicRetry && (settings.audioDeviceId || 'auto') === 'auto') {
      const extMic = findPreferredExternalMic(postInputs);
      const curTrack = stream.getAudioTracks()[0];
      const curSettings = curTrack && typeof curTrack.getSettings === 'function' ? curTrack.getSettings() : {};
      const curId = curSettings.deviceId || '';
      const curLabel = curTrack ? (curTrack.label || '') : '';
      if (extMic && extMic.deviceId && extMic.deviceId !== curId && !isExternalMicLabel(curLabel)) {
        stream.getTracks().forEach((t) => { try { t.stop(); } catch (_) { /* ignore */ } });
        await startCamera(true);
        return;
      }
    }

    const vTrack = stream.getVideoTracks()[0];
    if (vTrack && typeof vTrack.getCapabilities === 'function' && typeof vTrack.applyConstraints === 'function') {
      try {
        const caps = vTrack.getCapabilities();
        if (
          caps &&
          caps.zoom &&
          typeof caps.zoom.min === 'number' &&
          typeof caps.zoom.max === 'number' &&
          caps.zoom.min <= 1 &&
          caps.zoom.max >= 1
        ) {
          await vTrack.applyConstraints({ advanced: [{ zoom: 1 }] });
        }
      } catch (_) { /* ignore unsupported zoom */ }
    }
    cameraStream = stream;
    cameraPreview.srcObject = stream;
    cameraPreview.onloadedmetadata = () => updateCameraResBadge();
    applyMirrorClass();
    cameraPreview.classList.toggle('fit-contain', !!settings.fitContain);
    cameraBanner.classList.add('hidden');
    updateCameraResBadge();
    updateMicStatusUi();
    if (activeDrawer === 'settings') startMicMeter();
  }

  function showCameraError(text) {
    cameraErrorText.textContent = text;
    cameraBanner.classList.remove('hidden');
  }

  function applyMirrorClass() {
    const shouldMirror = settings.facingMode === 'user' && settings.mirrorFrontPreview !== false;
    cameraPreview.classList.toggle('mirror-front', shouldMirror);
  }

  function stopMirrorPipeline() {
    if (mirrorPipeline) {
      try {
        mirrorPipeline.stop();
      } catch (_) { /* ignore */ }
      mirrorPipeline = null;
    }
  }

  function createMirroredRecordStream() {
    stopMirrorPipeline();
    if (settings.facingMode !== 'user' || settings.mirrorFrontRecord === false) {
      return null;
    }
    const vw = cameraPreview.videoWidth;
    const vh = cameraPreview.videoHeight;
    if (!vw || !vh) return null;
    if (typeof HTMLCanvasElement === 'undefined' || typeof HTMLCanvasElement.prototype.captureStream !== 'function') {
      return null;
    }
    try {
      const maxEdge = 1920;
      const scale = Math.max(vw, vh) > maxEdge ? maxEdge / Math.max(vw, vh) : 1;
      const cw = Math.max(2, Math.round(vw * scale));
      const ch = Math.max(2, Math.round(vh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      let active = true;
      let rafId = null;
      let rvfcId = null;
      const drawFrame = () => {
        if (!active) return;
        ctx.setTransform(-1, 0, 0, 1, cw, 0);
        ctx.drawImage(cameraPreview, 0, 0, cw, ch);
      };
      const tickRvfc = () => {
        if (!active) return;
        drawFrame();
        rvfcId = cameraPreview.requestVideoFrameCallback(tickRvfc);
      };
      const tickRaf = () => {
        if (!active) return;
        drawFrame();
        rafId = requestAnimationFrame(tickRaf);
      };

      drawFrame();
      const canvasStream = canvas.captureStream(30);
      const videoTracks = canvasStream.getVideoTracks();
      if (!videoTracks.length) {
        active = false;
        return null;
      }

      if (typeof cameraPreview.requestVideoFrameCallback === 'function') {
        rvfcId = cameraPreview.requestVideoFrameCallback(tickRvfc);
      } else {
        rafId = requestAnimationFrame(tickRaf);
      }

      const combined = new MediaStream();
      videoTracks.forEach((t) => combined.addTrack(t));
      cameraStream.getAudioTracks().forEach((t) => combined.addTrack(t));

      mirrorPipeline = {
        stop() {
          active = false;
          if (rafId != null) cancelAnimationFrame(rafId);
          if (rvfcId != null && typeof cameraPreview.cancelVideoFrameCallback === 'function') {
            try { cameraPreview.cancelVideoFrameCallback(rvfcId); } catch (_) { /* ignore */ }
          }
          videoTracks.forEach((t) => {
            try { t.stop(); } catch (_) { /* ignore */ }
          });
        },
      };
      return combined;
    } catch (_) {
      stopMirrorPipeline();
      return null;
    }
  }

  async function flipCamera() {
    settings.facingMode = settings.facingMode === 'user' ? 'environment' : 'user';
    saveSettings();
    if (settings.mode === 'camera') await startCamera();
  }

  function applyPrompterLayout() {
    if (settings.mode === 'prompter') {
      prompterCard.style.top = '';
      prompterCard.style.height = '';
      updateScrollPads();
      return;
    }
    const safeTop = Math.max(
      parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0,
      0
    );
    const topDefault = safeTop + 6;
    const top = layout.topPx != null ? layout.topPx : topDefault;
    const defaultH = Math.min(Math.round(window.innerHeight * 0.30), 270);
    const height = layout.heightPx != null ? layout.heightPx : defaultH;
    prompterCard.style.top = top + 'px';
    prompterCard.style.height = Math.max(120, Math.min(height, window.innerHeight * 0.72)) + 'px';
    updateScrollPads();
  }

  function clampLayoutTop(px) {
    const minTop = Math.max(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-top')) || 0, 0) + 4;
    const maxTop = window.innerHeight - 120 - bottomBarHeight() - 40;
    return Math.min(Math.max(px, minTop), Math.max(minTop, maxTop));
  }

  function bottomBarHeight() {
    const bar = $('#bottom-bar');
    return bar ? bar.offsetHeight : 132;
  }

  function setupDragResize() {
    const dragTop = $('#drag-handle-top');
    const resizeBottom = $('#resize-handle-bottom');
    let dragState = null;

    function pointerDown(kind, e) {
      if (settings.mode === 'prompter') return;
      e.preventDefault();
      const rect = prompterCard.getBoundingClientRect();
      dragState = {
        kind,
        startY: e.clientY,
        startTop: rect.top,
        startHeight: rect.height,
        pointerId: e.pointerId,
      };
      isDraggingLayout = true;
      clearAutoHide();
      (kind === 'top' ? dragTop : resizeBottom).setPointerCapture(e.pointerId);
    }

    function pointerMove(e) {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const dy = e.clientY - dragState.startY;
      if (dragState.kind === 'top') {
        const nextTop = clampLayoutTop(dragState.startTop + dy);
        prompterCard.style.top = nextTop + 'px';
        layout.topPx = nextTop;
      } else {
        const minH = 120;
        const maxH = window.innerHeight * 0.72;
        const nextH = Math.min(maxH, Math.max(minH, dragState.startHeight + dy));
        prompterCard.style.height = nextH + 'px';
        layout.heightPx = nextH;
        updateScrollPads();
      }
    }

    function pointerUp(e) {
      if (!dragState || e.pointerId !== dragState.pointerId) return;
      const handle = dragState.kind === 'top' ? dragTop : resizeBottom;
      if (handle.hasPointerCapture(e.pointerId)) {
        handle.releasePointerCapture(e.pointerId);
      }
      saveLayout();
      dragState = null;
      isDraggingLayout = false;
      scheduleAutoHide(isPlaying ? AUTO_HIDE_PLAY_MS : AUTO_HIDE_IDLE_MS);
    }

    dragTop.addEventListener('pointerdown', (e) => pointerDown('top', e));
    resizeBottom.addEventListener('pointerdown', (e) => pointerDown('height', e));
    dragTop.addEventListener('pointermove', pointerMove);
    resizeBottom.addEventListener('pointermove', pointerMove);
    dragTop.addEventListener('pointerup', pointerUp);
    resizeBottom.addEventListener('pointerup', pointerUp);
    dragTop.addEventListener('pointercancel', pointerUp);
    resizeBottom.addEventListener('pointercancel', pointerUp);
  }

  function clearAutoHide() {
    if (autoHideTimer) {
      clearTimeout(autoHideTimer);
      autoHideTimer = null;
    }
  }

  function isPreviewModalOpen() {
    const modal = $('#record-preview-modal');
    return !!(modal && modal.open);
  }

  function canAutoHide() {
    return settings.autoHide !== false && !activeDrawer && !isPreviewModalOpen() && !isDraggingLayout;
  }

  function scheduleAutoHide(delayMs) {
    clearAutoHide();
    if (!canAutoHide()) return;
    const ms = typeof delayMs === 'number' ? delayMs : (isPlaying ? AUTO_HIDE_PLAY_MS : AUTO_HIDE_IDLE_MS);
    autoHideTimer = setTimeout(() => {
      autoHideTimer = null;
      if (canAutoHide()) {
        setUiVisible(false);
      }
    }, ms);
  }

  function showToast(text, durationMs = 2000) {
    const toast = $('#autohide-toast');
    if (!toast) return;
    toast.textContent = text;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('is-visible');
    }, durationMs);
  }

  function showAutoHideToastOnce() {
    if (toastShownOnce) return;
    toastShownOnce = true;
    showToast('控制栏已隐藏 · 轻触屏幕呼出', 1800);
  }

  function setUiVisible(visible) {
    const wasVisible = app.dataset.uiVisible !== 'false';
    app.dataset.uiVisible = visible ? 'true' : 'false';
    if (!visible) {
      clearAutoHide();
      if (wasVisible) showAutoHideToastOnce();
    } else {
      const toast = $('#autohide-toast');
      if (toast) toast.classList.remove('is-visible');
    }
  }

  function revealUi(rehide = true) {
    setUiVisible(true);
    if (rehide) scheduleAutoHide(isPlaying ? AUTO_HIDE_PLAY_MS : AUTO_HIDE_IDLE_MS);
    else clearAutoHide();
  }

  function nudgeScroll(delta) {
    virtualScrollTop = Math.max(0, Math.min(scrollEl.scrollHeight - scrollEl.clientHeight, virtualScrollTop + delta));
    scrollEl.scrollTop = virtualScrollTop;
  }

  function pageScroll(direction) {
    const step = scrollEl.clientHeight * 0.85;
    nudgeScroll(direction * step);
  }

  function adjustSpeed(delta) {
    settings.speed = Math.min(180, Math.max(10, settings.speed + delta));
    saveSettings();
    speedPill.textContent = settings.speed + ' px/s';
    const r = document.getElementById('range-speed');
    const v = document.getElementById('val-speed');
    if (r) r.value = String(settings.speed);
    if (v) v.textContent = String(settings.speed);
  }

  async function requestWakeLock() {
    if (!settings.wakeLock || !navigator.wakeLock) return;
    try {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        wakeLockSentinel = null;
      });
    } catch (_) { /* ignore */ }
  }

  async function releaseWakeLock() {
    if (wakeLockSentinel) {
      try {
        await wakeLockSentinel.release();
      } catch (_) { /* ignore */ }
      wakeLockSentinel = null;
    }
  }

  function refreshWakeLock() {
    if (settings.wakeLock) requestWakeLock();
    else releaseWakeLock();
  }

  function openDrawer(which) {
    activeDrawer = which || null;
    const settingsDrawer = $('#drawer-settings');
    const scriptsDrawer = $('#drawer-scripts');
    const backdrop = $('#backdrop');
    settingsDrawer.hidden = which !== 'settings';
    scriptsDrawer.hidden = which !== 'scripts';
    backdrop.classList.toggle('hidden', !which);
    if (activeDrawer) {
      revealUi(false);
      if (activeDrawer === 'settings') {
        refreshAudioDevices().then(() => {
          updateMicStatusUi();
          startMicMeter();
        });
      } else {
        stopMicMeter();
      }
    } else {
      stopMicMeter();
      scheduleAutoHide(isPlaying ? AUTO_HIDE_PLAY_MS : AUTO_HIDE_IDLE_MS);
    }
  }

  function closeDrawers() {
    openDrawer(null);
  }

  function renderScriptList() {
    const list = $('#script-list');
    list.innerHTML = '';
    scriptsState.scripts.forEach((s) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('aria-label', '切换稿件 ' + (s.title || '未命名'));
      const chars = countChars(s.body);
      btn.textContent = (s.title || '未命名') + ' · ' + chars + ' 字';
      if (s.id === scriptsState.activeId) btn.style.color = '#f5c451';
      btn.addEventListener('click', () => {
        scriptsState.activeId = s.id;
        settings.currentScriptId = s.id;
        saveSettings();
        saveScripts();
        fillEditorFromActive();
        renderScriptToDisplay();
        renderScriptList();
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del-btn';
      del.setAttribute('aria-label', '删除稿件');
      del.textContent = '删除';
      del.addEventListener('click', () => deleteScript(s.id));
      li.appendChild(btn);
      li.appendChild(del);
      list.appendChild(li);
    });
  }

  function fillEditorFromActive() {
    const s = getActiveScript();
    $('#script-title').value = s.title || '';
    $('#script-body').value = s.body || '';
    updateStats();
  }

  function deleteScript(id) {
    if (scriptsState.scripts.length <= 1) {
      scriptsState.scripts[0] = { id: uid(), title: '空白稿件', body: '' };
      scriptsState.activeId = scriptsState.scripts[0].id;
    } else {
      scriptsState.scripts = scriptsState.scripts.filter((s) => s.id !== id);
      if (scriptsState.activeId === id) {
        scriptsState.activeId = scriptsState.scripts[0].id;
      }
    }
    settings.currentScriptId = scriptsState.activeId;
    saveSettings();
    saveScripts();
    renderScriptList();
    fillEditorFromActive();
    renderScriptToDisplay();
  }

  function newScript() {
    const s = { id: uid(), title: '新稿件', body: '' };
    scriptsState.scripts.unshift(s);
    scriptsState.activeId = s.id;
    settings.currentScriptId = s.id;
    saveSettings();
    saveScripts();
    renderScriptList();
    fillEditorFromActive();
  }

  function persistEditor() {
    const s = getActiveScript();
    if (!s) return;
    s.title = $('#script-title').value;
    s.body = $('#script-body').value;
    saveScripts();
    updateStats();
    renderScriptList();
  }

  function useCurrentScript() {
    persistEditor();
    renderScriptToDisplay();
    closeDrawers();
  }

  async function pasteClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      const ta = $('#script-body');
      ta.value = (ta.value ? ta.value + '\n' : '') + text;
      persistEditor();
      showToast('已从剪贴板粘贴', 1500);
    } catch {
      showToast('无法读取剪贴板，请使用「导入 .txt」或长按粘贴', 2600);
    }
  }

  function exportTxt() {
    const s = getActiveScript();
    const blob = new Blob([s.body || ''], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = (s.title || '稿件') + '.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function importTxt(file) {
    const reader = new FileReader();
    reader.onload = () => {
      $('#script-body').value = String(reader.result || '');
      persistEditor();
    };
    reader.readAsText(file, 'UTF-8');
  }

  function revokePreviewUrl() {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
    previewFile = null;
    const vid = $('#record-preview-video');
    vid.removeAttribute('src');
    vid.load();
    const dl = $('#btn-download-video');
    dl.removeAttribute('href');
  }

  function showRecordPreview(blob, mime) {
    revokePreviewUrl();
    recordMime = mime || blob.type || '';
    recordExt = mimeToExt(recordMime);
    previewObjectUrl = URL.createObjectURL(blob);
    previewFile = new File([blob], '口播录制.' + recordExt, { type: recordMime || blob.type });
    const vid = $('#record-preview-video');
    vid.src = previewObjectUrl;
    const mb = (blob.size / (1024 * 1024)).toFixed(2);
    const mirrorTag = recordedWasMirrored ? ' · 前置镜像' : '';
    const fallbackDur = formatDuration(lastRecordedDurationSec);
    vid.onloadedmetadata = () => {
      const d = (vid.duration && isFinite(vid.duration) && vid.duration > 0)
        ? formatDuration(vid.duration)
        : fallbackDur;
      $('#record-meta').textContent =
        '时长 ' + d + ' · 大小 ' + mb + ' MB · 格式 ' + (recordMime || blob.type || '未知') + mirrorTag;
    };
    $('#record-meta').textContent =
      '时长 ' + fallbackDur + ' · 大小 ' + mb + ' MB · 格式 ' + (recordMime || blob.type || '未知') + mirrorTag;
    const dl = $('#btn-download-video');
    dl.href = previewObjectUrl;
    dl.download = '口播录制.' + recordExt;
    const modal = $('#record-preview-modal');
    clearAutoHide();
    if (typeof modal.showModal === 'function') modal.showModal();
    else modal.setAttribute('open', '');
  }

  function closeRecordPreview(retake) {
    const modal = $('#record-preview-modal');
    if (typeof modal.close === 'function') modal.close();
    else modal.removeAttribute('open');
    revokePreviewUrl();
    if (retake) resetScrollTop();
    if (settings.mode === 'camera') startCamera();
    scheduleAutoHide(isPlaying ? AUTO_HIDE_PLAY_MS : AUTO_HIDE_IDLE_MS);
  }

  async function shareVideo() {
    if (!previewFile) return;
    if (navigator.canShare && navigator.canShare({ files: [previewFile] })) {
      try {
        await navigator.share({ files: [previewFile], title: '口播录制' });
        return;
      } catch (_) { /* fall through */ }
    }
    $('#btn-download-video').click();
  }

  function startRecordingCore() {
    if (!cameraStream || isRecording) return;
    stopMicMeter();
    recordedChunks = [];
    const mirroredStream = createMirroredRecordStream();
    const recordStream = mirroredStream || cameraStream;
    recordedWasMirrored = !!mirroredStream;
    recordMime = pickRecorderMime();
    recordExt = mimeToExt(recordMime);
    const highOpts = {
      ...(recordMime ? { mimeType: recordMime } : {}),
      videoBitsPerSecond: 10000000,
      audioBitsPerSecond: 128000,
    };
    const fallbackOpts = recordMime ? { mimeType: recordMime } : undefined;
    try {
      mediaRecorder = new MediaRecorder(recordStream, highOpts);
    } catch {
      try {
        mediaRecorder = new MediaRecorder(recordStream, fallbackOpts);
      } catch {
        try {
          mediaRecorder = new MediaRecorder(recordStream);
          recordMime = mediaRecorder.mimeType || '';
          recordExt = mimeToExt(recordMime);
        } catch {
          stopMirrorPipeline();
          recordedWasMirrored = false;
          mediaRecorder = new MediaRecorder(cameraStream);
          recordMime = mediaRecorder.mimeType || '';
          recordExt = mimeToExt(recordMime);
        }
      }
    }
    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size) recordedChunks.push(e.data);
    };
    mediaRecorder.onstop = () => {
      const blob = new Blob(recordedChunks, { type: recordMime || mediaRecorder.mimeType || 'video/webm' });
      lastRecordedDurationSec = recStartTs ? Math.max(0.5, (Date.now() - recStartTs) / 1000) : 0;
      const skipPreview = suppressPreviewAfterStop;
      suppressPreviewAfterStop = false;
      isRecording = false;
      recordBtn.setAttribute('aria-pressed', 'false');
      recBadge.classList.add('hidden');
      clearInterval(recTimerId);
      recTimerId = null;
      setPlaying(false);
      stopMirrorPipeline();
      stopCamera();
      updateCameraResBadge();
      updateMicStatusUi();
      if (!skipPreview) {
        showRecordPreview(blob, recordMime || blob.type);
      }
    };
    mediaRecorder.start(1000);
    isRecording = true;
    recordBtn.setAttribute('aria-pressed', 'true');
    recBadge.classList.remove('hidden');
    if (resBadge) resBadge.classList.add('hidden');
    if (micChip) micChip.classList.add('hidden');
    recStartTs = Date.now();
    recTimeEl.textContent = '00:00';
    recTimerId = setInterval(() => {
      recTimeEl.textContent = formatDuration((Date.now() - recStartTs) / 1000);
    }, 250);
    if (!isPlaying) setPlaying(true);
    scheduleAutoHide(AUTO_HIDE_PLAY_MS);
  }

  function stopRecording() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
  }

  function cancelCountdown() {
    if (countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
    const overlay = $('#countdown-overlay');
    if (overlay) overlay.classList.add('hidden');
  }

  function runCountdownThenRecord() {
    if (countdownTimer) {
      cancelCountdown();
      showToast('已取消录制', 1200);
      return;
    }
    const sec = settings.countdown;
    if (!sec) {
      startRecordingCore();
      return;
    }
    const overlay = $('#countdown-overlay');
    const numEl = $('#countdown-num');
    overlay.classList.remove('hidden');
    let left = sec;
    numEl.textContent = String(left);
    countdownTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        cancelCountdown();
        startRecordingCore();
      } else {
        numEl.textContent = String(left);
      }
    }, 1000);
  }

  function toggleRecord() {
    if (settings.mode !== 'camera') return;
    if (countdownTimer) {
      cancelCountdown();
      showToast('已取消录制', 1200);
      return;
    }
    if (isRecording) {
      stopRecording();
      return;
    }
    if (!cameraStream) {
      startCamera().then(() => {
        if (cameraStream) runCountdownThenRecord();
      });
      return;
    }
    runCountdownThenRecord();
  }

  function bindSettingsControls() {
    let sliderRafId = null;
    const pendingSliderUpdates = {};
    const flushSliders = () => {
      sliderRafId = null;
      const keys = Object.keys(pendingSliderUpdates);
      if (!keys.length) return;
      let needPadUpdate = false;
      keys.forEach((k) => {
        const val = pendingSliderUpdates[k];
        delete pendingSliderUpdates[k];
        if (k === 'speed') {
          speedPill.textContent = val + ' px/s';
          const v = document.getElementById('val-speed');
          if (v) v.textContent = String(val);
        } else if (k === 'fontSize') {
          prompterCard.style.setProperty('--font-size-px', val + 'px');
          const v = document.getElementById('val-font');
          if (v) v.textContent = String(val);
          needPadUpdate = true;
        } else if (k === 'bgOpacity') {
          prompterCard.style.setProperty('--card-bg-alpha', String(val / 100));
          const v = document.getElementById('val-bg-opacity');
          if (v) v.textContent = String(val);
        } else if (k === 'textOpacity') {
          prompterCard.style.setProperty('--text-opacity', String(val / 100));
          const v = document.getElementById('val-text-opacity');
          if (v) v.textContent = String(val);
        } else if (k === 'textWidth') {
          prompterCard.style.setProperty('--text-width-pct', val + '%');
          const v = document.getElementById('val-text-width');
          if (v) v.textContent = String(val);
          needPadUpdate = true;
        } else if (k === 'lineHeight') {
          prompterCard.style.setProperty('--line-height', String(val));
          const v = document.getElementById('val-line-height');
          if (v) v.textContent = Number(val).toFixed(2);
          needPadUpdate = true;
        }
      });
      if (needPadUpdate) updateScrollPads();
    };
    const bindRange = (id, key, parser) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => {
        const parsed = parser(el.value);
        settings[key] = parsed;
        saveSettings();
        pendingSliderUpdates[key] = parsed;
        if (sliderRafId == null) {
          sliderRafId = requestAnimationFrame(flushSliders);
        }
      });
    };
    bindRange('range-speed', 'speed', (v) => Number(v));
    bindRange('range-font', 'fontSize', (v) => Number(v));
    bindRange('range-bg-opacity', 'bgOpacity', (v) => Number(v));
    bindRange('range-text-opacity', 'textOpacity', (v) => Number(v));
    bindRange('range-text-width', 'textWidth', (v) => Number(v));
    bindRange('range-line-height', 'lineHeight', (v) => Number(v));

    document.querySelectorAll('.chip-btn[data-countdown]').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.countdown = Number(btn.dataset.countdown);
        saveSettings();
        syncSettingsUi();
      });
    });

    $('#select-audio-device').addEventListener('change', (e) => {
      settings.audioDeviceId = e.target.value || 'auto';
      saveSettings();
      if (settings.mode === 'camera' && !isRecording) startCamera(true);
    });
    $('#btn-refresh-mics').addEventListener('click', async () => {
      await refreshAudioDevices();
      if (settings.mode === 'camera' && !isRecording) await startCamera(false);
      else updateMicStatusUi();
    });
    $('#toggle-browser-audio-process').addEventListener('change', (e) => {
      settings.browserAudioProcess = e.target.checked;
      saveSettings();
      if (settings.mode === 'camera' && !isRecording) startCamera(true);
      else updateMicStatusUi();
    });
    $('#toggle-mirror-front-preview').addEventListener('change', (e) => {
      settings.mirrorFrontPreview = e.target.checked;
      saveSettings();
      applyMirrorClass();
    });
    $('#toggle-mirror-front-record').addEventListener('change', (e) => {
      settings.mirrorFrontRecord = e.target.checked;
      saveSettings();
    });
    $('#toggle-auto-hide').addEventListener('change', (e) => {
      settings.autoHide = e.target.checked;
      saveSettings();
      if (settings.autoHide) scheduleAutoHide(AUTO_HIDE_IDLE_MS);
      else revealUi(false);
    });
    $('#toggle-fit-contain').addEventListener('change', (e) => {
      settings.fitContain = e.target.checked;
      saveSettings();
      cameraPreview.classList.toggle('fit-contain', !!settings.fitContain);
    });
    $('#toggle-focus-guide').addEventListener('change', (e) => {
      settings.focusGuide = e.target.checked;
      saveSettings();
      app.dataset.focusGuide = settings.focusGuide ? 'true' : 'false';
    });
    $('#toggle-mirror-text').addEventListener('change', (e) => {
      settings.mirrorText = e.target.checked;
      saveSettings();
      app.dataset.mirrorText = settings.mirrorText ? 'true' : 'false';
    });
    $('#toggle-wake-lock').addEventListener('change', (e) => {
      settings.wakeLock = e.target.checked;
      saveSettings();
      refreshWakeLock();
    });

    $('#btn-reset-settings').addEventListener('click', () => {
      settings = { ...DEFAULT_SETTINGS, mode: settings.mode, facingMode: settings.facingMode, currentScriptId: settings.currentScriptId };
      saveSettings();
      applyCssVars();
      applyMirrorClass();
      cameraPreview.classList.toggle('fit-contain', !!settings.fitContain);
      renderScriptToDisplay();
    });
  }

  function bindUi() {
    $('#mode-camera').addEventListener('click', () => { setMode('camera'); scheduleAutoHide(AUTO_HIDE_IDLE_MS); });
    $('#mode-prompter').addEventListener('click', () => { setMode('prompter'); scheduleAutoHide(AUTO_HIDE_IDLE_MS); });
    $('#btn-flip-camera').addEventListener('click', () => { flipCamera(); scheduleAutoHide(AUTO_HIDE_IDLE_MS); });
    $('#btn-hide-ui').addEventListener('click', () => setUiVisible(false));

    // Reset auto-hide timer whenever user interacts with top/bottom controls
    ['#top-bar', '#bottom-bar'].forEach((sel) => {
      const bar = $(sel);
      if (!bar) return;
      ['pointerdown', 'click', 'input'].forEach((evt) => {
        bar.addEventListener(evt, () => {
          if (app.dataset.uiVisible !== 'false') {
            scheduleAutoHide(isPlaying ? AUTO_HIDE_PLAY_MS : AUTO_HIDE_IDLE_MS);
          }
        }, { passive: true });
      });
    });

    // Tap anywhere on prompter card or camera layer (excluding drag handles/buttons/scroll gestures) to toggle UI
    let tapState = null;
    ['#prompter-card', '#camera-layer'].forEach((sel) => {
      const target = $(sel);
      if (!target) return;
      target.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.handle-bar, button, a, input, textarea, select, label')) {
          tapState = null;
          return;
        }
        tapState = { x: e.clientX, y: e.clientY, t: Date.now(), id: e.pointerId };
      }, { passive: true });
      target.addEventListener('pointerup', (e) => {
        if (!tapState || e.pointerId !== tapState.id) return;
        const dx = Math.abs(e.clientX - tapState.x);
        const dy = Math.abs(e.clientY - tapState.y);
        const dt = Date.now() - tapState.t;
        tapState = null;
        if (dx < 10 && dy < 10 && dt < 350) {
          if (app.dataset.uiVisible === 'false') {
            revealUi(true);
          } else {
            setUiVisible(false);
          }
        }
      }, { passive: true });
      target.addEventListener('pointercancel', () => {
        tapState = null;
      }, { passive: true });
    });

    $('#btn-retry-camera').addEventListener('click', () => startCamera());
    $('#btn-error-to-prompter').addEventListener('click', () => setMode('prompter'));

    playBtn.addEventListener('click', () => setPlaying(!isPlaying));
    recordBtn.addEventListener('click', () => toggleRecord());
    $('#btn-scroll-top').addEventListener('click', () => resetScrollTop());
    $('#speed-up').addEventListener('click', () => adjustSpeed(5));
    $('#speed-down').addEventListener('click', () => adjustSpeed(-5));

    scrollEl.addEventListener('scroll', onManualScroll, { passive: true });

    $('#btn-settings').addEventListener('click', () => openDrawer('settings'));
    $('#close-settings').addEventListener('click', closeDrawers);
    $('#btn-scripts').addEventListener('click', () => {
      renderScriptList();
      fillEditorFromActive();
      openDrawer('scripts');
    });
    $('#close-scripts').addEventListener('click', closeDrawers);
    $('#backdrop').addEventListener('click', closeDrawers);

    $('#btn-new-script').addEventListener('click', newScript);
    $('#script-title').addEventListener('input', persistEditor);
    $('#script-body').addEventListener('input', persistEditor);
    $('#btn-paste').addEventListener('click', pasteClipboard);
    $('#btn-export-txt').addEventListener('click', exportTxt);
    $('#btn-import-txt').addEventListener('click', () => $('#import-file').click());
    $('#import-file').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) importTxt(f);
      e.target.value = '';
    });
    $('#btn-use-script').addEventListener('click', useCurrentScript);

    $('#btn-share-video').addEventListener('click', shareVideo);
    $('#btn-retake-video').addEventListener('click', () => closeRecordPreview(true));
    $('#btn-close-preview').addEventListener('click', () => closeRecordPreview(false));
    $('#countdown-overlay').addEventListener('click', () => {
      cancelCountdown();
      showToast('已取消录制', 1200);
    });
    if (recBadge) {
      recBadge.addEventListener('click', () => revealUi(true));
    }

    if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
      navigator.mediaDevices.addEventListener('devicechange', () => {
        clearTimeout(deviceChangeTimer);
        deviceChangeTimer = setTimeout(async () => {
          await refreshAudioDevices();
          if (settings.mode === 'camera' && !isRecording && (settings.audioDeviceId || 'auto') === 'auto') {
            await startCamera(false);
          } else {
            updateMicStatusUi();
          }
        }, 350);
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshWakeLock();
    });

    window.addEventListener('resize', () => {
      applyPrompterLayout();
      updateScrollPads();
    });

    document.addEventListener('keydown', (e) => {
      if (isTypingTarget(e.target)) return;
      switch (e.code) {
        case 'Space':
          e.preventDefault();
          setPlaying(!isPlaying);
          break;
        case 'ArrowUp':
          e.preventDefault();
          if (e.shiftKey) nudgeScroll(-24);
          else adjustSpeed(5);
          break;
        case 'ArrowDown':
          e.preventDefault();
          if (e.shiftKey) nudgeScroll(24);
          else adjustSpeed(-5);
          break;
        case 'ArrowLeft':
        case 'PageUp':
          e.preventDefault();
          pageScroll(-1);
          break;
        case 'ArrowRight':
        case 'PageDown':
          e.preventDefault();
          pageScroll(1);
          break;
        case 'KeyR':
          resetScrollTop();
          break;
        case 'KeyH':
          if (app.dataset.uiVisible === 'false') revealUi(true);
          else setUiVisible(false);
          break;
        default:
          break;
      }
    });
  }

  function isTypingTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const hadControllerAtBoot = !!navigator.serviceWorker.controller;
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadControllerAtBoot || refreshing) return;
      if (sessionStorage.getItem('laotan_sw_reloaded_v9')) return;
      sessionStorage.setItem('laotan_sw_reloaded_v9', '1');
      refreshing = true;
      window.location.reload();
    });
    navigator.serviceWorker.register('./sw.js').then((reg) => {
      if (reg && typeof reg.update === 'function') reg.update().catch(() => {});
    }).catch(() => {});
  }

  function init() {
    if (!localStorage.getItem(SCRIPTS_KEY)) {
      try {
        localStorage.setItem(SCRIPTS_KEY, JSON.stringify(scriptsState));
      } catch (_) { /* ignore */ }
    }
    scriptsState.activeId = settings.currentScriptId || scriptsState.activeId;
    if (!scriptsState.scripts.find((s) => s.id === scriptsState.activeId)) {
      scriptsState.activeId = scriptsState.scripts[0].id;
    }
    app.dataset.mode = settings.mode;
    applyPrompterLayout();
    applyCssVars();
    applyMirrorClass();
    cameraPreview.classList.toggle('fit-contain', !!settings.fitContain);
    renderScriptToDisplay();
    setupDragResize();
    bindSettingsControls();
    bindUi();
    setMode(settings.mode);
    refreshWakeLock();
    registerServiceWorker();
    if (settings.autoHide !== false) {
      scheduleAutoHide(AUTO_HIDE_IDLE_MS);
    }
  }

  init();
})();