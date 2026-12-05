// Tells the PSSST page which Google Meet the user has open, so it can pick the matching
// calendar event and load the files attached to that invite.
const APP_ORIGIN = "https://pssst-406715879130.asia-southeast1.run.app";
const MEET_CODE_RE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
const frame = document.getElementById("app");
let lastCode = "";

function meetCodeFromUrl(url) {
  try {
    const u = new URL(url);
    if (u.hostname !== "meet.google.com") return "";
    const code = u.pathname.split("/")[1] || "";
    return MEET_CODE_RE.test(code) ? code : "";
  } catch (_) {
    return "";
  }
}

async function activeMeetCode() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ? meetCodeFromUrl(tab.url || "") : "";
}

async function boot() {
  lastCode = await activeMeetCode().catch(() => "");
  frame.src = `${APP_ORIGIN}/${lastCode ? `?meet=${lastCode}` : ""}`;
}

async function sync() {
  const code = await activeMeetCode().catch(() => "");
  if (!code || code === lastCode || !frame.contentWindow) return;
  lastCode = code;
  // postMessage instead of reloading, so a live listening session is not interrupted.
  frame.contentWindow.postMessage({ type: "pssst:meet-code", code }, APP_ORIGIN);
}

chrome.tabs.onActivated.addListener(sync);
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.url) sync();
});

boot();
