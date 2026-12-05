import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from starlette.testclient import TestClient

import app as pssst_app


class TestPssstBackend(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(pssst_app.app)

    def test_healthz(self):
        res = self.client.get("/healthz")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json(), {"status": "ok"})

    def test_config_and_permissions_policy(self):
        idx = self.client.get("/")
        self.assertEqual(idx.status_code, 200)
        self.assertEqual(idx.headers.get("permissions-policy"), "microphone=(self)")

        with patch.dict(
            os.environ,
            {
                "GEMINI_API_KEY": "super-secret-never-expose",
                "GOOGLE_CLIENT_ID": "123.apps.googleusercontent.com",
                "GOOGLE_PICKER_API_KEY": "AIzaPickerTest",
                "CLOUD_PROJECT_NUMBER": "9876543210",
            },
        ):
            res = self.client.get("/config")
            self.assertEqual(res.status_code, 200)
            body = res.json()
            self.assertEqual(body["google_client_id"], "123.apps.googleusercontent.com")
            self.assertEqual(body["google_picker_api_key"], "AIzaPickerTest")
            self.assertEqual(body["cloud_project_number"], "9876543210")
            self.assertNotIn("super-secret-never-expose", res.text)

    def test_index_and_static_assets(self):
        res = self.client.get("/")
        self.assertEqual(res.status_code, 200)
        self.assertIn("PSSST", res.text)
        self.assertNotIn("dashboard", res.text.lower())

        rules_res = self.client.get("/static/rules.js")
        self.assertEqual(rules_res.status_code, 200)
        ui_res = self.client.get("/static/ui.js")
        self.assertEqual(ui_res.status_code, 200)

    def test_token_get_and_post(self):
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-only-key"}):
            with patch.object(pssst_app.genai, "Client") as mock_client:
                mock_client.return_value.auth_tokens.create.return_value = SimpleNamespace(
                    name="auth_tokens/mock-ephemeral-123"
                )
                r_get = self.client.get("/token")
                self.assertEqual(r_get.status_code, 200)
                self.assertEqual(r_get.json()["token"], "auth_tokens/mock-ephemeral-123")

                r_post = self.client.post("/token")
                self.assertEqual(r_post.status_code, 200)
                self.assertEqual(r_post.json()["token"], "auth_tokens/mock-ephemeral-123")

    def test_sample_meeting_has_q3_churn_6_2(self):
        res = self.client.get("/api/sample-meeting")
        self.assertEqual(res.status_code, 200)
        data = res.json()
        self.assertGreaterEqual(data["count"], 25)
        churn = [
            f
            for f in data["facts"]
            if "churn" in f["metric"].lower() and "q3 2026" in f["period"].lower()
        ]
        self.assertEqual(len(churn), 1)
        self.assertEqual(churn[0]["value"], 6.2)
        self.assertEqual(churn[0]["page"], 4)
        self.assertGreaterEqual(len(data["calendar"]["busy"]), 5)

    def test_facts_endpoint_hydrogen_and_fallback(self):
        sample_json = json.dumps(
            {
                "facts": [
                    {
                        "metric": "churn rate",
                        "period": "Q3 2026",
                        "value": 6.2,
                        "unit": "%",
                        "page": 4,
                        "quote": "Q3 2026: 6.2%",
                    }
                ]
            }
        )

        # Primary succeeds with gemini-4-hydrogen
        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-only-key"}):
            with patch.object(pssst_app.genai, "Client") as mock_client:
                mock_client.return_value.models.generate_content.return_value = SimpleNamespace(
                    text=f"```json\n{sample_json}\n```"
                )
                res = self.client.post("/facts", json={"use_sample": True})
                self.assertEqual(res.status_code, 200)
                body = res.json()
                self.assertEqual(body["model"], "gemini-4-hydrogen")
                self.assertEqual(body["facts"][0]["value"], 6.2)

        # Primary 503 overload -> automatically switches to gemini-3.5-flash-lite
        def side_effect(model, contents):
            if model == "gemini-4-hydrogen":
                raise RuntimeError("503 Service Unavailable: model overloaded")
            return SimpleNamespace(text=sample_json)

        with patch.dict(os.environ, {"GEMINI_API_KEY": "test-only-key"}):
            with patch.object(pssst_app.genai, "Client") as mock_client:
                mock_client.return_value.models.generate_content.side_effect = side_effect
                res = self.client.post("/facts", json={"use_sample": True})
                self.assertEqual(res.status_code, 200)
                body = res.json()
                self.assertEqual(body["model"], "gemini-3.5-flash-lite")
                self.assertEqual(body["facts"][0]["value"], 6.2)

    def test_recap_end_to_end_who_owes_what(self):
        payload = {
            "meeting_title": "Harbour Logistics pricing sync",
            "contact_email": "weiling@harbourlogistics.sg",
            "date": "2026-12-07",
            "promises": [
                {
                    "owner": "you",
                    "action": "Send revised pricing to Wei Ling",
                    "due": "2026-12-08",
                    "quote": "I'll send the pricing to Wei Ling by Tuesday.",
                }
            ],
            "cards": [
                {
                    "type": "number",
                    "metric": "churn rate",
                    "spoken": 4,
                    "expected": 6.2,
                    "unit": "%",
                    "page": 4,
                    "source": "Your deck, p.4",
                    "quote": "Q3 churn was 4 percent",
                    "corrected": True,
                },
                {
                    "type": "time",
                    "start": "2026-12-11T15:00",
                    "source": "Your calendar",
                    "quote": "Yes, Friday the 11th, 3pm works.",
                    "clash": {"title": "Travel to Changi + flight SQ318 (departs 14:05)"},
                    "next_free": "Sat 12 Dec 9am",
                },
            ],
        }
        with patch.dict(os.environ, {"GEMINI_API_KEY": ""}):
            res = self.client.post("/recap", json=payload)
            self.assertEqual(res.status_code, 200)
            body = res.json()
            self.assertTrue(body["url"].startswith("/recap/"))

            page = self.client.get(body["url"])
            self.assertEqual(page.status_code, 200)
            self.assertIn("Who owes what", page.text)
            self.assertIn("mailto:weiling%40harbourlogistics.sg", page.text)
            self.assertIn("calendar.google.com/calendar/render", page.text)
            self.assertIn("6.2%", page.text)
            self.assertNotIn("summary", page.text.lower())
            self.assertNotIn("dashboard", page.text.lower())


if __name__ == "__main__":
    unittest.main()
