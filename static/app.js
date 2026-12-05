(() => {
  const WS_BASE =
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
  const MODEL_ID = "models/gemini-4-live";
  const TARGET_SAMPLE_RATE = 16000;
  const OUTPUT_SAMPLE_RATE = 24000;
  const WHISPER_FALLBACK_MS = 8000;
  const CALIBRATION_MS = 2000;
  const QUIET_HOLD_MS = 700;

  // Sample facts from demo/deck.html (Lumen Desk — Q3 2026 Business Review)
  const SAMPLE_FACTS = [
    "ARR | Q3 2026 | S$4.8M | Your deck, p.2",
    "ARR growth | Q3 2026 vs Q2 2026 | 12% | Your deck, p.2",
    "paying customers | Q3 2026 | 312 | Your deck, p.2",
    "net revenue retention | Q3 2026 | 108% | Your deck, p.2",
    "gross margin | Q3 2026 | 71% | Your deck, p.2",
    "headcount | Q3 2026 | 46 | Your deck, p.2",
    "ARR | Q2 2026 | S$4.29M | Your deck, p.3",
    "new customers | Q3 2026 | 34 | Your deck, p.3",
    "new customers | Q2 2026 | 27 | Your deck, p.3",
    "average deal size | Q3 2026 | S$15,400/year | Your deck, p.3",
    "CAC payback | Q3 2026 | 14 months | Your deck, p.3",
    "sales cycle | Q3 2026 | 38 days | Your deck, p.3",
    "churn rate | Q4 2025 | 5.1% | Your deck, p.4",
    "churn rate | Q1 2026 | 4.8% | Your deck, p.4",
    "churn rate | Q2 2026 | 5.5% | Your deck, p.4",
    "churn rate | Q3 2026 | 6.2% | Your deck, p.4",
    "Pro plan price | today | S$22/seat/month | Your deck, p.5",
    "Pro plan price | proposed from 1 Feb 2027 | S$24/seat/month | Your deck, p.5",
    "Enterprise plan price | today | S$38/seat/month | Your deck, p.5",
    "Enterprise plan price | proposed from 1 Feb 2027 | S$41/seat/month | Your deck, p.5",
    "maximum discount without CEO approval | current | 15% | Your deck, p.5",
    "Harbour Logistics seats | current | 240 | Your deck, p.6",
    "Harbour Logistics discount | current | 12% | Your deck, p.6",
    "Harbour Logistics contract value | current | S$96,307/year | Your deck, p.6",
    "Harbour Logistics renewal date | current | 31 January 2027 | Your deck, p.6",
    "support first-response time | Q3 2026 | 2.4 hours | Your deck, p.6",
    "engineering team | current | 19 staff | Your deck, p.7",
  ];

  const STANDARD_BRIEF =
    "This is a client renewal and pricing call. Business metrics, pricing, discounts, seat counts, agreed meeting times, and concrete commitments matter most: mark those importance: high. Small talk and side comments are low.";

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

  function buildSystemInstruction() {
    const today = new Date().toISOString().slice(0, 10);
    return [
      `You are Second Chair, a silent helper listening to a live meeting. Nobody is talking to you. Never answer, greet or comment. Today is ${today}.`,
      "The user's documents contain these facts:",
      ...SAMPLE_FACTS,
      "These facts are for reference only. Never call a tool about a fact unless someone has just said it out loud.",
      "Your only job is to call tools:",
      "`check_number` when someone states a number as fact about one of those metrics. Quantities only, never dates. The `quote` must contain the number as it was spoken.",
      "`check_time` when a meeting time is proposed or agreed. `agreed` is true only after the other person says yes. A proposal or a question (\"Can we meet Tuesday 2pm?\", \"Thursday 3:30?\") is `agreed: false`. Resolve a day name (\"Monday\") to its next date after today, never a past one.",
      "`log_promise` when a named person commits to a specific action (\"I'll…\", \"we'll…\", \"Wei Ling will…\"). Not a promise: \"let me check\", \"maybe we can\", \"we could\", \"someone should\".",
      "Do not call a tool for greetings, questions, what-ifs, targets, numbers quoted from someone else, or a number the speaker corrects in the same breath. Wait for the sentence to end.",
      STANDARD_BRIEF,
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

  // Rule engine state (shared with rules.js / fake-rules.js)
  let ruleState = createRuleState();

  // Whisper capture & playback queues (enforced by code, §4 & §9.4/§9.6)
  let captureQueue = [];
  let playbackQueue = [];
  let isPlayingWhisper = false;
  let currentWhisperSource = null;

  function createRuleState() {
    return {
      facts: [],
      calendar: { busy: [] },
      mode: "standard",
      muted: false,
      flagged: {},
    };
  }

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
    if (decision && decision.say) {
      dec.className = "tool-decision";
      dec.textContent = `→ [${decision.level || "stop"}] Whisper: "${decision.say}"`;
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

  function enqueueWhisperCapture(sayText) {
    const slot = {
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

  function finalizeActiveWhisper(reason) {
    const slot = captureQueue.shift();
    if (!slot) return;
    if (slot.timer) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
    if (slot.chunks.length === 0) {
      addLog(`Whisper dropped (${reason}, no audio received): "${slot.say}"`);
      return;
    }
    const pcm = concatInt16(slot.chunks);
    playbackQueue.push({ say: slot.say, pcm });
    addLog(`Whisper buffered (${(pcm.length / OUTPUT_SAMPLE_RATE).toFixed(2)}s, ${reason})`);
    drainPlaybackQueue();
  }

  function showWhisperBanner(headline, sub) {
    whisperHeadline.textContent = headline;
    whisperSub.textContent = sub;
    whisperBanner.classList.add("show");
  }

  function playSoftTick() {
    if (!audioCtx) return;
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
    // Code-enforced rule (§4): never play a whisper while the user's mic is active.
    if (isPlayingWhisper || playbackQueue.length === 0 || !audioCtx) return;
    if (!micQuiet) {
      const next = playbackQueue[0];
      showWhisperBanner(next.say, "Tick played — holding whisper until you pause…");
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
      showWhisperBanner(item.say, "Whispered");
      drainPlaybackQueue();
    };

    if (audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    showWhisperBanner(item.say, "Whispering…");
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
    // Keep the audio graph alive without routing mic audio to speakers.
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
    addLog("Sent Gemini 4 Live setup");
  }

  function handleToolCalls(functionCalls) {
    const functionResponses = functionCalls.map((fc) => {
      const toolCall = {
        id: fc.id,
        name: fc.name,
        args: fc.args || {},
        speaker: "you",
      };
      const decision =
        typeof window.decide === "function"
          ? window.decide(toolCall, ruleState)
          : { level: null, say: null, card: null };

      addToolCallRow(fc, decision);
      addLog(`Tool call: ${fc.name} ${JSON.stringify(fc.args || {})}`);

      if (decision && decision.say) {
        // SPEC §4: Red card and soft tick come at once; voice waits for next pause.
        playSoftTick();
        showWhisperBanner(decision.say, "Tick played — waiting for you to pause…");
        enqueueWhisperCapture(decision.say);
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

      // Code-enforced audio gate (§4): collect audio ONLY when rules.js allowed a whisper.
      const activeSlot = captureQueue[0];
      if (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) {
        for (const part of sc.modelTurn.parts) {
          if (part.inlineData && part.inlineData.data) {
            if (activeSlot) {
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

  async function startSession() {
    toggleBtn.disabled = true;
    setStatus("Connecting...");
    addLog("Requesting ephemeral token...");

    try {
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
    ruleState = createRuleState();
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
})();
