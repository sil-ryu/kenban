import json
from unittest import mock

from django.test import TestCase

from .models import AIReport, PracticeSession


def session_payload(**overrides):
    data = {
        "activity": "key-finder", "lesson": "Find the keys", "meta": {"label": "Key finder"},
        "started_at": "2026-10-15T10:00:00Z", "duration_sec": 300, "input_source": "bluetooth",
        "correct": 18, "wrong": 4, "notes_played": 22, "avg_response_ms": 1800,
        "details": {"confusions": [["E → F", 3], ["B → C", 1]], "missed_targets": [["E", 3]]},
    }
    data.update(overrides)
    return data


class ApiTests(TestCase):
    def post(self, url, data):
        return self.client.post(url, json.dumps(data), content_type="application/json")

    def test_index_sets_csrf_cookie(self):
        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn("csrftoken", response.cookies)

    def test_create_session_and_stats(self):
        self.assertEqual(self.post("/api/sessions/", session_payload()).status_code, 201)
        self.post("/api/sessions/", session_payload(activity="song:test.mid:play:R", timing_mean_ms=-40,
                                                     timing_mean_abs_ms=90, meta={"label": "test.mid", "speed_percent": 60}))
        s = PracticeSession.objects.get(activity="key-finder")
        self.assertEqual(s.input_source, "bluetooth")
        self.assertAlmostEqual(s.accuracy, 18 / 22)
        stats = self.client.get("/api/stats/?days=30&tz=-180").json()
        self.assertIn("totals", stats)
        self.assertEqual(len(stats["daily"]), 14)
        self.assertEqual(stats["confusions"][0], ["E → F", 6])

    def test_naive_datetime_and_future_clamped(self):
        self.post("/api/sessions/", session_payload(started_at="2026-10-15T10:00:00"))
        self.post("/api/sessions/", session_payload(started_at="2999-01-01T00:00:00Z"))
        self.assertEqual(PracticeSession.objects.count(), 2)

    def test_rejects_bad_input(self):
        self.assertEqual(self.post("/api/sessions/", {"correct": 3}).status_code, 400)
        response = self.client.post("/api/sessions/", "not json", content_type="application/json")
        self.assertEqual(response.status_code, 400)

    def test_cleans_values(self):
        self.post("/api/sessions/", session_payload(input_source="hacker", correct=-5, meta={"label": "x" * 999, "evil": 1}))
        s = PracticeSession.objects.get()
        self.assertEqual(s.input_source, "screen")
        self.assertEqual(s.correct, 0)
        self.assertNotIn("evil", s.meta)
        self.assertEqual(len(s.meta["label"]), 200)

    def test_analyze_without_data(self):
        self.assertEqual(self.post("/api/analyze/", {}).status_code, 400)

    def test_analyze_without_key(self):
        self.post("/api/sessions/", session_payload())
        with self.settings(ANTHROPIC_API_KEY=""):
            self.assertEqual(self.post("/api/analyze/", {}).status_code, 503)

    def test_analyze_saves_report(self):
        self.post("/api/sessions/", session_payload())
        with mock.patch("practice.ai.analyze", return_value=("## How you're doing\nGreat.", "test-model")) as m:
            response = self.post("/api/analyze/", {"tz": -180})
        self.assertEqual(response.status_code, 201)
        summary = m.call_args[0][0]
        self.assertEqual(summary["totals"]["sessions"], 1)
        self.assertEqual(summary["activities"][0]["activity"], "key-finder")
        self.assertEqual(AIReport.objects.count(), 1)
        self.assertEqual(len(self.client.get("/api/reports/").json()["reports"]), 1)
