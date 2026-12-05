const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { decide, createInitialState } = require("../static/rules.js");

const DEMO_CALENDAR = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "demo", "calendar.json"), "utf8")
);

const SAMPLE_FACTS = {
  facts: [
    {
      metric: "churn rate",
      period: "Q3 2026",
      value: 6.2,
      unit: "%",
      source: "Your deck, p.4",
      owner: "you",
      kind: "your file",
    },
    {
      metric: "churn rate",
      period: "Q2 2026",
      value: 5.5,
      unit: "%",
      source: "Your deck, p.4",
      owner: "you",
      kind: "your file",
    },
    {
      metric: "ARR",
      period: "Q3 2026",
      value: 4.8,
      unit: "S$M",
      source: "Your deck, p.2",
      owner: "you",
      kind: "your file",
    },
    {
      metric: "average deal size",
      period: "Q3 2026",
      value: 15400,
      unit: "S$",
      source: "Your deck, p.3",
      owner: "you",
      kind: "your file",
    },
    {
      metric: "Harbour Logistics discount",
      period: "current",
      value: 12,
      unit: "%",
      source: "Your deck, p.6",
      owner: "you",
      kind: "your file",
    },
    {
      metric: "NPS",
      period: "Q3 2026",
      value: 48,
      unit: "",
      source: "Wei Ling's contract, p.2",
      owner: "Wei Ling",
      kind: "attached by others",
    },
    {
      metric: "seat count",
      period: "Q3 2026",
      value: 120,
      unit: "seats",
      source: "Said earlier by them",
      owner: "them",
      kind: "said",
    },
  ],
};

// --- B3: Numbers ---

test("B3: '4% churn' -> Stop + whisper; same metric+period again -> nothing", () => {
  const state = createInitialState({ facts: SAMPLE_FACTS });
  const r1 = decide(
    {
      name: "check_number",
      args: {
        metric: "churn rate",
        period: "Q3 2026",
        value: 4,
        unit: "%",
        hedged: false,
        importance: "high",
        quote: "Q3 churn was 4 percent, quite stable.",
      },
    },
    state
  );

  assert.equal(r1.level, "stop");
  assert.ok(r1.say && r1.say.includes("6.2"));
  assert.equal(r1.card.source, "Your deck, p.4");
  assert.equal(r1.card.page, 4);

  const r2 = decide(
    {
      name: "check_number",
      args: {
        metric: "churn rate",
        period: "Q3 2026",
        value: 4,
        unit: "%",
        hedged: false,
        importance: "high",
        quote: "Again, Q3 churn was 4 percent.",
      },
    },
    state
  );
  assert.equal(r2.level, "none");
  assert.equal(r2.say, null);
  assert.equal(r2.card, null);
});

test("B3: 'about 6%' -> silent in Standard; 'about 4%' -> silent in Standard, Check in High stakes", () => {
  const stdState = createInitialState({ facts: SAMPLE_FACTS, mode: "standard" });
  const r1 = decide(
    {
      name: "check_number",
      args: {
        metric: "churn rate",
        period: "Q3 2026",
        value: 6,
        unit: "%",
        hedged: true,
        importance: "high",
        quote: "I think your churn was about 6 percent anyway.",
      },
    },
    stdState
  );
  assert.equal(r1.level, "none");
  assert.equal(r1.say, null);

  const r2 = decide(
    {
      name: "check_number",
      args: {
        metric: "churn rate",
        period: "Q3 2026",
        value: 4,
        unit: "%",
        hedged: true,
        importance: "high",
        quote: "Churn was about 4 percent.",
      },
    },
    stdState
  );
  assert.equal(r2.level, "none");

  const hsState = createInitialState({ facts: SAMPLE_FACTS, mode: "high_stakes" });
  const r3 = decide(
    {
      name: "check_number",
      args: {
        metric: "churn rate",
        period: "Q3 2026",
        value: 4,
        unit: "%",
        hedged: true,
        importance: "high",
        quote: "Churn was about 4 percent.",
      },
    },
    hsState
  );
  assert.equal(r3.level, "check");
  assert.equal(r3.say, null);
  assert.ok(r3.card);
});

