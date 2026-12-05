<div align="center">

<img src="extension/icons/logo.svg" alt="PSSST logo" width="112" height="112" />

# pssst

### The meeting helper that whispers when you're about to be wrong.

**You say** *"Q3 churn was 4 percent."*<br/>
**A voice only you can hear says** *"Your deck says six point two."*<br/>
You fix it before anyone notices.

<br/>

[![Live on Cloud Run](https://img.shields.io/badge/live-Cloud%20Run-4285F4?style=for-the-badge&logo=googlecloud&logoColor=white)](https://pssst-406715879130.asia-southeast1.run.app)
[![Gemini 4 Live](https://img.shields.io/badge/Gemini%204-Live-8E75B2?style=for-the-badge&logo=googlegemini&logoColor=white)](https://aistudio.google.com/)
[![FastAPI](https://img.shields.io/badge/FastAPI-009688?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![License: MIT](https://img.shields.io/badge/license-MIT-18181b?style=for-the-badge)](LICENSE)

[**Try it live**](https://pssst-406715879130.asia-southeast1.run.app) ·
[Watch the demo](#-watch-the-demo) ·
[How it works](#-how-it-works) ·
[Install](#-quick-start) ·
[Deploy](#%EF%B8%8F-deploy-to-cloud-run) ·
[Chrome extension](#-chrome-side-panel-extension)

</div>

---

## 🎬 Watch the demo

<div align="center">

<a href="demo/pssst-how-it-works.mp4"><img src="demo/pssst-how-it-works.jpg" alt="PSSST demo video: the whisper catching a wrong churn number" width="800" /></a>

**[▶ Watch how it works (48 s, MP4)](demo/pssst-how-it-works.mp4)**

</div>

A renewal call with Wei Ling: you say the wrong churn number, the whisper catches it, a calendar clash gets flagged, the next meeting goes on your calendar, and the call ends with "who owes what" already drafted.

## 🤫 What is pssst?

pssst listens to your call and stays quiet. It speaks up only when **something you say contradicts your own deck, your calendar or a fact you gave it.** When the call ends you get a **"who owes what"** page with every promise listed and the follow-up work already drafted.

- 🎧 **Whispers, only to you.** Wear headphones. Nobody else on the call hears it.
- 🧾 **Shows its receipts.** Every whisper and card names the source, with the page and the quote.
- 🤐 **Built to stay quiet.** One wrong interruption costs more than one missed catch, so plain code (not the model) decides when it speaks.
- 🎙️ **Works with just a mic.** No sign-in, no upload, no second person. Open the link and try to lie to it.
- 📅 **Google sign-in is optional.** It adds your real Calendar and Pick from Drive. Nothing else depends on it.

## ✨ Try to lie to it

1. Open the [live app](https://pssst-406715879130.asia-southeast1.run.app) in Chrome and put on headphones.
2. Pick the meeting from the **sample calendar**. Its deck has already been read.
3. Press **Start** and say a wrong number out loud, like *"Q3 churn was 4 percent."*
4. Hear the whisper and see the red card, with the slide and quote it came from.
5. End the call and open your **who owes what** page.

## 📸 Screenshots

| Sign in | Flags | Promises |
|---|---|---|
| ![Sign in](docs/screenshots/01-sign-in.png) | ![Flags](docs/screenshots/02-flags.png) | ![Promises](docs/screenshots/03-promises.png) |

| Knowledge base | Settings |
|---|---|
| ![Knowledge base](docs/screenshots/04-knowledge.png) | ![Settings](docs/screenshots/05-settings.png) |

## 🧠 How it works

```
 BEFORE   sample deck · dropped file · Pick from Drive ──► Gemini 4 Hydrogen ──► facts.json
          sample calendar · your Google Calendar ─────────────────────────────► busy times

 DURING   mic (+ optional Meet tab audio) ──► browser ══► Gemini 4 Live
                                                  ▲           │ tool call:
                                                  │           ▼ check_number / check_time / log_promise
                                                  │      rules.js  ── plain code compares with your
                                                  │           │       facts and calendar, then decides
                                                  └───────────┴──► 🔴 WHISPER  ·  🟠 CARD  ·  nothing

 AFTER    cards + promises ──► Gemini 4 Hydrogen ──► "who owes what" page
```

> **The model hears and proposes. Plain code checks and decides.** The model's voice only plays when `rules.js` allowed a whisper *and* your mic is quiet.

### Three levels of flag

| | Level | When | What you get |
|---|---|---|---|
| 🔴 | **Stop** | You're about to be wrong, and your own sources prove it | Red card pinned on top, a soft tick, and a whisper at your next pause |
| 🟠 | **Check** | A real difference, but not urgent or not provable from your sources | Amber card. No sound |
| ⚪ | **Note** | Promises, agreed times, things for later | Grey card. Goes on the end page |

### Meeting modes

| Mode | For | Whisper | A number counts as different when |
|---|---|---|---|
| **Relaxed** | Team catch-ups | Starts muted | More than 10% off |
| **Standard** *(default)* | Most meetings | On | More than 5% off, or 0.5 points |
| **High stakes** | Clients, negotiations | On | More than 2% off, or 0.2 points |

Each mode also carries a short, editable **brief** that tells the model what matters in this meeting.

## 📊 Staying quiet, measured

`score.mjs` replays 3 scripted meetings (48 lines, 15 planted problems, 34 lines that must stay silent) through Gemini 4 Live and the same `rules.js` the page uses.

| Metric | Target |
|---|---|
| Problems caught | ≥ 11 / 15 |
| Silent lines kept silent | ≥ 32 / 34 |
| Whispers on lines that must stay silent | **0** |

```bash
GEMINI_API_KEY=your-key node score.mjs
```

## 🚀 Quick start

**You need:** Python 3.12+, Node 18+ (for tests and scoring only), Chrome, and a [Gemini API key](https://aistudio.google.com/apikey).

```bash
# 1. Clone
git clone https://github.com/TangerineGlacier/pssst.git
cd pssst

# 2. Install
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# 3. Add your key (the .env file is git-ignored)
cp .env.example .env
#   then set GEMINI_API_KEY=... in .env

# 4. Run
uvicorn app:app --host 0.0.0.0 --port 8080 --reload
```

Open **http://localhost:8080** (use `localhost`, not `0.0.0.0`: the browser only allows the mic on `https://` or `localhost`).

Check it's up:

```bash
curl http://localhost:8080/healthz
# {"status":"ok"}
```

### Environment variables

| Variable | Required | What it's for |
|---|---|---|
| `GEMINI_API_KEY` | ✅ | Live listening, reading files, writing the end page |
| `GOOGLE_CLIENT_ID` | optional | Sign in with Google → your real Calendar |
| `GOOGLE_PICKER_API_KEY` | optional | Pick from Drive |
| `CLOUD_PROJECT_NUMBER` | optional | Google Meet add-on |
| `PORT` | optional | Server port (default `8080`) |

The API key never reaches the browser. The page gets a short-lived token from `/token` instead.

## 🐳 Run with Docker

```bash
docker build -t pssst .
docker run --rm -p 8080:8080 --env-file .env pssst
```

## ☁️ Deploy to Cloud Run

pssst runs on Google Cloud Run in `asia-southeast1`. Store the key in Secret Manager, then deploy from source:

```bash
gcloud run deploy pssst \
  --source . \
  --region asia-southeast1 \
  --allow-unauthenticated \
  --set-secrets="GEMINI_API_KEY=gemini-api-key:latest"
```

The full runbook (Secret Manager setup, Artifact Registry builds, rollbacks and fixing `403` / `402` / `429` errors) is in **[docs/cloud-run-deploy.md](docs/cloud-run-deploy.md)**.

## 🧩 Chrome side panel extension

Keep pssst open next to Google Meet in Chrome's side panel.

1. Go to `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the [`extension/`](extension) folder.
3. Pin **PSSST** and click it on a Meet tab to open the side panel.

> The extension points at the hosted app. To use your own deployment, change `APP_ORIGIN` in [`extension/sidepanel.js`](extension/sidepanel.js).

## 🧪 Tests

```bash
python -m unittest tests/test_app.py   # backend
node --test tests/rules.test.js        # rules engine
```

## 🗂️ Project layout

```
pssst/
├── app.py              FastAPI backend: page, /token, /facts, /recap, /healthz
├── static/
│   ├── index.html      the page
│   ├── app.js          mic, Gemini Live session, whisper playback
│   ├── rules.js        WHISPER / CARD / nothing (plain code, no model)
│   ├── ui.js           cards and end page
│   └── google.js       optional sign-in, Calendar, Drive picker
├── extension/          Chrome side panel extension
├── demo/               sample calendar, deck, scripted test meetings and the demo video
├── tests/              backend + rules tests
├── score.mjs           the "staying quiet" score script
├── docs/               deploy runbook and decision records
└── SPEC.md             full build spec
```

## 🔒 Privacy

- No database. Nothing is kept between meetings.
- Your Google token and files are never stored on the server.
- pssst never writes to your Calendar, Gmail or Drive.

## 📄 License

[MIT](LICENSE) © 2026 Hoang & Sreevatsan

<div align="center">
<br/>
<img src="extension/icons/logo.svg" alt="" width="32" height="32" />
<br/>
<sub>Built with Gemini 4 Live · Runs on Google Cloud Run</sub>
</div>
