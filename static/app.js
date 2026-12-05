(() => {
  const WS_BASE =
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
  const MODEL_ID = "models/gemini-4-live";
  const TARGET_SAMPLE_RATE = 16000;
  const OUTPUT_SAMPLE_RATE = 24000;
  const WHISPER_FALLBACK_MS = 8000;
  const CALIBRATION_MS = 2000;
  const QUIET_HOLD_MS = 700;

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
      `You are Second Chair, a silent helper listening to a live meeting. Nobody is talking to you. Never answer, greet or comment. Today is ${today}.`,
      "The user's documents contain these facts:",
      ...factLines,
      "These facts are for reference only. Never call a tool about a fact unless someone has just said it out loud.",
      "Your only job is to call tools:",
      "`check_number` when someone states a number as fact about one of those metrics. Quantities only, never dates. The `quote` must contain the number as it was spoken.",
      "`check_time` when a meeting time is proposed or agreed. `agreed` is true only after the other person says yes. A proposal or a question (\"Can we meet Tuesday 2pm?\", \"Thursday 3:30?\") is `agreed: false`. Resolve a day name (\"Monday\") to its next date after today, never a past one.",
      "`log_promise` when a named person commits to a specific action (\"I'll…\", \"we'll…\", \"Wei Ling will…\"). Not a promise: \"let me check\", \"maybe we can\", \"we could\", \"someone should\".",
      "Do not call a tool for greetings, questions, what-ifs, targets, numbers quoted from someone else, or a number the speaker corrects in the same breath (for example '4, sorry, 6.2'). Wait for the sentence to end.",
      getActiveBrief(),
      "Give every tool call an `importance`: high, medium or low.",
      "Stay silent unless a tool result contains `say`. Then say exactly those words, quietly, once, and nothing else.",
    ].join("\n");
  }

  // DOM
  const toggleBtn = document.getElementById("toggleBtn");
  const statusPill = document.getElementById("statusPill");
  const micFill = document.getElementById("micFill");
  const micThresh = document.getElementById("micThresh");
  const micStateEl = document.getElementById("micState");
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
  let setupReady = false;
  let transcriptText = "";
  let hasToolCalls = false;

  // Mic quiet-level detection & 2-second room calibration (§4 & §9.7)
  let calibrating = false;
  let calibrationStartedAt = 0;
  let calibrationSamples = [];
  let quietThreshold = 0.02;
  let lastLoudAt = 0;
  let micQuiet = true;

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

  function enqueueWhisperCapture(sayText, key) {
    const slot = {
      key: key || "",
      say: sayText,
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

  function cancelWhisperForKey(key) {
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
      showWhisperBanner("Corrected", "Self-correction caught — whisper cancelled.", key, true);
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
    playbackQueue.push({ key: slot.key, say: slot.say, pcm });
    addLog(`Whisper buffered (${(pcm.length / OUTPUT_SAMPLE_RATE).toFixed(2)}s, ${reason})`);
    drainPlaybackQueue();
  }

  function updateMicActivity(rms) {
    const now = performance.now();
    const pct = Math.min(100, Math.round(rms * 400));
    micFill.style.width = `${pct}%`;

    if (calibrating) {
      calibrationSamples.push(rms);
      micStateEl.textContent = "Calibrating…";
      micStateEl.className = "mic-state";
      if (now - calibrationStartedAt >= CALIBRATION_MS && calibrationSamples.length > 0) {
        const sorted = [...calibrationSamples].sort((a, b) => a - b);
        const p75 = sorted[Math.floor(sorted.length * 0.75)] || 0;
        quietThreshold = Math.min(0.12, Math.max(0.012, p75 * 2.2 + 0.006));
        calibrating = false;
        micThresh.style.left = `${Math.min(98, Math.round(quietThreshold * 400))}%`;
        addLog(
          `Room noise calibrated (ambient=${p75.toFixed(4)}, threshold=${quietThreshold.toFixed(4)})`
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
      showWhisperBanner(next.say, "Tick played — holding whisper until you pause…", next.key);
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
      showWhisperBanner(item.say, "Whispered", item.key);
      drainPlaybackQueue();
    };

    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    showWhisperBanner(item.say, "Whispering…", item.key);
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
    lastLoudAt = 0;
    micQuiet = false;
    micThresh.style.left = `${Math.min(98, Math.round(quietThreshold * 400))}%`;

    micSource = audioCtx.createMediaStreamSource(micStream);
    workletNode = new AudioWorkletNode(audioCtx, "pcm-capture");
    workletNode.port.onmessage = (event) => {
      const samples = event.data;
      const rms = computeRms(samples);
      updateMicActivity(rms);

      if (!setupReady || !ws || ws.readyState !== WebSocket.OPEN) return;

      const pcm16 = downsampleTo16k(samples, audioCtx.sampleRate);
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
    const muteGain = audioCtx.createGain();
    muteGain.gain.value = 0;
    workletNode.connect(muteGain);
    muteGain.connect(audioCtx.destination);

    addLog(`Mic ready (${audioCtx.sampleRate} Hz → 16000 Hz PCM)`);
  }

  function sendSetup() {
    const setupMsg = {
      setup: {
        model: MODEL_ID,
        generationConfig: {
          responseModalities: ["AUDIO"],
        },
        systemInstruction: {
          parts: [{ text: buildSystemInstruction() }],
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
    const evaluated = functionCalls.map((fc) => {
      const toolCall = {
        id: fc.id,
        name: fc.name,
        args: fc.args || {},
        speaker: "you",
      };
      const decision = evaluateToolCall(toolCall);
      addToolCallRow(fc, decision);
      addLog(`Tool call: ${fc.name} ${JSON.stringify(fc.args || {})}`);
      return { fc, decision };
    });

    const correctedKeys = new Set();
    for (const { decision } of evaluated) {
      if (decision && decision.level === "corrected" && decision.card && decision.card.key) {
        correctedKeys.add(decision.card.key);
        cancelWhisperForKey(decision.card.key);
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
        playSoftTick();
        showWhisperBanner(decision.say, "Tick played — waiting for you to pause…", key);
        enqueueWhisperCapture(decision.say, key);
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

  async function startSession() {
    toggleBtn.disabled = true;
    setStatus("Connecting...");
    addLog("Requesting ephemeral token...");

    try {
      await ensureFactsLoaded();

      const res = await fetch("/token", { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.detail || `Token endpoint returned ${res.status}`);
      }
      const { token } = await res.json();
      addLog("Ephemeral token received");

      await startMic();

      const wsUrl = `${WS_BASE}?access_token=${encodeURIComponent(token)}`;
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        addLog("WebSocket connected");
        sendSetup();
      };
      ws.onmessage = handleWsMessage;
      ws.onerror = () => {
        setStatus("Error", "err");
        addLog("WebSocket error (check console / network)");
      };
      ws.onclose = (ev) => {
        addLog(`WebSocket closed (code=${ev.code}, reason=${ev.reason || "none"})`);
        stopSession();
      };

      toggleBtn.textContent = "Stop";
      toggleBtn.classList.add("stop");
      toggleBtn.disabled = false;
    } catch (err) {
      setStatus("Error", "err");
      addLog(`Start failed: ${err.message}`);
      stopSession();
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
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    micFill.style.width = "0%";
    micFill.classList.remove("loud");
    calibrating = false;
    micQuiet = true;
    micStateEl.textContent = "Off";
    micStateEl.className = "mic-state";
    whisperBanner.classList.remove("show");
    toggleBtn.textContent = "Start listening";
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

  window.PssstAudio = {
    stop: stopSession,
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
})();