test("B3: Wei Ling ('them') says wrong number -> amber Check, no whisper", () => {
  const state = createInitialState({ facts: SAMPLE_FACTS, speaker: "them" });
  const r = decide(
    {
      name: "check_number",
      args: {
        metric: "Harbour Logistics discount",
        period: "current",
        value: 15,
        unit: "%",
        hedged: false,
        importance: "high",
        quote: "Our discount now is 15 percent right?",
      },
    },
    state
  );
  assert.equal(r.level, "check");
  assert.equal(r.say, null);
  assert.ok(r.card);
});

test("B3: exact match, different quarter, scaled numbers, dates, and non-numeric quotes stay silent", () => {
  const state = createInitialState({ facts: SAMPLE_FACTS });

  // Exact match: Q2 churn 5.5%
  assert.equal(
    decide(
      {
        name: "check_number",
        args: { metric: "churn rate", period: "Q2 2026", value: 5.5, unit: "%", quote: "Q2 churn was 5.5." },
      },
      state
    ).level,
    "none"
  );

  // Scaled match: 4.8 million vs 4.8 S$M
  assert.equal(
    decide(
      {
        name: "check_number",
        args: { metric: "ARR", period: "Q3 2026", value: 4.8, unit: "million", quote: "ARR is 4.8 million." },
      },
      state
    ).level,
    "none"
  );

  // Scaled match: 15.4k vs 15400
  assert.equal(
    decide(
      {
        name: "check_number",
        args: { metric: "average deal size", period: "Q3 2026", value: 15.4, unit: "k", quote: "Deal size is 15.4k" },
      },
      state
    ).level,
    "none"
  );

  // Date value ignored
  assert.equal(
    decide(
      {
        name: "check_number",
        args: { metric: "renewal date", value: "2027-01-31", unit: "date", quote: "31 January 2027" },
      },
      state
    ).level,
    "none"
  );

  // Quote with no number ignored
  assert.equal(
    decide(
      {
        name: "check_number",
        args: { metric: "churn rate", period: "Q3 2026", value: 4, unit: "%", quote: "How's the business doing?" },
      },
      state
    ).level,
    "none"
  );
});

test("B3: mode thresholds (Relaxed 10%, Standard 5% / 0.5 pts, High stakes 2% / 0.2 pts)", () => {
  // 5.9% vs 6.2% (0.3 pts) -> silent in Standard, Stop in High stakes
  const stdState = createInitialState({ facts: SAMPLE_FACTS, mode: "standard" });
  assert.equal(
    decide(
      { name: "check_number", args: { metric: "churn rate", period: "Q3 2026", value: 5.9, unit: "%", quote: "5.9%" } },
      stdState
    ).level,
    "none"
  );

  const hsState = createInitialState({ facts: SAMPLE_FACTS, mode: "high_stakes" });
  assert.equal(
    decide(
      { name: "check_number", args: { metric: "churn rate", period: "Q3 2026", value: 5.9, unit: "%", quote: "5.9%" } },
      hsState
    ).level,
    "stop"
  );

  // Deal size 15400 vs 16600 (7.8%) -> silent in Relaxed (10%), Stop in Standard (5%)
  const relState = createInitialState({ facts: SAMPLE_FACTS, mode: "relaxed" });
  assert.equal(
    decide(
      { name: "check_number", args: { metric: "average deal size", period: "Q3 2026", value: 16600, quote: "16,600" } },
      relState
    ).level,
    "none"
  );

  assert.equal(
    decide(
      { name: "check_number", args: { metric: "average deal size", period: "Q3 2026", value: 16600, quote: "16,600" } },
      stdState
    ).level,
    "stop"
  );
});

