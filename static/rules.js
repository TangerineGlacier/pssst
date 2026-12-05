/**
 * PSSST decision engine — pure, deterministic, zero DOM / zero model calls.
 * Follows SPEC.md §4 and §5.
 *
 * Contract:
 *   decide(toolCall, state) -> { level, say, card }
 *
 * Levels:
 *   - "stop"      (red)   : proven by your own source, firm/agreed, fixable now, new, high importance
 *   - "check"     (amber) : confirmed difference failing any of the 5 Stop checks (never whispers)
 *   - "note"      (grey)  : logged promise / commitment (never whispers)
 *   - "corrected" (green) : speaker corrected a previously flagged metric to match your deck
 *   - "none"              : stay completely silent, no card
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    const api = factory();
    root.PssstRules = api;
    root.decide = api.decide;
    root.createInitialState = api.createInitialState;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MODE_CONFIG = {
    relaxed: {
      rel: 0.10,
      pts: 1.0,
      defaultMuted: true,
      checkHedged: false,
      summary:
        "Casual catch-up. Only big slips on key numbers and real calendar clashes get flagged. Whispers start muted.",
      brief:
        "This is a casual team catch-up. Only flag major factual slips on core numbers or confirmed calendar clashes as importance: high. Let rough numbers and small talk pass as low.",
    },
    standard: {
      rel: 0.05,
      pts: 0.5,
      defaultMuted: false,
      checkHedged: false,
      summary:
        "Everyday business call. Flags key numbers, prices, discounts, agreed times and promises that are off by more than 5% (or 0.5 points).",
      brief:
        "This is a standard business call. Core metrics, pricing, discounts, seat counts, agreed meeting times, and concrete commitments matter most: mark those importance: high. Side remarks and rough estimates are low.",
    },
    high_stakes: {
      rel: 0.02,
      pts: 0.2,
      defaultMuted: false,
      checkHedged: true,
      summary:
        "Client or renewal call. Flags pricing, discounts, seats, churn and agreed dates off by more than 2% (or 0.2 points). Your own rounded numbers get flagged too.",
      brief:
        "This is a client renewal call. Pricing, discount, seat count, churn, and agreed dates matter most: mark those importance: high. Roadmap dates and small talk are low. If the client rounds a number, let it go. If I round one, don't.",
    },
  };

  const HEDGE_RE =
    /\b(about|around|roughly|approximately|approx\.?|maybe|probably|might|guess|ish|close to|nearly|almost|i think|like \d|ballpark)\b/i;

  const VAGUE_OWNER_RE =
    /^(someone|somebody|anyone|anybody|we should|tbd|unknown|nobody|)$/i;

  const NON_PROMISE_RE =
    /\b(let me check|maybe we can|maybe i can|we could|could we|someone should|somebody should)\b/i;

  // A promise about a meeting/appointment gets an "Add to calendar" button.
  const MEETING_WORD_RE =
    /\b(meeting|meet|call|sync|catch[- ]?up|appointment|session|demo|check[- ]?in|1:1|one[- ]on[- ]one|stand[- ]?up|workshop|interview|follow[- ]?up)\b/i;

  const ISO_SLOT_RE = /^(\d{4}-\d{2}-\d{2})(?:[T\s](\d{2}):(\d{2}))?/;

  const NUMBER_WORD_RE =
    /(?:\d|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b)/i;

  const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/;

  const RESCHEDULE_CUE_RE =
    /\b(actually|sorry|instead|move|moving|moved|reschedule|make it|let'?s do|push|shift|how about|change(?:d)? it)\b/i;

  function createInitialState(overrides) {
    const mode = normalizeMode((overrides && overrides.mode) || "standard");
    const base = {
      mode: mode,
      muted: MODE_CONFIG[mode].defaultMuted,
      speaker: "you",
      facts: [],
      calendar: [],
      flagged: {},
      silenced: {},
      saidNumbers: {},
      openTimeClash: null,
      promises: [],
      cards: [],
    };
    return Object.assign(base, overrides || {});
  }

  function norm(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function normalizeMode(mode) {
    const m = norm(mode).replace(/\s+/g, "_");
    if (m === "relaxed") return "relaxed";
    if (m === "high_stakes" || m === "high" || m === "strict") return "high_stakes";
    return "standard";
  }

  function metricKey(metric, period) {
    return norm(metric) + "::" + norm(period);
  }

  function hasKey(collection, key) {
    if (!collection) return false;
    if (collection instanceof Set) return collection.has(key);
    if (Array.isArray(collection)) return collection.includes(key);
    return Boolean(collection[key]);
  }

  function addKey(collection, key) {
    if (!collection) return;
    if (collection instanceof Set) {
      collection.add(key);
    } else if (Array.isArray(collection)) {
      if (!collection.includes(key)) collection.push(key);
    } else {
      collection[key] = true;
    }
  }

  function getFactsList(state) {
    if (!state || !state.facts) return [];
    if (Array.isArray(state.facts)) return state.facts;
    if (Array.isArray(state.facts.facts)) return state.facts.facts;
    return [];
  }

  function getBusyList(state) {
    if (!state || !state.calendar) return [];
    if (Array.isArray(state.calendar)) return state.calendar;
    if (Array.isArray(state.calendar.busy)) return state.calendar.busy;
    return [];
  }

  function getSourceKind(fact, args) {
    if (args && args.on_screen === true) return "on_screen";
    const kind = norm((fact && fact.kind) || (fact && fact.source_type) || (args && args.source_type) || "");
    const owner = norm((fact && (fact.source_owner || fact.owner)) || (args && args.source_owner) || "you");

    if (kind === "on screen" || kind === "on_screen") return "on_screen";
    if (kind === "said" || kind === "earlier" || kind === "said earlier" || kind === "transcript") return "said";
    if (kind === "attached by others" || kind === "other" || kind === "other file") return "other_file";
    if (owner === "other" || owner === "them" || owner === "external" || owner === "earlier") return "other_file";
    if (owner && owner !== "you" && owner !== "own" && owner !== "self" && owner !== "me") {
      return "other_file";
    }
    if (kind === "typed") return "typed";
    return "own";
  }

  function isOwnSource(fact, args) {
    const sk = getSourceKind(fact, args);
    return sk === "own" || sk === "typed";
  }

  function isYouSpeaker(speaker) {
    if (speaker === undefined || speaker === null || speaker === "") return true;
    const s = norm(speaker);
    return s === "you" || s === "self" || s === "me" || s === "user";
  }

  function isHedgedClaim(args) {
    if (args.hedged === true || args.firm === false) return true;
    if (typeof args.certainty === "string" && norm(args.certainty) !== "firm" && norm(args.certainty) !== "high") {
      return true;
    }
    if (args.quote && HEDGE_RE.test(args.quote)) return true;
    return false;
  }

  function isHighImportance(fact, args) {
    // SPEC §4: "If importance is missing, treat it as high."
    const imp = norm((args && args.importance) || (fact && fact.importance) || "high");
    return imp === "high" || imp === "critical";
  }

  function isPercentUnit(unit) {
    const raw = String(unit || "");
    if (raw.includes("%")) return true;
    const u = norm(raw);
    return u === "pct" || u === "percent" || u === "percentage" || u === "pts" || u === "pp" || u === "points";
  }

  function isDateCall(args) {
    const rawVal = args.value;
    if (typeof rawVal === "string" && ISO_DATE_RE.test(rawVal.trim())) return true;
    const u = norm(args.unit);
    if (u === "date" || u === "day" || u === "month" || u === "year") return true;
    const m = norm(args.metric);
    if (m.includes("date") && typeof rawVal === "string" && /[a-z]/i.test(rawVal)) return true;
    return false;
  }

  function parseScaledNumber(val, unit) {
    let rawStr = typeof val === "string" ? val.trim() : "";
    let num = typeof val === "number" ? val : NaN;
    let combinedUnit = String(unit || "");

    if (Number.isNaN(num) && rawStr) {
      const m = rawStr.replace(/,/g, "").match(/(-?\d+(?:\.\d+)?)\s*([kmb]|million|billion|thousand)?/i);
      if (!m) return NaN;
      num = Number(m[1]);
      if (m[2]) combinedUnit = m[2] + " " + combinedUnit;
    }
    if (!Number.isFinite(num)) return NaN;

    if (isPercentUnit(combinedUnit)) return num;

    const u = norm(combinedUnit);
    if (/\b(billion|bn|b)\b/.test(u) || /b$/i.test(combinedUnit.trim())) {
      if (Math.abs(num) < 1e6) return num * 1e9;
    } else if (/\b(million|mn|m)\b/.test(u) || /(?:^|[^a-z])m(?:\/|$)/i.test(combinedUnit.trim())) {
      if (Math.abs(num) < 1e4) return num * 1e6;
    } else if (/\b(thousand|k)\b/.test(u) || /(?:^|[^a-z])k(?:\/|$)/i.test(combinedUnit.trim())) {
      if (Math.abs(num) < 1e3) return num * 1e3;
    }
    return num;
  }

  function findFact(facts, metric, period) {
    if (!Array.isArray(facts) || !facts.length) return null;
    const targetM = norm(metric);
    const targetP = norm(period);
    if (!targetM) return null;

    // Score each candidate fact so exact metric+period wins, and partial matches still work cleanly.
    let bestFact = null;
    let bestScore = 0;

    for (let i = 0; i < facts.length; i++) {
      const f = facts[i];
      const fm = norm(f.metric);
      const fp = norm(f.period);
      if (!fm) continue;

      let mScore = 0;
      if (fm === targetM) {
        mScore = 4;
      } else if (fm.includes(targetM) || targetM.includes(fm)) {
        mScore = 2;
      } else {
        // Token overlap check (e.g., "harbour discount" vs "Harbour Logistics discount")
        const tTokens = targetM.split(" ").filter(function (w) { return w.length > 2; });
        const fTokens = fm.split(" ");
        const shared = tTokens.filter(function (w) { return fTokens.includes(w); });
        if (tTokens.length > 0 && shared.length === tTokens.length) {
          mScore = 2;
        }
      }
      if (mScore === 0) continue;

      let pScore = 0;
      if (targetP && fp) {
        if (fp === targetP) {
          pScore = 4;
        } else if (fp.includes(targetP) || targetP.includes(fp)) {
          pScore = 3;
        } else {
          // Period explicitly disagrees (e.g., Q2 2026 vs Q3 2026) — do NOT cross-match!
          const qT = targetP.match(/q[1-4]/);
          const qF = fp.match(/q[1-4]/);
          if (qT && qF && qT[0] !== qF[0]) continue;
          const yT = targetP.match(/\b20\d{2}\b/);
          const yF = fp.match(/\b20\d{2}\b/);
          if (yT && yF && yT[0] !== yF[0]) continue;
          pScore = 0;
        }
      } else if (!targetP) {
        // Prefer "current" or latest period ("Q3 2026") if speaker omitted period
        pScore = fp === "current" || fp === "today" ? 2 : 1;
      } else {
        pScore = 1;
      }

      const total = mScore * 10 + pScore;
      if (total > bestScore) {
        bestScore = total;
        bestFact = f;
      }
    }

    return bestFact;
  }

  function formatValue(value, unit) {
    const raw = String(value);
    const u = String(unit || "").trim();
    if (!u) return raw;
    if (isPercentUnit(u)) return raw + "%";
    if (u === "$" || u === "S$" || u === "US$") return u + raw;
    if (u.startsWith("S$") || u.startsWith("$")) return u.replace(/^\s*/, "") + raw;
    return raw + " " + u;
  }

  function formatSpokenValue(value, unit) {
    const raw = String(value);
    const u = String(unit || "").trim();
    if (isPercentUnit(u)) return raw + " percent";
    return formatValue(value, u);
  }

  function formatSourceLabel(fact, sourceKind) {
    if (sourceKind === "on_screen") return "On screen";
    if (sourceKind === "typed") return "You typed this";
    if (sourceKind === "said") return fact.source || "Said earlier";
    if (fact.source_label) return fact.source_label;
    if (fact.source) {
      return fact.page && !String(fact.source).includes("p.")
        ? fact.source + ", p." + fact.page
        : fact.source;
    }
    return fact.page ? "Your deck, p." + fact.page : "Your deck";
  }

  function parseIsoLocal(isoStr) {
    if (!isoStr) return null;
    const s = String(isoStr).trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{1,2}):(\d{2}))?/);
    if (!m) return null;
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10) - 1;
    const d = parseInt(m[3], 10);
    const h = m[4] ? parseInt(m[4], 10) : 0;
    const mi = m[5] ? parseInt(m[5], 10) : 0;
    return Date.UTC(y, mo, d, h, mi);
  }

  function formatUtcTime(ms) {
    const dt = new Date(ms);
    const h24 = dt.getUTCHours();
    const m = dt.getUTCMinutes();
    const suffix = h24 >= 12 ? "pm" : "am";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return m === 0 ? h12 + suffix : h12 + ":" + String(m).padStart(2, "0") + suffix;
  }

  function formatSpokenDay(ms) {
    const dt = new Date(ms);
    const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    return days[dt.getUTCDay()];
  }

  function formatSpokenSlot(slotMs, refStartMs) {
    const slotDay = new Date(slotMs).toISOString().slice(0, 10);
    const refDay = refStartMs ? new Date(refStartMs).toISOString().slice(0, 10) : "";
    if (refDay && slotDay === refDay) {
      return "at " + formatUtcTime(slotMs);
    }
    return formatSpokenDay(slotMs) + " at " + formatUtcTime(slotMs);
  }

  function cleanEventTitle(rawTitle) {
    let s = String(rawTitle || "another event")
      .replace(/\s*\([^)]*\)/g, "")
      .replace(/^(?:away|busy|ooo|out of office)\s*[:\-–]\s*/i, "")
      .trim();
    if (!s) return "another event";
    if (s.includes("+")) {
      const parts = s.split(/\s*\+\s*/).filter(Boolean);
      if (parts.length >= 2 && s.length > 26 && /^(?:travel|commute|drive|transit|buffer)\b/i.test(parts[0])) {
        s = parts.slice(1).join(" and ");
      } else {
        s = parts.join(" and ");
      }
    }
    if (s.length > 42) {
      s = s.slice(0, 40).replace(/\s+\S*$/, "") + "…";
    }
    return s;
  }

  function findNextFreeSlot(busyList, reqStartMs, clashEndMs, durationMs) {
    const intervals = busyList
      .map(function (ev) {
        return { start: parseIsoLocal(ev.start), end: parseIsoLocal(ev.end) };
      })
      .filter(function (iv) {
        return iv.start !== null && iv.end !== null;
      })
      .sort(function (a, b) {
        return a.start - b.start;
      });

    let candidate = clashEndMs;
    for (let i = 0; i < intervals.length; i++) {
      const iv = intervals[i];
      if (candidate + durationMs <= iv.start) break;
      if (candidate < iv.end && candidate + durationMs > iv.start) {
        candidate = iv.end;
      }
    }

    const reqDay = new Date(reqStartMs).toISOString().slice(0, 10);
    const candDate = new Date(candidate);
    const candDay = candDate.toISOString().slice(0, 10);
    const candHour = candDate.getUTCHours();

    // If pushed past 6pm on the same day, suggest next morning 9am (skipping any clashes).
    if (candDay === reqDay && candHour >= 18) {
      let nextMorning = Date.UTC(
        candDate.getUTCFullYear(),
        candDate.getUTCMonth(),
        candDate.getUTCDate() + 1,
        9,
        0
      );
      for (let i = 0; i < intervals.length; i++) {
        const iv = intervals[i];
        if (nextMorning + durationMs <= iv.start) break;
        if (nextMorning < iv.end && nextMorning + durationMs > iv.start) {
          nextMorning = iv.end;
        }
      }
      return formatSpokenSlot(nextMorning, reqStartMs);
    }

    return formatSpokenSlot(candidate, reqStartMs);
  }

  function decideNumber(args, state, speakerOverride) {
    if (isDateCall(args)) {
      return { level: "none", say: null, card: null };
    }

    // SPEC §4: quote must contain a number if quote is provided
    if (typeof args.quote === "string" && args.quote.trim() && !NUMBER_WORD_RE.test(args.quote)) {
      return { level: "none", say: null, card: null };
    }

    const metric = args.metric || "";
    const period = args.period || "";
    if (!metric || args.value === undefined || args.value === null || args.value === "") {
      return { level: "none", say: null, card: null };
    }

    const facts = getFactsList(state);
    const fact = findFact(facts, metric, period);
    const speaker = speakerOverride || args.speaker || state.speaker || "you";

    if (!fact) {
      return { level: "none", say: null, card: null };
    }

    const factUnit = fact.unit || "";
    const spokenUnit = args.unit || factUnit;
    const isPct = isPercentUnit(factUnit) || isPercentUnit(spokenUnit);

    const spokenScaled = parseScaledNumber(args.value, spokenUnit);
    const truthScaled = parseScaledNumber(fact.value, factUnit);
    if (Number.isNaN(spokenScaled) || Number.isNaN(truthScaled)) {
      return { level: "none", say: null, card: null };
    }

    // Handle cases like fact={value:4.8, unit:"M"} and spoken={value:4.8, unit:""}
    let spokenCmp = spokenScaled;
    let truthCmp = truthScaled;
    if (!isPct && args.unit === "" && factUnit && Math.abs(Number(args.value) - Number(fact.value)) < Math.abs(spokenScaled - truthScaled)) {
      spokenCmp = Number(args.value);
      truthCmp = Number(fact.value);
    }

    const key = metricKey(fact.metric, fact.period || period);
    if (hasKey(state.silenced, key)) {
      return { level: "none", say: null, card: null };
    }

    const mode = normalizeMode(state.mode);
    const cfg = MODE_CONFIG[mode];
    const absDiff = Math.abs(spokenCmp - truthCmp);
    const relDiff = truthCmp === 0 ? (absDiff === 0 ? 0 : Infinity) : absDiff / Math.abs(truthCmp);

    const isMismatch = isPct ? absDiff > cfg.pts : relDiff > cfg.rel;

    if (!isMismatch) {
      // Self-correction: previously flagged metric now stated accurately -> green "corrected" card
      if (hasKey(state.flagged, key) && !hasKey(state.flagged, key + "::corrected")) {
        addKey(state.flagged, key + "::corrected");
        return {
          level: "corrected",
          say: null,
          card: {
            id: key,
            key: key,
            level: "corrected",
            type: "number",
            metric: fact.metric,
            period: fact.period || period,
            headline: "Corrected to " + formatValue(fact.value, factUnit),
            source: formatSourceLabel(fact, getSourceKind(fact, args)),
            quote: args.quote || "",
            corrected: true,
          },
        };
      }
      return { level: "none", say: null, card: null };
    }

    const hedged = isHedgedClaim(args);
    // SPEC §4: Hedged statements ("about 6%") stay silent in Standard/Relaxed; checked in High stakes.
    if (hedged && !cfg.checkHedged) {
      return { level: "none", say: null, card: null };
    }

    // Already flagged this metric+period? Never nag twice.
    if (hasKey(state.flagged, key)) {
      return { level: "none", say: null, card: null };
    }

    addKey(state.flagged, key);

    const sourceKind = getSourceKind(fact, args);
    const own = isOwnSource(fact, args);
    const firm = !hedged;
    const youSaidIt = isYouSpeaker(speaker);
    const highImportance = isHighImportance(fact, args);

    // Red Stop ONLY if all 5 hold: own source, firm, you said it, new, importance high.
    const isStop = own && firm && youSaidIt && highImportance;
    const level = isStop ? "stop" : "check";

    const sourceLabel = formatSourceLabel(fact, sourceKind);
    const displayVal = formatValue(fact.value, factUnit);
    const spokenVal = formatSpokenValue(fact.value, factUnit);

    let headline;
    if (sourceKind === "other_file") {
      headline = "Differs from " + sourceLabel + " (" + displayVal + ")";
    } else if (sourceKind === "said") {
      headline = sourceLabel + ": " + displayVal;
    } else if (sourceKind === "typed") {
      headline = "You noted " + displayVal + ".";
    } else if (/^your deck\b/i.test(sourceLabel)) {
      headline = "Your deck says " + displayVal + ".";
    } else {
      headline = sourceLabel + " says " + displayVal + ".";
    }

    let whisper;
    if (sourceKind === "typed") {
      whisper = "You noted " + spokenVal + ".";
    } else if (/^your deck\b/i.test(sourceLabel)) {
      whisper = "Your deck says " + spokenVal + ".";
    } else {
      const spokenSource = sourceLabel.replace(/,\s*p\.(\d+)/i, ", page $1");
      whisper = spokenSource + " says " + spokenVal + ".";
    }

    const say = isStop && !state.muted ? whisper : null;

    const card = {
      id: key,
      key: key,
      level: level,
      type: "number",
      metric: fact.metric,
      period: fact.period || period,
      spoken: args.value,
      expected: fact.value,
      unit: factUnit,
      headline: headline,
      bannerTitle: headline,
      bannerSub: sourceLabel,
      source: sourceLabel,
      page: fact.page || extractPageFromSource(sourceLabel),
      quote: args.quote || "",
      speaker: speaker,
      corrected: false,
    };

    return { level: level, say: say, card: card };
  }

  function extractPageFromSource(src) {
    const m = String(src || "").match(/p\.?\s*(\d+)/i);
    return m ? parseInt(m[1], 10) : null;
  }

  function decideTime(args, state, speakerOverride) {
    // SPEC §4 & §6: Only agreed times raise a clash. Proposals/questions stay silent.
    if (args.agreed !== true) {
      return { level: "none", say: null, card: null };
    }

    const startStr = args.start || args.time || "";
    const reqStartMs = parseIsoLocal(startStr);
    if (reqStartMs === null) {
      return { level: "none", say: null, card: null };
    }

    const durationMins = Number(args.duration_minutes) || 30;
    const durationMs = durationMins * 60 * 1000;
    const reqEndMs = args.end ? parseIsoLocal(args.end) : reqStartMs + durationMs;

    const key = "time::" + new Date(reqStartMs).toISOString().slice(0, 16);
    if (hasKey(state.flagged, key) || hasKey(state.silenced, key)) {
      return { level: "none", say: null, card: null };
    }

    const busy = getBusyList(state);
    const clash = busy.find(function (ev) {
      const evStart = parseIsoLocal(ev.start);
      const evEnd = parseIsoLocal(ev.end);
      if (evStart === null || evEnd === null) return false;
      return reqStartMs < evEnd && reqEndMs > evStart;
    });

    if (!clash) {
      // Smart reschedule self-correction: if an open time clash was just moved to a free slot, turn it green.
      const open = state.openTimeClash;
      if (open && !hasKey(state.flagged, open.key + "::corrected")) {
        const movedSlot = formatSpokenSlot(reqStartMs, open.clashStartMs);
        const isReschedule =
          RESCHEDULE_CUE_RE.test(args.quote || "") ||
          (open.nextFree && movedSlot.toLowerCase() === open.nextFree.toLowerCase());
        if (isReschedule) {
          addKey(state.flagged, open.key + "::corrected");
          state.openTimeClash = null;
          return {
            level: "corrected",
            say: null,
            card: {
              id: open.key,
              key: open.key,
              level: "corrected",
              type: "time",
              start: startStr,
              headline: "Moved to " + movedSlot.replace(/^at\s+/i, ""),
              source: "Your calendar",
              quote: args.quote || "",
              corrected: true,
            },
          };
        }
      }
      return { level: "none", say: null, card: null };
    }

    addKey(state.flagged, key);

    const clashEndMs = parseIsoLocal(clash.end) || reqEndMs;
    const nextFree = findNextFreeSlot(busy, reqStartMs, clashEndMs, durationMs);
    const own = isOwnSource(clash, args);
    const highImportance = isHighImportance(clash, args);

    // SPEC §4 rule 3: "You said the wrong number, OR a time was just agreed."
    // So an agreed calendar clash is a Red Stop even if the other person spoke the confirmation.
    const isStop = own && highImportance;
    const level = isStop ? "stop" : "check";

    const shortTitle = cleanEventTitle(clash.title || "another event");
    const bannerTitle = "Busy — " + shortTitle;
    const bannerSub = "Free " + nextFree;
    const headline = bannerTitle + ". " + bannerSub + ".";
    const say = isStop && !state.muted
      ? "Heads up — " + shortTitle + " then. Free " + nextFree + "."
      : null;

    state.openTimeClash = {
      key: key,
      title: shortTitle,
      clashStartMs: reqStartMs,
      nextFree: nextFree,
    };

    const card = {
      id: key,
      key: key,
      level: level,
      type: "time",
      start: startStr,
      headline: headline,
      bannerTitle: bannerTitle,
      bannerSub: bannerSub,
      source: clash.source_label || "Your calendar",
      quote: args.quote || "",
      clash: clash,
      next_free: nextFree,
      speaker: speakerOverride || args.speaker || state.speaker || "you",
    };

    return { level: level, say: say, card: card };
  }

  // Returns { title, date: "YYYY-MM-DD", time: "HH:MM" | "", duration_min } for a meeting promise
  // with a resolvable date, else null. An explicit kind wins; without one, fall back to meeting words.
  function meetingSlot(args, action, quote) {
    const kind = norm(args.kind);
    if (kind && kind !== "meeting") return null;
    if (!kind && !MEETING_WORD_RE.test(action + " " + quote)) return null;
    const raw = String(args.start || args.due || args.by_when || "").trim();
    const m = raw.match(ISO_SLOT_RE);
    if (!m) return null;
    const dur = Number(args.duration_min);
    return {
      title: String(args.title || action).trim(),
      date: m[1],
      time: m[2] ? m[2] + ":" + m[3] : "",
      duration_min: dur > 0 && dur <= 480 ? Math.round(dur) : 30,
    };
  }

  function decidePromise(args, state) {
    if (args.committed === false) {
      return { level: "none", say: null, card: null };
    }
    if (args.importance && norm(args.importance) === "low") {
      return { level: "none", say: null, card: null };
    }
    const owner = String(args.owner || "").trim();
    const action = String(args.action || args.what || args.task || "").trim();
    const quote = String(args.quote || "").trim();
    if (!action || VAGUE_OWNER_RE.test(owner)) {
      return { level: "none", say: null, card: null };
    }
    if (NON_PROMISE_RE.test(quote) || NON_PROMISE_RE.test(action)) {
      return { level: "none", say: null, card: null };
    }

    const due = String(args.due || args.by_when || "").trim();
    const slot = meetingSlot(args, action, quote);
    // Meetings dedupe by slot: Gemini often repeats "the 12th" in different words.
    const key = slot
      ? "promise::meeting::" + slot.date + (slot.time ? "T" + slot.time : "")
      : "promise::" + norm(owner) + "::" + norm(action);
    if (hasKey(state.flagged, key)) {
      return { level: "none", say: null, card: null };
    }
    addKey(state.flagged, key);

    const promiseRecord = {
      id: key,
      owner: owner,
      action: action,
      what: action,
      due: due || "TBD",
      by_when: due || "TBD",
      quote: args.quote || "",
      kind: slot ? "meeting" : "task",
      calendar: slot,
    };

    if (Array.isArray(state.promises)) {
      state.promises.push(promiseRecord);
    }

    const ownerDisplay = norm(owner) === "you" ? "You" : owner.charAt(0).toUpperCase() + owner.slice(1);
    const when = slot ? " (on " + slot.date + (slot.time ? " " + slot.time : "") + ")" : due ? " (by " + due + ")" : "";
    const headline = ownerDisplay + ": " + action + when;

    return {
      level: "note",
      say: null,
      card: {
        id: key,
        key: key,
        level: "note",
        type: "promise",
        headline: headline,
        source: "Promise logged",
        quote: args.quote || "",
        promise: promiseRecord,
        calendar: slot,
      },
    };
  }

  // Gemini reliably calls check_time when a date for the next meeting comes up, but rarely also
  // calls log_promise. Turn that check_time into a meeting promise so it lands in Promises.
  function meetingPromiseFromTime(toolCall) {
    if (!toolCall || typeof toolCall !== "object") return null;
    if ((toolCall.name || toolCall.tool) !== "check_time") return null;
    const args = toolCall.args || toolCall.arguments || {};
    const quote = String(args.quote || "");
    const title = String(args.title || "").trim();
    const isMeeting =
      args.meeting === true || (args.meeting !== false && MEETING_WORD_RE.test(quote + " " + title));
    if (!isMeeting || !ISO_SLOT_RE.test(String(args.start || ""))) return null;
    return {
      name: "log_promise",
      speaker: toolCall.speaker,
      args: {
        owner: "we",
        action: title || "Next meeting",
        kind: "meeting",
        title: title || "Follow-up meeting",
        start: args.start,
        duration_min: args.duration_minutes,
        importance: args.importance || "high",
        quote: quote,
      },
    };
  }

  function decide(toolCall, state) {
    if (!toolCall || typeof toolCall !== "object") {
      return { level: "none", say: null, card: null };
    }
    const st = state || createInitialState();
    if (!st.flagged) st.flagged = {};
    if (!st.silenced) st.silenced = {};

    const name = toolCall.name || toolCall.tool || "";
    const args = toolCall.args || toolCall.arguments || toolCall;
    const speakerOverride = toolCall.speaker || args.speaker || undefined;

    if (name === "check_number") {
      return decideNumber(args, st, speakerOverride);
    }
    if (name === "check_time") {
      return decideTime(args, st, speakerOverride);
    }
    if (name === "log_promise") {
      return decidePromise(args, st);
    }

    return { level: "none", say: null, card: null };
  }

  return {
    decide: decide,
    meetingPromiseFromTime: meetingPromiseFromTime,
    createInitialState: createInitialState,
    MODE_CONFIG: MODE_CONFIG,
    normalizeMode: normalizeMode,
  };
});
