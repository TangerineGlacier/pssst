# 0001. Optional Google sign-in for Calendar and Drive

Status: accepted, partly superseded by [0002](0002-auto-read-invite-attachments.md) · Date: 2026-12-05

## Context

The original spec ruled out real Google sign-in: everything ran on a sample calendar
and a sample deck so a judge could open the live link alone. On the day we wanted
PSSST to feel like part of Google's tools, using our real meetings and decks. Until
Google verifies the app, only accounts listed as test users can sign in, so judges
cannot.

## Decision

Add Sign in with Google as an optional extra. It runs only in the browser, asks for
two read-only permissions (`calendar.readonly` and `drive.file`), and stores nothing
on our server. Without sign-in the app behaves exactly as before, with the sample
meeting as the default. Only the two of us sign in, for the video. PSSST never writes
to Calendar, Gmail or Drive and never reads invite attachments by itself.

## Consequences

- Judges see the sample meeting. The real-account flow appears only in our video.
- No token storage, no database, no app review: `drive.file` only covers files the
  user picks.
- Every feature must keep working signed out. Sign-in can only add, never gate.
- Writing to Calendar or Gmail, or reading attachments automatically, would need wider
  permissions and Google verification. Left for later.