test("B3: self-correction turns flagged card green with no whisper", () => {
  const state = createInitialState({ facts: SAMPLE_FACTS });
  const r1 = decide(
    { name: "check_number", args: { metric: "churn rate", period: "Q3 2026", value: 4, unit: "%", quote: "4 percent" } },
    state
  );
  assert.equal(r1.level, "stop");

  const r2 = decide(
    {
      name: "check_number",
      args: { metric: "churn rate", period: "Q3 2026", value: 6.2, unit: "%", quote: "Sorry, 6.2 percent." },
    },
    state
  );
  assert.equal(r2.level, "corrected");
  assert.equal(r2.say, null);
  assert.equal(r2.card.corrected, true);
});

// --- B4: Times, promises, sources, mute ---

test("B4: check_time agreed clash with demo/calendar.json (flight SQ318 + multi-day London trip)", () => {
  const state = createInitialState({ calendar: DEMO_CALENDAR });

  // Demo dialogue line 8: Wei Ling confirms Friday 11 Dec 3pm -> overlaps flight SQ318 -> Stop + whisper!
  const rFlight = decide(
    {
      name: "check_time",
      speaker: "them",
      args: {
        start: "2026-12-11T15:00",
        agreed: true,
        importance: "high",
        quote: "Yes, Friday the 11th, 3pm works.",
      },
    },
    state
  );
  assert.equal(rFlight.level, "stop");
  assert.ok(rFlight.say && rFlight.say.includes("SQ318"));
  assert.equal(rFlight.card.source, "Your calendar");

  // Multi-day event: Tuesday 15 Dec 10am is inside 14-16 Dec London trip!
  const rLondon = decide(
    {
      name: "check_time",
      args: {
        start: "2026-12-15T10:00",
        agreed: true,
        importance: "high",
        quote: "Let's do London prep Tuesday the 15th at 10am.",
      },
    },
    state
  );
  assert.equal(rLondon.level, "stop");
  assert.ok(rLondon.say && rLondon.say.includes("London"));

  // Free slot: Thursday 10 Dec 2pm (offsite ends 12pm) -> silent
  const rFree = decide(
    {
      name: "check_time",
      args: { start: "2026-12-10T14:00", agreed: true, importance: "high", quote: "Thursday 2pm works." },
    },
    state
  );
  assert.equal(rFree.level, "none");

  // Tomorrow 10am sample meeting (Investor update call) -> Stop + whisper!
  const rTomorrow = decide(
    {
      name: "check_time",
      args: {
        start: "2026-12-06T10:00:00",
        agreed: true,
        importance: "high",
        quote: "Tomorrow 10am",
      },
    },
    state
  );
  assert.equal(rTomorrow.level, "stop");
  assert.ok(rTomorrow.say && rTomorrow.say.includes("Investor update call"));

  // Not agreed (proposal) -> silent
  const rProp = decide(
    {
      name: "check_time",
      args: { start: "2026-12-08T14:00", agreed: false, importance: "high", quote: "Can we meet Tuesday 2pm?" },
    },
    state
  );
  assert.equal(rProp.level, "none");
});

test("B4: log_promise -> Note card; vague promise -> silent", () => {
  const state = createInitialState();
  const r1 = decide(
    {
      name: "log_promise",
      args: {
        owner: "you",
        action: "send pricing to Wei Ling",
        due: "2026-12-08",
        importance: "high",
        quote: "I'll send the pricing to Wei Ling by Tuesday.",
      },
    },
    state
  );
  assert.equal(r1.level, "note");
  assert.equal(r1.say, null);
  assert.equal(state.promises.length, 1);

  const r2 = decide(
    {
      name: "log_promise",
      args: { owner: "someone", action: "look at the WhatsApp beta", quote: "Someone should look at the beta." },
    },
    state
  );
  assert.equal(r2.level, "none");

  // A5 defense-in-depth: "Let me check." and "Maybe we can look at WhatsApp next year." must stay silent
  const r3 = decide(
    {
      name: "log_promise",
      args: { owner: "you", action: "check", quote: "Let me check." },
    },
    state
  );
  assert.equal(r3.level, "none");

  const r4 = decide(
    {
      name: "log_promise",
      args: { owner: "you", action: "look at WhatsApp next year", quote: "Maybe we can look at WhatsApp next year." },
    },
    state
  );
  assert.equal(r4.level, "none");
});

