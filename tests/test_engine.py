"""Unit tests with fixed inputs for the parts of the re-check that involve no model.

Run:  python -m unittest discover -s tests
"""
import os
import sys
import unittest
from datetime import date

os.environ.setdefault("TABLE_NAME", "test-table")
os.environ.setdefault("MODEL_ID", "test-model")
os.environ.setdefault("AWS_DEFAULT_REGION", "ap-south-1")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src", "worker"))

import news  # noqa: E402
import plandiff  # noqa: E402
import weather  # noqa: E402


def day(**kw):
    base = {"precipProb": 10, "snowCm": 0.0, "tMinC": -2.0, "gustKmh": 20.0}
    base.update(kw)
    return base


class WeatherRules(unittest.TestCase):
    def rules(self, d):
        return [r for r, _ in weather.flag_reasons(d)]

    def test_calm_day_not_flagged(self):
        self.assertEqual(self.rules(day()), [])
        self.assertEqual(weather.severity(day(), []), 0)

    def test_each_rule_at_its_threshold(self):
        self.assertEqual(self.rules(day(precipProb=70)), ["precip"])
        self.assertEqual(self.rules(day(precipProb=69)), [])
        self.assertEqual(self.rules(day(snowCm=weather.SNOW_CM + 0.1)), ["snow"])
        self.assertEqual(self.rules(day(snowCm=weather.SNOW_CM)), [])
        self.assertEqual(self.rules(day(tMinC=-10.5)), ["cold"])
        self.assertEqual(self.rules(day(tMinC=-10)), [])
        self.assertEqual(self.rules(day(gustKmh=50)), ["gust"])
        self.assertEqual(self.rules(day(gustKmh=49.9)), [])

    def test_missing_values_never_flag(self):
        self.assertEqual(self.rules({"precipProb": None, "snowCm": None, "tMinC": None, "gustKmh": None}), [])

    def test_severity(self):
        d = day(gustKmh=55)
        self.assertEqual(weather.severity(d, weather.flag_reasons(d)), 2)
        d = day(snowCm=25)
        self.assertEqual(weather.severity(d, weather.flag_reasons(d)), 3)

    def test_forecast_window(self):
        today = date(2026, 12, 20)
        self.assertEqual(weather.forecast_window(date(2026, 12, 22), 3, today), (date(2026, 12, 22), date(2026, 12, 24)))
        # a trip already under way starts the window today
        self.assertEqual(weather.forecast_window(date(2026, 12, 19), 3, today), (today, date(2026, 12, 21)))
        # clipped at the 16-day horizon
        self.assertEqual(weather.forecast_window(date(2027, 1, 3), 5, today)[1], date(2027, 1, 4))
        self.assertIsNone(weather.forecast_window(date(2027, 2, 1), 3, today))

    def test_parse_daily(self):
        payload = {"daily": {"time": ["2026-12-21"], "precipitation_probability_max": [80], "snowfall_sum": [1.2],
                             "temperature_2m_min": [-3], "temperature_2m_max": [1], "wind_gusts_10m_max": [30],
                             "weather_code": [73]}}
        self.assertEqual(weather.parse_daily(payload)["2026-12-21"]["precipProb"], 80)


def plan():
    return {
        "destination": {"city": "Oslo", "country": "Norway", "lat": 59.9, "lon": 10.7},
        "days": [
            {"date": "2026-12-21", "theme": "A", "places": [
                {"id": "d1p1", "name": "Vigeland Park", "startTime": "10:00", "indoor": False, "photoUrl": "x"},
                {"id": "d1p2", "name": "Munch Museum", "startTime": "13:00", "indoor": True},
            ]},
            {"date": "2026-12-22", "theme": "B", "places": [
                {"id": "d2p1", "name": "Holmenkollen", "startTime": "10:00", "indoor": False},
            ]},
        ],
    }


