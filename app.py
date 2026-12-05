import datetime
import html
import json
import os
import re
import urllib.parse
import uuid
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from google import genai
from google.genai import types

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DEMO_DIR = BASE_DIR / "demo"

PRIMARY_TEXT_MODEL = "gemini-4-hydrogen"
FALLBACK_TEXT_MODEL = "gemini-3.5-flash-lite"

# In-memory store for generated "Who owes what" pages (SPEC §7).
RECAPS: dict[str, dict[str, Any]] = {}

FACT_SHEET_PROMPT = """List every number, date and deadline a person might quote out loud, in the words people would say ("churn rate", "ARR", "average deal size", "Harbour Logistics discount", etc.), with period, value, unit and page.
Read charts carefully (including bar labels and axis values).
Return ONLY valid JSON matching this example shape — no markdown fences, no commentary:
{
  "facts": [
    {
      "metric": "churn rate",
      "period": "Q3 2026",
      "value": 6.2,
      "unit": "%",
      "source": "Your deck, p.4",
      "page": 4,
      "quote": "Q3 2026 churn rate 6.2%",
      "owner": "you",
      "kind": "your file"
    }
  ]
}
Rules:
- Do not invent facts.
- If a fact appears on two pages, list it once.
- Keep numeric values as plain numbers when possible (e.g. 6.2, 4.8, 15400, 240).
- Set owner to "{owner}" and kind to "{kind}" and source prefix to "{source_name}, p.<page>".
"""

RECAP_PROMPT = """Turn these meeting promises, corrections, and agreed times into JSON for a "Who owes what" page.
Never use the words "summary" or "dashboard".
Return ONLY valid JSON matching this example shape — no markdown fences, no commentary:
{
  "columns": [
    {
      "person": "You",
      "items": [
        {
          "what": "Send revised pricing to Wei Ling",
          "by_when": "2026-12-08",
          "quote": "I'll send the pricing to Wei Ling by Tuesday.",
          "source": "Promise logged",
          "draft_type": "email",
          "email_to": "weiling@harbourlogistics.sg",
          "email_subject": "Harbour Logistics — 2027 Renewal Pricing",
          "email_body": "Hi Wei Ling,\\n\\nFollowing up on our call today, here are the Enterprise renewal pricing details..."
        }
      ]
    }
  ],
  "corrections": [
    {
      "spoken": "4% churn",
      "expected": "6.2%",
      "headline": "Said 4% churn. Deck says 6.2% (p.4).",
      "source": "Your deck, p.4",
      "page": 4,
      "quote": "Q3 churn was 4 percent",
      "corrected": true
    }
  ],
  "agreed_times": [
    {
      "label": "Thursday 10 Dec, 2:00pm",
      "start": "2026-12-10T14:00",
      "clash": "",
      "source": "Your calendar",
      "quote": "Thursday 2pm, ok."
    }
  ]
}
Rules:
- Group promises into one column per person.
- For email-style promises (send, share, email, intro, follow up), set draft_type="email" and write a crisp, ready-to-send email_subject and email_body grounded in the meeting context.
- For meeting/invite promises, set draft_type="calendar" and provide event_title and event_start (ISO YYYY-MM-DDTHH:MM).
- Only include facts, quotes, and promises present in the input payload. Do not invent promises.
"""

app = FastAPI(title="PSSST")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _get_genai_client(api_version: str | None = "v1beta") -> genai.Client:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(
            status_code=500,
            detail="GEMINI_API_KEY is not set. Add it to your local .env or Cloud Run secret.",
        )
    if api_version:
        return genai.Client(api_key=api_key, http_options={"api_version": api_version})
    return genai.Client(api_key=api_key)


