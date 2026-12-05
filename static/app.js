(() => {
  const WS_BASE =
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
  const MODEL_ID = "models/gemini-4-live";
  const TARGET_SAMPLE_RATE = 16000;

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

  function setStatus(label, kind = "") {
    statusPill.textContent = label;
    statusPill.className = kind ? `pill ${kind}` : "pill";
  }

  function addLog(message) {
    const ts = new Date().toLocaleTimeString();
    logEl.textContent = `[${ts}] ${message}\n` + logEl.textContent;
  }

  function addToolCallRow(fc) {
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

    row.appendChild(head);
    row.appendChild(args);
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

    micSource = audioCtx.createMediaStreamSource(micStream);
    workletNode = new AudioWorkletNode(audioCtx, "pcm-capture");
    workletNode.port.onmessage = (event) => {
      const samples = event.data;
      const rms = computeRms(samples);
      micFill.style.width = `${Math.min(100, Math.round(rms * 400))}%`;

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
      addToolCallRow(fc);
      addLog(`Tool call: ${fc.name} ${JSON.stringify(fc.args || {})}`);
      // Ticket A1: display tool calls and reply silently so the session stays quiet.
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
