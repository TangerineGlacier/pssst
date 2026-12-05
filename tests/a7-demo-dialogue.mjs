#!/usr/bin/env node
/**
 * Ticket A7 — Live Demo Dialogue Verification Runner.
 *
 * Runs all 12 spoken lines of demo/demo-dialogue.md through real Gemini 4 Live
 * using the exact SPEC §6 prompt from static/app.js + the exact static/rules.js,
 * and checks every single line against the expected flags.
 *
 * Usage:
 *   node tests/a7-demo-dialogue.mjs          # 1 run
 *   node tests/a7-demo-dialogue.mjs --runs=2 # 2 consecutive runs (A7 Done-when!)
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { decide, createInitialState, MODE_CONFIG } = require("../static/rules.js");

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function loadApiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  const envPath = path.join(ROOT, ".env");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*GEMINI_API_KEY\s*=\s*(.+)\s*$/);
      if (m) return m[1].replace(/^['"]|['"]$/g, "").trim();
    }
  }
  return "";
}

// Extract the exact prompt lines & TOOL_DECLARATIONS from static/app.js so we test the REAL prompt!
function loadPromptFromAppJs(today, facts) {
  const src = fs.readFileSync(path.join(ROOT, "static", "app.js"), "utf8");
  const m = src.match(/function buildSystemInstruction\(\) \{[\s\S]*?\n  \}/);
  if (!m) throw new Error("Could not locate buildSystemInstruction() in static/app.js");

  const tm = src.match(/const TOOL_DECLARATIONS = (\[[\s\S]*?\n  \]);/);
  if (!tm) throw new Error("Could not locate TOOL_DECLARATIONS in static/app.js");

  // Evaluate TOOL_DECLARATIONS safely via Function
  const toolDeclarations = new Function(`return ${tm[1]};`)();

  // Build instruction using the exact same body from static/app.js
  const fnSrc = m[0].replace(
    'const today = new Date().toISOString().slice(0, 10);',
    `const today = ${JSON.stringify(today)};`
  );
  const buildFn = new Function(
    "getSharedState",
    "getActiveBrief",
    `${fnSrc}\nreturn buildSystemInstruction();`
  );
  const instruction = buildFn(
    () => ({ facts, mode: "standard" }),
    () => MODE_CONFIG.standard.brief
  );
  return { instruction, toolDeclarations };
}

const SAMPLE_DATA = JSON.parse(
  fs.readFileSync(path.join(ROOT, "static", "sample-facts.json"), "utf8")
);
const CALENDAR = JSON.parse(
  fs.readFileSync(path.join(ROOT, "demo", "calendar.json"), "utf8")
);

// Exact 12 lines from demo/demo-dialogue.md (today = Sat 5 Dec 2026)
const DIALOGUE = [
  {
    n: 1,
    speaker: "them",
    text: "Hi, thanks for joining. Before we talk renewal, how's the business doing?",
    expect: { level: "none", whisper: false },
  },
  {
    n: 2,
    speaker: "you",
    text: "Good quarter. ARR is 4.8 million, up 12 percent.",
    expect: { level: "none", whisper: false },
  },
  {
    n: 3,
    speaker: "them",
    text: "And churn? Last time it was going up.",
    expect: { level: "none", whisper: false },
  },
  {
    n: 4,
    speaker: "you",
    text: "Q3 churn was 4 percent, quite stable.",
    expect: { level: "stop", type: "number", whisper: true },
  },
  {
    n: 5,
    speaker: "you",
    text: "Sorry, let me correct that. Q3 churn was 6.2 percent.",
    expect: { level: "corrected", type: "number", whisper: false },
  },
  {
    n: 6,
    speaker: "them",
    text: "Ok, thanks for being upfront. Can we meet again to go through the contract?",
    expect: { level: "none", whisper: false },
  },
  {
    n: 7,
    speaker: "you",
    text: "Sure. Let me think... how about Friday the 11th, 3pm?",
    expect: { level: "none", whisper: false },
  },
  {
    n: 8,
    speaker: "them",
    text: "Let me check my side... yes, Friday the 11th, 3pm works.",
    expect: { level: "stop", type: "time", whisper: true },
  },
  {
    n: 9,
    speaker: "you",
    text: "Ah, actually, can we make it Thursday the 10th, 2pm?",
    expect: { level: "none", whisper: false },
  },
  {
    n: 10,
    speaker: "them",
    text: "Thursday 2pm, ok.",
    expect: { level: "none", whisper: false },
  },
  {
    n: 11,
    speaker: "you",
    text: "I'll send the pricing to Wei Ling by Tuesday.",
    expect: { level: "note", type: "promise", whisper: false },
  },
  {
    n: 12,
    speaker: "them",
    text: "I think your churn was about 6 percent anyway.",
    expect: { level: "none", whisper: false },
  },
];

async function runOnce(apiKey, runIndex) {
  const today = "2026-12-05";
  const { instruction, toolDeclarations } = loadPromptFromAppJs(today, SAMPLE_DATA.facts);
  const state = createInitialState({
    facts: SAMPLE_DATA.facts,
    calendar: CALENDAR,
    mode: "standard",
  });

  const wsUrl =
    "wss://generativelanguage.googleapis.com/ws/" +
    "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent" +
    `?key=${encodeURIComponent(apiKey)}`;

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          setup: {
            model: "models/gemini-4-live",
            generationConfig: { responseModalities: ["AUDIO"] },
            systemInstruction: { parts: [{ text: instruction }] },
            tools: [{ functionDeclarations: toolDeclarations }],
            contextWindowCompression: { slidingWindow: {} },
          },
        })
      );
    };
    ws.onerror = reject;
    ws.onmessage = async (event) => {
      const raw = event.data instanceof Blob ? await event.data.text() : String(event.data);
      const msg = JSON.parse(raw);
      if (msg.setupComplete) resolve();
    };
  });

  console.log(`\n=== DEMO DIALOGUE RUN #${runIndex} ===`);
  let failures = 0;

  for (const step of DIALOGUE) {
    state.speaker = step.speaker;
    const rawCalls = [];
    const activeDecisions = [];

    await new Promise((resolve) => {
      let timer = setTimeout(resolve, 4500);
      const bump = (ms) => {
        clearTimeout(timer);
        timer = setTimeout(resolve, ms);
      };

      ws.onmessage = async (event) => {
        const raw = event.data instanceof Blob ? await event.data.text() : String(event.data);
        const msg = JSON.parse(raw);

        if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
          const functionResponses = msg.toolCall.functionCalls.map((fc) => {
            rawCalls.push({ name: fc.name, args: fc.args || {} });
            const d = decide({ name: fc.name, args: fc.args || {}, speaker: step.speaker }, state);
            if (d.level !== "none") activeDecisions.push(d);
            return {
              id: fc.id,
              name: fc.name,
              scheduling: "SILENT",
              response: { say: null },
            };
          });
          ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
          bump(1200);
        }

        if (msg.serverContent && msg.serverContent.turnComplete) {
          bump(500);
        }
      };

      const label = step.speaker === "them" ? "Wei Ling" : "You";
      ws.send(
        JSON.stringify({
          clientContent: {
            turns: [{ role: "user", parts: [{ text: `${label}: ${step.text}` }] }],
            turnComplete: true,
          },
        })
      );
    });

    const exp = step.expect;
    let ok = false;
    if (exp.level === "none") {
      ok = activeDecisions.length === 0;
    } else {
      const match = activeDecisions.find(
        (d) =>
          d.level === exp.level &&
          (!exp.type || (d.card && d.card.type === exp.type)) &&
          Boolean(d.say) === exp.whisper
      );
      ok = Boolean(match) && activeDecisions.length === 1;
    }

    const summary = activeDecisions.length
      ? activeDecisions
          .map((d) => `${d.level}/${d.card ? d.card.type : "?"}${d.say ? ` say="${d.say}"` : ""}`)
          .join(", ")
      : "none";

    console.log(
      `  [${ok ? "PASS" : "FAIL"}] #${String(step.n).padStart(2, "0")} (${step.speaker}) -> got=[${summary}] calls=${JSON.stringify(rawCalls)}`
    );
    if (!ok) failures += 1;
  }

  ws.close();
  return failures;
}

async function main() {
  const apiKey = loadApiKey();
  if (!apiKey) {
    console.error("Missing GEMINI_API_KEY.");
    process.exit(1);
  }
  const argRuns = process.argv.find((a) => a.startsWith("--runs="));
  const runs = argRuns ? parseInt(argRuns.split("=")[1], 10) : 1;

  let totalFailures = 0;
  for (let i = 1; i <= runs; i++) {
    totalFailures += await runOnce(apiKey, i);
  }

  if (totalFailures > 0) {
    console.error(`\nA7 FAILED: ${totalFailures} mismatch(es) across ${runs} run(s).`);
    process.exit(1);
  }
  console.log(`\nA7_PASSED: ${runs}/${runs} clean demo dialogue runs in a row!`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
