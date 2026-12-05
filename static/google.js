(() => {
  "use strict";

  const SCOPES = [
    "https://www.googleapis.com/auth/calendar.readonly",
    "https://www.googleapis.com/auth/drive.file",
  ].join(" ");
  const TZ = "Asia/Singapore";

  const authStatusEl = document.getElementById("googleAuthStatus");
  const signInBtn = document.getElementById("googleSignInBtn");
  const signOutBtn = document.getElementById("googleSignOutBtn");

  let publicConfig = {
    google_client_id: "",
    google_picker_api_key: "",
    cloud_project_number: "",
  };
  let tokenClient = null;
  let accessToken = null; // Browser memory only — never sent to our server (ADR 0001).

  function setAuthStatus(text) {
    if (authStatusEl) authStatusEl.textContent = text;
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

      // Today's meetings list (timed events starting today in Asia/Singapore)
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

  function paintSignedIn(isSignedIn, note) {
    if (signInBtn) signInBtn.classList.toggle("hidden", isSignedIn);
    if (signOutBtn) signOutBtn.classList.toggle("hidden", !isSignedIn);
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
      setAuthStatus("Using Sample calendar");
      return;
    }
    paintSignedIn(false, "Signed out · using Sample calendar");
  }

  if (signInBtn) signInBtn.addEventListener("click", handleSignInClick);
  if (signOutBtn) signOutBtn.addEventListener("click", handleSignOutClick);

  window.PssstGoogle = {
    getAccessToken: () => accessToken,
    getConfig: () => publicConfig,
    isSignedIn: () => Boolean(accessToken),
  };

  initConfig();
})();
