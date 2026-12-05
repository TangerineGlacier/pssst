(() => {
  "use strict";

  const SCOPES = [
    "https://www.googleapis.com/auth/calendar.readonly",
    // calendar.events lets "Add to calendar" on a meeting promise create the event for you.
    "https://www.googleapis.com/auth/calendar.events",
    // drive.readonly lets PSSST open files attached to your meeting invites without the picker
    // (ADR 0002). drive.file alone only covers files you pick by hand.
    "https://www.googleapis.com/auth/drive.readonly",
    "https://www.googleapis.com/auth/drive.file",
  ].join(" ");
  const TZ = "Asia/Singapore";
  const SLIDES_MIME = "application/vnd.google-apps.presentation";
  const PDF_MIME = "application/pdf";
  // Google-native formats get exported to PDF; everything else is downloaded as-is if Gemini can read it.
  const EXPORT_AS_PDF = new Set([
    "application/vnd.google-apps.document",
    "application/vnd.google-apps.presentation",
    "application/vnd.google-apps.spreadsheet",
  ]);
  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const MEET_CODE_RE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;

  const authStatusEl = document.getElementById("googleAuthStatus");
  const signInBtn = document.getElementById("googleSignInBtn");
  const signOutBtn = document.getElementById("googleSignOutBtn");
  const pickFromDriveBtn = document.getElementById("pickFromDriveBtn");
  const uploadStatusEl = document.getElementById("uploadStatus");
  const gateEl = document.getElementById("signinGate");
  const gateSignInBtn = document.getElementById("gateSignInBtn");
  const gateStatusEl = document.getElementById("gateStatus");
  const gateSkipBtn = document.getElementById("gateSkipBtn");
  const CONSENT_KEY = "pssst-google-consented";

  let publicConfig = {
    google_client_id: "",
    google_picker_api_key: "",
    cloud_project_number: "",
  };
  let tokenClient = null;
  let accessToken = null; // Browser memory only — never sent to our server (ADR 0001).
  let pickerLoaded = false;
  let currentMeetCode = readMeetCodeFromUrl();
  let lastTodayMeetings = [];
  const ingestQueue = [];
  let ingesting = false;

  function readMeetCodeFromUrl() {
    const code = (new URLSearchParams(window.location.search).get("meet") || "").toLowerCase();
    return MEET_CODE_RE.test(code) ? code : "";
  }

  function meetCodeOf(ev) {
    const fromConf = ev.conferenceData && ev.conferenceData.conferenceId;
    if (fromConf && MEET_CODE_RE.test(fromConf)) return fromConf;
    const link = ev.hangoutLink || "";
    const m = link.match(/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/);
    return m ? m[1] : "";
  }

  function fileIdOf(att) {
    if (att.fileId) return att.fileId;
    const url = att.fileUrl || "";
    const m = url.match(/\/d\/([\w-]{10,})/) || url.match(/[?&]id=([\w-]{10,})/);
    return m ? m[1] : "";
  }

  function setAuthStatus(text) {
    if (authStatusEl) authStatusEl.textContent = text;
  }

  // ---- Sign-in gate: the panel opens on "Sign in with Google" until a token arrives ----
  function setGateStatus(text, isError) {
    if (!gateStatusEl) return;
    gateStatusEl.textContent = text || "";
    gateStatusEl.classList.toggle("is-error", Boolean(isError));
  }

  function showGate(show) {
    if (!gateEl) return;
    gateEl.hidden = !show;
    document.body.classList.toggle("gated", show);
    if (show && gateSignInBtn && !gateSignInBtn.disabled) gateSignInBtn.focus();
  }

  function hasConsentedBefore() {
    try {
      return localStorage.getItem(CONSENT_KEY) === "1";
    } catch (_) {
      return false;
    }
  }

  function rememberConsent() {
    try {
      localStorage.setItem(CONSENT_KEY, "1");
    } catch (_) {}
  }

  // Google Identity Services loads async; enable the button once it is ready.
  function waitForGis(timeoutMs = 10000) {
    return new Promise((resolve) => {
      const started = Date.now();
      (function check() {
        if (window.google && window.google.accounts && window.google.accounts.oauth2) return resolve(true);
        if (Date.now() - started >= timeoutMs) return resolve(false);
        setTimeout(check, 100);
      })();
    });
  }

  function setDriveStatus(text) {
    if (uploadStatusEl) uploadStatusEl.textContent = text;
  }

  function toSgParts(dateObj) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(dateObj);
    const out = {};
    for (const p of parts) out[p.type] = p.value;
    return out;
  }

  function sgDateStr(dateObj) {
    const p = toSgParts(dateObj);
    return `${p.year}-${p.month}-${p.day}`;
  }

  function toSgIsoLocal(dateTimeStr) {
    const dt = new Date(dateTimeStr);
    if (Number.isNaN(dt.getTime())) return "";
    const p = toSgParts(dt);
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  }

  function formatSgClock(dateTimeStr) {
    const dt = new Date(dateTimeStr);
    if (Number.isNaN(dt.getTime())) return "";
    const p = toSgParts(dt);
    const h24 = parseInt(p.hour, 10);
    const suffix = h24 >= 12 ? "pm" : "am";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return p.minute === "00" ? `${h12}${suffix}` : `${h12}:${p.minute}${suffix}`;
  }

  function isDeclinedBySelf(ev) {
    if (!Array.isArray(ev.attendees)) return false;
    return ev.attendees.some((a) => a.self && a.responseStatus === "declined");
  }

  function firstExternalAttendee(ev) {
    if (!Array.isArray(ev.attendees)) return { label: "Your calendar", email: "" };
    const other = ev.attendees.find((a) => !a.self && a.email);
    if (!other) return { label: "Your calendar", email: "" };
    return {
      label: other.displayName || other.email,
      email: other.email,
    };
  }

  async function fetchYourCalendar(token) {
    const now = new Date();
    const todaySg = sgDateStr(now);
    const endSg = sgDateStr(new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000));
    const timeMin = `${todaySg}T00:00:00+08:00`;
    const timeMax = `${endSg}T23:59:59+08:00`;

    const params = new URLSearchParams({
      timeMin,
      timeMax,
      singleEvents: "true",
      orderBy: "startTime",
      timeZone: TZ,
      maxResults: "250",
    });

    const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?${params.toString()}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const msg = (errBody.error && errBody.error.message) || `HTTP ${res.status}`;
      throw new Error(`Calendar API: ${msg}`);
    }
    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];

    // SPEC §11: Busy times = every event in 14 days that is not all-day, not free, not declined.
    const busyBlocks = [];
    const todayMeetings = [];

    for (const ev of items) {
      if (ev.status === "cancelled") continue;
      if (isDeclinedBySelf(ev)) continue;

      const isTimed = Boolean(ev.start && ev.start.dateTime && ev.end && ev.end.dateTime);
      const isFree = ev.transparency === "transparent";

      if (isTimed && !isFree) {
        const startLocal = toSgIsoLocal(ev.start.dateTime);
        const endLocal = toSgIsoLocal(ev.end.dateTime);
        if (startLocal && endLocal) {
          busyBlocks.push({
            title: ev.summary || "Busy",
            start: startLocal,
            end: endLocal,
            source_label: "Your calendar",
          });
        }
      }

      if (isTimed) {
        const startDay = sgDateStr(new Date(ev.start.dateTime));
        if (startDay === todaySg) {
          const att = firstExternalAttendee(ev);
          todayMeetings.push({
            id: ev.id || `cal-${todayMeetings.length}`,
            title: ev.summary || "Untitled meeting",
            time: `Today · ${formatSgClock(ev.start.dateTime)}`,
            with: att.label,
            email: att.email,
            deckLabel: "Your calendar",
            hasAttachments: Array.isArray(ev.attachments) && ev.attachments.length > 0,
            attachments: Array.isArray(ev.attachments) ? ev.attachments : [],
            meetCode: meetCodeOf(ev),
            startMs: new Date(ev.start.dateTime).getTime(),
            endMs: new Date(ev.end.dateTime).getTime(),
            defaultMode: "standard",
          });
        }
      }
    }

    return { todayMeetings, busyBlocks };
  }

  function waitForGapi(timeoutMs = 6000) {
    if (window.gapi && typeof window.gapi.load === "function") {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (window.gapi && typeof window.gapi.load === "function") {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started >= timeoutMs) {
          clearInterval(timer);
          reject(new Error("Google Picker API did not finish loading — try again."));
        }
      }, 100);
    });
  }

  async function loadPickerApi() {
    if (pickerLoaded && window.google && window.google.picker) {
      return;
    }
    await waitForGapi();
    await new Promise((resolve, reject) => {
      window.gapi.load("picker", {
        callback: () => {
          pickerLoaded = true;
          resolve();
        },
        onerror: () => reject(new Error("Failed to load Google Picker library.")),
      });
    });
  }

  function cleanupPickerDom(picker) {
    try {
      if (picker && typeof picker.setVisible === "function") {
        picker.setVisible(false);
      }
      if (picker && typeof picker.dispose === "function") {
        picker.dispose();
      }
    } catch (_) {}
    document.querySelectorAll(".picker-dialog, .picker-dialog-bg").forEach((el) => el.remove());
  }

  async function showPickerModal({ token, pickerApiKey, projectNumber, onPicked, onCancel }) {
    await loadPickerApi();

    let closed = false;
    let picker = null;

    function finish(fn, arg) {
      if (closed) return;
      closed = true;
      window.removeEventListener("keydown", onKeyDown, true);
      cleanupPickerDom(picker);
      if (typeof fn === "function") fn(arg);
    }

    function onKeyDown(ev) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        finish(onCancel);
      }
    }

    const view = new window.google.picker.DocsView(window.google.picker.ViewId.DOCS)
      .setMimeTypes(`${PDF_MIME},${SLIDES_MIME}`)
      .setIncludeFolders(true)
      .setSelectFolderEnabled(false);

    const w = Math.max(320, Math.min(900, window.innerWidth - 24));
    const h = Math.max(400, Math.min(620, window.innerHeight - 24));

    const builder = new window.google.picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(token)
      .setDeveloperKey(pickerApiKey)
      .setAppId(projectNumber)
      .setOrigin(window.location.origin)
      .setSize(w, h)
      .setTitle("Pick a PDF or Google Slides deck")
      .setCallback((data) => {
        if (data.action === window.google.picker.Action.CANCEL) {
          finish(onCancel);
        } else if (data.action === window.google.picker.Action.PICKED && data.docs && data.docs[0]) {
          finish(onPicked, data.docs[0]);
        }
      });

    if (window.innerWidth < 540 && window.google.picker.Feature && window.google.picker.Feature.NAV_HIDDEN) {
      builder.enableFeature(window.google.picker.Feature.NAV_HIDDEN);
    }

    picker = builder.build();
    window.addEventListener("keydown", onKeyDown, true);
    picker.setVisible(true);

    // Allow clicking outside the modal backdrop to escape if Google Picker ever renders blank.
    setTimeout(() => {
      if (closed) return;
      document.querySelectorAll(".picker-dialog-bg").forEach((bg) => {
        bg.addEventListener("click", () => finish(onCancel), { once: true });
      });
    }, 150);
  }

  function openDrivePickerInPopup(targetMeetingId) {
    const popup = window.open(
      `${window.location.origin}/?drive_picker=1`,
      "pssst_drive_picker",
      "width=920,height=660,resizable=yes,scrollbars=yes"
    );
    if (!popup) {
      setDriveStatus("Popup blocked — allow popups for PSSST or use 'Grant mic in tab' to pick from Drive.");
      return;
    }

    setDriveStatus("Opening Drive picker window…");

    let pollTimer = null;
    function teardown() {
      window.removeEventListener("message", onPopupMsg);
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    async function onPopupMsg(ev) {
      if (ev.origin !== window.location.origin || ev.source !== popup) return;
      const msg = ev.data || {};
      if (msg.type === "pssst:drive-picker-ready") {
        popup.postMessage(
          {
            type: "pssst:drive-picker-init",
            token: accessToken,
            targetMeetingId,
            config: publicConfig,
          },
          window.location.origin
        );
      } else if (msg.type === "pssst:drive-picked" && msg.doc) {
        teardown();
        try {
          await ingestDriveFile(msg.doc, msg.targetMeetingId);
        } catch (err) {
          setDriveStatus(`Pick from Drive failed: ${err.message}`);
        }
      } else if (msg.type === "pssst:drive-cancelled") {
        teardown();
        setDriveStatus("");
      } else if (msg.type === "pssst:drive-error") {
        teardown();
        setDriveStatus(`Pick from Drive error: ${msg.message || "Unknown error"}`);
      }
    }

    window.addEventListener("message", onPopupMsg);
    pollTimer = setInterval(() => {
      if (popup.closed) {
        teardown();
        if (uploadStatusEl && uploadStatusEl.textContent === "Opening Drive picker window…") {
          setDriveStatus("");
        }
      }
    }, 400);
  }

  function runStandalonePickerPopupMode() {
    showGate(false);
    document.title = "PSSST · Pick from Drive";
    const cover = document.createElement("div");
    cover.style.cssText =
      "position:fixed;inset:0;z-index:500;display:grid;place-items:center;padding:24px;font-family:system-ui,-apple-system,sans-serif;color:#a1a1aa;background:#09090b;text-align:center;";
    cover.innerHTML = `
      <div>
        <p id="pickerPopupMsg" style="margin:0 0 8px;font-size:14px;color:#fafafa;font-weight:500;">Opening Google Drive picker…</p>
        <p style="margin:0;font-size:12px;">Press Esc or close this window to cancel.</p>
      </div>
    `;
    document.body.appendChild(cover);
    const msgEl = document.getElementById("pickerPopupMsg");

    window.addEventListener("message", async (ev) => {
      if (ev.origin !== window.location.origin || ev.source !== window.opener) return;
      const msg = ev.data || {};
      if (msg.type !== "pssst:drive-picker-init") return;
      const cfg = msg.config || {};
      try {
        await showPickerModal({
          token: msg.token,
          pickerApiKey: cfg.google_picker_api_key,
          projectNumber: cfg.cloud_project_number,
          onPicked: (doc) => {
            window.opener.postMessage(
              { type: "pssst:drive-picked", doc, targetMeetingId: msg.targetMeetingId },
              window.location.origin
            );
            window.close();
          },
          onCancel: () => {
            window.opener.postMessage({ type: "pssst:drive-cancelled" }, window.location.origin);
            window.close();
          },
        });
      } catch (err) {
        if (msgEl) msgEl.textContent = `Could not open Drive picker: ${err.message}`;
        window.opener.postMessage(
          { type: "pssst:drive-error", message: err.message },
          window.location.origin
        );
      }
    });

    window.opener.postMessage({ type: "pssst:drive-picker-ready" }, window.location.origin);
  }

  async function httpErrorMessage(res, what) {
    if (res.status === 403 || res.status === 404) {
      return `${what}: no access. Ask the owner to share it with you.`;
    }
    const detail = await res.text().catch(() => "");
    return `${what} failed (HTTP ${res.status}) ${detail.slice(0, 120)}`;
  }

  // Download one Drive file (exporting Google Docs/Slides/Sheets to PDF) and turn it into facts.
  async function readDriveFileFacts({ fileId, name, mimeType }) {
    const cleanName = String(name || "Drive file").trim().replace(/\.pdf$/i, "");
    const isNative = EXPORT_AS_PDF.has(mimeType);
    const downloadUrl = isNative
      ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(PDF_MIME)}`
      : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;

    const dlRes = await fetch(downloadUrl, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!dlRes.ok) throw new Error(await httpErrorMessage(dlRes, "Download"));
    const blob = await dlRes.blob();
    if (blob.size > MAX_FILE_BYTES) throw new Error("File is over 20 MB");

    const outMime = isNative ? PDF_MIME : mimeType || blob.type || PDF_MIME;
    const fileName = isNative && !/\.pdf$/i.test(name) ? `${cleanName}.pdf` : name;
    const form = new FormData();
    form.append("file", new File([blob], fileName, { type: outMime }));
    form.append("owner", "you");
    form.append("kind", "your file");
    form.append("source_name", cleanName);

    const factsRes = await fetch("/facts", { method: "POST", body: form });
    const factsData = await factsRes.json().catch(() => ({}));
    if (!factsRes.ok) {
      throw new Error(factsData.detail || `POST /facts returned HTTP ${factsRes.status}`);
    }
    return {
      cleanName,
      facts: Array.isArray(factsData.facts) ? factsData.facts : [],
      model: factsData.model,
    };
  }

  function isReadableMime(mimeType) {
    if (!mimeType) return true; // Calendar sometimes omits it; let Drive and Gemini decide.
    return (
      EXPORT_AS_PDF.has(mimeType) ||
      mimeType === PDF_MIME ||
      mimeType.startsWith("image/") ||
      mimeType.startsWith("text/")
    );
  }

  // Every file attached to the meeting's invite goes into the knowledge base, no picker needed.
  function queueMeetingAttachments(meeting) {
    if (!accessToken || !meeting || !Array.isArray(meeting.attachments)) return;
    const ui = window.PssstUI;
    if (!ui || typeof ui.upsertKnowledgeSource !== "function") return;

    for (const att of meeting.attachments) {
      const fileId = fileIdOf(att);
      const name = att.title || "Attachment";
      const id = `att:${meeting.id}:${fileId || name}`;
      if (ui.hasKnowledgeSource(id)) continue;

      const base = { id, meetingId: meeting.id, name, origin: "attachment", url: att.fileUrl || "" };
      if (!fileId) {
        ui.upsertKnowledgeSource({ ...base, status: "skipped", note: "Not a Drive file" });
        continue;
      }
      if (!isReadableMime(att.mimeType)) {
        ui.upsertKnowledgeSource({ ...base, status: "skipped", note: "Format not supported" });
        continue;
      }
      ui.upsertKnowledgeSource({ ...base, status: "loading", note: "Waiting…" });
      ingestQueue.push({ ...base, fileId, mimeType: att.mimeType || "" });
    }
    drainIngestQueue();
  }

  async function drainIngestQueue() {
    if (ingesting) return;
    ingesting = true;
    const ui = window.PssstUI;
    try {
      while (ingestQueue.length) {
        const job = ingestQueue.shift();
        if (!accessToken) break; // signed out mid-way
        ui.upsertKnowledgeSource({ id: job.id, status: "loading", note: "Reading with Gemini…" });
        try {
          const { facts } = await readDriveFileFacts(job);
          ui.upsertKnowledgeSource({ id: job.id, status: "ready", facts, note: "" });
        } catch (err) {
          ui.upsertKnowledgeSource({ id: job.id, status: "error", note: err.message });
        }
      }
    } finally {
      ingesting = false;
    }
  }

  // Which of today's meetings are we in? The Meet code from the extension wins; otherwise the
  // meeting happening now (or starting within 15 min); otherwise the next one today.
  function pickMeetingForNow(meetings) {
    if (!meetings.length) return null;
    if (currentMeetCode) {
      const byCode = meetings.find((m) => m.meetCode === currentMeetCode);
      if (byCode) return byCode;
    }
    const now = Date.now();
    const soon = 15 * 60 * 1000;
    const live = meetings.find((m) => m.startMs - soon <= now && now < m.endMs);
    if (live) return live;
    return meetings.find((m) => m.startMs > now) || meetings[0];
  }

  async function ingestDriveFile(doc, targetMeetingId) {
    const rawName = String(doc.name || "Drive deck").trim();
    setDriveStatus(`Reading "${rawName}" from Drive…`);
    const { cleanName, facts, model } = await readDriveFileFacts({
      fileId: doc.id,
      name: rawName,
      mimeType: doc.mimeType || PDF_MIME,
    });
    if (window.PssstUI && typeof window.PssstUI.applyDriveFacts === "function") {
      window.PssstUI.applyDriveFacts(cleanName, facts, targetMeetingId, doc.id);
    }
    setDriveStatus(`${facts.length} facts ready · from Drive (${cleanName}, via ${model})`);
  }

  async function openDrivePicker(targetMeetingId) {
    if (!accessToken) {
      setDriveStatus("Sign in with Google first to Pick from Drive.");
      return;
    }
    if (!publicConfig.google_picker_api_key || !publicConfig.cloud_project_number) {
      setDriveStatus("Picker API key or project number is missing from /config.");
      return;
    }

    // Inside Chrome Side Panel / embedded iframe, Google Picker's nested iframe is blocked and overflows ~360px.
    // Open a clean top-level same-origin popup window instead.
    if (window.self !== window.top) {
      openDrivePickerInPopup(targetMeetingId);
      return;
    }

    try {
      setDriveStatus("Opening Google Drive picker…");
      await showPickerModal({
        token: accessToken,
        pickerApiKey: publicConfig.google_picker_api_key,
        projectNumber: publicConfig.cloud_project_number,
        onPicked: async (doc) => {
          try {
            await ingestDriveFile(doc, targetMeetingId);
          } catch (err) {
            setDriveStatus(`Pick from Drive failed: ${err.message}`);
          }
        },
        onCancel: () => {
          setDriveStatus("");
        },
      });
    } catch (err) {
      setDriveStatus(`Pick from Drive error: ${err.message}`);
    }
  }

  function paintSignedIn(isSignedIn, note) {
    if (signInBtn) signInBtn.classList.toggle("hidden", isSignedIn);
    if (signOutBtn) signOutBtn.classList.toggle("hidden", !isSignedIn);
    if (pickFromDriveBtn) {
      const canPick = isSignedIn && Boolean(publicConfig.google_picker_api_key);
      pickFromDriveBtn.classList.toggle("hidden", !canPick);
    }
    setAuthStatus(note);
  }

  async function onTokenResponse(resp) {
    if (!resp || resp.error) {
      const errMsg = (resp && (resp.error_description || resp.error)) || "Sign-in cancelled";
      paintSignedIn(false, `Sign-in failed (${errMsg}) · using Sample calendar`);
      setGateStatus(
        resp && resp.error === "access_denied"
          ? "Google said no. Check you are a test user and the app has the Drive and Calendar scopes."
          : `Sign-in failed: ${errMsg}`,
        true
      );
      if (gateSignInBtn) gateSignInBtn.disabled = false;
      return;
    }
    accessToken = resp.access_token;
    rememberConsent();
    setGateStatus("");
    showGate(false);
    paintSignedIn(true, "Signed in · loading Your calendar…");

    try {
      const { todayMeetings, busyBlocks } = await fetchYourCalendar(accessToken);
      lastTodayMeetings = todayMeetings;
      if (window.PssstUI && typeof window.PssstUI.applyRealCalendar === "function") {
        const now = pickMeetingForNow(todayMeetings);
        window.PssstUI.applyRealCalendar(todayMeetings, busyBlocks, now && now.id);
      }
      paintSignedIn(
        true,
        `Signed in · Your calendar (${todayMeetings.length} today, ${busyBlocks.length} busy in 14d)`
      );
      window.dispatchEvent(new CustomEvent("pssst:google-auth", { detail: { signedIn: true } }));
    } catch (err) {
      paintSignedIn(true, `Signed in · could not load calendar (${err.message})`);
    }
  }

  function ensureTokenClient() {
    if (tokenClient) return tokenClient;
    if (
      !publicConfig.google_client_id ||
      !window.google ||
      !window.google.accounts ||
      !window.google.accounts.oauth2
    ) {
      return null;
    }
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: publicConfig.google_client_id,
      scope: SCOPES,
      callback: onTokenResponse,
      error_callback: (err) => {
        const type = (err && err.type) || "unknown";
        const msg =
          type === "popup_closed" ? "Sign-in window closed. Try again." :
          type === "popup_failed_to_open" ? "Chrome blocked the sign-in window. Allow pop-ups and try again." :
          `Sign-in failed (${type}).`;
        setGateStatus(msg, true);
        setAuthStatus(msg);
        if (gateSignInBtn) gateSignInBtn.disabled = false;
      },
    });
    return tokenClient;
  }

  function handleSignInClick() {
    const fail = (msg) => {
      setAuthStatus(msg);
      setGateStatus(msg, true);
      if (gateSignInBtn) gateSignInBtn.disabled = false;
    };
    if (!publicConfig.google_client_id) {
      fail("Google sign-in is not configured on this server.");
      return;
    }
    const client = ensureTokenClient();
    if (!client) {
      fail("Google sign-in is still loading. Tap again in a second.");
      return;
    }
    setAuthStatus("Opening Google sign-in…");
    setGateStatus("Opening Google sign-in…");
    // First time: show the consent screen. After that Google can skip straight to the account picker.
    client.requestAccessToken({ prompt: hasConsentedBefore() ? "" : "consent" });
  }

  function handleSignOutClick() {
    const tok = accessToken;
    accessToken = null;
    ingestQueue.length = 0;
    lastTodayMeetings = [];
    if (tok && window.google && window.google.accounts && window.google.accounts.oauth2) {
      try {
        window.google.accounts.oauth2.revoke(tok, () => {});
      } catch (_) {}
    }
    setDriveStatus("");
    if (window.PssstUI && typeof window.PssstUI.restoreSampleCalendar === "function") {
      window.PssstUI.restoreSampleCalendar();
    }
    paintSignedIn(false, "Signed out · using Sample calendar");
    setGateStatus("Signed out.");
    if (gateSignInBtn) gateSignInBtn.disabled = !ensureTokenClient();
    showGate(true);
    window.dispatchEvent(new CustomEvent("pssst:google-auth", { detail: { signedIn: false } }));
  }

  async function initConfig() {
    try {
      const res = await fetch("/config");
      if (res.ok) {
        publicConfig = await res.json();
      }
    } catch (_) {}

    if (!publicConfig.google_client_id) {
      if (signInBtn) signInBtn.classList.add("hidden");
      if (pickFromDriveBtn) pickFromDriveBtn.classList.add("hidden");
      setAuthStatus("Using Sample calendar");
      setGateStatus("Google sign-in isn't set up on this server yet.", true);
      return;
    }
    paintSignedIn(false, "Signed out · using Sample calendar");

    const ready = await waitForGis();
    if (ready && ensureTokenClient()) {
      if (gateSignInBtn) gateSignInBtn.disabled = false;
      setGateStatus("");
      if (gateEl && !gateEl.hidden && gateSignInBtn) gateSignInBtn.focus();
    } else {
      setGateStatus("Couldn't load Google sign-in. Check your connection and reopen the panel.", true);
    }
  }

  if (signInBtn) signInBtn.addEventListener("click", handleSignInClick);
  if (gateSignInBtn) {
    gateSignInBtn.addEventListener("click", () => {
      gateSignInBtn.disabled = true;
      handleSignInClick();
    });
  }
  if (gateSkipBtn) {
    // Demo path for people who are not test users (judges): the sample meeting, no Google.
    gateSkipBtn.addEventListener("click", () => showGate(false));
  }
  if (signOutBtn) signOutBtn.addEventListener("click", handleSignOutClick);
  if (pickFromDriveBtn) {
    pickFromDriveBtn.addEventListener("click", () => openDrivePicker(null));
  }

  // Selecting a meeting (automatically or by tapping it) loads its invite attachments.
  window.addEventListener("pssst:active-meeting", (ev) => {
    queueMeetingAttachments(ev.detail && ev.detail.meeting);
  });

  // The Chrome extension's side panel tells us which Meet tab is open.
  window.addEventListener("message", (ev) => {
    if (window.parent === window || ev.source !== window.parent) return;
    const msg = ev.data || {};
    if (msg.type !== "pssst:meet-code") return;
    const code = String(msg.code || "").toLowerCase();
    if (!MEET_CODE_RE.test(code) || code === currentMeetCode) return;
    currentMeetCode = code;
    const match = lastTodayMeetings.find((m) => m.meetCode === code);
    if (match && window.PssstUI) window.PssstUI.setActiveMeetingById(match.id);
  });

  // ---- Write: "Add to calendar" on a meeting promise ----
  // Local date/time arithmetic done in UTC so the browser's own timezone never shifts the slot.
  function shiftLocal(date, time, minutes) {
    const [y, mo, d] = date.split("-").map(Number);
    const [h, mi] = (time || "00:00").split(":").map(Number);
    const t = new Date(Date.UTC(y, mo - 1, d, h, mi + minutes));
    const pad = (n) => String(n).padStart(2, "0");
    return {
      date: `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`,
      time: `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`,
    };
  }

  // Pre-filled Google Calendar page; used when signed out or when the write is refused.
  function calendarTemplateUrl({ title, date, time, duration_min, description }) {
    const compact = (s) => s.replace(/[-:]/g, "");
    let dates;
    if (time) {
      const end = shiftLocal(date, time, duration_min || 30);
      dates = `${compact(date)}T${compact(time)}00/${compact(end.date)}T${compact(end.time)}00`;
    } else {
      dates = `${compact(date)}/${compact(shiftLocal(date, "00:00", 24 * 60).date)}`;
    }
    const params = new URLSearchParams({ action: "TEMPLATE", text: title || "Meeting", dates, ctz: TZ });
    if (description) params.set("details", description);
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
  }

  // Creates the event on the signed-in user's primary calendar. No attendees, so nobody is emailed.
  async function addCalendarEvent({ title, date, time, duration_min, description }) {
    if (!accessToken) throw new Error("Sign in with Google first.");
    const body = { summary: title || "Meeting", description: description || "" };
    if (time) {
      const end = shiftLocal(date, time, duration_min || 30);
      body.start = { dateTime: `${date}T${time}:00`, timeZone: TZ };
      body.end = { dateTime: `${end.date}T${end.time}:00`, timeZone: TZ };
    } else {
      body.start = { date };
      body.end = { date: shiftLocal(date, "00:00", 24 * 60).date };
      body.transparency = "transparent"; // a date with no time yet should not block the day
    }
    const res = await fetch("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error("PSSST can't add events yet. Sign out and back in, and allow calendar access.");
      }
      const errBody = await res.json().catch(() => ({}));
      throw new Error((errBody.error && errBody.error.message) || `Calendar API HTTP ${res.status}`);
    }
    return res.json();
  }

  window.PssstGoogle = {
    addCalendarEvent,
    calendarTemplateUrl,
    getAccessToken: () => accessToken,
    getConfig: () => publicConfig,
    isSignedIn: () => Boolean(accessToken),
    openDrivePicker,
  };

  const isDrivePickerPopup =
    new URLSearchParams(window.location.search).has("drive_picker") && Boolean(window.opener);

  if (isDrivePickerPopup) {
    runStandalonePickerPopupMode();
  } else {
    initConfig();
  }
})();
