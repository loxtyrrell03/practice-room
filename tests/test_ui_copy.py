import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class UiCopyTests(unittest.TestCase):
    def test_score_workspace_replaces_model_picker(self):
        html = (ROOT / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "studio.js").read_text(encoding="utf-8")
        for area in ("Library", "Studio", "Practice"):
            self.assertIn(f">{area}</button", html)
        self.assertIn('src="/studio.js', html)
        self.assertIn("Save version", script)
        self.assertIn("Hide names", script)
        self.assertIn("Suggested fingerings", script)
        self.assertIn("▶", script)
        for hidden in ("coach", "model-trigger-effort", "claude opus", "/app.js", "notebook-ui.js"):
            self.assertNotIn(hidden, (html + script).lower())

    def test_plan_ui_does_not_explain_its_storage_contract(self):
        source = "\n".join(
            (ROOT / name).read_text(encoding="utf-8")
            for name in ("index.html", "app.js", "studio.js")
        )
        for phrase in (
            "One date, one plan",
            "Dated plans",
            "Ready means timed blocks",
            "separate dated plan",
            "cannot overwrite the active day",
            "logs accounted",
            "provisional",
            "Rough phase snapshot",
            "prepared future work",
            "previous day's logs",
        ):
            with self.subTest(phrase=phrase):
                self.assertNotIn(phrase, source)


if __name__ == "__main__":
    unittest.main()
