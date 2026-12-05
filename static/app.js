(() => {
  const WS_BASE =
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
  const MODEL_ID = "models/gemini-4-live";
  const TARGET_SAMPLE_RATE = 16000;
  const OUTPUT_SAMPLE_RATE = 24000;
  const WHISPER_FALLBACK_MS = 8000;
  const CALIBRATION_MS = 2000;
  const CALIBRATION_SKIP_MS = 300;
  const MIN_QUIET_THRESHOLD = 0.010;
  const MAX_QUIET_THRESHOLD = 0.050;
  const QUIET_HOLD_MS = 700;
  const SPEAKER_WINDOW_MS = 3000;
  const SPEAKER_MIN_RMS = 0.003;
  const TAB_LEAD_RATIO = 1.15;

  const FALLBACK_BRIEF =
    "This is a standard business call. Core metrics, pricing, discounts, seat counts, agreed meeting times, and concrete commitments matter most: mark those importance: high. Side remarks and rough estimates are low.";

  const TOOL_DECLARATIONS = [
    {
      name: "check_number",
      description:
        "Call when someone states a numeric quantity as fact about one of the listed document metrics. Quantities only, never dates.",
      behavior: "NON_BLOCKING",
      parameters: {
        type: "OBJECT",
        properties: {
          metric: { type: "STRING", description: "Metric name, e.g. 'churn rate', 'ARR'." },
          period: { type: "STRING", description: "Time period, e.g. 'Q3 2026', 'current'." },
          value: { type: "NUMBER", description: "Numeric value spoken by the speaker." },
          unit: { type: "STRING", description: "Unit such as '%', 'M', 'S$', 'hours', 'days', or ''." },
          hedged: {
            type: "BOOLEAN",
            description: "True if hedged or approximate ('about', 'around', 'roughly', 'I think').",
          },
          on_screen: { type: "BOOLEAN", description: "True only if read from a shared screen." },
          importance: {
            type: "STRING",
            enum: ["high", "medium", "low"],
            description: "Importance under the meeting brief.",
          },
          quote: {
            type: "STRING",
            description: "Exact spoken phrase containing the number as spoken.",
          },
        },
        required: ["metric", "value", "importance", "quote"],
      },
    },
    {
      name: "check_time",
      description: "Call when a meeting time is proposed or agreed.",
      behavior: "NON_BLOCKING",
      parameters: {
        type: "OBJECT",
        properties: {
          start: {
            type: "STRING",
            description: "ISO-8601 local date-time, e.g. '2026-12-11T15:00'.",
          },
          agreed: {
            type: "BOOLEAN",
            description: "True only after the other person confirms yes; false for proposals or questions.",
          },
          importance: {
            type: "STRING",
            enum: ["high", "medium", "low"],
            description: "Importance under the meeting brief.",
          },
          quote: { type: "STRING", description: "Exact spoken words about the time." },
          meeting: {
            type: "BOOLEAN",
            description:
              "True when this time is for a meeting, call or appointment being set up (e.g. 'we'll have the next meeting on the 12th'). False for deadlines.",
          },
          title: { type: "STRING", description: "When meeting is true: a short calendar title, e.g. 'Harbour pricing follow-up'." },
        },
        required: ["start", "agreed", "importance", "quote"],
      },
    },
    {
      name: "log_promise",
      description:
        "Call when a named person commits to a specific action ('I will...', 'we will...', 'Wei Ling will...').",
      behavior: "NON_BLOCKING",
      parameters: {
        type: "OBJECT",
        properties: {
          owner: { type: "STRING", description: "'you' or the person's name." },
          action: { type: "STRING", description: "Specific action committed to." },
          due: { type: "STRING", description: "Due date in YYYY-MM-DD if stated, else ''." },
          kind: {
            type: "STRING",
            enum: ["task", "meeting"],
            description: "'meeting' when the commitment is to hold a meeting, call or appointment; otherwise 'task'.",
          },
          start: {
            type: "STRING",
            description:
              "For kind 'meeting': when it happens, 'YYYY-MM-DDTHH:MM' if a time was said, else 'YYYY-MM-DD'. Otherwise ''.",
          },
          title: { type: "STRING", description: "For kind 'meeting': a short calendar title, e.g. 'Harbour pricing follow-up'." },
          duration_min: { type: "NUMBER", description: "For kind 'meeting': length in minutes if stated." },
          importance: {
            type: "STRING",
            enum: ["high", "medium", "low"],
            description: "Importance under the meeting brief.",
          },
          quote: { type: "STRING", description: "Exact spoken commitment." },
        },
        required: ["owner", "action", "importance", "quote"],
      },
    },
  ];

  function getSharedState() {
    if (window.PssstUI && typeof window.PssstUI.getState === "function") {
      return window.PssstUI.getState();
    }
    return {
      facts: [],
      calendar: { busy: [] },
      mode: "standard",
      muted: false,
      flagged: {},
      silenced: {},
    };
  }

  function isMuted() {
    return Boolean(getSharedState().muted);
  }

  function getActiveBrief() {
    const st = getSharedState();
    const rules = window.PssstRules;
    if (rules && rules.MODE_CONFIG && rules.MODE_CONFIG[st.mode]) {
      return rules.MODE_CONFIG[st.mode].brief;
    }
    return FALLBACK_BRIEF;
  }

  function buildSystemInstruction() {
    const today = new Date().toISOString().slice(0, 10);
    const st = getSharedState();
    const facts = Array.isArray(st.facts) ? st.facts : [];
    const factLines = facts.map(
      (f) => `${f.metric} | ${f.period} | ${f.value}${f.unit ? " " + f.unit : ""} | ${f.source}`
    );

    return [
      `You are PSSST, a silent helper listening to a live meeting. Nobody is talking to you. Never answer, greet or comment. Today is ${today}.`,
      "The user's documents contain these facts:",
      ...factLines,
      "These facts are for reference only. NEVER call `check_number` unless someone just spoke a specific number out loud — never invent a quote from the reference list above when nobody said a number.",
      "Your only job is to call tools:",
      "`check_number` when someone states a number as fact about one of those metrics. Quantities only, never dates. The `quote` must contain the exact number as it was spoken.",
      "`check_time` ONLY when a specific day or clock time is proposed or agreed (never for vague questions like \"can we meet again\" with no time). `agreed` is true only after the other person says yes. A proposal or a question (\"Can we meet Tuesday 2pm?\", \"Thursday 3:30?\") is `agreed: false`. Resolve a day name (\"Monday\") to its next date after today, never a past one.",
      "`log_promise` ONLY when a named person explicitly commits to a concrete deliverable after the call (\"I'll send…\", \"we'll update…\", \"Wei Ling will…\"). Not a promise: greetings, agenda remarks (\"before we talk renewal\"), \"let me check\", \"maybe we can\", \"we could\", \"someone should\".",
      "When people set up a next meeting, call or appointment (\"we'll have the meeting on the 12th\", \"let's catch up Thursday 3pm\"), call `check_time` with `meeting: true` and a short `title`, even if it is only proposed. A date with no clock time is fine: use 'YYYY-MM-DD'. Resolve it to the next future date. Do not also call `log_promise` for it.",
      "Do not call a tool for greetings, questions, what-ifs, targets, numbers quoted from someone else, or a number the speaker corrects in the same breath (for example '4, sorry, 6.2'). Wait for the sentence to end.",
      getActiveBrief(),
      "Give every tool call an `importance`: high, medium or low.",
      "Stay silent unless a tool result contains `say`. Then whisper those words naturally, calmly, and briefly, once, and nothing else.",
    ].join("\n");
  }

  // DOM
  const toggleBtn = document.getElementById("toggleBtn");
  const tabAudioBtn = document.getElementById("tabAudioBtn");
  const statusPill = document.getElementById("statusPill");
  const micFill = document.getElementById("micFill");
  const micThresh = document.getElementById("micThresh");
  const micStateEl = document.getElementById("micState");
  const tabFill = document.getElementById("tabFill");
  const tabStateEl = document.getElementById("tabState");
  const speakerBadge = document.getElementById("speakerBadge");
  const whisperBanner = document.getElementById("whisperBanner");
  const whisperHeadline = document.getElementById("whisperHeadline");
  const whisperSub = document.getElementById("whisperSub");
  const toolList = document.getElementById("toolList");
  const transcriptEl = document.getElementById("transcript");
  const logEl = document.getElementById("log");

  // Session state
  let ws = null;
  let audioCtx = null;
  let micStream = null;
  let workletNode = null;
  let micSource = null;
  let tabStream = null;
  let tabSource = null;
  let tabWorkletNode = null;
  let tabSinkEl = null;
  let tabMeterCtx = null;
  let tabMeterSource = null;
  let tabMeterAnalyser = null;
  let tabMeterRaf = 0;
  let mixBus = null;
  let mixWorkletNode = null;
  let setupReady = false;
  let sentInstruction = null; // what the live model was last told; null while a connection is opening
  let refreshingModel = false;
  let transcriptText = "";
  let hasToolCalls = false;

  // A6: Dual-source loudness tracking (last 3 seconds determines "you" vs "them")
  let micLoudnessWindow = [];
  let tabLoudnessWindow = [];
  let currentSpeaker = "you";

  // Mic quiet-level detection & continuous quiet-floor tracking (§4 & §9.7)
  let calibrating = false;
  let calibrationStartedAt = 0;
  let calibrationSamples = [];
  let noiseFloor = 0.008;
  let quietThreshold = 0.02;
  let lastLoudAt = 0;
  let micQuiet = true;

  function thresholdFromFloor(floor) {
    return Math.min(MAX_QUIET_THRESHOLD, Math.max(MIN_QUIET_THRESHOLD, floor * 1.8 + 0.005));
  }

  // Whisper capture & playback queues (enforced by code, §4 & §9.4/§9.6)
  let captureQueue = [];
  let playbackQueue = [];
  let isPlayingWhisper = false;
  let currentWhisperSource = null;
  let activeBannerKey = "";

  function setStatus(label, kind = "") {
    statusPill.textContent = label;
    statusPill.className = kind ? `pill ${kind}` : "pill";
  }

  function addLog(message) {
    const ts = new Date().toLocaleTimeString();
    logEl.textContent = `[${ts}] ${message}\n` + logEl.textContent;
  }

  function addToolCallRow(fc, decision) {
    if (!hasToolCalls) {
      toolList.innerHTML = "";
      hasToolCalls = true;
    }
    const row = document.createElement("div");
    row.className = "tool-row";

    const head = document.createElement("div");
    head.className = "tool-head";

    const name = document.createElement("span");
    name.className = "tool-name";
    name.textContent = fc.name;

    const ts = document.createElement("span");
    ts.className = "tool-time";
    ts.textContent = new Date().toLocaleTimeString();

    head.appendChild(name);
    head.appendChild(ts);

    const args = document.createElement("div");
    args.className = "tool-args";
    args.textContent = JSON.stringify(fc.args || {});

    const dec = document.createElement("div");
    if (decision && decision.say && !isMuted()) {
      dec.className = "tool-decision";
      dec.textContent = `→ [${decision.level || "stop"}] Whisper: "${decision.say}"`;
    } else if (decision && decision.level === "stop" && isMuted()) {
      dec.className = "tool-decision silent";
      dec.textContent = "→ [stop] Muted (card only, no sound)";
    } else if (decision && decision.level === "corrected") {
      dec.className = "tool-decision silent";
      dec.textContent = "→ [corrected] Self-corrected — whisper cancelled";
    } else {
      dec.className = "tool-decision silent";
      dec.textContent = `→ [${(decision && decision.level) || "none"}] Silent`;
    }

    row.appendChild(head);
    row.appendChild(args);
    row.appendChild(dec);
    toolList.prepend(row);
  }

  function downsampleTo16k(float32, inputRate) {
    if (inputRate === TARGET_SAMPLE_RATE) {
      const out = new Int16Array(float32.length);
      for (let i = 0; i < float32.length; i++) {
        const s = Math.max(-1, Math.min(1, float32[i]));
        out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      return out;
    }
    const ratio = inputRate / TARGET_SAMPLE_RATE;
    const newLen = Math.floor(float32.length / ratio);
    const out = new Int16Array(newLen);
    for (let i = 0; i < newLen; i++) {
      const idx = i * ratio;
      const i0 = Math.floor(idx);
      const i1 = Math.min(i0 + 1, float32.length - 1);
      const frac = idx - i0;
      const sample = float32[i0] + (float32[i1] - float32[i0]) * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    }
    return out;
  }

  function int16ToBase64(int16) {
    const bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  function computeRms(float32) {
    let sum = 0;
    for (let i = 0; i < float32.length; i++) {
      sum += float32[i] * float32[i];
    }
    return Math.sqrt(sum / float32.length);
  }

  function base64ToInt16LE(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const view = new DataView(bytes.buffer);
    const sampleCount = Math.floor(bytes.byteLength / 2);
    const out = new Int16Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      out[i] = view.getInt16(i * 2, true);
    }
    return out;
  }

  function concatInt16(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Int16Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  function showWhisperBanner(headline, sub, key = "", corrected = false) {
    activeBannerKey = key;
    whisperHeadline.textContent = headline;
    whisperSub.textContent = sub;
    whisperBanner.classList.toggle("corrected", corrected);
    whisperBanner.classList.add("show");
  }

  function playSoftTick() {
    // Code-enforced mute (§4): muted means no sound at all.
    if (isMuted() || !audioCtx) return;
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.025);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.042);
    addLog("Played soft tick");
  }

  function formatBannerSub(detail, statusText) {
    return detail ? `${detail} · ${statusText}` : statusText;
  }

  function enqueueWhisperCapture(sayText, key, bannerTitle, bannerSub) {
    const slot = {
      key: key || "",
      say: sayText,
      bannerTitle: bannerTitle || sayText,
      bannerSub: bannerSub || "",
      chunks: [],
      gotFirstAudio: false,
      timer: null,
    };
    slot.timer = setTimeout(() => {
      if (captureQueue[0] === slot) {
        finalizeActiveWhisper("fallback-timeout");
      }
    }, WHISPER_FALLBACK_MS);
    captureQueue.push(slot);
    addLog(`Waiting for whisper audio: "${sayText}"`);
  }

  function cancelWhisperForKey(key, headline) {
    if (!key) return;
    let cancelled = 0;

    captureQueue = captureQueue.filter((slot) => {
      if (slot.key === key) {
        if (slot.timer) clearTimeout(slot.timer);
        cancelled++;
        return false;
      }
      return true;
    });

    const beforePlay = playbackQueue.length;
    playbackQueue = playbackQueue.filter((item) => item.key !== key);
    cancelled += beforePlay - playbackQueue.length;

    if (cancelled > 0) {
      addLog(`Cancelled held whisper (self-corrected): ${key}`);
    }
    if (activeBannerKey === key) {
      showWhisperBanner(headline || "Corrected", "Self-correction caught — whisper cancelled.", key, true);
    }
  }

  function finalizeActiveWhisper(reason) {
    const slot = captureQueue.shift();
    if (!slot) return;
    if (slot.timer) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
    if (isMuted()) {
      addLog(`Whisper dropped (muted): "${slot.say}"`);
      return;
    }
    if (slot.chunks.length === 0) {
      addLog(`Whisper dropped (${reason}, no audio received): "${slot.say}"`);
      return;
    }
    const pcm = concatInt16(slot.chunks);
    playbackQueue.push({
      key: slot.key,
      say: slot.say,
      bannerTitle: slot.bannerTitle,
      bannerSub: slot.bannerSub,
      pcm,
    });
    addLog(`Whisper buffered (${(pcm.length / OUTPUT_SAMPLE_RATE).toFixed(2)}s, ${reason})`);
    drainPlaybackQueue();
  }

  function computeSpeakerOverWindow(micWindow, tabWindow, hasTab, fallbackSpeaker) {
    if (!hasTab) return "you";
    const avg = (arr) =>
      arr.length ? arr.reduce((sum, item) => sum + item.rms, 0) / arr.length : 0;
    const micAvg = avg(micWindow);
    const tabAvg = avg(tabWindow);
    if (tabAvg > SPEAKER_MIN_RMS && tabAvg > micAvg * TAB_LEAD_RATIO) {
      return "them";
    }
    if (micAvg > SPEAKER_MIN_RMS && micAvg >= tabAvg) {
      return "you";
    }
    return fallbackSpeaker || "you";
  }

  function paintSpeakerBadge() {
    if (!speakerBadge) return;
    if (!tabStream) {
      speakerBadge.textContent = "Speaker: You (mic only)";
      speakerBadge.className = "speaker-pill you";
      return;
    }
    if (currentSpeaker === "them") {
      speakerBadge.textContent = "Speaker: Them (Meet tab)";
      speakerBadge.className = "speaker-pill them";
    } else {
      speakerBadge.textContent = "Speaker: You (mic)";
      speakerBadge.className = "speaker-pill you";
    }
  }

  function recordLoudness(sourceKind, rms) {
    const now = performance.now();
    const cutoff = now - SPEAKER_WINDOW_MS;
    if (sourceKind === "mic") {
      micLoudnessWindow.push({ t: now, rms });
    } else {
      tabLoudnessWindow.push({ t: now, rms });
    }
    while (micLoudnessWindow.length && micLoudnessWindow[0].t < cutoff) {
      micLoudnessWindow.shift();
    }
    while (tabLoudnessWindow.length && tabLoudnessWindow[0].t < cutoff) {
      tabLoudnessWindow.shift();
    }

    const nextSpeaker = computeSpeakerOverWindow(
      micLoudnessWindow,
      tabLoudnessWindow,
      Boolean(tabStream),
      currentSpeaker
    );
    if (nextSpeaker !== currentSpeaker) {
      currentSpeaker = nextSpeaker;
      getSharedState().speaker = currentSpeaker;
      paintSpeakerBadge();
      addLog(`Active speaker → ${currentSpeaker}`);
    }
  }

  function updateTabActivity(rms) {
    if (tabFill) {
      tabFill.style.width = `${Math.min(100, Math.round(rms * 800))}%`;
    }
    if (tabStateEl) {
      tabStateEl.textContent = rms > SPEAKER_MIN_RMS ? "Talking" : "Quiet";
      tabStateEl.className = rms > SPEAKER_MIN_RMS ? "mic-state speaking" : "mic-state quiet";
    }
    recordLoudness("tab", rms);
  }

  function stopTabPreviewMeter() {
    if (tabMeterRaf) {
      cancelAnimationFrame(tabMeterRaf);
      tabMeterRaf = 0;
    }
    if (tabMeterSource) {
      try { tabMeterSource.disconnect(); } catch (_) {}
      tabMeterSource = null;
    }
    tabMeterAnalyser = null;
    if (tabMeterCtx) {
      tabMeterCtx.close().catch(() => {});
      tabMeterCtx = null;
    }
  }

  function startTabPreviewMeter() {
    stopTabPreviewMeter();
    if (!tabStream || audioCtx) return;
    try {
      tabMeterCtx = new AudioContext();
      if (tabMeterCtx.state === "suspended") {
        tabMeterCtx.resume().catch(() => {});
      }
      tabMeterSource = tabMeterCtx.createMediaStreamSource(tabStream);
      tabMeterAnalyser = tabMeterCtx.createAnalyser();
      tabMeterAnalyser.fftSize = 1024;
      const silentGain = tabMeterCtx.createGain();
      silentGain.gain.value = 0;
      tabMeterSource.connect(tabMeterAnalyser);
      tabMeterAnalyser.connect(silentGain);
      silentGain.connect(tabMeterCtx.destination);
      const buf = new Float32Array(tabMeterAnalyser.fftSize);
      const loop = () => {
        if (!tabMeterAnalyser || !tabStream || audioCtx) return;
        if (tabMeterCtx && tabMeterCtx.state === "suspended") {
          tabMeterCtx.resume().catch(() => {});
        }
        tabMeterAnalyser.getFloatTimeDomainData(buf);
        const rms = computeRms(buf);
        updateTabActivity(rms);
        tabMeterRaf = requestAnimationFrame(loop);
      };
      tabMeterRaf = requestAnimationFrame(loop);
    } catch (err) {
      addLog(`Tab preview meter unavailable: ${err && err.message ? err.message : err}`);
    }
  }

  function attachTabAudioToGraph() {
    if (!tabStream || !audioCtx || !mixBus) return;
    stopTabPreviewMeter();
    if (tabSource) {
      try { tabSource.disconnect(); } catch (_) {}
      tabSource = null;
    }
    if (tabWorkletNode) {
      try { tabWorkletNode.disconnect(); } catch (_) {}
      tabWorkletNode = null;
    }

    // Use the original tabStream directly (avoid Chromium silent-track bug on cloned MediaStreams).
    tabSource = audioCtx.createMediaStreamSource(tabStream);
    tabWorkletNode = new AudioWorkletNode(audioCtx, "pcm-capture");
    tabWorkletNode.port.onmessage = (event) => {
      const rms = computeRms(event.data);
      updateTabActivity(rms);
    };

    // Route tab audio to both its own loudness meter AND the mono-summed Gemini input bus.
    tabSource.connect(tabWorkletNode);
    const tabSilentGain = audioCtx.createGain();
    tabSilentGain.gain.value = 0;
    tabWorkletNode.connect(tabSilentGain);
    tabSilentGain.connect(audioCtx.destination);

    tabSource.connect(mixBus);
    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    addLog("Meet tab audio attached to live mixer + speaker detector");
  }

  function stopTabAudio(reason) {
    stopTabPreviewMeter();
    if (tabWorkletNode) {
      try { tabWorkletNode.disconnect(); } catch (_) {}
      tabWorkletNode = null;
    }
    if (tabSource) {
      try { tabSource.disconnect(); } catch (_) {}
      tabSource = null;
    }
    if (tabSinkEl) {
      try {
        tabSinkEl.pause();
        tabSinkEl.srcObject = null;
      } catch (_) {}
      tabSinkEl = null;
    }
    if (tabStream) {
      tabStream.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      tabStream = null;
    }
    tabLoudnessWindow = [];
    currentSpeaker = "you";
    getSharedState().speaker = "you";
    if (tabFill) tabFill.style.width = "0%";
    if (tabStateEl) {
      tabStateEl.textContent = "Off";
      tabStateEl.className = "mic-state";
    }
    if (tabAudioBtn) {
      window.PssstIcons ? window.PssstIcons.setLabel(tabAudioBtn, "screen-share", "Share tab audio") : (tabAudioBtn.textContent = "Share tab audio");
      tabAudioBtn.classList.remove("tab-on");
    }
    paintSpeakerBadge();
    if (reason) addLog(`Meet tab audio stopped (${reason})`);
  }

  async function requestTabStream() {
    try {
      return await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: "browser" },
        audio: true,
        preferCurrentTab: false,
        selfBrowserSurface: "exclude",
        systemAudio: "include",
        surfaceSwitching: "include",
      });
    } catch (err) {
      if (err && (err.name === "TypeError" || err.name === "OverconstrainedError")) {
        return await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      }
      throw err;
    }
  }

  async function toggleTabAudio() {
    if (tabStream) {
      stopTabAudio("user");
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== "function") {
      addLog("Tab audio sharing is not supported in this browser — open in Chrome.");
      return;
    }
    try {
      const stream = await requestTabStream();
      const audioTracks = stream.getAudioTracks();
      if (!audioTracks.length) {
        const vTrack = stream.getVideoTracks()[0];
        const surface = (vTrack && vTrack.getSettings && vTrack.getSettings().displaySurface) || "unknown";
        const isFirefox = /firefox/i.test(navigator.userAgent);
        stream.getTracks().forEach((t) => t.stop());
        const reason = isFirefox
          ? "Firefox does not support tab audio capture — open http://localhost:8080 in Google Chrome."
          : surface !== "browser"
            ? `You picked a "${surface}" (no audio on macOS). Click again → choose the "Chrome Tab" tab → tick "Also share tab audio".`
            : 'Tab audio toggle was OFF. Click again → pick the Meet tab → turn ON "Also share tab audio".';
        addLog(`No audio track (${surface}): ${reason}`);
        if (tabStateEl) {
          tabStateEl.textContent = isFirefox ? "Use Chrome" : "No audio";
          tabStateEl.className = "mic-state speaking";
        }
        if (speakerBadge) {
          speakerBadge.textContent = isFirefox
            ? "Open in Chrome for tab audio"
            : surface !== "browser"
              ? "Pick 'Chrome Tab' (not Window/Screen)"
              : "Turn ON 'Also share tab audio'";
          speakerBadge.className = "speaker-pill them";
        }
        return;
      }

      tabStream = stream;
      audioTracks[0].enabled = true;
      audioTracks[0].onended = () => stopTabAudio("tab share ended");
      const videoTracks = stream.getVideoTracks();
      if (videoTracks[0]) {
        videoTracks[0].onended = () => stopTabAudio("tab share ended");
      }

      // Chromium workaround: keep a muted <audio> element playing the stream so
      // MediaStreamAudioSourceNode receives live samples instead of silence.
      tabSinkEl = document.createElement("audio");
      tabSinkEl.muted = true;
      tabSinkEl.autoplay = true;
      tabSinkEl.srcObject = tabStream;
      tabSinkEl.play().catch(() => {});

      if (tabAudioBtn) {
        window.PssstIcons ? window.PssstIcons.setLabel(tabAudioBtn, "screen-share-off", "Stop tab audio") : (tabAudioBtn.textContent = "Stop tab audio");
        tabAudioBtn.classList.add("tab-on");
      }
      if (tabStateEl) {
        tabStateEl.textContent = "Listening";
        tabStateEl.className = "mic-state quiet";
      }
      paintSpeakerBadge();
      addLog(`Meet tab audio shared (${audioTracks[0].label || "tab audio"})`);

      if (audioCtx && mixBus) {
        attachTabAudioToGraph();
      } else {
        startTabPreviewMeter();
      }
    } catch (err) {
      if (err && err.name === "NotAllowedError") {
        addLog("Meet tab picker cancelled — staying on mic only.");
      } else {
        addLog(`Meet tab audio failed: ${err && err.message ? err.message : err}`);
      }
    }
  }

  function updateMicActivity(rms) {
    recordLoudness("mic", rms);
    const now = performance.now();
    const pct = Math.min(100, Math.round(rms * 400));
    micFill.style.width = `${pct}%`;

    if (calibrating) {
      if (now - calibrationStartedAt >= CALIBRATION_SKIP_MS) {
        calibrationSamples.push(rms);
      }
      micStateEl.textContent = "Calibrating…";
      micStateEl.className = "mic-state";
      if (now - calibrationStartedAt >= CALIBRATION_MS && calibrationSamples.length > 0) {
        const sorted = [...calibrationSamples].sort((a, b) => a - b);
        const p25 = sorted[Math.floor(sorted.length * 0.25)] || 0;
        noiseFloor = p25;
        quietThreshold = thresholdFromFloor(noiseFloor);
        calibrating = false;
        micThresh.style.left = `${Math.min(98, Math.round(quietThreshold * 400))}%`;
        addLog(
          `Room noise calibrated (floor=${noiseFloor.toFixed(4)}, threshold=${quietThreshold.toFixed(4)})`
        );
      }
      return;
    }

    const isLoud = rms > quietThreshold;
    micFill.classList.toggle("loud", isLoud);

    if (isLoud) {
      lastLoudAt = now;
      micQuiet = false;
      micStateEl.textContent = playbackQueue.length > 0 ? "Holding…" : "Speaking";
      micStateEl.className = "mic-state speaking";
      return;
    }

    // Continuously track quiet noise floor (fast drop on silence, gentle rise on ambient shift, frozen during speech).
    noiseFloor = rms < noiseFloor
      ? noiseFloor * 0.90 + rms * 0.10
      : noiseFloor * 0.99 + rms * 0.01;
    quietThreshold = thresholdFromFloor(noiseFloor);
    micThresh.style.left = `${Math.min(98, Math.round(quietThreshold * 400))}%`;

    if (now - lastLoudAt >= QUIET_HOLD_MS) {
      micQuiet = true;
      micStateEl.textContent = "Quiet";
      micStateEl.className = "mic-state quiet";
      if (playbackQueue.length > 0 && !isPlayingWhisper) {
        drainPlaybackQueue();
      }
    } else {
      micStateEl.textContent = playbackQueue.length > 0 ? "Waiting…" : "Pausing…";
      micStateEl.className = "mic-state speaking";
    }
  }

  function drainPlaybackQueue() {
    // Code-enforced rules (§4): never play if muted or while user's mic is active.
    if (isMuted()) {
      clearWhisperQueues();
      return;
    }
    if (isPlayingWhisper || playbackQueue.length === 0 || !audioCtx) return;
    if (!micQuiet) {
      const next = playbackQueue[0];
      showWhisperBanner(
        next.bannerTitle || next.say,
        formatBannerSub(next.bannerSub, "Waiting for you to pause…"),
        next.key
      );
      addLog(`Holding whisper until mic is quiet: "${next.say}"`);
      return;
    }

    const item = playbackQueue.shift();
    isPlayingWhisper = true;

    const buffer = audioCtx.createBuffer(1, item.pcm.length, OUTPUT_SAMPLE_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < item.pcm.length; i++) {
      channel[i] = item.pcm[i] / 32768;
    }

    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(audioCtx.destination);
    currentWhisperSource = src;

    src.onended = () => {
      if (currentWhisperSource === src) {
        currentWhisperSource = null;
      }
      isPlayingWhisper = false;
      showWhisperBanner(
        item.bannerTitle || item.say,
        formatBannerSub(item.bannerSub, "Whispered"),
        item.key
      );
      drainPlaybackQueue();
    };

    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    showWhisperBanner(
      item.bannerTitle || item.say,
      formatBannerSub(item.bannerSub, "Whispering…"),
      item.key
    );
    addLog(`Playing whisper: "${item.say}"`);
    src.start();
  }

  function clearWhisperQueues() {
    for (const slot of captureQueue) {
      if (slot.timer) clearTimeout(slot.timer);
    }
    captureQueue = [];
    playbackQueue = [];
    if (currentWhisperSource) {
      try {
        currentWhisperSource.stop();
      } catch (_) {}
      currentWhisperSource = null;
    }
    isPlayingWhisper = false;
  }

  // Immediately stop/drop any pending audio if Mute is turned on.
  window.addEventListener("pssst:mute-change", (ev) => {
    if (ev.detail && ev.detail.muted) {
      clearWhisperQueues();
      whisperBanner.classList.remove("show");
      addLog("Mute on — cleared pending/playing audio (cards only)");
    }
  });

  // Cancel any held whisper when user taps Deconflicted / Resolved / Fix later on a card.
  window.addEventListener("pssst:flag-resolved", (ev) => {
    if (ev.detail && ev.detail.key) {
      cancelWhisperForKey(ev.detail.key, ev.detail.headline);
    }
  });

  async function startMic() {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    audioCtx = new AudioContext();
    if (audioCtx.state === "suspended") {
      await audioCtx.resume();
    }

    const workletCode = `
      class PcmCaptureProcessor extends AudioWorkletProcessor {
        constructor() {
          super();
          this.buf = [];
          this.bufLen = 0;
          this.chunkSize = Math.round(sampleRate * 0.1);
        }
        process(inputs) {
          const input = inputs[0] && inputs[0][0];
          if (!input) return true;
          this.buf.push(new Float32Array(input));
          this.bufLen += input.length;
          if (this.bufLen >= this.chunkSize) {
            const merged = new Float32Array(this.bufLen);
            let offset = 0;
            for (const part of this.buf) {
              merged.set(part, offset);
              offset += part.length;
            }
            this.port.postMessage(merged, [merged.buffer]);
            this.buf = [];
            this.bufLen = 0;
          }
          return true;
        }
      }
      registerProcessor("pcm-capture", PcmCaptureProcessor);
    `;
    const blobUrl = URL.createObjectURL(
      new Blob([workletCode], { type: "application/javascript" })
    );
    await audioCtx.audioWorklet.addModule(blobUrl);
    URL.revokeObjectURL(blobUrl);

    calibrating = true;
    calibrationStartedAt = performance.now();
    calibrationSamples = [];
    noiseFloor = 0.008;
    quietThreshold = 0.02;
    lastLoudAt = 0;
    micQuiet = false;
    micThresh.style.left = `${Math.min(98, Math.round(quietThreshold * 400))}%`;

    micSource = audioCtx.createMediaStreamSource(micStream);
    workletNode = new AudioWorkletNode(audioCtx, "pcm-capture");
    workletNode.port.onmessage = (event) => {
      const rms = computeRms(event.data);
      updateMicActivity(rms);
    };

    // Mix bus sums mic + stereo Meet tab audio down to mono before Gemini 4 Live.
    mixBus = audioCtx.createGain();
    mixBus.gain.value = 1.0;
    mixBus.channelCount = 1;
    mixBus.channelCountMode = "explicit";
    mixBus.channelInterpretation = "speakers";
    mixWorkletNode = new AudioWorkletNode(audioCtx, "pcm-capture");
    mixWorkletNode.port.onmessage = (event) => {
      if (!setupReady || !ws || ws.readyState !== WebSocket.OPEN) return;
      const pcm16 = downsampleTo16k(event.data, audioCtx.sampleRate);
      ws.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              data: int16ToBase64(pcm16),
              mimeType: "audio/pcm;rate=16000",
            },
          },
        })
      );
    };

    micSource.connect(workletNode);
    micSource.connect(mixBus);
    mixBus.connect(mixWorkletNode);

    const muteGain = audioCtx.createGain();
    muteGain.gain.value = 0;
    workletNode.connect(muteGain);
    mixWorkletNode.connect(muteGain);
    muteGain.connect(audioCtx.destination);

    if (tabStream) {
      attachTabAudioToGraph();
    }
    paintSpeakerBadge();

    addLog(`Mic ready (${audioCtx.sampleRate} Hz → 16000 Hz PCM)`);
  }

  function sendSetup() {
    const instruction = buildSystemInstruction();
    const setupMsg = {
      setup: {
        model: MODEL_ID,
        generationConfig: {
          responseModalities: ["AUDIO"],
        },
        systemInstruction: {
          parts: [{ text: instruction }],
        },
        tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
        realtimeInputConfig: {
          activityHandling: "NO_INTERRUPTION",
        },
        contextWindowCompression: {
          slidingWindow: {},
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
    };
    ws.send(JSON.stringify(setupMsg));
    sentInstruction = instruction;
    addLog(`Sent Gemini 4 Live setup (${(getSharedState().facts || []).length} facts, mode=${getSharedState().mode})`);
  }

  function evaluateToolCall(toolCall) {
    if (window.PssstUI && typeof window.PssstUI.runToolCall === "function") {
      return window.PssstUI.runToolCall(toolCall);
    }
    if (typeof window.decide === "function") {
      return window.decide(toolCall, getSharedState());
    }
    return { level: "none", say: null, card: null };
  }

  function handleToolCalls(functionCalls) {
    // Evaluate all tool calls in the batch first so a same-batch self-correction suppresses the whisper.
    const activeSpeaker = tabStream ? currentSpeaker : "you";
    const evaluated = functionCalls.map((fc) => {
      const toolCall = {
        id: fc.id,
        name: fc.name,
        args: fc.args || {},
        speaker: activeSpeaker,
      };
      const decision = evaluateToolCall(toolCall);
      addToolCallRow(fc, decision);
      addLog(`Tool call (${activeSpeaker}): ${fc.name} ${JSON.stringify(fc.args || {})}`);
      return { fc, decision };
    });

    const correctedKeys = new Set();
    for (const { decision } of evaluated) {
      if (decision && decision.level === "corrected" && decision.card && decision.card.key) {
        correctedKeys.add(decision.card.key);
        cancelWhisperForKey(decision.card.key, decision.card.headline);
      }
    }

    const functionResponses = evaluated.map(({ fc, decision }) => {
      const key = (decision && decision.card && decision.card.key) || "";
      const shouldWhisper =
        !isMuted() &&
        decision &&
        decision.level === "stop" &&
        Boolean(decision.say) &&
        !correctedKeys.has(key);

      if (shouldWhisper) {
        // SPEC §4: Red card and soft tick come at once; voice waits for next pause.
        const bannerTitle = (decision.card && decision.card.bannerTitle) || decision.say;
        const bannerSub = (decision.card && decision.card.bannerSub) || "";
        playSoftTick();
        showWhisperBanner(bannerTitle, formatBannerSub(bannerSub, "Waiting for you to pause…"), key);
        enqueueWhisperCapture(decision.say, key, bannerTitle, bannerSub);
        return {
          id: fc.id,
          name: fc.name,
          scheduling: "INTERRUPT",
          response: { say: decision.say },
        };
      }

      return {
        id: fc.id,
        name: fc.name,
        scheduling: "SILENT",
        response: { say: null },
      };
    });

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
    }
  }

  async function handleWsMessage(event) {
    // SPEC §9.2: Messages arrive in the browser as a Blob.
    const raw = event.data instanceof Blob ? await event.data.text() : event.data;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      addLog(`Failed to parse server message: ${err.message}`);
      return;
    }

    if (msg.setupComplete) {
      setupReady = true;
      setStatus("Listening", "live");
      addLog("Setup complete — streaming mic audio");
      return;
    }

    if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
      handleToolCalls(msg.toolCall.functionCalls);
      return;
    }

    if (msg.serverContent) {
      const sc = msg.serverContent;
      if (sc.inputTranscription && sc.inputTranscription.text) {
        transcriptText += sc.inputTranscription.text;
        transcriptEl.textContent = transcriptText.trim();
      }
      if (sc.outputTranscription && sc.outputTranscription.text) {
        addLog(`Model output transcript: ${sc.outputTranscription.text}`);
      }

      // Code-enforced audio gate (§4): collect audio ONLY when rules.js allowed a whisper and not muted.
      const activeSlot = captureQueue[0];
      if (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) {
        for (const part of sc.modelTurn.parts) {
          if (part.inlineData && part.inlineData.data) {
            if (activeSlot && !isMuted()) {
              activeSlot.chunks.push(base64ToInt16LE(part.inlineData.data));
              activeSlot.gotFirstAudio = true;
            }
          }
        }
      }

      // SPEC §9.4 Timing trap: only stop waiting after first audio chunk arrives.
      if (activeSlot && activeSlot.gotFirstAudio && (sc.generationComplete || sc.turnComplete)) {
        finalizeActiveWhisper(sc.generationComplete ? "generationComplete" : "turnComplete");
      }
    }
  }

  async function ensureFactsLoaded() {
    const st = getSharedState();
    if (Array.isArray(st.facts) && st.facts.length > 0) return;
    try {
      const res = await fetch("/api/sample-meeting");
      if (!res.ok) return;
      const data = await res.json();
      st.facts = data.facts || [];
      st.calendar = data.calendar || { busy: [] };
    } catch (_) {}
  }

  // Files attached to the meeting may still be going through Gemini. Wait for them, so the
  // session does not start on the sample deck's numbers. Capped so a stuck file can't block the call.
  async function waitForKnowledge(timeoutMs = 60000) {
    const ui = window.PssstUI;
    if (!ui || typeof ui.isKnowledgeLoading !== "function") return;
    const deadline = Date.now() + timeoutMs;
    while (ui.isKnowledgeLoading() && Date.now() < deadline) {
      setStatus("Reading files...");
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }

  async function fetchLiveToken() {
    const res = await fetch("/token", { method: "POST" });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.detail || `Token endpoint returned ${res.status}`);
    }
    return (await res.json()).token;
  }

  // Each handler ignores a socket that is no longer the current one, so swapping in a new
  // connection (refreshModelFacts) does not stop the session.
  function openModelSocket(token) {
    const socket = new WebSocket(`${WS_BASE}?access_token=${encodeURIComponent(token)}`);
    ws = socket;
    setupReady = false;
    sentInstruction = null;
    socket.onopen = () => {
      if (ws !== socket) return;
      addLog("WebSocket connected");
      sendSetup();
    };
    socket.onmessage = (event) => {
      if (ws === socket) handleWsMessage(event);
    };
    socket.onerror = () => {
      if (ws !== socket) return;
      setStatus("Error", "err");
      addLog("WebSocket error (check console / network)");
      showStartError("lost connection to Gemini Live. Try Start again.");
    };
    socket.onclose = (ev) => {
      addLog(`WebSocket closed (code=${ev.code}, reason=${ev.reason || "none"})`);
      if (ws === socket) stopSession();
    };
  }

  // The model only learns the facts from its setup message, and a connection takes one setup.
  // So when the documents change mid-call, open a fresh connection and drop the old one.
  // The mic keeps running; the model forgets what was said before the switch.
  async function refreshModelFacts() {
    const old = ws;
    if (!old || refreshingModel || sentInstruction === null) return;
    const ui = window.PssstUI;
    if (ui && typeof ui.isKnowledgeLoading === "function" && ui.isKnowledgeLoading()) return;
    if (buildSystemInstruction() === sentInstruction) return;
    refreshingModel = true;
    try {
      addLog("Documents changed, reconnecting Gemini 4 Live with the new facts");
      const token = await fetchLiveToken();
      if (ws !== old) return; // stopped while fetching the token
      clearWhisperQueues();
      openModelSocket(token);
      old.close();
      setStatus("Updating facts...");
    } catch (err) {
      addLog(`Could not refresh facts, keeping the current session: ${err && err.message ? err.message : err}`);
    } finally {
      refreshingModel = false;
    }
  }
  window.addEventListener("pssst:facts-changed", refreshModelFacts);

  async function startSession() {
    toggleBtn.disabled = true;
    setStatus("Connecting...");

    try {
      await waitForKnowledge();
      setStatus("Connecting...");
      await ensureFactsLoaded();

      addLog("Requesting ephemeral token...");
      const token = await fetchLiveToken();
      addLog("Ephemeral token received");

      await startMic();

      openModelSocket(token);

      if (fallbackEl) {
        fallbackEl.remove();
        fallbackEl = null;
      }
      window.PssstIcons ? window.PssstIcons.setLabel(toggleBtn, "square", "Stop") : (toggleBtn.textContent = "Stop");
      toggleBtn.classList.add("stop");
      toggleBtn.disabled = false;
    } catch (err) {
      const micBlocked =
        err && (err.name === "NotAllowedError" || err.name === "SecurityError") && isEmbedded();
      if (micBlocked) {
        setStatus("Mic blocked", "err");
        addLog(`Start failed: mic blocked inside this frame (${err.name}: ${err.message})`);
        showOpenInTab("Meet's side panel won't share your mic. Open PSSST in its own tab beside Meet.");
      } else {
        setStatus("Error", "err");
        addLog(`Start failed: ${err && err.message ? err.message : err}`);
        showStartError(err && err.message ? err.message : String(err));
      }
      stopSession();
    }
  }

  // ---- Meet side panel fallback (SPEC §10 decision gate) ----
  function isEmbedded() {
    try {
      return window.self !== window.top;
    } catch (_) {
      return true;
    }
  }

  function frameAllows(feature) {
    const policy = document.permissionsPolicy || document.featurePolicy;
    if (!policy || typeof policy.allowsFeature !== "function") return true;
    try {
      return policy.allowsFeature(feature);
    } catch (_) {
      return true;
    }
  }

  function standaloneUrl() {
    return window.location.origin + "/";
  }

  let fallbackEl = null;
  function ensureFallbackEl() {
    if (fallbackEl) return fallbackEl;
    fallbackEl = document.createElement("div");
    fallbackEl.className = "hint";
    fallbackEl.setAttribute("role", "alert");
    const controls = toggleBtn.closest(".controls") || toggleBtn.parentElement;
    controls.parentElement.insertBefore(fallbackEl, controls.nextSibling);
    return fallbackEl;
  }

  function showOpenInTab(message) {
    const el = ensureFallbackEl();
    el.innerHTML = "";
    const p = document.createElement("p");
    p.style.margin = "0 0 10px";
    p.textContent = message;
    const a = document.createElement("a");
    a.href = standaloneUrl();
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Open PSSST in a new tab";
    a.style.fontWeight = "600";
    el.append(p, a);
  }

  function showStartError(message) {
    const el = ensureFallbackEl();
    el.textContent = `Couldn't start: ${message}`;
  }

  function checkEmbeddedMic() {
    if (!isEmbedded()) return;
    if (!frameAllows("microphone")) {
      setStatus("Mic blocked", "err");
      addLog("This frame's permissions policy blocks the microphone (Meet side panel).");
      showOpenInTab("Meet's side panel won't share your mic. Open PSSST in its own tab beside Meet.");
    }
    if (tabAudioBtn && !frameAllows("display-capture")) {
      tabAudioBtn.disabled = true;
      tabAudioBtn.title = "Tab audio isn't available inside Meet's side panel";
    }
  }

  function stopSession() {
    setupReady = false;
    clearWhisperQueues();
    if (ws) {
      const socket = ws;
      ws = null;
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close();
      }
    }
    if (mixWorkletNode) {
      mixWorkletNode.disconnect();
      mixWorkletNode = null;
    }
    if (mixBus) {
      mixBus.disconnect();
      mixBus = null;
    }
    if (workletNode) {
      workletNode.disconnect();
      workletNode = null;
    }
    if (micSource) {
      micSource.disconnect();
      micSource = null;
    }
    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null;
    }
    if (tabWorkletNode) {
      try { tabWorkletNode.disconnect(); } catch (_) {}
      tabWorkletNode = null;
    }
    if (tabSource) {
      try { tabSource.disconnect(); } catch (_) {}
      tabSource = null;
    }
    micLoudnessWindow = [];
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    if (tabStream) {
      startTabPreviewMeter();
    }
    micFill.style.width = "0%";
    micFill.classList.remove("loud");
    calibrating = false;
    micQuiet = true;
    micStateEl.textContent = "Off";
    micStateEl.className = "mic-state";
    whisperBanner.classList.remove("show");
    window.PssstIcons ? window.PssstIcons.setLabel(toggleBtn, "mic", "Start listening") : (toggleBtn.textContent = "Start listening");
    toggleBtn.classList.remove("stop");
    toggleBtn.disabled = false;
    if (!statusPill.classList.contains("err")) {
      setStatus("Idle");
    }
  }

  toggleBtn.addEventListener("click", () => {
    if (ws) {
      setStatus("Idle");
      stopSession();
    } else {
      startSession();
    }
  });

  if (tabAudioBtn) {
    tabAudioBtn.addEventListener("click", toggleTabAudio);
  }

  window.PssstAudio = {
    stop: stopSession,
    toggleTabAudio,
    getSpeaker: () => (tabStream ? currentSpeaker : "you"),
    computeSpeakerOverWindow,
  };

  // SPEC §10: Non-breaking Google Meet Side Panel Add-on initialization.
  // Skips completely in standalone tab mode (no meet_sdk query param).
  async function initMeetAddon() {
    const params = new URLSearchParams(window.location.search);
    if (!window.meet || !params.has("meet_sdk")) return;
    try {
      const res = await fetch("/config");
      const cfg = res.ok ? await res.json() : {};
      if (!cfg.cloud_project_number) {
        addLog("Meet add-on: CLOUD_PROJECT_NUMBER is not configured in /config");
        return;
      }
      const session = await window.meet.addon.createAddonSession({
        cloudProjectNumber: cfg.cloud_project_number,
      });
      await session.createSidePanelClient();
      addLog("Meet add-on side panel client initialized");
    } catch (err) {
      addLog(`Meet add-on init error: ${err.message}`);
    }
  }

  initMeetAddon();
  checkEmbeddedMic();
})();
