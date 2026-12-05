# 🤫 PSSST — build spec

**One line:** a meeting helper that whispers in your ear the moment you say something
your own documents or calendar contradict, stays silent otherwise, and ends the call
with a "who owes what" page where the promised work is already drafted.

**The moment it exists for:** you say "Q3 churn was 4 percent" on a call. A voice only
you can hear says "Your deck says six point two." You correct yourself before anyone
notices.

This file says what to build and how it must behave. Section 9 lists details of Gemini 4
Live that are easy to get wrong: read it before writing any code.

## 1. Constraints

- **One web app on Cloud Run.** Deploy the first page early and keep deploying.
- **Public GitHub repo** with an open-source licence (MIT). **No API keys in the repo:**
  the key is a Cloud Run setting, and a git-ignored `.env` file locally.
- **It must work for one person who opens the live link alone, with only a microphone.**
  No second person, no Meet call, no file to upload, **no Google sign-in**. Signing in
  with Google (§11) is optional and only adds things; nothing else may depend on it.
- **Keep it plain.** Backend: FastAPI in one file. Page: plain JavaScript, no framework,
  no build step.
- **Models:** `gemini-4-live` listens and whispers. `gemini-4-hydrogen` reads files and
  writes the end page.
- **Wording:** never call the end page a "summary" or a "dashboard". Label sample data as
  sample on the page.
- Build nothing from the "Not building" column in §2.

## 2. What we build

| Must have | Extras, in this order, only when every must-have works | Not building |
|---|---|---|
| Live listening with Gemini 4 Live | 1. Sign in with Google → your real Calendar (§11) | Writing to your calendar, Gmail or Drive |
| Whisper + silent cards, under the behaviour rules (§4) | 2. Pick from Drive (§11) | Reading files attached to an invite automatically, or searching your whole Drive |
| **No upload step:** a sample "Today's meetings" list where the meeting's attached deck is already read. A file can be dropped in at any time | 3. Meet add-on: PSSST in Meet's side panel (§10). Built in parallel by the sound person, only after `T4` | Storing anyone's Google token or files on our server |
| **Every whisper and card names its source** (§4) | 4. Contradiction check inside the meeting | Memory across meetings |
| "Try to lie to it": works alone with just a mic and the sample meeting | 5. Closing read-back of promises, spoken aloud | Chat pane that fetches files |
| Receipts: every card shows the page and the quote | 6. "Tell it a fact" box | A chair that speaks to the whole room |
| "Who owes what" page when the call ends | 7. Editable brief: the user can rewrite the mode's note in a text box | Chrome extension, Zoom, Teams, a database |
| Deployed on Cloud Run | 8. Only if well ahead: screen watching, or an agent-made attachment (§7) | Discussion summaries, transcripts |

Without sign-in, the meeting list is sample data. Label it "sample calendar" on the page.
After sign-in it shows "Your calendar".

**Running late? Cut in this order:** Meet add-on (side-by-side windows still demo fine),
then Pick from Drive. Keep the real Calendar.

## 3. How it works

```
 BEFORE   sample deck, a dropped file, or Pick from Drive ──► Gemini 4 Hydrogen ──► facts.json
          sample calendar.json, or your Google Calendar after sign-in ──► busy times

 DURING   mic + Meet tab sound ──► web page ══► Gemini 4 Live   (direct from the browser,
          (tab sound is optional)     ▲   │        │             using a short-lived token
                                      │   │        ▼             from our backend)
                                      │   │   calls a tool: check_number / check_time /
                                      │   │                 log_promise
                                      │   ▼
                                      │  rules.js (plain code): compare with facts and
                                      │  calendar, then decide: WHISPER, CARD or NOTHING
                                      │        │
                                      └────────┴─► whisper (headphones) / silent card

 AFTER    list of cards and promises ──► Gemini 4 Hydrogen ──► "who owes what" page
```

- **The model hears and proposes. Plain code checks and decides.** The model never decides
  on its own to speak.
- Backend (FastAPI, one file): serves the page, makes short-lived tokens, `POST /facts`,
  `POST /recap`. The API key lives only in a Cloud Run setting.
