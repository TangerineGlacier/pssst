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

  // Knowledge base: one entry per document (invite attachment, Drive pick, upload).
  // id -> { id, meetingId, name, origin, status: "loading"|"ready"|"error"|"skipped", facts, note, url }
  const knowledgeSources = new Map();

  // DOM refs
  const meetingListEl = document.getElementById("meetingList");
  const calendarSourceTagEl = document.getElementById("calendarSourceTag");
  const factsStatusEl = document.getElementById("factsStatus");
  const modeBtns = document.querySelectorAll("[data-mode]");
  const muteBtn = document.getElementById("muteBtn");
  const cardsContainerEl = document.getElementById("cardsList");
  const deckUploadInput = document.getElementById("deckUpload");
  const uploadStatusEl = document.getElementById("uploadStatus");
  const endCallBtn = document.getElementById("endCallBtn");
  const recapStatusEl = document.getElementById("recapStatus");
  const kbSourcesEl = document.getElementById("kbSources");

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
      const docs = sourcesFor(m.id).filter((src) => src.status === "ready");
      const deckLabel = docs.length
        ? `${docs.length} doc${docs.length === 1 ? "" : "s"} in knowledge base`
        : m.deckLabel;
      btn.innerHTML = `
        <span class="meeting-icon">${icon("calendar")}</span>
        <div class="meeting-top">
          <strong>${escapeHtml(m.title)}${attachBadge}</strong>
          <span class="meeting-time">${escapeHtml(m.time)}</span>
        </div>
        <div class="meeting-sub">${escapeHtml(m.with || "")}${deckLabel ? " · " + escapeHtml(deckLabel) : ""}</div>
      `;
      if (isRealCal) {
        const pickBtn = document.createElement("button");
        pickBtn.type = "button";
        pickBtn.className = "meeting-drive-btn";
        Icons.setLabel(pickBtn, m.hasAttachments ? "paperclip" : "folder-open", "Pick from Drive");
        pickBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          setActiveMeeting(m, { keepMode: true });
          if (window.PssstGoogle && typeof window.PssstGoogle.openDrivePicker === "function") {
            window.PssstGoogle.openDrivePicker(m.id);
          }
        });
        btn.appendChild(pickBtn);
      }
      btn.addEventListener("click", () => setActiveMeeting(m));
      btn.addEventListener("keydown", (ev) => {
        if (ev.target === btn && (ev.key === "Enter" || ev.key === " ")) {
          ev.preventDefault();
          setActiveMeeting(m);
        }
      });
      meetingListEl.appendChild(btn);
    });
  }

  function setMode(mode) {
    const normMode = rules.normalizeMode(mode);
    state.mode = normMode;
    if (normMode === "relaxed") {
      state.muted = true;
    } else if (normMode === "standard" || normMode === "high_stakes") {
      state.muted = false;
    }
    modeBtns.forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset.mode === normMode));
    });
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

  function getFlagStatus(card) {
    if (card.deferred) return "deferred";
    if (card.level === "corrected") return "resolved";
    return "open";
  }

  function levelBadgeLabel(cardOrLevel) {
    const level = typeof cardOrLevel === "string" ? cardOrLevel : cardOrLevel.level;
    const isTime = typeof cardOrLevel === "object" && cardOrLevel && cardOrLevel.type === "time";
    const isDeferred = typeof cardOrLevel === "object" && cardOrLevel && Boolean(cardOrLevel.deferred);
    if (isDeferred) return icon("clock") + "Fix later";
    if (level === "stop") return icon("octagon-alert") + "Stop";
    if (level === "check") return icon("triangle-alert") + "Check";
    if (level === "corrected") return icon("circle-check") + (isTime ? "Deconflicted" : "Resolved");
    return icon("notebook-pen") + "Note";
  }

  function removeFollowupPromise(cardKey) {
    const promiseKey = `followup::${cardKey}`;
    cardsMap.delete(promiseKey);
    if (Array.isArray(state.promises)) {
      state.promises = state.promises.filter((p) => p.id !== promiseKey);
    }
  }

  function upsertFollowupPromise(existing) {
    const promiseKey = `followup::${existing.key}`;
    if (cardsMap.has(promiseKey)) return;

    let action = "";
    if (existing.type === "time") {
      const clashTitle = (existing.clash && existing.clash.title) || existing.bannerTitle || "calendar clash";
      action = `Reschedule meeting — clashed with ${clashTitle}` + (existing.next_free ? ` (next free ${existing.next_free})` : "");
    } else if (existing.type === "number") {
      const label = existing.metric
        ? `${existing.metric}${existing.period ? " (" + existing.period + ")" : ""}`
        : "number";
      action = `Clarify ${label} — ${existing.originalHeadline || existing.headline || "check deck"}`;
    } else {
      action = `Follow up: ${existing.originalHeadline || existing.headline || "flagged item"}`;
    }

    const promiseRecord = {
      id: promiseKey,
      owner: "you",
      action,
      what: action,
      due: "After call",
      by_when: "After call",
      start: existing.start || "",
      quote: existing.quote || "",
    };
    if (!Array.isArray(state.promises)) state.promises = [];
    state.promises.push(promiseRecord);
    cardsMap.set(promiseKey, {
      id: promiseKey,
      key: promiseKey,
      level: "note",
      type: "promise",
      headline: `You: ${action}`,
      source: "Fix later",
      quote: existing.quote || "",
      promise: promiseRecord,
      _ts: Date.now(),
    });
  }

  function setFlagStatus(card, nextStatus) {
    const existing = cardsMap.get(card.key);
    if (!existing || existing.level === "note") return;
    if (!existing.baseLevel) {
      existing.baseLevel = existing.level === "corrected" ? "stop" : existing.level;
    }
    if (!existing.originalHeadline) {
      existing.originalHeadline = existing.headline || "";
    }

    if (nextStatus === "open") {
      existing.level = existing.baseLevel;
      existing.corrected = false;
      existing.deferred = false;
      existing.headline = existing.originalHeadline;
      delete state.silenced[card.key];
      removeFollowupPromise(card.key);
    } else if (nextStatus === "resolved") {
      existing.level = "corrected";
      existing.corrected = true;
      existing.deferred = false;
      delete state.silenced[card.key];
      removeFollowupPromise(card.key);
      if (state.openTimeClash && state.openTimeClash.key === card.key) {
        state.openTimeClash = null;
      }
      window.dispatchEvent(
        new CustomEvent("pssst:flag-resolved", {
          detail: {
            key: card.key,
            headline: card.type === "time" ? "Deconflicted" : "Resolved",
          },
        })
      );
    } else if (nextStatus === "deferred") {
      existing.level = existing.baseLevel;
      existing.corrected = false;
      existing.deferred = true;
      existing.headline = existing.originalHeadline;
      delete state.silenced[card.key];
      if (state.openTimeClash && state.openTimeClash.key === card.key) {
        state.openTimeClash = null;
      }
      upsertFollowupPromise(existing);
      window.dispatchEvent(
        new CustomEvent("pssst:flag-resolved", {
          detail: { key: card.key, headline: "Saved to Fix later" },
        })
      );
    }

    existing._ts = Date.now();
    cardsMap.set(card.key, existing);
    state.cards = Array.from(cardsMap.values());
    renderCards();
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
    const visualLevel = card.deferred ? "deferred" : card.level;
    el.className = `flag-card lvl-${visualLevel}` + (silenced ? " silenced" : "");
    el.dataset.key = card.key;

    const receiptLink = card.page
      ? `<a class="receipt-link" href="/demo/deck.html" target="_blank" rel="noopener">${icon("file-text")}Page ${escapeHtml(card.page)}</a>`
      : "";

    const isFlag = card.level !== "note";
    const status = getFlagStatus(card);
    const resolveLabel = card.type === "time" ? "Deconflicted" : "Resolved";
    const actionsHtml = isFlag
      ? `<div class="flag-actions" role="group" aria-label="Flag status">
           <button type="button" class="flag-action-btn open" data-status="open" aria-pressed="${status === "open"}">${icon("circle-dot")}<span>Open</span></button>
           <button type="button" class="flag-action-btn resolve" data-status="resolved" aria-pressed="${status === "resolved"}">${icon("check")}<span>${resolveLabel}</span></button>
           <button type="button" class="flag-action-btn defer" data-status="deferred" aria-pressed="${status === "deferred"}">${icon("clock")}<span>Fix later</span></button>
         </div>`
        + (card.deferred
          ? `<div class="flag-deferred-note">${icon("clock")}<span>In Promises for after-call follow-up</span></div>`
          : "")
      : "";

    const bellTitle = silenced ? "Unsilence this flag" : "Silence this for the rest of the meeting";
    el.innerHTML = `
      <div class="flag-top">
        <span class="flag-badge">${levelBadgeLabel(card)}</span>
        <span class="flag-source">${escapeHtml(card.source || "Your deck")}</span>
        ${receiptLink}
        <button type="button" class="thumb-btn" aria-pressed="${silenced}" title="${bellTitle}" aria-label="${bellTitle}">${icon(silenced ? "bell" : "bell-off")}</button>
      </div>
      <div class="flag-headline">${escapeHtml(card.headline || "")}</div>
      ${card.quote ? `<div class="flag-quote">"${escapeHtml(card.quote)}"</div>` : ""}
      ${card.calendar ? calendarActionHtml(card) : ""}
      ${actionsHtml}
    `;

    const calBtn = el.querySelector(".cal-btn[data-action='add']");
    if (calBtn) calBtn.addEventListener("click", () => addToCalendar(card));

    el.querySelector(".thumb-btn").addEventListener("click", () => {
      if (state.silenced[card.key]) {
        delete state.silenced[card.key];
      } else {
        state.silenced[card.key] = true;
      }
      renderCards();
    });

    el.querySelectorAll("[data-status]").forEach((btn) => {
      btn.addEventListener("click", () => setFlagStatus(card, btn.dataset.status));
    });
    return el;
  }

  function formatSlot(slot) {
    const [y, m, d] = slot.date.split("-").map(Number);
    const day = new Date(y, m - 1, d).toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
    return slot.time ? `${day} · ${slot.time}` : `${day} · no time yet`;
  }

  function calendarActionHtml(card) {
    const when = `<span class="cal-when">${icon("calendar")}${escapeHtml(formatSlot(card.calendar))}</span>`;
    let action;
    if (card.calendarLink) {
      action = `<a class="cal-btn added" href="${escapeHtml(card.calendarLink)}" target="_blank" rel="noopener">${icon("calendar-check")}Added to calendar</a>`;
    } else {
      const busy = card.calendarBusy ? " disabled" : "";
      const label = card.calendarBusy ? "Adding…" : "Add to calendar";
      action = `<button type="button" class="cal-btn" data-action="add"${busy}>${icon("calendar-plus")}${label}</button>`;
    }
    const err = card.calendarError ? `<div class="cal-error">${escapeHtml(card.calendarError)}</div>` : "";
    return `<div class="flag-actions">${action}${when}</div>${err}`;
  }

  async function addToCalendar(card) {
    const G = window.PssstGoogle;
    const slot = Object.assign({}, card.calendar, {
      description: card.quote ? `Agreed in the meeting: "${card.quote}"\n\nAdded by PSSST.` : "Added by PSSST.",
    });
    // Signed out: hand off to a pre-filled Google Calendar page.
    if (!G || !G.isSignedIn() || typeof G.addCalendarEvent !== "function") {
      if (G && typeof G.calendarTemplateUrl === "function") {
        window.open(G.calendarTemplateUrl(slot), "_blank", "noopener");
      }
      return;
    }
    card.calendarBusy = true;
    card.calendarError = "";
    renderCards();
    try {
      const ev = await G.addCalendarEvent(slot);
      card.calendarLink = ev.htmlLink || "https://calendar.google.com/";
    } catch (err) {
      card.calendarError = err.message;
    } finally {
      card.calendarBusy = false;
      renderCards();
    }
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
    // Pin open red Stop / amber Check cards to the top, then deferred, then resolved.
    const rank = (c) => {
      if (c.level === "note") return 4;
      if (c.deferred) return 2;
      if (c.level === "stop") return 0;
      if (c.level === "check") return 1;
      if (c.level === "corrected") return 3;
      return 9;
    };
    const items = Array.from(cardsMap.values()).sort((a, b) => {
      const pa = rank(a);
      const pb = rank(b);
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

    const activeFlags = flags.filter((c) => !state.silenced[c.key] && !c.deferred && c.level !== "corrected").length;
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
    const card = Object.assign(
      {
        _ts: Date.now(),
        baseLevel: decision.card.level === "corrected" ? "stop" : decision.card.level,
        originalHeadline: decision.card.headline || "",
      },
      decision.card
    );

    if (decision.level === "corrected" && cardsMap.has(card.key)) {
      const existing = cardsMap.get(card.key);
      if (!existing.baseLevel) existing.baseLevel = existing.level === "corrected" ? "stop" : existing.level;
      if (!existing.originalHeadline) existing.originalHeadline = existing.headline || "";
      existing.level = "corrected";
      existing.corrected = true;
      existing.deferred = false;
      existing.headline = card.headline;
      existing._ts = Date.now();
      removeFollowupPromise(card.key);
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
    // A time set for the next meeting also becomes a promise with "Add to calendar".
    const meetingCall = rules.meetingPromiseFromTime && rules.meetingPromiseFromTime(toolCall);
    const meetingDecision = meetingCall ? handleDecision(rules.decide(meetingCall, state), meetingCall) : null;
    const main = handleDecision(decision, toolCall);
    // A silent time check that logged a meeting promise should say so in the tool log.
    if (meetingDecision && meetingDecision.level !== "none" && (!main || main.level === "none")) {
      return meetingDecision;
    }
    return main;
  }

  async function loadSampleMeeting() {
    try {
      const res = await fetch("/api/sample-meeting");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      sampleFactsBackup = data.facts || [];
      sampleCalendarBackup = data.calendar || { busy: [] };
      recomputeFacts();
      renderKnowledge();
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

  function sourcesFor(meetingId) {
    return Array.from(knowledgeSources.values()).filter((src) => src.meetingId === meetingId);
  }

  // Facts for the active meeting = every ready document attached to (or added for) it.
  // With no documents yet, fall back to the sample deck so the demo still works signed out.
  function recomputeFacts() {
    const meetingId = activeMeeting ? activeMeeting.id : null;
    const ready = sourcesFor(meetingId).filter((src) => src.status === "ready");
    const docFacts = ready.flatMap((src) => src.facts || []);
    const hasDocs = ready.some((src) => src.origin !== "upload");
    state.facts = hasDocs ? docFacts : sampleFactsBackup.concat(docFacts);
    factsSourceNote = ready.length
      ? `${ready.length} doc${ready.length === 1 ? "" : "s"} in knowledge base`
      : "";
    announceFacts();
  }

  // app.js listens for this so a live session can hand the model the new facts.
  function announceFacts() {
    window.dispatchEvent(new CustomEvent("pssst:facts-changed"));
  }

  function isKnowledgeLoading() {
    return sourcesFor(activeMeeting ? activeMeeting.id : null).some((src) => src.status === "loading");
  }

  function sourceStatusText(src) {
    if (src.status === "loading") return src.note || "Reading…";
    if (src.status === "ready") return `${(src.facts || []).length} facts`;
    if (src.status === "skipped") return src.note || "Not supported";
    return src.note || "Couldn't read";
  }

  function renderKnowledge() {
    if (!kbSourcesEl) return;
    const list = sourcesFor(activeMeeting ? activeMeeting.id : null);
    if (!list.length) {
      kbSourcesEl.innerHTML = `<div class="empty">${icon("paperclip")}<span>${
        window.PssstGoogle && window.PssstGoogle.isSignedIn()
          ? "No files attached to this meeting's invite."
          : "Sign in with Google and files attached to the meeting invite are added here automatically."
      }</span></div>`;
      return;
    }
    const originLabel = { attachment: "Invite", drive: "Drive", upload: "Upload" };
    kbSourcesEl.innerHTML = "";
    list.forEach((src) => {
      const row = document.createElement("div");
      row.className = `kb-source is-${src.status}`;
      const statusIcon =
        src.status === "loading" ? icon("loader-circle") :
        src.status === "ready" ? icon("circle-check") :
        src.status === "skipped" ? icon("circle-minus") : icon("circle-alert");
      const nameHtml = src.url
        ? `<a href="${escapeHtml(src.url)}" target="_blank" rel="noopener">${escapeHtml(src.name)}</a>`
        : escapeHtml(src.name);
      row.innerHTML = `
        <span class="kb-icon">${icon("file-text")}</span>
        <div class="kb-main">
          <div class="kb-name">${nameHtml}</div>
          <div class="kb-meta"><span class="kb-origin">${originLabel[src.origin] || "Doc"}</span><span class="kb-status">${statusIcon}${escapeHtml(sourceStatusText(src))}</span></div>
        </div>
      `;
      kbSourcesEl.appendChild(row);
    });
  }

  function refreshKnowledge() {
    recomputeFacts();
    renderKnowledge();
    renderMeetings();
    refreshFactsStatus();
  }

  function upsertKnowledgeSource(src) {
    if (!src || !src.id) return;
    const prev = knowledgeSources.get(src.id) || {};
    const next = Object.assign({ facts: [], status: "loading" }, prev, src);
    if (!next.meetingId) next.meetingId = activeMeeting ? activeMeeting.id : null;
    knowledgeSources.set(src.id, next);
    if (next.status === "ready") state.flagged = {};
    refreshKnowledge();
  }

  function hasKnowledgeSource(id) {
    const src = knowledgeSources.get(id);
    return Boolean(src && src.status !== "error");
  }

  function setActiveMeeting(m, opts = {}) {
    if (!m) return;
    const changed = !activeMeeting || activeMeeting.id !== m.id;
    activeMeeting = m;
    if (!opts.keepMode && m.defaultMode) setMode(m.defaultMode);
    if (changed) state.flagged = {};
    refreshKnowledge();
    window.dispatchEvent(new CustomEvent("pssst:active-meeting", { detail: { meeting: m } }));
  }

  function setActiveMeetingById(id, opts) {
    const m = meetings.find((x) => x.id === id);
    if (m) setActiveMeeting(m, opts);
    return Boolean(m);
  }

  function applyRealCalendar(todayMeetings, busyBlocks, preferredId) {
    calendarLabel = "Your calendar";
    state.calendar = { busy: busyBlocks || [] };
    meetings = Array.isArray(todayMeetings) ? todayMeetings : [];
    if (calendarSourceTagEl) {
      calendarSourceTagEl.textContent = "Your calendar";
      calendarSourceTagEl.classList.add("live-cal");
    }
    const preferred = (preferredId && meetings.find((m) => m.id === preferredId)) || meetings[0];
    if (preferred) {
      activeMeeting = null; // force the active-meeting event so attachments load
      setActiveMeeting(preferred);
    } else {
      activeMeeting = SAMPLE_MEETINGS[0];
      refreshKnowledge();
    }
  }

  // Kept for the Pick from Drive flow: one picked file joins the meeting's knowledge base.
  function applyDriveFacts(fileName, newFacts, targetMeetingId, fileId) {
    upsertKnowledgeSource({
      id: `drive:${fileId || fileName}`,
      meetingId: targetMeetingId || (activeMeeting ? activeMeeting.id : null),
      name: fileName,
      origin: "drive",
      status: "ready",
      facts: Array.isArray(newFacts) ? newFacts : [],
    });
  }

  function restoreSampleCalendar() {
    calendarLabel = "Sample calendar";
    factsSourceNote = "";
    knowledgeSources.clear();
    state.facts = sampleFactsBackup.slice();
    announceFacts();
    state.calendar = sampleCalendarBackup;
    state.flagged = {};
    meetings = SAMPLE_MEETINGS.slice();
    activeMeeting = meetings[0];
    if (calendarSourceTagEl) {
      calendarSourceTagEl.textContent = "Sample calendar";
      calendarSourceTagEl.classList.remove("live-cal");
    }
    renderKnowledge();
    renderMeetings();
    refreshFactsStatus();
  }

  async function uploadExtraDeck(file) {
    if (!file) return;
    const id = `upload:${file.name}:${file.size}`;
    const meetingId = activeMeeting ? activeMeeting.id : null;
    upsertKnowledgeSource({ id, meetingId, name: file.name, origin: "upload", status: "loading", note: "Reading with Gemini…" });
    if (uploadStatusEl) uploadStatusEl.textContent = "";
    const form = new FormData();
    form.append("file", file);
    form.append("owner", "you");
    form.append("kind", "your file");
    form.append("source_name", file.name.replace(/\.pdf$/i, ""));
    try {
      const res = await fetch("/facts", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      upsertKnowledgeSource({ id, status: "ready", facts: data.facts || [], note: "" });
    } catch (err) {
      upsertKnowledgeSource({ id, status: "error", note: `Couldn't read: ${err.message}` });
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
      } else if (kind === "next-meeting") {
        runToolCall({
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
    upsertKnowledgeSource,
    hasKnowledgeSource,
    isKnowledgeLoading,
    setActiveMeetingById,
    getMeetings: () => meetings.slice(),
    restoreSampleCalendar,
    refreshFactsStatus,
    renderMeetings,
    getState: () => state,
    getActiveMeeting: () => activeMeeting,
  };

  renderMeetings();
  renderKnowledge();
  setMode("standard");
  renderCards();
  loadSampleMeeting();
})();
