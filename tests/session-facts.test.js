// The live model only learns the document facts from its setup message. These checks load
// static/app.js with a fake page and fake connection, and make sure:
//   1. Start waits while files are still being read.
//   2. Facts that change mid-call reach the model through a fresh connection, without
//      stopping the session.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const APP_JS = fs.readFileSync(path.join(__dirname, "..", "static", "app.js"), "utf8");

// Stands in for any DOM node or audio object: every property and call just works.
function anything() {
  const fn = function () {};
  return new Proxy(fn, {
    get(_t, prop) {
      if (prop === "then") return undefined; // not a promise
      if (prop === Symbol.toPrimitive) return () => "";
      return anything();
    },
    set: () => true,
    apply: () => anything(),
    construct: () => anything(),
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadApp() {
  const sockets = [];
  class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor() {
      this.readyState = FakeSocket.CONNECTING;
      this.sent = [];
      this.closed = false;
      sockets.push(this);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.closed = true;
      this.readyState = 3;
      queueMicrotask(() => this.onclose && this.onclose({ code: 1000, reason: "" }));
    }
    // Test helpers: play the server's part.
    open() {
      this.readyState = FakeSocket.OPEN;
      this.onopen();
    }
    async setupComplete() {
      this.onmessage({ data: JSON.stringify({ setupComplete: {} }) });
      await sleep(5); // the app parses the message asynchronously
    }
    instruction() {
      return this.sent[0].setup.systemInstruction.parts[0].text;
    }
  }

  const state = {
    facts: [{ metric: "churn rate", period: "Q3 2026", value: 6.2, unit: "%", source: "deck p.4" }],
    calendar: { busy: [] },
    mode: "standard",
    muted: false,
    flagged: {},
    silenced: {},
  };
  const ui = { loading: false, getState: () => state, isKnowledgeLoading: () => ui.loading };

  let clickStart = null;
  const toggleBtn = anything();
  const win = new EventTarget();
  Object.assign(win, { PssstUI: ui, location: { search: "", href: "http://localhost/" } });
  win.self = win.top = win;

  const context = vm.createContext({
    window: win,
    document: {
      getElementById: (id) =>
        id === "toggleBtn"
          ? new Proxy(toggleBtn, {
              get: (t, prop) =>
                prop === "addEventListener" ? (_type, handler) => { clickStart = handler; } : t[prop],
              set: () => true,
            })
          : anything(),
      createElement: () => anything(),
      addEventListener() {},
      body: anything(),
      permissionsPolicy: anything(),
    },
    navigator: { mediaDevices: { getUserMedia: async () => anything() } },
    fetch: async () => ({ ok: true, json: async () => ({ token: "test-token" }) }),
    WebSocket: FakeSocket,
    AudioContext: anything(),
    AudioWorkletNode: anything(),
    Blob,
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
    URLSearchParams,
    CustomEvent,
    performance,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(APP_JS, context);
  assert.ok(clickStart, "app.js should wire up the Start button");

  return { sockets, state, ui, win, clickStart };
}

test("Start waits while files are still being read", async () => {
  const app = loadApp();
  app.ui.loading = true;
  app.clickStart();
  await sleep(400);
  assert.equal(app.sockets.length, 0, "no connection while a file is still loading");

  app.ui.loading = false;
  await sleep(500);
  assert.equal(app.sockets.length, 1, "connects once the files are ready");
  app.sockets[0].open();
  assert.match(app.sockets[0].instruction(), /churn rate \| Q3 2026 \| 6\.2 %/);
});

test("facts that change mid-call reach the model on a fresh connection", async () => {
  const app = loadApp();
  app.clickStart();
  await sleep(50);
  const first = app.sockets[0];
  first.open();
  await first.setupComplete();

  // Nothing changed: no reconnect.
  app.win.dispatchEvent(new CustomEvent("pssst:facts-changed"));
  await sleep(20);
  assert.equal(app.sockets.length, 1, "same facts, same connection");

  // A new file is still being read: hold off.
  app.state.facts = app.state.facts.concat({
    metric: "headcount", period: "Q3 2026", value: 46, unit: "", source: "deck p.2",
  });
  app.ui.loading = true;
  app.win.dispatchEvent(new CustomEvent("pssst:facts-changed"));
  await sleep(20);
  assert.equal(app.sockets.length, 1, "waits until every file is read");

  // The file is ready: reconnect with the new facts.
  app.ui.loading = false;
  app.win.dispatchEvent(new CustomEvent("pssst:facts-changed"));
  await sleep(20);
  assert.equal(app.sockets.length, 2, "a fresh connection is opened");
  assert.equal(first.closed, true, "the old connection is dropped");

  const second = app.sockets[1];
  second.open();
  assert.match(second.instruction(), /headcount \| Q3 2026 \| 46/);
  assert.equal(second.closed, false, "the old connection closing must not stop the session");

  // Still one live session: the new facts are in, so another event changes nothing.
  await second.setupComplete();
  app.win.dispatchEvent(new CustomEvent("pssst:facts-changed"));
  await sleep(20);
  assert.equal(app.sockets.length, 2);
});