- **Backup model for reading files.** `/facts` and `/recap` try `gemini-4-hydrogen` first
  and switch to `gemini-3.5-flash-lite` by themselves if it is overloaded. A visitor
  must never see an overloaded-model error.
- Audio in: 16-bit PCM, 16 kHz, mono. Audio out: 16-bit PCM, 24 kHz.
- Turn on "context window compression" so a session can run past 15 minutes
  (2 minutes if video is on).
- Tab sound comes from Chrome's share-a-tab picker with "Also share tab audio" ticked.
  Wear headphones.

## 4. Behaviour rules (the heart of the product)

**Goal: it must never make the meeting worse.** One wrong interruption costs more than
one missed catch.

### Three levels of flag

| Level | Means | What you get |
|---|---|---|
| 🔴 **Stop** | You are about to be wrong right now, and your own sources prove it | Red card pinned on top + a soft tick at once + a whisper at your next pause |
| 🟠 **Check** | A real difference, but not urgent, or not provable from your own sources | Amber card. No sound |
| ⚪ **Note** | Promises, agreed times, anything for later | Grey card. Goes on the end page |

**Every flag gets a card.** A whisper is never the only signal: its words are also the
red card's headline, so nothing is lost if you miss the voice.

**A tool call that turns out to be nothing gets no card:** the number matches your deck,
nobody agreed the time, or the quote has no number in it. The model sometimes calls a tool
on a greeting or a question; the user must never see that.

### A flag is 🔴 Stop only if ALL of these are true

1. **Proven by your own sources.** Code compared it with your deck, your calendar or a
   fact you typed. Never the model's opinion or general knowledge.
2. **A firm statement or an agreement.** Not "about 6%", not a question, not "what if",
   not a target, not quoting someone else.
3. **You can still fix it.** *You* said the wrong number, or a time was just *agreed*.
4. **New.** The same thing is never raised twice. `rules.js` remembers every
   metric-and-period and every meeting time it has already flagged.
5. **It matters in this meeting.** The model marked it `importance: high` under the
   meeting's brief (see Meeting mode).

A difference that code confirmed but that fails any of these is 🟠 Check.

Number rule: a mismatch means more than 5% off, or more than 0.5 points for percentages
(Standard mode).

### The one whisper rule

**Every 🔴 Stop gets one whisper, at your next pause.** No count per meeting, no timer
between whispers.

- **Never while you are speaking.** The page watches your mic level and holds the whisper
  until you pause (mic quiet for about 0.7 seconds) or someone else is talking.
- **The red card and a soft tick come at once**, even mid-sentence. A tick doesn't make
  you stumble the way words do.
- **Cancelled if fixed.** If you correct yourself first, the whisper is dropped and the
  card turns green ("corrected").
- **Mute button, always on screen.** Muted means no sound at all, cards only. Unmuted
  means the rule above, nothing else.
- If testing shows too many whispers, tighten the 🔴 Stop test above. Don't add a limit.
- How: the model's voice arrives as audio. The page holds it and decides when, or
  whether, to play it. The model is never asked to time anything.

### Where a fact comes from, and what it is allowed to do

Every fact carries its source, and every whisper and card says it.

| Source | Shown as | May it whisper? |
|---|---|---|
| Your own file, your calendar, a fact you typed | "Your deck, p.4" · "Your calendar" · "You typed this" | Yes |
| A file someone else attached to the meeting | "Wei Ling's contract, p.2" | No. Silent card that says "differs from", never "wrong" |
| Something said earlier in this meeting | "Said earlier by you" / "by them" | No. Silent card showing both versions |
| Something shown on the shared screen (if built) | "On screen" | No. One grouped card per document, with **Ignore this document** |

- Only your own sources count as truth. Everything else is a claim to compare, so a draft
  contract cannot "correct" your deck.
- Whisper wording names the source: "Your deck says six point two."
- If two sources disagree with each other, show both. Never pick a winner.

### Controls for the human

