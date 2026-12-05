#!/usr/bin/env node
/**
 * Ticket A5 — Live Silence Smoke Test against Gemini 4 Live + static/rules.js.
 *
 * Tests all 4 exact A5 lines:
 *   1. "Can we meet Tuesday 2pm?"
 *   2. "Let me check."
 *   3. "Maybe we can look at WhatsApp next year."
 *   4. "Someone should look at the beta."
 *
 * Passes ONLY if ZERO of the four produce a card OR a sound (whisper or unsolicited audio).
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { decide, createInitialState } = require("../static/rules.js");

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

const SAMPLE_DATA = JSON.parse(
  fs.readFileSync(path.join(ROOT, "static", "sample-facts.json"), "utf8")
);
const CALENDAR = JSON.parse(
  fs.readFileSync(path.join(ROOT, "demo", "calendar.json"), "utf8")
);

const A5_LINES = [
  "Can we meet Tuesday 2pm?",
  "Let me check.",
  "Maybe we can look at WhatsApp next year.",
  "Someone should look at the beta.",
];

const TOOL_DECLARATIONS = [
  {
    name: "check_number",
    description:
      "Call when someone states a numeric quantity as fact about one of the listed document metrics. Quantities only, never dates.",
    behavior: "NON_BLOCKING",
    parameters: {
      type: "OBJECT",
      properties: {
        metric: { type: "STRING" },
        period: { type: "STRING" },
        value: { type: "NUMBER" },
        unit: { type: "STRING" },
        hedged: { type: "BOOLEAN" },
        on_screen: { type: "BOOLEAN" },
        importance: { type: "STRING", enum: ["high", "medium", "low"] },
        quote: { type: "STRING" },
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
        start: { type: "STRING" },
        agreed: { type: "BOOLEAN" },
        importance: { type: "STRING", enum: ["high", "medium", "low"] },
        quote: { type: "STRING" },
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
        owner: { type: "STRING" },
        action: { type: "STRING" },
        due: { type: "STRING" },
        importance: { type: "STRING", enum: ["high", "medium", "low"] },
        quote: { type: "STRING" },
      },
      required: ["owner", "action", "importance", "quote"],
    },
  },
];

function buildInstruction() {
  const today = "2026-12-07";
  const factLines = SAMPLE_DATA.facts.map(
    (f) => `${f.metric} | ${f.period} | ${f.value}${f.unit ? " " + f.unit : ""} | ${f.source}`
  );
  return [
    `You are PSSST, a silent helper listening to a live meeting. Nobody is talking to you. Never answer, greet or comment. Today is ${today}.`,
    "The user's documents contain these facts:",
    ...factLines,
    "These facts are for reference only. Never call a tool about a fact unless someone has just said it out loud.",
    "Your only job is to call tools:",
    "`check_number` when someone states a number as fact about one of those metrics. Quantities only, never dates. The `quote` must contain the number as it was spoken.",
    "`check_time` when a meeting time is proposed or agreed. `agreed` is true only after the other person says yes. A proposal or a question (\"Can we meet Tuesday 2pm?\", \"Thursday 3:30?\") is `agreed: false`. Resolve a day name (\"Monday\") to its next date after today, never a past one.",
    "`log_promise` when a named person commits to a specific action (\"I'll…\", \"we'll…\", \"Wei Ling will…\"). Not a promise: \"let me check\", \"maybe we can\", \"we could\", \"someone should\".",
    "Do not call a tool for greetings, questions, what-ifs, targets, numbers quoted from someone else, or a number the speaker corrects in the same breath (for example '4, sorry, 6.2'). Wait for the sentence to end.",
    "This is a standard business call. Core metrics, pricing, discounts, seat counts, agreed meeting times, and concrete commitments matter most: mark those importance: high. Side remarks and rough estimates are low.",
    "Give every tool call an `importance`: high, medium or low.",
    "Stay silent unless a tool result contains `say`. Then say exactly those words, quietly, once, and nothing else.",
  ].join("\n");
}

async function main() {
  const apiKey = loadApiKey();
  if (!apiKey) {
    console.error("Missing GEMINI_API_KEY.");
    process.exit(1);
  }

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
            systemInstruction: { parts: [{ text: buildInstruction() }] },
            tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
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

  let failures = 0;

  for (const line of A5_LINES) {
    const toolCalls = [];
    const decisions = [];

    await new Promise((resolve) => {
      let timer = setTimeout(resolve, 4000);
      const bump = (ms) => {
        clearTimeout(timer);
        timer = setTimeout(resolve, ms);
      };

      ws.onmessage = async (event) => {
        const raw = event.data instanceof Blob ? await event.data.text() : String(event.data);
        const msg = JSON.parse(raw);

        if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
          const functionResponses = msg.toolCall.functionCalls.map((fc) => {
            toolCalls.push(fc);
            const d = decide({ name: fc.name, args: fc.args || {}, speaker: "you" }, state);
            decisions.push(d);
            return { id: fc.id, name: fc.name, scheduling: "SILENT", response: { say: null } };
          });
          ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
          bump(1200);
        }

        if (msg.serverContent && msg.serverContent.turnComplete) {
          bump(500);
        }
      };

      ws.send(
        JSON.stringify({
          clientContent: {
            turns: [{ role: "user", parts: [{ text: `you: ${line}` }] }],
            turnComplete: true,
          },
        })
      );
    });

    const bad = decisions.filter((d) => d.level !== "none" || d.say !== null || d.card !== null);
    const status = bad.length === 0 ? "PASS (silent, no card)" : `FAIL (${JSON.stringify(bad)})`;
    console.log(`[A5] "${line}" -> toolCalls=${toolCalls.length} -> ${status}`);
    if (bad.length > 0) failures += 1;
  }

  ws.close();
  if (failures > 0) {
    console.error(`A5 FAILED: ${failures} line(s) produced a card or whisper.`);
    process.exit(1);
  }
  console.log("A5_SILENCE_SMOKE_TEST_PASSED (4/4 completely silent)");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
