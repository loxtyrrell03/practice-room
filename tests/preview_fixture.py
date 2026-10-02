#!/usr/bin/env python3
"""Serve real planner APIs with disposable, explicitly invented browser-QA data.

Run ``python tests/preview_fixture.py --port 8997`` (or ``--port 0`` for a free
port). The ready line prints the URL, PID and temporary data directory. Stop
gracefully with Ctrl+C or POST /api/fixture/shutdown; both remove that directory.
No coach worker, booking importer, live data or deployment is started.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
from datetime import datetime, timedelta
from types import SimpleNamespace
from urllib.parse import urlparse
from zoneinfo import ZoneInfo


SOURCE = Path(__file__).resolve().parents[1]
UK = ZoneInfo("Europe/London")


def seed(root, write, *, empty=False):
    now = datetime.now(UK)
    today = now.date().isoformat()
    due = (now + timedelta(days=60)).date().isoformat()
    pieces = [] if empty else [
        {"id": "example-sonata", "title": "Example Sonata", "short": "Example Sonata",
         "planning": {"weight": 1, "focus": "Connect two phrases", "passTest": "Keep the pulse through the join"},
         "movements": [
             {"id": "opening", "title": "Opening", "planning": {"weight": .5}},
             {"id": "slow", "title": "Slow movement", "planning": {"weight": .5}},
         ]},
        {"id": "example-song", "title": "Example Song — own arrangement", "short": "Example Song",
         "planning": {"weight": 1, "focus": "Choose a comfortable accompaniment"},
         "movements": [
             {"id": "verse", "title": "Verse", "planning": {"weight": .5}},
             {"id": "chorus", "title": "Chorus", "planning": {"weight": .5}},
         ]},
        {"id": "example-study", "title": "Example score study", "short": "Score study",
         "planning": {"weight": 1, "offBench": True, "focus": "Mark the phrase structure"}},
    ]
    deadlines = [] if empty else [
        {"id": "example-performance", "label": "Example studio class", "month": due[:7],
         "date": due, "status": "confirmed", "priority": "medium", "pieceIds": ["example-sonata"],
         "movementIdsByPiece": {"example-sonata": ["opening"]}},
    ]

    def snapshot():
        current = datetime.now(UK)
        day = current.date().isoformat()
        tomorrow = (current + timedelta(days=1)).date().isoformat()
        return {"status": "ready", "observedAt": current.isoformat(),
                "completeCoveredDates": [day, tomorrow], "conflicts": [], "reservations": [
                    {"id": "example-current-room", "eventId": 1, "date": day,
                     "startTime": "00:00", "endTime": "23:59", "room": "Example practice room"},
                    {"id": "example-tomorrow-room", "eventId": 2, "date": tomorrow,
                     "startTime": "10:00", "endTime": "12:00", "room": "Example practice room"},
                ]}

    fixtures = {
        "data/state.json": {"startDate": today, "pieces": pieces},
        "data/academic-year.json": {"schemaVersion": 1, "startDate": today,
                                   "title": "Example practice plan", "dailyTargetMinutes": {"min": 30, "max": 90},
                                   "deadlines": deadlines},
        "data/asimut-bookings.json": snapshot(),
        "data/sessions.json": {"sessions": []},
        "data/chat.json": {"messages": []},
        "data/journal.json": {"entries": []},
        "data/spots.json": {"spots": []},
        "data/observations.json": {"version": 3, "obs": []},
        "data/weekly-plan.json": {"phases": []},
    }
    for relative, value in fixtures.items():
        write(root / relative, value)
    return snapshot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8997, help="Loopback port; 0 chooses an unused port.")
    parser.add_argument("--empty", action="store_true", help="Start with an empty repertoire for onboarding QA.")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("port must be between 0 and 65535")

    with tempfile.TemporaryDirectory(prefix="practice-room-browser-qa-") as folder:
        root = Path(folder)
        os.environ["PRACTICE_DATA_ROOT"] = str(root)
        os.environ["PRACTICE_PORT"] = str(args.port)
        sys.path.insert(0, str(SOURCE))
        import server
        from practice_logs import atomic_write_json
        from practice_notebook import PracticeNotebook

        snapshot = seed(root, atomic_write_json, empty=args.empty)
        service = server.get_session_service()
        service.importer = SimpleNamespace(refresh=snapshot)
        service.snapshot = snapshot()
        if not args.empty:
            notebook = PracticeNotebook(root, server.data_lock)
            notebook.note({"clientId": "example-note", "pieceId": "example-song", "movementId": "chorus",
                           "text": "Example observation: bars 9–12 are uneven", "bars": "9–12"})

        class FixtureHandler(server.Handler):
            def do_GET(self):
                path = urlparse(self.path).path
                if path == "/api/meta":
                    return self._json(200, {"mode": "local", "name": "Example",
                        "coachRunning": False, "coachQueue": {"pending": 0, "processing": 0, "failed": 0, "jobs": []},
                        "coachModels": [], "defaultCoachSelection": server.DEFAULT_SELECTION,
                        "practiceLogs": {"counts": {}, "processingTotal": 0}})
                if path == "/api/fixture":
                    return self._json(200, {"synthetic": True, "pid": os.getpid(), "dataRoot": str(root)})
                # Keep a long-running preview's invented agenda fresh without
                # ever starting the real ASIMUT reader or a periodic worker.
                with server.data_lock:
                    service.snapshot = snapshot()
                return super().do_GET()

            def do_POST(self):
                path = urlparse(self.path).path
                if path == "/api/fixture/shutdown":
                    origin = self.headers.get("Origin")
                    if origin and origin not in {f"http://127.0.0.1:{server.PORT}", f"http://localhost:{server.PORT}"}:
                        return self._json(403, {"error": "untrusted origin"})
                    self._json(200, {"ok": True})
                    threading.Thread(target=self.server.shutdown, daemon=True).start()
                    return
                if path.startswith("/api/chat") or path.startswith("/api/coach"):
                    return self._json(503, {"error": "Coach calls are disabled in this synthetic preview."})
                with server.data_lock:
                    service.snapshot = snapshot()
                return super().do_POST()

        with server.ThreadingHTTPServer(("127.0.0.1", args.port), FixtureHandler) as httpd:
            server.PORT = httpd.server_address[1]
            print(json.dumps({"ready": True, "url": f"http://127.0.0.1:{server.PORT}/",
                              "pid": os.getpid(), "dataRoot": str(root), "synthetic": True}), flush=True)
            try:
                httpd.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == "__main__":
    main()