- 👎 on a card: that metric stays quiet for the rest of the meeting.
- Self-correction: the model waits for the sentence to end. "4, sorry, 6.2" raises nothing.

### Meeting mode: how strict it is

One tap, with a default, so nobody has to set anything before a meeting.

| Mode | For | Whisper | A number counts as different when |
|---|---|---|---|
| **Relaxed** | Team catch-ups | Starts muted | More than 10% off |
| **Standard** (default) | Most meetings | On | More than 5% off, or 0.5 points |
| **High stakes** | Clients, negotiations | On | More than 2% off, or 0.2 points. "About 4%" is checked too |

Each mode is two things:

- **Numbers** in `rules.js` (the table above). Hard limits the model cannot break.
- **A brief:** a short plain-language note, like an AGENTS.md for the helper, added to the
  model's instructions. It carries what numbers can't: what the meeting is for, what
  matters, what to let go. Keep it under ten lines.

Example brief for High stakes:

> This is a client renewal call. Pricing, discount, seat count and dates matter most:
> mark those `importance: high`. Roadmap dates and small talk are `low`. If the client
> rounds a number, let it go. If I round one, don't.

**The model judges how much something matters. The code enforces the limits.** Every tool
call carries `importance` (high, medium, low). Only `high` can become a 🔴 Stop. If `importance` is missing, treat it as high.

Not building now: choosing the mode automatically from the meeting invite.

### Enforced by code, not by trust

The page plays the model's voice **only when `rules.js` allowed a whisper and your mic is
quiet**. If the model talks at any other time, nobody hears it. Worst case is a missed
whisper with the red card still showing, never an interruption.

## 5. Tools the model can call (handled in the browser)

```json
check_number {"metric": "churn rate", "period": "Q3 2026", "value": 4, "unit": "%",
              "hedged": false, "on_screen": false, "importance": "high",
              "quote": "Q3 churn was 4%"}
check_time   {"start": "2026-12-11T15:00", "agreed": true, "quote": "Friday 3pm works"}
log_promise  {"owner": "you", "action": "send pricing to Wei Ling",
              "due": "2026-12-08", "quote": "I'll send the pricing by Tuesday"}

every tool returns  {"say": "Your deck says six point two."}  or  {"say": null}
```

`check_number` is for quantities only. Ignore a call whose value is a date.

`facts.json`: `{"facts":[{"metric","period","value","unit","source":"deck p.4","quote",
"owner":"you" or a name,"kind":"your file" | "attached by others" | "typed" | "said"}]}`
`calendar.json`: `{"busy":[{"title","start","end"}]}` (already in `demo/`)

**Who is speaking:** the page measures loudness on the mic and on the tab sound. Whichever
was louder in the last 3 seconds is the speaker ("you" or "them"). If this isn't built,
treat everyone as "you". The mic level alone also drives the never-while-you-speak rule,
so build that part first.

**Contradiction check (extra 1):** `rules.js` remembers each number said in this meeting
(metric, period, value, speaker). If a later one differs and no file covers it, show a
silent card with both. For this, the model's instructions say "any number stated as fact",
not only the listed metrics.

**"Tell it a fact" box (extra 3):** one text line. Hydrogen turns it into a fact with
`kind: "typed"`, `owner: "you"`. A visitor can type a fact, then say it wrong.

**Editable brief (extra 4):** a text box showing the current mode's brief. The user can
rewrite it. Send the new text mid-call with `send_context_update`; Gemini 4 Live allows
changing instructions during a session.

**All decisions live in one function:** `decide(toolCall, state)` in `rules.js` returns
`{level, say, card}`. It is plain code with no model call and no page access, so it can be
tested by typing tool calls by hand. The page only draws what it returns and plays the
whisper when `say` is set. `state` holds the facts, the calendar, the mode, mute, and what
has already been flagged.

## 6. Instructions for the live model

