"""The alert policy, with fixed inputs. Run:  python -m unittest discover -s tests"""
import os
import sys
import unittest
from datetime import date, datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src", "worker"))

import policy  # noqa: E402

TODAY = date(2026, 12, 20)
NOW = datetime(2026, 12, 20, 12, 0, tzinfo=timezone.utc)
START = date(2026, 12, 28)
OK = {"weather": True, "news": True, "travel": True}


def news_item(h, sev=1, seen="20261218T080000Z", title="Kyoto museum closed"):
    return {"hash": h, "type": "news", "severity": sev, "title": title, "seenDate": seen, "impact": ""}


def wx(h, sev=2, when="2026-12-28"):
    return {"hash": h, "type": "weather", "severity": sev, "date": when, "title": "forecast", "impact": "heavy snow"}


def decide(cands, state=None, health=OK, start=START):
    return policy.decide(cands, state or {}, health, TODAY, NOW, start, 1000)


class Policy(unittest.TestCase):
    def test_single_weak_signal_is_watched_then_confirmed(self):
        d, state = decide([news_item("a")])
        self.assertEqual(d[0]["decision"], "watch")
        d, state = decide([news_item("a")], state)
        self.assertEqual(d[0]["decision"], "alert")
        self.assertIn("second check", d[0]["reason"])

    def test_severe_alerts_at_once(self):
        d, _ = decide([news_item("a", sev=3)])
        self.assertEqual(d[0]["decision"], "alert")

    def test_no_repeat_and_all_clear_only_on_fresh_data(self):
        _, state = decide([news_item("a", sev=3)])
        d, state = decide([news_item("a", sev=3)], state)
        self.assertEqual(d[0]["decision"], "repeat")
        stale = dict(OK, news=False)
        d, state2 = decide([], state, stale)
        self.assertIn("stale", [x["decision"] for x in d if x.get("hash") == "a"])
        self.assertIn("a", state2)
        d, state3 = decide([], state)
        self.assertEqual([x["decision"] for x in d if x.get("hash") == "a"], ["clear"])
        self.assertNotIn("a", state3)

    def test_weather_and_news_agreeing_raise_confidence(self):
        alone, _ = policy.score(wx("w"), [wx("w")], None, TODAY, NOW)
        both, why = policy.score(wx("w"), [wx("w"), news_item("n", title="Snow storm hits Kyoto")], None, TODAY, NOW)
        self.assertGreater(both, alone)
        self.assertIn("news agrees", why)

    def test_escalation_is_sent_again(self):
        _, state = decide([wx("w", sev=2, when="2026-12-21")])
        d, _ = decide([wx("w", sev=3, when="2026-12-21")], state)
        self.assertEqual(d[0]["decision"], "alert")

    def test_stale_weather_near_the_trip_sends_one_note(self):
        bad = dict(OK, weather=False)
        d, state = decide([], health=bad, start=date(2026, 12, 21))
        self.assertIn("note", [x["decision"] for x in d])
        d, _ = decide([], state, bad, start=date(2026, 12, 21))
        self.assertNotIn("note", [x["decision"] for x in d])

    def test_cadence(self):
        self.assertEqual(policy.cadence(date(2026, 12, 28), NOW)[0], "rate(1 day)")
        self.assertEqual(policy.cadence(date(2026, 12, 22), NOW)[0], "rate(6 hours)")
        self.assertEqual(policy.cadence(date(2026, 12, 21), NOW)[0], "rate(1 hour)")
        self.assertEqual(policy.cadence(date(2026, 12, 19), NOW)[0], "rate(1 hour)")

    def test_nearest_clear_day(self):
        ok = {"2026-12-20": False, "2026-12-21": False, "2026-12-22": True, "2026-12-19": True}
        self.assertEqual(policy.nearest_clear_day("2026-12-20", ok), "2026-12-19")
        self.assertIsNone(policy.nearest_clear_day("2026-12-20", {}))


if __name__ == "__main__":
    unittest.main()
