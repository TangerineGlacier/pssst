(() => {
  "use strict";

  const SAMPLE_MEETINGS = [
    {
      id: "harbour-pricing-sync",
      title: "Harbour Logistics pricing sync",
      time: "Today · 2:00pm",
      with: "Wei Ling (Harbour Logistics)",
      email: "weiling@harbourlogistics.sg",
      deckLabel: "Lumen Desk — Q3 2026 Review (deck.pdf)",
      defaultMode: "standard",
    },
    {
      id: "team-weekly",
      title: "Lumen Desk team weekly",
      time: "Today · 4:00pm",
      with: "Internal team",
      email: "team@lumendesk.sg",
      deckLabel: "Lumen Desk — Q3 2026 Review (deck.pdf)",
      defaultMode: "relaxed",
    },
    {
      id: "investor-update",
      title: "Investor update call",
      time: "Tomorrow · 10:00am",
      with: "Series A lead",
      email: "partner@northstar.vc",
      deckLabel: "Lumen Desk — Q3 2026 Review (deck.pdf)",
      defaultMode: "high_stakes",
    },
  ];

  const rules = window.PssstRules;
  const state = rules.createInitialState({ mode: "standard", muted: false });
  let meetings = SAMPLE_MEETINGS.slice();
  let activeMeeting = meetings[0];
  let sampleFactsBackup = [];
  let sampleCalendarBackup = { busy: [] };
  let calendarLabel = "Sample calendar";
  let factsSourceNote = "";
  let cardsMap = new Map();

  // DOM refs
  const meetingListEl = document.getElementById("meetingList");
  const calendarSourceTagEl = document.getElementById("calendarSourceTag");
  const factsStatusEl = document.getElementById("factsStatus");
  const modeBtns = document.querySelectorAll("[data-mode]");
  const modeBriefEl = document.getElementById("modeBrief");
  const muteBtn = document.getElementById("muteBtn");
  const cardsContainerEl = document.getElementById("cardsList");
  const deckUploadInput = document.getElementById("deckUpload");
  const uploadStatusEl = document.getElementById("uploadStatus");
  const endCallBtn = document.getElementById("endCallBtn");
  const recapStatusEl = document.getElementById("recapStatus");

  const Icons = window.PssstIcons || { icon: () => "", setLabel: (el, _n, l) => { if (el) el.textContent = l; } };
  const icon = (name, size) => Icons.icon(name, size);

  function refreshFactsStatus(extraNote) {
    if (!factsStatusEl) return;
    const note = extraNote !== undefined ? extraNote : factsSourceNote;
    const busyCount = (state.calendar && Array.isArray(state.calendar.busy)) ? state.calendar.busy.length : 0;
    const calText = `${busyCount} busy blocks from ${calendarLabel}`;
    const text = note
      ? `${state.facts.length} facts ready · ${note} · ${calText}`
      : `${state.facts.length} facts ready · ${calText}`;
    factsStatusEl.innerHTML = icon("circle-check", 14) + `<span>${escapeHtml(text)}</span>`;
  }

  function renderMeetings() {
    if (!meetingListEl) return;
    meetingListEl.innerHTML = "";
    if (!meetings.length) {
      meetingListEl.innerHTML =
        '<div class="empty">No meetings on your calendar today. Upcoming 14-day busy blocks are still active for clash checks.</div>';
      return;
    }
    const isRealCal = calendarLabel === "Your calendar";
    meetings.forEach((m) => {
      const btn = document.createElement("div");
      btn.setAttribute("role", "button");
      btn.setAttribute("tabindex", "0");
      btn.className = "meeting-item" + (activeMeeting && m.id === activeMeeting.id ? " active" : "");
      const attachBadge = m.hasAttachments ? icon("paperclip") : "";
      btn.innerHTML = `
        <span class="meeting-icon">${icon("calendar")}</span>
        <div class="meeting-top">
          <strong>${escapeHtml(m.title)}${attachBadge}</strong>
          <span class="meeting-time">${escapeHtml(m.time)}</span>
        </div>
        <div class="meeting-sub">${escapeHtml(m.with || "")}${m.deckLabel ? " · " + escapeHtml(m.deckLabel) : ""}</div>
      `;
      if (isRealCal) {
        const pickBtn = document.createElement("button");
        pickBtn.type = "button";
        pickBtn.className = "meeting-drive-btn";
        Icons.setLabel(pickBtn, m.hasAttachments ? "paperclip" : "folder-open", "Pick from Drive");
        pickBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          activeMeeting = m;
          renderMeetings();
          if (window.PssstGoogle && typeof window.PssstGoogle.openDrivePicker === "function") {
            window.PssstGoogle.openDrivePicker(m.id);
          }
        });
        btn.appendChild(pickBtn);
      }
      btn.addEventListener("click", () => {
        activeMeeting = m;
        if (m.defaultMode) setMode(m.defaultMode);
        renderMeetings();
      });
      meetingListEl.appendChild(btn);
    });
  }

  function setMode(mode) {
    const normMode = rules.normalizeMode(mode);
    state.mode = normMode;
    const cfg = rules.MODE_CONFIG[normMode];
    if (normMode === "relaxed") {
      state.muted = true;
    } else if (normMode === "standard" || normMode === "high_stakes") {
      state.muted = false;
    }
    modeBtns.forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.mode === normMode));
    });
    if (modeBriefEl && cfg) {
      modeBriefEl.textContent = cfg.brief;
    }
    paintMute();
  }

  function paintMute() {
    if (!muteBtn) return;
    muteBtn.setAttribute("aria-pressed", String(state.muted));
    Icons.setLabel(muteBtn, state.muted ? "volume-x" : "volume-2", state.muted ? "Muted (cards only)" : "Whisper on");
    muteBtn.classList.toggle("muted-on", state.muted);
    window.dispatchEvent(new CustomEvent("pssst:mute-change", { detail: { muted: state.muted } }));
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function levelBadgeLabel(level) {
    if (level === "stop") return icon("octagon-alert") + "Stop";
    if (level === "check") return icon("triangle-alert") + "Check";
    if (level === "corrected") return icon("circle-check") + "Corrected";
    return icon("notebook-pen") + "Note";
  }

  const promisesContainerEl = document.getElementById("promisesList");
  const flagsCountEl = document.getElementById("flagsCount");
  const promisesCountEl = document.getElementById("promisesCount");

  function setCount(el, n) {
    if (!el) return;
    el.dataset.n = String(n);
    el.textContent = n ? String(n) : "";
  }

  function buildCard(card) {
    const el = document.createElement("article");
    const silenced = Boolean(state.silenced[card.key]);
    el.className = `flag-card lvl-${card.level}` + (silenced ? " silenced" : "");
    el.dataset.key = card.key;

    const receiptLink = card.page
      ? `<a class="receipt-link" href="/demo/deck.html" target="_blank" rel="noopener">${icon("file-text")}Page ${escapeHtml(card.page)}</a>`
      : "";

    el.innerHTML = `
      <div class="flag-top">
        <span class="flag-badge">${levelBadgeLabel(card.level)}</span>
        <span class="flag-source">${escapeHtml(card.source || "Your deck")}</span>
        ${receiptLink}
        <button type="button" class="thumb-btn" title="Silence this for the rest of the meeting" aria-label="Silence this">${icon("bell-off")}</button>
      </div>
      <div class="flag-headline">${escapeHtml(card.headline || "")}</div>
      ${card.quote ? `<div class="flag-quote">"${escapeHtml(card.quote)}"</div>` : ""}
    `;

    el.querySelector(".thumb-btn").addEventListener("click", () => {
      state.silenced[card.key] = true;
      renderCards();
    });
    return el;
  }

  function fillList(container, items, emptyIcon, emptyText) {
    if (!container) return;
    container.innerHTML = "";
    if (!items.length) {
      container.innerHTML = `<div class="empty">${icon(emptyIcon)}<span>${emptyText}</span></div>`;
      return;
    }
    items.forEach((card) => container.appendChild(buildCard(card)));
  }

  function renderCards() {
    // Pin red Stop cards to the top, then newest first
    const priority = { stop: 0, check: 1, corrected: 2, note: 3 };
    const items = Array.from(cardsMap.values()).sort((a, b) => {
      const pa = priority[a.level] ?? 9;
      const pb = priority[b.level] ?? 9;
      if (pa !== pb) return pa - pb;
      return (b._ts || 0) - (a._ts || 0);
    });
    const flags = items.filter((c) => c.level !== "note");
    const promises = items.filter((c) => c.level === "note");

    fillList(
      cardsContainerEl,
      flags,
      "shield-check",
      "Silent right now. A flag appears only when a number contradicts your deck or an agreed time clashes."
    );
    fillList(
      promisesContainerEl,
      promises,
      "notebook-pen",
      "No promises yet. Commitments like \"I'll send it by Tuesday\" land here."
    );

    const activeFlags = flags.filter((c) => !state.silenced[c.key] && c.level !== "corrected").length;
    setCount(flagsCountEl, activeFlags);
    setCount(promisesCountEl, promises.length);
  }

  // Tabs (shadcn-style, keyboard accessible)
  const tabBtns = Array.from(document.querySelectorAll('[role="tab"]'));
  function selectTab(btn, focus) {
    tabBtns.forEach((t) => {
      const on = t === btn;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls"));
      if (panel) panel.hidden = !on;
    });
    if (focus) btn.focus();
  }
  tabBtns.forEach((btn, i) => {
    btn.addEventListener("click", () => selectTab(btn, false));
    btn.addEventListener("keydown", (ev) => {
      let next = null;
      if (ev.key === "ArrowRight") next = tabBtns[(i + 1) % tabBtns.length];
      else if (ev.key === "ArrowLeft") next = tabBtns[(i - 1 + tabBtns.length) % tabBtns.length];
      if (next) {
        ev.preventDefault();
        selectTab(next, true);
      }
    });
  });

  function handleDecision(decision, toolCall) {
    if (!decision || decision.level === "none" || !decision.card) return decision;
    const card = Object.assign({ _ts: Date.now() }, decision.card);

    if (decision.level === "corrected" && cardsMap.has(card.key)) {
      const existing = cardsMap.get(card.key);
      existing.level = "corrected";
      existing.corrected = true;
      existing.headline = card.headline;
      existing._ts = Date.now();
      cardsMap.set(card.key, existing);
    } else {
      cardsMap.set(card.key, card);
    }

    state.cards = Array.from(cardsMap.values());
    renderCards();
    return decision;
  }

  function runToolCall(toolCall) {
    const decision = rules.decide(toolCall, state);
    return handleDecision(decision, toolCall);
  }

  async function loadSampleMeeting() {
    try {
      const res = await fetch("/api/sample-meeting");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      sampleFactsBackup = data.facts || [];
      sampleCalendarBackup = data.calendar || { busy: [] };
      if (!factsSourceNote) {
        state.facts = sampleFactsBackup.slice();
      }
      if (calendarLabel === "Sample calendar") {
        state.calendar = sampleCalendarBackup;
      }
      refreshFactsStatus();
    } catch (err) {
      if (factsStatusEl) {
        factsStatusEl.textContent = `Could not load sample facts (${err.message})`;
      }
    }
  }

  function applyRealCalendar(todayMeetings, busyBlocks) {
    calendarLabel = "Your calendar";
    state.calendar = { busy: busyBlocks || [] };
    meetings = Array.isArray(todayMeetings) ? todayMeetings : [];
    activeMeeting = meetings[0] || SAMPLE_MEETINGS[0];
    if (calendarSourceTagEl) {
      calendarSourceTagEl.textContent = "Your calendar";
      calendarSourceTagEl.classList.add("live-cal");
    }
    renderMeetings();
    refreshFactsStatus();
  }

  function applyDriveFacts(fileName, newFacts, targetMeetingId) {
    const facts = Array.isArray(newFacts) ? newFacts : [];
    state.facts = facts;
    state.flagged = {};
    factsSourceNote = `from Drive (${fileName})`;

    const target =
      (targetMeetingId && meetings.find((m) => m.id === targetMeetingId)) ||
      activeMeeting;
    if (target) {
      target.deckLabel = `${facts.length} facts ready · from Drive`;
    }
    renderMeetings();
    refreshFactsStatus();
  }

  function restoreSampleCalendar() {
    calendarLabel = "Sample calendar";
    factsSourceNote = "";
    state.facts = sampleFactsBackup.slice();
    state.calendar = sampleCalendarBackup;
    state.flagged = {};
    meetings = SAMPLE_MEETINGS.slice();
    activeMeeting = meetings[0];
    if (calendarSourceTagEl) {
      calendarSourceTagEl.textContent = "Sample calendar";
      calendarSourceTagEl.classList.remove("live-cal");
    }
    renderMeetings();
    refreshFactsStatus();
  }

  async function uploadExtraDeck(file) {
    if (!file) return;
    if (uploadStatusEl) uploadStatusEl.textContent = `Reading ${file.name} with Gemini 4 Hydrogen…`;
    const form = new FormData();
    form.append("file", file);
    form.append("owner", "you");
    form.append("kind", "your file");
    try {
      const res = await fetch("/facts", { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      const newFacts = data.facts || [];
      state.facts = state.facts.concat(newFacts);
      if (factsStatusEl) {
        factsStatusEl.textContent = `${state.facts.length} facts ready (+${newFacts.length} from ${file.name})`;
      }
      if (uploadStatusEl) {
        uploadStatusEl.textContent = `Added ${newFacts.length} facts using ${data.model}.`;
      }
    } catch (err) {
      if (uploadStatusEl) uploadStatusEl.textContent = `Read failed: ${err.message}`;
    }
  }

  async function endCallAndOpenRecap() {
    if (window.PssstAudio && typeof window.PssstAudio.stop === "function") {
      window.PssstAudio.stop();
    }
    if (endCallBtn) endCallBtn.disabled = true;
    if (recapStatusEl) recapStatusEl.textContent = 'Building "Who owes what"…';
    try {
      const payload = {
        meeting_title: activeMeeting.title,
        contact_email: activeMeeting.email,
        date: new Date().toISOString().slice(0, 10),
        cards: Array.from(cardsMap.values()),
        promises: state.promises || [],
      };
      const res = await fetch("/recap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      window.location.href = data.url;
    } catch (err) {
      if (recapStatusEl) recapStatusEl.textContent = `Error: ${err.message}`;
      if (endCallBtn) endCallBtn.disabled = false;
    }
  }

  // Wire controls
  modeBtns.forEach((b) => {
    b.addEventListener("click", () => setMode(b.dataset.mode));
  });

  if (muteBtn) {
    muteBtn.addEventListener("click", () => {
      state.muted = !state.muted;
      paintMute();
    });
  }

  if (deckUploadInput) {
    deckUploadInput.addEventListener("change", (ev) => {
      const f = ev.target.files && ev.target.files[0];
      if (f) uploadExtraDeck(f);
    });
  }

  if (endCallBtn) {
    endCallBtn.addEventListener("click", endCallAndOpenRecap);
  }

  // Quick demo simulation buttons (for testing B3/B4/B5/B6 without mic)
  document.querySelectorAll("[data-sim]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const kind = btn.dataset.sim;
      if (kind === "churn-wrong") {
        runToolCall({
          name: "check_number",
          speaker: "you",
          args: {
            metric: "churn rate",
            period: "Q3 2026",
            value: 4,
            unit: "%",
            hedged: false,
            importance: "high",
            quote: "Q3 churn was 4 percent, quite stable.",
          },
        });
      } else if (kind === "churn-fix") {
        runToolCall({
          name: "check_number",
          speaker: "you",
          args: {
            metric: "churn rate",
            period: "Q3 2026",
            value: 6.2,
            unit: "%",
            hedged: false,
            importance: "high",
            quote: "Sorry, let me correct that. Q3 churn was 6.2 percent.",
          },
        });
      } else if (kind === "clash") {
        runToolCall({
          name: "check_time",
          speaker: "them",
          args: {
            start: "2026-12-11T15:00",
            agreed: true,
            importance: "high",
            quote: "Yes, Friday the 11th, 3pm works.",
          },
        });
      } else if (kind === "promise") {
        runToolCall({
          name: "log_promise",
          args: {
            owner: "you",
            action: "Send revised pricing to Wei Ling",
            due: "2026-12-08",
            importance: "high",
            quote: "I'll send the pricing to Wei Ling by Tuesday.",
          },
        });
      } else if (kind === "them-wrong") {
        runToolCall({
          name: "check_number",
          speaker: "them",
          args: {
            metric: "Harbour Logistics discount",
            period: "current",
            value: 15,
            unit: "%",
            hedged: false,
            importance: "high",
            quote: "Our discount now is 15 percent right?",
          },
        });
      }
    });
  });

  // Expose clean integration API for app.js and google.js
  window.PssstUI = {
    state,
    runToolCall,
    handleDecision,
    setMode,
    applyRealCalendar,
    applyDriveFacts,
    restoreSampleCalendar,
    refreshFactsStatus,
    renderMeetings,
    getState: () => state,
    getActiveMeeting: () => activeMeeting,
  };

  renderMeetings();
  setMode("standard");
  renderCards();
  loadSampleMeeting();
})();