def _extract_json_object(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
        if isinstance(parsed, list):
            return {"facts": parsed}
    except json.JSONDecodeError:
        pass
    match = re.search(r"\{[\s\S]*\}", text)
    if match:
        parsed = json.loads(match.group(0))
        if isinstance(parsed, dict):
            return parsed
    raise ValueError("Model response did not contain valid JSON.")


def _generate_with_fallback(contents: Any) -> tuple[str, str]:
    """Try gemini-4-hydrogen first; fall back to gemini-3.5-flash-lite on overload/error."""
    client = _get_genai_client(api_version=None)
    last_error: Exception | None = None
    for model_name in (PRIMARY_TEXT_MODEL, FALLBACK_TEXT_MODEL):
        try:
            resp = client.models.generate_content(
                model=model_name,
                contents=contents,
            )
            text = getattr(resp, "text", None) or ""
            if text.strip():
                return text, model_name
        except Exception as exc:
            last_error = exc
            continue
    raise HTTPException(
        status_code=502,
        detail=f"Both {PRIMARY_TEXT_MODEL} and {FALLBACK_TEXT_MODEL} failed: {last_error}",
    )


def _normalize_facts(
    raw_facts: list[dict[str, Any]],
    owner: str = "you",
    kind: str = "your file",
    source_name: str = "Your deck",
) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for item in raw_facts:
        if not isinstance(item, dict):
            continue
        metric = str(item.get("metric") or "").strip()
        if not metric:
            continue
        period = str(item.get("period") or "current").strip()
        key = (metric.lower(), period.lower())
        if key in seen:
            continue
        seen.add(key)

        page = item.get("page")
        source = str(item.get("source") or "").strip()
        if not source:
            source = f"{source_name}, p.{page}" if page else source_name
        elif page and "p." not in source:
            source = f"{source}, p.{page}"

        normalized.append(
            {
                "metric": metric,
                "period": period,
                "value": item.get("value"),
                "unit": str(item.get("unit") or "").strip(),
                "source": source,
                "page": page,
                "quote": str(item.get("quote") or "").strip(),
                "owner": str(item.get("owner") or owner).strip() or owner,
                "kind": str(item.get("kind") or kind).strip() or kind,
            }
        )
    return normalized


def _build_mailto_url(to_addr: str, subject: str, body: str) -> str:
    params = urllib.parse.urlencode(
        {"subject": subject, "body": body},
        quote_via=urllib.parse.quote,
    )
    return f"mailto:{urllib.parse.quote(to_addr)}?{params}"


def _build_gcal_url(title: str, start_iso: str, details: str = "") -> str:
    # Convert YYYY-MM-DDTHH:MM to YYYYMMDDTHHMMSS (30-min default duration)
    dates_param = ""
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})", start_iso or "")
    if m:
        start_dt = datetime.datetime(
            int(m.group(1)),
            int(m.group(2)),
            int(m.group(3)),
            int(m.group(4)),
            int(m.group(5)),
        )
        end_dt = start_dt + datetime.timedelta(minutes=30)
        dates_param = f"{start_dt.strftime('%Y%m%dT%H%M00')}/{end_dt.strftime('%Y%m%dT%H%M00')}"
    params: dict[str, str] = {"action": "TEMPLATE", "text": title or "Follow-up meeting"}
    if dates_param:
        params["dates"] = dates_param
    if details:
        params["details"] = details
    return "https://calendar.google.com/calendar/render?" + urllib.parse.urlencode(params)