test("B4: other person's file, said earlier, and on_screen -> Check card only, never whisper", () => {
  const state = createInitialState({ facts: SAMPLE_FACTS });

  const rOther = decide(
    { name: "check_number", args: { metric: "NPS", period: "Q3 2026", value: 30, quote: "NPS is 30." } },
    state
  );
  assert.equal(rOther.level, "check");
  assert.equal(rOther.say, null);
  assert.ok(rOther.card.headline.startsWith("Differs from"));

  const rEarlier = decide(
    { name: "check_number", args: { metric: "seat count", period: "Q3 2026", value: 80, quote: "80 seats." } },
    state
  );
  assert.equal(rEarlier.level, "check");
  assert.equal(rEarlier.say, null);

  const rScreen = decide(
    {
      name: "check_number",
      args: { metric: "churn rate", period: "Q3 2026", value: 4, unit: "%", on_screen: true, quote: "4%" },
    },
    state
  );
  assert.equal(rScreen.level, "check");
  assert.equal(rScreen.say, null);
  assert.equal(rScreen.card.source, "On screen");
});

test("B4: muted state -> say is always null, card still returned", () => {
  const state = createInitialState({
    facts: SAMPLE_FACTS,
    calendar: DEMO_CALENDAR,
    muted: true,
  });

  const rNum = decide(
    { name: "check_number", args: { metric: "churn rate", period: "Q3 2026", value: 4, unit: "%", quote: "4 percent" } },
    state
  );
  assert.equal(rNum.level, "stop");
  assert.equal(rNum.say, null);
  assert.ok(rNum.card);

  const rTime = decide(
    { name: "check_time", args: { start: "2026-12-11T15:00", agreed: true, quote: "Friday 3pm works" } },
    state
  );
  assert.equal(rTime.level, "stop");
  assert.equal(rTime.say, null);
  assert.ok(rTime.card);
});

test("G2: Drive-picked file whisper names the file and page", () => {
  const state = createInitialState({
    facts: [
      {
        metric: "burn rate",
        period: "Q3 2026",
        value: 180,
        unit: "k",
        source: "Board Update, p.3",
        page: 3,
        owner: "you",
        kind: "your file",
      },
    ],
    calendar: DEMO_CALENDAR,
  });

  const res = decide(
    {
      name: "check_number",
      speaker: "you",
      args: { metric: "burn rate", period: "Q3 2026", value: 100, unit: "k", quote: "Burn rate was 100k" },
    },
    state
  );
  assert.equal(res.level, "stop");
  assert.match(res.say, /Board Update, page 3/);
  assert.equal(res.card.source, "Board Update, p.3");
});

test("B4+: concise natural clash whisper and smart reschedule self-correction", () => {
  const state = createInitialState({ calendar: DEMO_CALENDAR });

  const clash = decide(
    {
      name: "check_time",
      speaker: "you",
      args: { start: "2026-12-11T15:00", agreed: true, importance: "high", quote: "Friday 3pm works." },
    },
    state
  );
  assert.equal(clash.level, "stop");
  assert.equal(clash.say, "Heads up — flight SQ318 then. Free Saturday at 9am.");
  assert.equal(clash.card.bannerTitle, "Busy — flight SQ318");
  assert.equal(clash.card.bannerSub, "Free Saturday at 9am");

  // Unrelated later meeting (no reschedule cue, doesn't match suggested slot) stays silent.
  const unrelated = decide(
    {
      name: "check_time",
      speaker: "you",
      args: { start: "2026-12-10T14:00", agreed: true, importance: "high", quote: "Ok, Thursday 2pm confirmed." },
    },
    state
  );
  assert.equal(unrelated.level, "none");

  // Rescheduling to a free time flips the open clash card green and stays silent.
  const fixed = decide(
    {
      name: "check_time",
      speaker: "you",
      args: { start: "2026-12-12T09:00", agreed: true, importance: "high", quote: "Oh sorry, let's do Saturday 9am instead." },
    },
    state
  );
  assert.equal(fixed.level, "corrected");
  assert.equal(fixed.say, null);
  assert.equal(fixed.card.key, clash.card.key);
  assert.equal(fixed.card.headline, "Moved to Saturday at 9am");
});