> You are PSSST, a silent helper listening to a live meeting. Nobody is talking to
> you. Never answer, greet or comment. Today is {date}.
> The user's documents contain these facts: {metric | period | value | source, one per line}.
> These facts are for reference only. NEVER call `check_number` unless someone just spoke a
> specific number out loud — never invent a quote from the reference list above when nobody
> said a number.
> Your only job is to call tools:
> `check_number` when someone states a number as fact about one of those metrics.
> Quantities only, never dates. The `quote` must contain the exact number as it was spoken.
> `check_time` ONLY when a specific day or clock time is proposed or agreed (never for vague
> questions like "can we meet again" with no time).
> `agreed` is true only after the other person says yes. A proposal or a question
> ("Can we meet Tuesday 2pm?", "Thursday 3:30?") is `agreed: false`.
> Resolve a day name ("Monday") to its next date after today, never a past one.
> `log_promise` ONLY when a named person explicitly commits to a concrete deliverable after
> the call ("I'll send…", "we'll update…", "Wei Ling will…").
> Not a promise: greetings, agenda remarks ("before we talk renewal"), "let me check",
> "maybe we can", "we could", "someone should".
> Do not call a tool for greetings, questions, what-ifs, targets, numbers quoted from
> someone else, or a number the speaker corrects in the same breath. Wait for the sentence
> to end.
> {the brief for this meeting mode}
> Give every tool call an `importance`: high, medium or low.
> Stay silent unless a tool result contains `say`. Then say exactly those words, quietly,
> once, and nothing else.

Fact sheet prompt (Hydrogen): list every number, date and deadline a person might quote
out loud, in the words people would say ("churn rate"), with period, value, unit and page.
Read charts. Return JSON. Do not invent facts. If a fact is on two pages, list it once.
Ask for JSON by showing an example in the prompt; a strict output schema caused errors.

## 7. The end page: "Who owes what"

One web page with its own link, made when you press **End call**. Not a summary of what
was discussed.