def _deterministic_recap(payload: dict[str, Any]) -> dict[str, Any]:
    """Deterministic fallback so End call always produces a clean 'Who owes what' page."""
    promises = payload.get("promises") or []
    cards = payload.get("cards") or []
    default_email = str(payload.get("contact_email") or "weiling@harbourlogistics.sg")
    meeting_title = str(payload.get("meeting_title") or "Harbour Logistics pricing sync")

    grouped: dict[str, list[dict[str, Any]]] = {}
    for p in promises:
        raw_owner = str(p.get("owner") or "You").strip()
        person = "You" if raw_owner.lower() in ("you", "self", "me") else raw_owner
        what = str(p.get("action") or p.get("what") or "").strip()
        by_when = str(p.get("due") or p.get("by_when") or "TBD").strip()
        quote = str(p.get("quote") or "").strip()
        is_cal = bool(re.search(r"\b(invite|calendar|meeting|schedule|call)\b", what, re.I))

        item: dict[str, Any] = {
            "what": what,
            "by_when": by_when,
            "quote": quote,
            "source": "Promise logged",
            "draft_type": "calendar" if is_cal else "email",
        }
        if is_cal:
            item["event_title"] = f"{meeting_title} — Follow-up"
            item["event_start"] = str(p.get("start") or "2026-12-10T14:00")
        else:
            item["email_to"] = default_email if person == "You" else ""
            item["email_subject"] = f"{meeting_title} — {what[:60]}"
            item["email_body"] = (
                f"Hi,\n\nFollowing up on our call ({meeting_title}), "
                f"here is the item I committed to ({by_when}): {what}.\n\n"
                "Reference from our deck:\n"
                "- Enterprise renewal (from 1 Feb 2027): S$41/seat/month (8% increase)\n"
                "- Current Harbour Logistics account: 240 seats, 12% discount\n\n"
                "Best regards"
            )
        grouped.setdefault(person, []).append(item)

    columns = [{"person": person, "items": items} for person, items in grouped.items()]

    corrections = []
    agreed_times = []
    for c in cards:
        ctype = c.get("type")
        if ctype == "number":
            spoken = c.get("spoken")
            expected = c.get("expected")
            unit = c.get("unit") or ""
            metric = c.get("metric") or "number"
            page = c.get("page")
            src = c.get("source") or "Your deck"
            headline = (
                f"Said {spoken}{unit} {metric}. Deck says {expected}{unit}"
                + (f" (p.{page})." if page else ".")
            )
            corrections.append(
                {
                    "spoken": f"{spoken}{unit} {metric}",
                    "expected": f"{expected}{unit}",
                    "headline": headline,
                    "source": src,
                    "page": page,
                    "quote": c.get("quote") or "",
                    "corrected": bool(c.get("corrected")),
                }
            )
        elif ctype == "time":
            clash = c.get("clash") or {}
            agreed_times.append(
                {
                    "label": c.get("start") or "Agreed slot",
                    "start": c.get("start") or "",
                    "clash": clash.get("title") or c.get("headline") or "",
                    "next_free": c.get("next_free") or "",
                    "source": c.get("source") or "Your calendar",
                    "quote": c.get("quote") or "",
                }
            )

    for t in payload.get("agreed_times") or []:
        agreed_times.append(t)

    return {
        "columns": columns,
        "corrections": corrections,
        "agreed_times": agreed_times,
    }


def _enrich_recap_links(recap: dict[str, Any], meeting_title: str) -> dict[str, Any]:
    for col in recap.get("columns") or []:
        for item in col.get("items") or []:
            if item.get("draft_type") == "calendar":
                item["action_url"] = _build_gcal_url(
                    item.get("event_title") or f"{meeting_title} — {item.get('what', '')}",
                    item.get("event_start") or "",
                    item.get("quote") or "",
                )
                item["action_label"] = "Add to Google Calendar"
            else:
                item["action_url"] = _build_mailto_url(
                    item.get("email_to") or "",
                    item.get("email_subject") or f"{meeting_title} — Follow-up",
                    item.get("email_body") or f"Following up on: {item.get('what', '')}",
                )
                item["action_label"] = "Open pre-filled email draft"

    for t in recap.get("agreed_times") or []:
        t["calendar_url"] = _build_gcal_url(
            f"{meeting_title} — Follow-up",
            t.get("start") or "",
            t.get("quote") or "",
        )
    return recap


