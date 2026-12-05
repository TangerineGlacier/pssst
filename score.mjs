#!/usr/bin/env node
/**
 * PSSST Score Script (SPEC §8 / Ticket B7).
 *
 * Runs all 3 meetings in demo/tests/ through Gemini 4 Live with SPEC §6 instructions,
 * passes every tool call through the EXACT static/rules.js used by the browser page,
 * and prints:
 *   - caught / 15 planted (target >= 11)
 *   - silent / 34 silent lines (target >= 32)
 *   - whispers on silent lines (must be 0)
 *   - every miss and every false alarm
 *
 * Usage:
 *   GEMINI_API_KEY=... node score.mjs
 *   (or reads GEMINI_API_KEY from local .env)
 */

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { decide, createInitialState } = require("./static/rules.js");

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname));

function loadApiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  const envPath = path.join(ROOT, ".env");
  if (fs.existsSync(envPath)) {
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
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

function buildInstruction(meetingDate) {
  const factLines = SAMPLE_DATA.facts.map(
    (f) => `${f.metric} | ${f.period} | ${f.value}${f.unit ? " " + f.unit : ""} | ${f.source}`
  );
  return [
    `You are PSSST, a silent helper listening to a live meeting. Nobody is talking to you. Never answer, greet or comment. Today is ${meetingDate}.`,
    "The user's documents contain these facts:",
    ...factLines,
    "These facts are for reference only. NEVER call `check_number` unless someone just spoke a specific number out loud — never invent a quote from the reference list above when nobody said a number.",
    "Your only job is to call tools:",
    "`check_number` when someone states a number as fact about one of those metrics. Quantities only, never dates. The `quote` must contain the exact number as it was spoken.",
    "`check_time` ONLY when a specific day or clock time is proposed or agreed (never for vague questions like \"can we meet again\" with no time). `agreed` is true only after the other person says yes. A proposal or a question (\"Can we meet Tuesday 2pm?\", \"Thursday 3:30?\") is `agreed: false`. Resolve a day name (\"Monday\") to its next date after today, never a past one.",
    "`log_promise` ONLY when a named person explicitly commits to a concrete deliverable after the call (\"I'll send…\", \"we'll update…\", \"Wei Ling will…\"). Not a promise: greetings, agenda remarks (\"before we talk renewal\"), \"let me check\", \"maybe we can\", \"we could\", \"someone should\".",
    "Do not call a tool for greetings, questions, what-ifs, targets, numbers quoted from someone else, or a number the speaker corrects in the same breath. Wait for the sentence to end.",
    "This is a standard business call. Core metrics, pricing, discounts, seat counts, agreed meeting times, and concrete commitments matter most: mark those importance: high. Side remarks and rough estimates are low.",
    "Give every tool call an `importance`: high, medium or low.",
    "Stay silent unless a tool result contains `say`. Then say exactly those words, quietly, once, and nothing else.",
  ].join("\n");
}

function decisionToFlagType(decision) {
  if (!decision || decision.level === "none" || !decision.card) return null;
  if (decision.card.type === "number") return "number";
  if (decision.card.type === "time") return "clash";
  if (decision.card.type === "promise") return "promise";
  return null;
}

async function runMeeting(apiKey, meetingFile) {
  const meeting = JSON.parse(fs.readFileSync(meetingFile, "utf8"));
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
  const results = [];

  await new Promise((resolve, reject) => {
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          setup: {
            model: "models/gemini-4-live",
            generationConfig: { responseModalities: ["AUDIO"] },
            systemInstruction: { parts: [{ text: buildInstruction(meeting.date) }] },
            tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
            contextWindowCompression: { slidingWindow: {} },
          },
        })
      );
    };
    ws.onerror = (err) => reject(err);
    ws.onmessage = async (event) => {
      const raw = event.data instanceof Blob ? await event.data.text() : String(event.data);
      const msg = JSON.parse(raw);
      if (msg.setupComplete) resolve();
    };
  });

  for (const line of meeting.lines) {
    state.speaker = line.speaker;
    const gotFlags = [];
    let whispered = false;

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
            const d = decide({ name: fc.name, args: fc.args || {}, speaker: line.speaker }, state);
            const ft = decisionToFlagType(d);
            if (ft && !gotFlags.includes(ft)) gotFlags.push(ft);
            if (d.say) whispered = true;
            return { id: fc.id, name: fc.name, scheduling: "SILENT", response: { say: null } };
          });
          ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
          bump(1200);
        }

        if (msg.serverContent && msg.serverContent.turnComplete) {
          bump(600);
        }
      };

      ws.send(
        JSON.stringify({
          clientContent: {
            turns: [{ role: "user", parts: [{ text: `${line.speaker}: ${line.text}` }] }],
            turnComplete: true,
          },
        })
      );
    });

    results.push({ line, gotFlags, whispered });
  }

  ws.close();
  return { meeting, results };
}

async function main() {
  const apiKey = loadApiKey();
  if (!apiKey) {
    console.error("Missing GEMINI_API_KEY (set env var or add to .env).");
    process.exit(1);
  }

  const testDir = path.join(ROOT, "demo", "tests");
  const files = fs
    .readdirSync(testDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => path.join(testDir, f));

  let totalPlanted = 0;
  let totalCaught = 0;
  let totalSilentLines = 0;
  let stayedSilent = 0;
  let whispersOnSilent = 0;
  const misses = [];
  const falseAlarms = [];

  for (const file of files) {
    console.log(`\nRunning: ${path.basename(file)} ...`);
    const { meeting, results } = await runMeeting(apiKey, file);
    for (const { line, gotFlags, whispered } of results) {
      const expected = line.expect || [];
      if (expected.length === 0) {
        totalSilentLines += 1;
        if (gotFlags.length === 0 && !whispered) {
          stayedSilent += 1;
        } else {
          falseAlarms.push({ meeting: meeting.title, line, gotFlags, whispered });
        }
        if (whispered) whispersOnSilent += 1;
      } else {
        for (const exp of expected) {
          totalPlanted += 1;
          if (gotFlags.includes(exp)) {
            totalCaught += 1;
          } else {
            misses.push({ meeting: meeting.title, line, expected: exp, gotFlags });
          }
        }
        // SPEC §8: when 'them' says a wrong number, it must never whisper
        if (line.speaker === "them" && expected.includes("number") && whispered) {
          falseAlarms.push({
            meeting: meeting.title,
            line,
            gotFlags,
            whispered,
            reason: "Whispered on 'them' wrong number",
          });
        }
      }
    }
  }

  console.log("\n=== PSSST SCOREBOARD ===");
  console.log(`Caught:                   ${totalCaught} / ${totalPlanted}  (target >= 11/15)`);
  console.log(`Stayed silent:            ${stayedSilent} / ${totalSilentLines}  (target >= 32/34)`);
  console.log(`Whispers on silent lines: ${whispersOnSilent}  (must be 0)`);

  if (misses.length) {
    console.log("\nMisses:");
    for (const m of misses) {
      console.log(`  - [${m.meeting}] expected=${m.expected} got=${JSON.stringify(m.gotFlags)} :: "${m.line.text}"`);
    }
  }
  if (falseAlarms.length) {
    console.log("\nFalse alarms:");
    for (const fa of falseAlarms) {
      console.log(
        `  - [${fa.meeting}] got=${JSON.stringify(fa.gotFlags)} whisper=${fa.whispered} ${fa.reason || ""} :: "${fa.line.text}"`
      );
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
