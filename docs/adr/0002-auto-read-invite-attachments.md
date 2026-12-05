# 0002. Read meeting invite attachments automatically

Status: accepted · Date: 2026-12-05 · Supersedes part of [0001](0001-optional-google-sign-in.md)

## Context

ADR 0001 kept sign-in narrow (`drive.file`), so PSSST could only read files you picked
by hand with Pick from Drive. In a real call nobody stops to pick the deck: it is
already attached to the calendar invite. We want those files in the knowledge base
the moment the meeting is open.

## Decision

- Add the `drive.readonly` permission. After sign-in, PSSST picks the meeting you are
  in. It uses the Meet code from the Chrome extension first, then the meeting happening
  now or starting within 15 minutes, then the next one today.
- Every file attached to that event is downloaded in the browser and sent to `/facts`.
  Google Docs, Slides and Sheets are exported to PDF first. The facts join that
  meeting's knowledge base. Tapping another meeting loads its attachments too.
- Files Gemini cannot read (Office formats, over 20 MB, not shared with you) are
  listed with the reason and skipped.
- The rest of 0001 stands. The token stays in browser memory, the server stores
  nothing, PSSST never writes to Google, and everything still works signed out.

## Consequences

- `drive.readonly` is a restricted scope. It works for test users on the OAuth
  consent screen now. A public launch would need Google's security review.
- Add `drive.readonly` to the OAuth consent screen's scopes in Google Cloud, or
  sign-in will fail with "access denied".
- The extension asks for `https://meet.google.com/*` so it can read the Meet tab's
  URL. That URL is the only thing it reads.
- The panel now opens on a "Sign in with Google" screen, because the knowledge base
  depends on it. A small "Try the sample meeting instead" link keeps the signed-out demo
  reachable for people who are not test users, as 0001 requires.