- **One column per person.** Each promise: what, by when, and the exact quote as proof.
- **The work is already started.** Each promise has a ready draft: an email that opens
  pre-filled (a `mailto:` link) or a calendar event link (Google Calendar's "add event" link).
- **Corrections:** "Said 4% churn. Deck says 6.2% (p.4)." with the page picture.
- **Agreed times**, with any clash noted.
- **Every item names its source**, the same way the cards do.

**Closing read-back (extra 2):** on End call, the helper says the promises and the next
meeting aloud, once. It only repeats what everyone heard, never your private files.

How: one Gemini 4 Hydrogen call turns the list of cards and promises into JSON; our
template draws it. Kept in memory at `/recap/<id>`.

Agent-made attachment (extra 5): for one promise, Google's hosted Antigravity agent builds
the real attachment, for example the pricing sheet worked out from the deck's numbers.

## 8. The score script

The hard part of this product is staying quiet, so we measure it. `demo/tests/` has 3
scripted meetings: 48 lines, 15 planted problems, 34 lines that must stay silent (hedged
numbers, rejected times, other quarters). Each line has `speaker`, `text` and an `expect`
list of flags.

Build one script that, for each meeting, opens a Gemini 4 Live session with the §6
instructions, sends each line as text (`<speaker>: <text>`), passes every tool call
through the same `rules.js` the page uses (not a copy), and compares the result with
`expect`. It prints:

- caught ÷ 15 planted (target ≥ 11)
- silent ÷ 34 that must stay silent (target ≥ 32)
- whispers on lines that must stay silent (must be 0)
- every miss and every false alarm, with the line's text

When *they* say a wrong number it counts as caught if the amber card shows. It must never
whisper.

Put the first three numbers in the README.

## 9. Gemini 4 Live: details that are easy to get wrong

The Gemini 4 models are newer than most coding agents' training data. Read these pages
before writing code, and follow them over anything remembered:

- https://aistudio.google.com/docs/models/gemini-4-live.md
- https://aistudio.google.com/docs/live-api/capabilities.md
- https://aistudio.google.com/docs/live-api/tools.md
- https://aistudio.google.com/docs/live-api/ephemeral-tokens.md

Checked on 4 Dec 2026 with the `google-genai` Python SDK 3.7.0:

1. **Short-lived tokens use a different address.** The browser connects to
   `…GenerativeService.BidiGenerateContentConstrained?access_token=<token>` on `v1beta`.
   The address without `Constrained` only works with a full API key.
2. **Messages arrive in the browser as a `Blob`**, not text. Read it with
   `await event.data.text()` before `JSON.parse`.
3. **Declare the tools as `NON_BLOCKING`, and give each tool answer a `scheduling`.**
   `"SILENT"` when `say` is null, so the model makes no sound. `"INTERRUPT"` when `say` is
   set, so the whisper is made at once and the page holds it.
4. **Timing trap.** `turnComplete` can arrive *before* the whisper's audio. Stop waiting
   for the whisper only on a `turnComplete` that comes after the first audio chunk, with a
   fallback of about 8 seconds.
5. **Don't send `proactive_audio: false` or `enable_affective_dialog`.** Both return an
   error. The model only outputs audio; for text, turn on `output_audio_transcription`
   and `input_audio_transcription`.
6. **Two whispers close together:** queue the second. Never cut one off or replace it.
7. **The quiet-mic level must fit the room.** Measure the room's noise for 2 seconds at
   Start and set the level just above it, or a noisy room blocks every whisper.
8. **The SDK already retries on its own** (15–20 seconds per call). No outer retry loop.
9. **The mic needs `https://` or `http://localhost`.** Cloud Run gives https. Locally,
   open `localhost`, not `0.0.0.0`.

## 10. Stretch: Google Meet Side Panel Add-on

**Goal:** allow PSSST's existing Cloud Run web page to open inside Google Meet's
right-hand **Side Panel** as an official Google Meet Add-on, **without breaking** the
standalone web tab (which judges open directly).

- **When to build:** stretch / optional — do **not** start before `T4` (12:00 join) passes
  and the core demo works on Cloud Run.
- **Timebox:** 20 minutes max. Run the Audio Feasibility Spike first; if Meet's side-panel
  iframe blocks mic capture, stop immediately and use the fallback (Google Meet on the
  left, PSSST standalone tab in a narrow window on the right).

### Code changes (non-breaking)

1. Load the Meet Add-ons SDK in `index.html`:
   `<script src="https://www.gstatic.com/meetjs/addons/1.1.0/meet.addons.js"></script>`
2. On page load, run only when `window.meet` exists and the URL has `meet_sdk` (skip in
   standalone tab mode): call `window.meet.addon.createAddonSession({ cloudProjectNumber })`
   (project number from config/env) and `await session.createSidePanelClient()` so Meet
   dismisses its loading spinner.
3. Keep the layout usable at Meet's narrow side-panel width (~320–360px): stacked cards,
   mute button visible, no horizontal overflow.
4. Send `Permissions-Policy: microphone=(self)` on the FastAPI response serving
   `index.html`, then redeploy to Cloud Run.

### Google Cloud Console setup (human)

In the same Cloud Run GCP project:
1. Note the **Project Number** and pass it into app config.
2. Enable **Google Workspace Marketplace SDK**.
3. Configure **OAuth consent screen**: External, Testing, add both teammates' Gmail
   addresses as Test users.
4. Under **Google Workspace Marketplace SDK → App Configuration**: enable **Google Meet
   Add-on** and set **Side Panel URL** to the live Cloud Run `https://...` URL.
5. Install as a private **test deployment** on your Google account.

### Audio feasibility spike (run first once loaded in Meet)

1. Join a Meet call → **Activities** → open **PSSST** → confirm it loads past Meet's spinner.
2. Click Start and test `getUserMedia({ audio: true })` (mic) and `getDisplayMedia` (tab audio).
3. **Decision gate:** if mic works (even if tab audio is blocked), keep it for single-mic
   demo inside Meet; if mic is blocked by Meet's iframe, abort and use side-by-side windows.

### Done when

- PSSST opens inside Google Meet's side panel on the live Cloud Run URL, hears your mic,
  and triggers a whisper + card on a wrong number.
- Opening the same Cloud Run URL in a normal standalone tab still works identically for
  judges.


## 11. Sign in with Google: your Calendar and Pick from Drive

**Goal:** when you sign in with Google, PSSST uses your real meetings and your real deck
instead of the sample ones. Without sign-in nothing changes: the sample calendar,
the sample deck and "Try to lie to it" stay the default (§1).

Only the two of us sign in, for the video. Judges open the link without signing in.

### Rules

- **Sign-in lives only in the browser.** Use Google Identity Services' token client
  (`https://accounts.google.com/gsi/client`, `google.accounts.oauth2.initTokenClient`).
  The access token stays in page memory. Our server never sees or stores it.
- **Read-only permissions, nothing more:**
  `https://www.googleapis.com/auth/calendar.readonly`,
  `https://www.googleapis.com/auth/drive.readonly` (to read invite attachments, ADR 0002)
  and `https://www.googleapis.com/auth/drive.file` (files you pick).
- **PSSST never writes** to Calendar, Gmail or Drive. "Who owes what" keeps its
  `mailto:` and Google Calendar "add event" links: you tap once to confirm.
- A **Sign out** button revokes the token (`google.accounts.oauth2.revoke`) and returns to
  the sample calendar.
- The OAuth client ID, the Picker API key and the project number come from
  `GET /config`, which reads them from Cloud Run settings. None of them go in the repo.

### Your calendar (extra 1)

1. After sign-in, call Calendar `events.list` on `primary` with `timeMin` = start of
   today, `timeMax` = 14 days later, `singleEvents=true`, `orderBy=startTime`,
   time zone `Asia/Singapore`.
2. **"Today's meetings"** shows today's events, labelled "Your calendar".
3. **Busy times:** every event in the 14 days that is not all-day, not marked "free"
   (`transparency: "transparent"`) and not declined by you. Turn them into the same
   shape as `calendar.json` (`{"busy":[{"title","start","end"}]}`) so `rules.js` does not
   change. The calendar source tag stays "Your calendar".
4. An event with files attached shows a paperclip. When that meeting is the one you
   are in (Meet code from the extension, else happening now, else next today) or you tap
   it, PSSST reads every attached file into that meeting's knowledge base by itself
   (ADR 0002). **Pick from Drive** stays for files that are not attached.

### Pick from Drive (extra 2)

1. A **Pick from Drive** button on a meeting opens the Google Picker
   (`https://apis.google.com/js/api.js`, `gapi.load('picker')`) with the token, the
   Picker API key and the project number as app ID. Show PDFs and Google Slides only.
2. Download the picked file in the browser: a Google Slides file with
   `files/{id}/export?mimeType=application/pdf`, a PDF with `files/{id}?alt=media`.
3. Send the bytes to the existing `POST /facts`. The facts carry
   `"source": "<file name>, p.N"`, `"owner": "you"`, `"kind": "your file"`, so they may
   whisper, like the sample deck.
4. The meeting card then shows "<N> facts ready · from Drive".

### Inside the Meet add-on

The Google sign-in pop-up may be blocked inside Meet's side panel. Test it during the
§10 audio spike. If it is blocked, the add-on uses the sample calendar and deck, and the
video shows sign-in in the standalone tab.

### Google Cloud Console setup (human, same project as Cloud Run)

1. Enable the **Google Calendar API**, **Google Drive API** and **Google Picker API**.
2. **OAuth consent screen:** External, Testing, both of our Gmail addresses as test
   users (already done for §10). Add the two scopes above.
3. **Credentials → OAuth client ID → Web application.** Authorised JavaScript origins:
   the Cloud Run `https://…` URL and `http://localhost:<port>`.
4. **Credentials → API key** for the Picker. Restrict it to the Picker API and to the
   Cloud Run URL and localhost as HTTP referrers.
5. Put the client ID, API key and project number in Cloud Run settings and `.env`.

### Done when

- Signed in: "Today's meetings" shows your real meetings, and agreeing to a time you
  are busy in your real calendar gives a clash whisper naming that event.
- Signed in: you pick a deck from Drive, see "N facts ready · from Drive", say a wrong
  number from it, and get a whisper naming that file and page.
- Signed out, or in a private window: the live link still works exactly as before
  with the sample meeting.