def _render_recap_html(recap_id: str, data: dict[str, Any]) -> str:
    esc = html.escape
    title = esc(str(data.get("meeting_title") or "Meeting"))
    date_str = esc(str(data.get("date") or datetime.date.today().isoformat()))
    columns = data.get("columns") or []
    corrections = data.get("corrections") or []
    agreed_times = data.get("agreed_times") or []

    col_blocks = []
    for col in columns:
        person = esc(str(col.get("person") or "Owner"))
        items_html = []
        for item in col.get("items") or []:
            what = esc(str(item.get("what") or ""))
            by_when = esc(str(item.get("by_when") or "TBD"))
            quote = esc(str(item.get("quote") or ""))
            source = esc(str(item.get("source") or "Promise logged"))
            action_url = esc(str(item.get("action_url") or "#"))
            action_label = esc(str(item.get("action_label") or "Open draft"))
            target_attr = ' target="_blank" rel="noopener"' if action_url.startswith("http") else ""
            items_html.append(
                f"""<article class="item-card">
                  <div class="item-top">
                    <span class="tag">{source}</span>
                    <span class="due">By {by_when}</span>
                  </div>
                  <h3>{what}</h3>
                  {f'<blockquote>"{quote}"</blockquote>' if quote else ''}
                  <a class="action-btn" href="{action_url}"{target_attr}>{action_label} →</a>
                </article>"""
            )
        col_blocks.append(
            f"""<section class="person-col">
              <h2>{person}</h2>
              {''.join(items_html) or '<p class="empty">No items owed.</p>'}
            </section>"""
        )

    corr_blocks = []
    for c in corrections:
        headline = esc(str(c.get("headline") or ""))
        source = esc(str(c.get("source") or "Your deck"))
        quote = esc(str(c.get("quote") or ""))
        page = c.get("page")
        badge = '<span class="badge green">Corrected live</span>' if c.get("corrected") else '<span class="badge red">Flagged</span>'
        page_link = f'<a class="receipt-link" href="/demo/deck.html" target="_blank" rel="noopener">View receipt (p.{esc(str(page))})</a>' if page else ""
        corr_blocks.append(
            f"""<article class="receipt-card">
              <div class="item-top"><span class="tag">{source}</span>{badge}</div>
              <h3>{headline}</h3>
              {f'<blockquote>"{quote}"</blockquote>' if quote else ''}
              {page_link}
            </article>"""
        )

    time_blocks = []
    for t in agreed_times:
        label = esc(str(t.get("label") or t.get("start") or ""))
        clash = esc(str(t.get("clash") or ""))
        next_free = esc(str(t.get("next_free") or ""))
        source = esc(str(t.get("source") or "Your calendar"))
        quote = esc(str(t.get("quote") or ""))
        cal_url = esc(str(t.get("calendar_url") or "#"))
        clash_html = (
            f'<div class="clash-note">Clash noted: {clash}'
            + (f" · Next free: {next_free}" if next_free else "")
            + "</div>"
            if clash
            else '<div class="ok-note">Calendar clear</div>'
        )
        time_blocks.append(
            f"""<article class="receipt-card">
              <div class="item-top"><span class="tag">{source}</span><span class="due">{label}</span></div>
              {clash_html}
              {f'<blockquote>"{quote}"</blockquote>' if quote else ''}
              <a class="action-btn secondary" href="{cal_url}" target="_blank" rel="noopener">Add to Google Calendar →</a>
            </article>"""
        )

    return f"""<!DOCTYPE html>
<html lang="en" data-theme="mocha">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Who owes what — {title}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link
    href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@600;700&family=Roboto:ital,wght@0,400;0,500;0,700;1,400&display=swap"
    rel="stylesheet"
  />
  <script>
    (() => {{
      try {{
        const saved = localStorage.getItem("pssst-ctp-flavor");
        if (saved && ["mocha", "macchiato", "frappe", "latte"].includes(saved)) {{
          document.documentElement.setAttribute("data-theme", saved);
        }}
      }} catch (_) {{}}
    }})();
  </script>
  <style>
    :root,
    [data-theme="mocha"] {{
      color-scheme: dark;
      --ctp-mauve: #cba6f7;
      --ctp-red: #f38ba8;
      --ctp-peach: #fab387;
      --ctp-green: #a6e3a1;
      --ctp-teal: #94e2d5;
      --ctp-blue: #89b4fa;
      --ctp-lavender: #b4befe;
      --ctp-text: #cdd6f4;
      --ctp-subtext0: #a6adc8;
      --ctp-overlay0: #6c7086;
      --ctp-surface1: #45475a;
      --ctp-surface0: #313244;
      --ctp-base: #1e1e2e;
      --ctp-mantle: #181825;
      --ctp-crust: #11111b;

      --md-sys-color-background: var(--ctp-mantle);
      --md-sys-color-surface-container-lowest: var(--ctp-crust);
      --md-sys-color-surface-container: var(--ctp-base);
      --md-sys-color-surface-container-high: var(--ctp-surface0);
      --md-sys-color-on-surface: var(--ctp-text);
      --md-sys-color-on-surface-variant: var(--ctp-subtext0);
      --md-sys-color-outline-variant: var(--ctp-surface1);

      --md-sys-color-primary: var(--ctp-mauve);
      --md-sys-color-on-primary: var(--ctp-crust);
      --md-sys-color-primary-container: color-mix(in srgb, var(--ctp-mauve) 18%, var(--ctp-surface0));
      --md-sys-color-on-primary-container: var(--ctp-mauve);

      --md-sys-color-secondary-container: var(--ctp-surface0);
      --md-sys-color-on-secondary-container: var(--ctp-text);

      --md-sys-color-error: var(--ctp-red);
      --md-sys-color-error-container: color-mix(in srgb, var(--ctp-red) 16%, var(--ctp-base));
      --md-sys-color-on-error-container: var(--ctp-red);

      --md-ext-success: var(--ctp-green);
      --md-ext-success-container: color-mix(in srgb, var(--ctp-green) 15%, var(--ctp-base));
      --md-ext-on-success-container: var(--ctp-green);

      --md-sys-elevation-1: 0 1px 2px rgba(0, 0, 0, 0.28), 0 1px 3px 1px rgba(0, 0, 0, 0.16);
    }}
    [data-theme="macchiato"] {{
      color-scheme: dark;
      --ctp-mauve: #c6a0f6;
      --ctp-red: #ed8796;
      --ctp-peach: #f5a97f;
      --ctp-green: #a6da95;
      --ctp-teal: #8bd5ca;
      --ctp-blue: #8aadf4;
      --ctp-lavender: #b7bdf8;
      --ctp-text: #cad3f5;
      --ctp-subtext0: #a5adcb;
      --ctp-overlay0: #6e738d;
      --ctp-surface1: #494d64;
      --ctp-surface0: #363a4f;
      --ctp-base: #24273a;
      --ctp-mantle: #1e2030;
      --ctp-crust: #181926;
    }}
    [data-theme="frappe"] {{
      color-scheme: dark;
      --ctp-mauve: #ca9ee6;
      --ctp-red: #e78284;
      --ctp-peach: #ef9f76;
      --ctp-green: #a6d189;
      --ctp-teal: #81c8be;
      --ctp-blue: #8caaee;
      --ctp-lavender: #babbf1;
      --ctp-text: #c6d0f5;
      --ctp-subtext0: #a5adce;
      --ctp-overlay0: #737994;
      --ctp-surface1: #51576d;
      --ctp-surface0: #414559;
      --ctp-base: #303446;
      --ctp-mantle: #292c3c;
      --ctp-crust: #232634;
    }}
    [data-theme="latte"] {{
      color-scheme: light;
      --ctp-mauve: #8839ef;
      --ctp-red: #d20f39;
      --ctp-peach: #fe640b;
      --ctp-green: #40a02b;
      --ctp-teal: #179299;
      --ctp-blue: #1e66f5;
      --ctp-lavender: #7287fd;
      --ctp-text: #4c4f69;
      --ctp-subtext0: #6c6f85;
      --ctp-overlay0: #9ca0b0;
      --ctp-surface1: #bcc0cc;
      --ctp-surface0: #ccd0da;
      --ctp-base: #eff1f5;
      --ctp-mantle: #e6e9ef;
      --ctp-crust: #dce0e8;

      --md-sys-color-background: var(--ctp-mantle);
      --md-sys-color-surface-container-lowest: #f7f8fb;
      --md-sys-color-surface-container: var(--ctp-base);
      --md-sys-color-surface-container-high: var(--ctp-mantle);
      --md-sys-color-on-surface: var(--ctp-text);
      --md-sys-color-on-surface-variant: var(--ctp-subtext0);
      --md-sys-color-outline-variant: var(--ctp-surface0);

      --md-sys-color-primary: var(--ctp-mauve);
      --md-sys-color-on-primary: #ffffff;
      --md-sys-color-primary-container: color-mix(in srgb, var(--ctp-mauve) 14%, var(--ctp-base));
      --md-sys-color-on-primary-container: color-mix(in srgb, var(--ctp-mauve) 85%, #111);

      --md-sys-color-secondary-container: var(--ctp-crust);
      --md-sys-color-on-secondary-container: var(--ctp-text);

      --md-sys-color-error-container: color-mix(in srgb, var(--ctp-red) 12%, var(--ctp-base));
      --md-sys-color-on-error-container: color-mix(in srgb, var(--ctp-red) 90%, #000);

      --md-ext-success-container: color-mix(in srgb, var(--ctp-green) 14%, var(--ctp-base));
      --md-ext-on-success-container: color-mix(in srgb, var(--ctp-green) 85%, #111);

      --md-sys-elevation-1: 0 1px 2px rgba(76, 79, 105, 0.12), 0 1px 3px 1px rgba(76, 79, 105, 0.08);
    }}
    * {{ box-sizing: border-box; }}
    body {{
      margin: 0;
      font-family: "Roboto", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background-color: var(--md-sys-color-background);
      background-image:
        radial-gradient(640px 320px at 12% -6%, color-mix(in srgb, var(--ctp-mauve) 10%, transparent), transparent 70%),
        radial-gradient(560px 280px at 90% 0%, color-mix(in srgb, var(--ctp-teal) 8%, transparent), transparent 70%);
      background-attachment: fixed;
      color: var(--md-sys-color-on-surface);
      padding: 24px 16px 64px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }}
    .wrap {{ max-width: 1020px; margin: 0 auto; display: grid; gap: 20px; }}
    header {{
      display: flex; justify-content: space-between; align-items: center;
      flex-wrap: wrap; gap: 14px;
      background: var(--md-sys-color-surface-container);
      border: 1px solid var(--md-sys-color-outline-variant);
      border-radius: 28px;
      padding: 18px 24px;
      box-shadow: var(--md-sys-elevation-1);
    }}
    .kicker {{
      font-size: 12px; font-weight: 500; text-transform: uppercase;
      letter-spacing: 0.08em; color: var(--md-sys-color-on-surface-variant);
    }}
    h1 {{
      margin: 4px 0 0; font-family: "Plus Jakarta Sans", "Roboto", sans-serif;
      font-size: 28px; font-weight: 700; letter-spacing: -0.02em;
    }}
    h2 {{
      margin: 0 0 12px; font-family: "Plus Jakarta Sans", "Roboto", sans-serif;
      font-size: 17px; font-weight: 600; color: var(--md-sys-color-on-surface);
    }}
    h3 {{
      margin: 6px 0 4px; font-family: "Plus Jakarta Sans", "Roboto", sans-serif;
      font-size: 15px; font-weight: 600; color: var(--md-sys-color-on-surface);
    }}
    .back {{
      display: inline-flex; align-items: center;
      padding: 9px 18px; border-radius: 9999px;
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      border: 1px solid var(--md-sys-color-outline-variant);
      text-decoration: none; font-size: 13px; font-weight: 500;
      transition: background-color 160ms cubic-bezier(0.2, 0, 0, 1);
    }}
    .back:hover {{
      background: var(--md-sys-color-primary-container);
      color: var(--md-sys-color-on-primary-container);
    }}
    .columns {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 16px; }}
    .person-col, .section-box {{
      background: var(--md-sys-color-surface-container);
      border: 1px solid var(--md-sys-color-outline-variant);
      border-radius: 28px; padding: 20px 22px;
      box-shadow: var(--md-sys-elevation-1);
      display: grid; gap: 12px; align-content: start;
    }}
    .item-card, .receipt-card {{
      background: var(--md-sys-color-surface-container-high);
      border: 1px solid var(--md-sys-color-outline-variant);
      border-radius: 16px; padding: 14px 16px;
      display: grid; gap: 8px;
    }}
    .item-top {{ display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }}
    .tag {{
      font-size: 11px; font-weight: 500; text-transform: uppercase; letter-spacing: 0.05em;
      padding: 3px 10px; border-radius: 9999px;
      background: var(--md-sys-color-surface-container-lowest);
      color: var(--md-sys-color-on-surface-variant);
      border: 1px solid var(--md-sys-color-outline-variant);
    }}
    .due {{ font-size: 12px; font-weight: 600; color: var(--md-sys-color-primary); }}
    .badge {{ font-size: 11px; font-weight: 600; padding: 3px 10px; border-radius: 9999px; }}
    .badge.green {{
      background: var(--md-ext-success-container);
      color: var(--md-ext-on-success-container);
      border: 1px solid color-mix(in srgb, var(--md-ext-success) 40%, transparent);
    }}
    .badge.red {{
      background: var(--md-sys-color-error-container);
      color: var(--md-sys-color-on-error-container);
      border: 1px solid color-mix(in srgb, var(--md-sys-color-error) 40%, transparent);
    }}
    blockquote {{
      margin: 0; padding: 6px 12px; border-left: 3px solid var(--md-sys-color-outline-variant);
      color: var(--md-sys-color-on-surface-variant); font-size: 13px; font-style: italic;
    }}
    .action-btn {{
      display: inline-flex; justify-content: center; align-items: center;
      text-decoration: none; min-height: 40px;
      background: var(--md-sys-color-primary); color: var(--md-sys-color-on-primary);
      font-weight: 600; font-size: 13px;
      padding: 0 18px; border-radius: 9999px;
      transition: background-color 160ms cubic-bezier(0.2, 0, 0, 1), border-radius 160ms cubic-bezier(0.2, 0, 0, 1);
    }}
    .action-btn:hover {{
      background: color-mix(in srgb, var(--md-sys-color-on-primary) 10%, var(--md-sys-color-primary));
    }}
    .action-btn:active {{ border-radius: 12px; }}
    .action-btn.secondary {{
      background: var(--md-sys-color-secondary-container);
      color: var(--md-sys-color-on-secondary-container);
      border: 1px solid var(--md-sys-color-outline-variant);
    }}
    .action-btn.secondary:hover {{
      background: var(--md-sys-color-primary-container);
      color: var(--md-sys-color-on-primary-container);
    }}
    .receipt-link {{ color: var(--ctp-blue); font-size: 13px; font-weight: 500; text-decoration: none; }}
    .receipt-link:hover {{ text-decoration: underline; }}
    .clash-note {{ color: var(--md-sys-color-on-error-container); font-size: 14px; font-weight: 600; }}
    .ok-note {{ color: var(--md-ext-on-success-container); font-size: 14px; font-weight: 600; }}
    .empty {{ color: var(--md-sys-color-on-surface-variant); font-size: 14px; margin: 0; }}
    footer {{ color: var(--md-sys-color-on-surface-variant); font-size: 12px; padding: 0 6px; }}
    footer code {{
      font-family: "JetBrains Mono", ui-monospace, monospace;
      background: var(--md-sys-color-surface-container);
      padding: 2px 8px; border-radius: 9999px;
      border: 1px solid var(--md-sys-color-outline-variant);
    }}
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <div class="kicker">PSSST · {title} · {date_str}</div>
        <h1>Who owes what</h1>
      </div>
      <a class="back" href="/">← Back to live call</a>
    </header>

    <div class="columns">
      {''.join(col_blocks) or '<section class="person-col"><h2>Commitments</h2><p class="empty">No promises were logged in this call.</p></section>'}
    </div>

    <section class="section-box">
      <h2>Corrections &amp; receipts</h2>
      <div class="columns">
        {''.join(corr_blocks) or '<p class="empty">No number corrections during this call.</p>'}
      </div>
    </section>

    <section class="section-box">
      <h2>Agreed times</h2>
      <div class="columns">
        {''.join(time_blocks) or '<p class="empty">No meeting times agreed during this call.</p>'}
      </div>
    </section>

    <footer>Link ID: <code>/recap/{esc(recap_id)}</code> · Generated from live call flags and promises.</footer>
  </div>
</body>
</html>"""