class Merge(unittest.TestCase):
    def test_swap_only_allowed_place(self):
        proposed = [{"date": "2026-12-21", "theme": "A2", "places": [
            {"name": "Fram Museum", "startTime": "10:00", "indoor": True},
            {"id": "d1p2", "name": "Munch Museum", "startTime": "13:00"},
        ]}]
        new, fresh = plandiff.merge(plan(), proposed, {"2026-12-21"}, {"d1p1"}, "v2")
        names = [p["name"] for p in new["days"][0]["places"]]
        self.assertEqual(names, ["Fram Museum", "Munch Museum"])
        self.assertEqual([p["name"] for p in fresh], ["Fram Museum"])
        self.assertEqual(new["days"][1], plan()["days"][1])  # untouched day is identical
        changes = plandiff.diff(plan(), new)
        self.assertEqual(sorted(c["type"] for c in changes), ["added", "removed"])

    def test_unallowed_removal_is_restored(self):
        proposed = [{"date": "2026-12-21", "places": [{"name": "Fram Museum", "startTime": "10:00"}]}]
        new, _ = plandiff.merge(plan(), proposed, {"2026-12-21"}, {"d1p1"}, "v2")
        self.assertIn("Munch Museum", [p["name"] for p in new["days"][0]["places"]])

    def test_disallowed_day_ignored(self):
        proposed = [{"date": "2026-12-22", "places": [{"name": "Somewhere", "startTime": "10:00"}]}]
        new, fresh = plandiff.merge(plan(), proposed, {"2026-12-21"}, {"d2p1"}, "v2")
        self.assertEqual(new, plan())
        self.assertEqual(fresh, [])

    def test_kept_place_keeps_photo_and_move_is_diffed(self):
        proposed = [{"date": "2026-12-21", "places": [
            {"id": "d1p1", "name": "Vigeland Park", "startTime": "11:00"},
            {"id": "d1p2", "name": "Munch Museum", "startTime": "13:00"},
        ]}]
        new, _ = plandiff.merge(plan(), proposed, {"2026-12-21"}, set(), "v2")
        self.assertEqual(new["days"][0]["places"][0]["photoUrl"], "x")
        self.assertEqual(plandiff.diff(plan(), new), [{"date": "2026-12-21", "type": "moved", "placeId": "d1p1",
                                                       "place": "Vigeland Park", "from": "10:00", "to": "11:00"}])

    def test_reasons_only_from_known_alerts(self):
        changes = [{"date": "d", "type": "removed", "placeId": "d1p1", "place": "Vigeland Park"},
                   {"date": "d", "type": "added", "placeId": "v2d1n1", "place": "Fram Museum"}]
        swaps = [{"removedId": "d1p1", "added": "fram museum", "alertId": "a1", "reason": "storm"},
                 {"removedId": "zzz", "alertId": "invented", "reason": "made up"}]
        out = plandiff.attach_reasons(changes, swaps, {"a1": {"sourceUrl": "https://example.org/x", "title": "T"}})
        self.assertTrue(all(c["sourceUrl"] == "https://example.org/x" for c in out))


class News(unittest.TestCase):
    def test_query(self):
        q = news.build_query("Oslo", "Norway")
        self.assertTrue(q.startswith("Oslo (strike OR"))
        self.assertNotIn("Norway", q)
        self.assertTrue(news.build_query("Salt Lake City", "USA").startswith('"Salt Lake City" (strike OR'))
        self.assertTrue(q.endswith("sourcelang:english"))

    def test_about_place_keeps_city_headlines_only(self):
        arts = [
            {"title": "Kyoto temples close early as snow falls"},
            {"title": "The Interesting Allure of Vancouver Listening Bars"},
            {"title": "Japan raises alert level"},
            {"title": "Kyotoism is a made-up word"},
            {"title": "Tromso flights cancelled"},
        ]
        self.assertEqual([a["title"] for a in news.about_place(arts, "Kyoto")], ["Kyoto temples close early as snow falls"])
        self.assertEqual(len(news.about_place(arts, "Tromsø")), 1)

    def test_clean_dedupes_and_filters(self):
        arts = [
            {"url": "https://a/1", "title": "Strike hits Oslo trams", "language": "English"},
            {"url": "https://a/1", "title": "dup url", "language": "English"},
            {"url": "https://b/2", "title": "Strike hits Oslo trams!", "language": "English"},
            {"url": "https://c/3", "title": "Streik i Oslo", "language": "Norwegian"},
            {"url": "", "title": "no url"},
        ]
        self.assertEqual([a["url"] for a in news.clean(arts)], ["https://a/1"])


if __name__ == "__main__":
    unittest.main()