// --- Meeting promises get a calendar slot (Add to calendar) ---
test("meeting promise with a date -> Note card with calendar slot", () => {
  const state = createInitialState();
  const r = decide(
    {
      name: "log_promise",
      args: {
        owner: "we",
        action: "Hold the next pricing meeting",
        kind: "meeting",
        title: "Harbour pricing follow-up",
        start: "2026-12-12",
        importance: "high",
        quote: "Oh, we can fix the next meeting on the 12th.",
      },
    },
    state
  );
  assert.equal(r.level, "note");
  assert.deepEqual(r.card.calendar, {
    title: "Harbour pricing follow-up",
    date: "2026-12-12",
    time: "",
    duration_min: 30,
  });
  assert.equal(state.promises[0].kind, "meeting");
});

test("meeting promise with a time keeps the time; no kind falls back to meeting words", () => {
  const r = decide(
    {
      name: "log_promise",
      args: {
        owner: "you",
        action: "Set up a catch-up call with Wei Ling",
        due: "2026-12-10T15:00",
        importance: "high",
        quote: "Let's catch up Thursday at 3.",
      },
    },
    createInitialState()
  );
  assert.equal(r.card.calendar.date, "2026-12-10");
  assert.equal(r.card.calendar.time, "15:00");
});

test("task promise or meeting with no date -> no calendar slot", () => {
  const task = decide(
    {
      name: "log_promise",
      args: { owner: "you", action: "Send revised pricing", due: "2026-12-08", importance: "high", quote: "I'll send it." },
    },
    createInitialState()
  );
  assert.equal(task.card.calendar, null);

  const undated = decide(
    {
      name: "log_promise",
      args: { owner: "we", action: "Book a follow-up meeting", kind: "meeting", importance: "high", quote: "We'll find a time." },
    },
    createInitialState()
  );
  assert.equal(undated.card.calendar, null);

  const explicitTask = decide(
    {
      name: "log_promise",
      args: { owner: "you", action: "Call the bank about the invoice", kind: "task", start: "2026-12-09", importance: "high", quote: "I'll call the bank." },
    },
    createInitialState()
  );
  assert.equal(explicitTask.card.calendar, null);
});

test("check_time for the next meeting (even a proposal) -> one meeting promise", () => {
  const { meetingPromiseFromTime } = require("../static/rules.js");
  const state = createInitialState();
  // Exactly what Gemini sent for "I think we'll have the meeting on the 12th of January if that's okay".
  const calls = [
    { name: "check_time", args: { agreed: false, quote: "on the 12th of January if that's okay", start: "2027-01-12", importance: "high", meeting: true, title: "Next meeting" } },
    { name: "check_time", args: { importance: "high", agreed: false, quote: "we should have the meeting on the 12th of January", start: "2027-01-12" } },
  ];
  const results = calls.map((c) => {
    const derived = meetingPromiseFromTime(c);
    assert.ok(derived, "check_time about a meeting should derive a promise");
    return decide(derived, state);
  });
  assert.equal(results[0].level, "note");
  assert.equal(results[0].card.calendar.date, "2027-01-12");
  assert.equal(results[1].level, "none", "same date again is deduped");
  assert.equal(state.promises.length, 1);
});

test("check_time that is not a meeting -> no derived promise", () => {
  const { meetingPromiseFromTime } = require("../static/rules.js");
  assert.equal(
    meetingPromiseFromTime({ name: "check_time", args: { start: "2027-01-12", agreed: true, quote: "the report is due on the 12th", meeting: false } }),
    null
  );
  assert.equal(
    meetingPromiseFromTime({ name: "check_time", args: { start: "2027-01-12", agreed: true, quote: "on the 12th" } }),
    null
  );
});