@app.get("/healthz")
def healthz():
    return {"status": "ok"}


@app.get("/config")
def get_public_config():
    return {
        "google_client_id": os.environ.get("GOOGLE_CLIENT_ID", "").strip(),
        "google_picker_api_key": os.environ.get("GOOGLE_PICKER_API_KEY", "").strip(),
        "cloud_project_number": os.environ.get("CLOUD_PROJECT_NUMBER", "").strip(),
    }


@app.get("/token")
@app.post("/token")
def create_ephemeral_token():
    client = _get_genai_client(api_version="v1beta")
    now = datetime.datetime.now(tz=datetime.timezone.utc)
    try:
        token = client.auth_tokens.create(
            config={
                "uses": 1,
                "expire_time": now + datetime.timedelta(minutes=30),
                "new_session_expire_time": now + datetime.timedelta(minutes=2),
            }
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to create token: {exc}") from exc
    return {"token": token.name}


@app.get("/api/sample-meeting")
def get_sample_meeting():
    sample_path = STATIC_DIR / "sample-facts.json"
    cal_path = DEMO_DIR / "calendar.json"
    sample_data = json.loads(sample_path.read_text(encoding="utf-8")) if sample_path.exists() else {"facts": []}
    calendar_data = json.loads(cal_path.read_text(encoding="utf-8")) if cal_path.exists() else {"busy": []}
    return {
        "meeting": sample_data.get("meeting", {}),
        "facts": sample_data.get("facts", []),
        "calendar": calendar_data,
        "count": len(sample_data.get("facts", [])),
    }


@app.post("/facts")
async def extract_facts(
    request: Request,
    file: UploadFile | None = File(default=None),
    owner: str = Form(default="you"),
    kind: str = Form(default="your file"),
    source_name: str = Form(default="Your deck"),
):
    content_type = request.headers.get("content-type", "")
    file_bytes: bytes | None = None
    mime_type = "application/pdf"
    raw_text_fact: str | None = None

    if file is not None:
        file_bytes = await file.read()
        mime_type = file.content_type or "application/pdf"
        if source_name == "Your deck" and file.filename:
            source_name = f"Your file ({file.filename})" if owner == "you" else f"{owner}'s file ({file.filename})"
    elif "application/json" in content_type:
        body = await request.json()
        owner = str(body.get("owner") or owner)
        kind = str(body.get("kind") or kind)
        source_name = str(body.get("source_name") or source_name)
        if body.get("text"):
            raw_text_fact = str(body["text"]).strip()
            kind = "typed"
            source_name = "You typed this"
        elif body.get("use_sample", True):
            sample_pdf = DEMO_DIR / "deck.pdf"
            if not sample_pdf.exists():
                raise HTTPException(status_code=404, detail="demo/deck.pdf not found")
            file_bytes = sample_pdf.read_bytes()
            mime_type = "application/pdf"
    else:
        # Default convenience: extract from demo/deck.pdf
        sample_pdf = DEMO_DIR / "deck.pdf"
        if not sample_pdf.exists():
            raise HTTPException(status_code=400, detail="Provide a file upload or JSON body.")
        file_bytes = sample_pdf.read_bytes()
        mime_type = "application/pdf"

    prompt = (
        FACT_SHEET_PROMPT.replace("{owner}", owner)
        .replace("{kind}", kind)
        .replace("{source_name}", source_name)
    )

    if raw_text_fact is not None:
        contents: Any = [prompt, f"User-typed fact statement:\n{raw_text_fact}"]
    else:
        assert file_bytes is not None
        contents = [
            types.Part.from_bytes(data=file_bytes, mime_type=mime_type),
            prompt,
        ]

    raw_output, used_model = _generate_with_fallback(contents)
    try:
        parsed = _extract_json_object(raw_output)
    except ValueError as exc:
        raise HTTPException(status_code=502, detail=f"Could not parse facts JSON: {exc}") from exc

    facts = _normalize_facts(
        parsed.get("facts") or [],
        owner=owner,
        kind=kind,
        source_name=source_name,
    )
    return JSONResponse({"facts": facts, "count": len(facts), "model": used_model})


@app.post("/recap")
async def create_recap(request: Request):
    payload = await request.json()
    meeting_title = str(payload.get("meeting_title") or "Harbour Logistics pricing sync")
    date_str = str(payload.get("date") or datetime.date.today().isoformat())

    recap_json: dict[str, Any] | None = None
    used_model = "deterministic"

    if os.environ.get("GEMINI_API_KEY", "").strip():
        try:
            prompt = RECAP_PROMPT + "\n\nMeeting data:\n" + json.dumps(payload, indent=2)
            raw_output, used_model = _generate_with_fallback(prompt)
            recap_json = _extract_json_object(raw_output)
        except Exception:
            recap_json = None
            used_model = "deterministic-fallback"

    if not recap_json or not isinstance(recap_json.get("columns"), list):
        recap_json = _deterministic_recap(payload)

    recap_json = _enrich_recap_links(recap_json, meeting_title)
    recap_id = uuid.uuid4().hex[:10]
    record = {
        "id": recap_id,
        "meeting_title": meeting_title,
        "date": date_str,
        "model": used_model,
        **recap_json,
    }
    RECAPS[recap_id] = record
    return JSONResponse({"id": recap_id, "url": f"/recap/{recap_id}", "recap": record})


@app.get("/recap/{recap_id}", response_class=HTMLResponse)
def view_recap(recap_id: str):
    data = RECAPS.get(recap_id)
    if not data:
        raise HTTPException(status_code=404, detail="Page not found")
    return HTMLResponse(_render_recap_html(recap_id, data))


@app.get("/")
def index():
    return FileResponse(
        STATIC_DIR / "index.html",
        headers={"Permissions-Policy": "microphone=(self)"},
    )


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
if DEMO_DIR.exists():
    app.mount("/demo", StaticFiles(directory=str(DEMO_DIR)), name="demo")


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8080"))
    uvicorn.run(app, host="0.0.0.0", port=port)
