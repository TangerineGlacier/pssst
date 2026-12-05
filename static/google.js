(() => {
  "use strict";

  const SCOPES = [
    "https://www.googleapis.com/auth/calendar.readonly",
    "https://www.googleapis.com/auth/drive.file",
  ].join(" ");
  const TZ = "Asia/Singapore";
  const SLIDES_MIME = "application/vnd.google-apps.presentation";
  const PDF_MIME = "application/pdf";

  const authStatusEl = document.getElementById("googleAuthStatus");
  const signInBtn = document.getElementById("googleSignInBtn");
  const signOutBtn = document.getElementById("googleSignOutBtn");
  const pickFromDriveBtn = document.getElementById("pickFromDriveBtn");
  const uploadStatusEl = document.getElementById("uploadStatus");

  let publicConfig = {
    google_client_id: "",
    google_picker_api_key: "",
    cloud_project_number: "",
  };
  let tokenClient = null;
  let accessToken = null; // Browser memory only — never sent to our server (ADR 0001).
  let pickerLoaded = false;

  function setAuthStatus(text) {
    if (authStatusEl) authStatusEl.textContent = text;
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
            defaultMode: "standard",
          });
        }
      }
    }

    return { todayMeetings, busyBlocks };
  }

  function loadPickerApi() {
    if (pickerLoaded && window.google && window.google.picker) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      if (!window.gapi || typeof window.gapi.load !== "function") {
        reject(new Error("Google Picker API is still loading — try again in a second."));
        return;
      }
      window.gapi.load("picker", {
        callback: () => {
          pickerLoaded = true;
          resolve();
        },
        onerror: () => reject(new Error("Failed to load Google Picker library.")),
      });
    });
  }

  async function ingestDriveFile(doc, targetMeetingId) {
    const fileId = doc.id;
    const rawName = String(doc.name || "Drive deck").trim();
    const cleanName = rawName.replace(/\.pdf$/i, "");
    const mimeType = doc.mimeType || PDF_MIME;

    setDriveStatus(`Downloading "${rawName}" from Drive…`);

    const downloadUrl =
      mimeType === SLIDES_MIME
        ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(PDF_MIME)}`
        : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;

    const dlRes = await fetch(downloadUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!dlRes.ok) {
      const detail = await dlRes.text().catch(() => "");
      throw new Error(`Drive download failed (HTTP ${dlRes.status}) ${detail.slice(0, 120)}`);
    }
    const pdfBlob = await dlRes.blob();

    setDriveStatus(`Reading "${rawName}" with Gemini 4 Hydrogen…`);

    const pdfFileName = rawName.toLowerCase().endsWith(".pdf") ? rawName : `${rawName}.pdf`;
    const form = new FormData();
    form.append("file", new File([pdfBlob], pdfFileName, { type: PDF_MIME }));
    form.append("owner", "you");
    form.append("kind", "your file");
    form.append("source_name", cleanName);

    const factsRes = await fetch("/facts", { method: "POST", body: form });
    const factsData = await factsRes.json().catch(() => ({}));
    if (!factsRes.ok) {
      throw new Error(factsData.detail || `POST /facts returned HTTP ${factsRes.status}`);
    }

    const facts = Array.isArray(factsData.facts) ? factsData.facts : [];
    if (window.PssstUI && typeof window.PssstUI.applyDriveFacts === "function") {
      window.PssstUI.applyDriveFacts(cleanName, facts, targetMeetingId);
    }
    setDriveStatus(`${facts.length} facts ready · from Drive (${cleanName}, via ${factsData.model})`);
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

    try {
      setDriveStatus("Opening Google Drive picker…");
      await loadPickerApi();

      const view = new window.google.picker.DocsView(window.google.picker.ViewId.DOCS)
        .setMimeTypes(`${PDF_MIME},${SLIDES_MIME}`)
        .setIncludeFolders(true)
        .setSelectFolderEnabled(false);

      const picker = new window.google.picker.PickerBuilder()
        .addView(view)
        .setOAuthToken(accessToken)
        .setDeveloperKey(publicConfig.google_picker_api_key)
        .setAppId(publicConfig.cloud_project_number)
        .setOrigin(window.location.origin)
        .setTitle("Pick a PDF or Google Slides deck")
        .setCallback(async (data) => {
          if (data.action === window.google.picker.Action.CANCEL) {
            setDriveStatus("");
            return;
          }
          if (data.action === window.google.picker.Action.PICKED && data.docs && data.docs[0]) {
            try {
              await ingestDriveFile(data.docs[0], targetMeetingId);
            } catch (err) {
              setDriveStatus(`Pick from Drive failed: ${err.message}`);
            }
          }
        })
        .build();

      picker.setVisible(true);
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
      return;
    }
    accessToken = resp.access_token;
    paintSignedIn(true, "Signed in · loading Your calendar…");

    try {
      const { todayMeetings, busyBlocks } = await fetchYourCalendar(accessToken);
      if (window.PssstUI && typeof window.PssstUI.applyRealCalendar === "function") {
        window.PssstUI.applyRealCalendar(todayMeetings, busyBlocks);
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
    });
    return tokenClient;
  }

  function handleSignInClick() {
    if (!publicConfig.google_client_id) {
      setAuthStatus("Google sign-in is not configured on this server.");
      return;
    }
    const client = ensureTokenClient();
    if (!client) {
      setAuthStatus("Google Identity Services is still loading — tap again in a second.");
      return;
    }
    setAuthStatus("Opening Google sign-in…");
    client.requestAccessToken({ prompt: "consent" });
  }

  function handleSignOutClick() {
    const tok = accessToken;
    accessToken = null;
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
      return;
    }
    paintSignedIn(false, "Signed out · using Sample calendar");
  }

  if (signInBtn) signInBtn.addEventListener("click", handleSignInClick);
  if (signOutBtn) signOutBtn.addEventListener("click", handleSignOutClick);
  if (pickFromDriveBtn) {
    pickFromDriveBtn.addEventListener("click", () => openDrivePicker(null));
  }

  window.PssstGoogle = {
    getAccessToken: () => accessToken,
    getConfig: () => publicConfig,
    isSignedIn: () => Boolean(accessToken),
    openDrivePicker,
  };

  initConfig();
})();
