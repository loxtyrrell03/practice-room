"""Direct repertoire edits, restart safety and concurrent coach work: tiny fixtures."""
import copy
import json
from pathlib import Path
from unittest.mock import patch

from academic_sessions import _candidates
from coach_queue import CoachQueue, _merge_repertoire_state, _three_way
from practice_notebook import PracticeNotebook
from practice_logs import ObservationPipeline
from repertoire_editor import protect_live_repertoire
from repertoire_changes import RepertoireChangeManager, _active_ids, render_repertoire_prompt
from session_service import SessionService, YEAR, SESSIONS, validate_planning_state
from test_session_service import ServiceFixture, Importer, NOW


class RepertoireEditorTests(ServiceFixture):
    def change(self, **fields):
        return {"action": "save", "existing": fields.get("id") in {"near", "later"},
                "expectedRevision": 0, "requestId": "create-piece", "title": "A piece of my choice", **fields}

    def save(self, **fields):
        return self.service.preferences({"repertoire": self.change(**fields)})["repertoire"]["piece"]

    def piece(self, pid):
        return next(p for p in self.read("data/state.json")["pieces"] if p["id"] == pid)

    def test_title_only_piece_is_durable_and_allocated_without_a_deadline(self):
        original_year = (self.root / YEAR).read_bytes()
        piece = self.save(title="夜の歌 — an arrangement / improvisation")
        self.assertEqual(1, piece["revision"])
        self.assertEqual([], piece["movements"])
        self.assertNotIn("durationMinutes", piece)
        self.assertNotIn("targetTempo", piece)
        self.assertNotIn("deadline", piece)
        restarted = SessionService(self.root, importer=Importer())
        self.assertGreater(self.allocations(restarted.get()).get(piece["id"], 0), 0)
        self.assertEqual(original_year, (self.root / YEAR).read_bytes())

    def test_retry_survives_restart_and_later_edits_without_duplicates_or_rollback(self):
        payload = self.change()
        first = self.service.preferences({"repertoire": payload})["repertoire"]
        pid = first["piece"]["id"]
        edited = self.save(id=pid, existing=True, expectedRevision=1, requestId="edit", title="Renamed")
        restarted = SessionService(self.root, importer=Importer())
        retry = restarted.preferences({"repertoire": payload})["repertoire"]
        self.assertTrue(retry["replayed"])
        self.assertEqual(edited, retry["piece"])
        self.assertEqual(3, len(self.read("data/state.json")["pieces"]))
        with self.assertRaisesRegex(ValueError, "different changes"):
            restarted.preferences({"repertoire": {**payload, "title": "Different"}})

    def test_stale_edits_and_invalid_requests_never_write_state_or_year(self):
        piece = self.save(id="new")
        before = {path: (self.root / path).read_bytes() for path in ("data/state.json", YEAR, SESSIONS)}
        bad = [self.change(id="new", requestId="stale"), self.change(requestId="empty", title="  "),
               self.change(requestId="bool", expectedRevision=True), self.change(requestId="sections", movements=[{"id": "same", "title": "A"}, {"id": "same", "title": "B"}])]
        for payload in bad:
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                self.service.preferences({"repertoire": payload})
        for path, content in before.items():
            self.assertEqual(content, (self.root / path).read_bytes())

    def test_legacy_editor_cannot_recreate_piece_removed_by_coach(self):
        state = self.read("data/state.json")
        original = next(p for p in state["pieces"] if p["id"] == "later")
        self.assertEqual(0, original.get("revision", 0))
        stale_editor = self.change(id="later", existing=True, requestId="stale-after-drop", title="Old editor draft")
        state["pieces"] = [p for p in state["pieces"] if p["id"] != "later"]
        self.write("data/state.json", state)
        before = (self.root / "data/state.json").read_bytes()
        with self.assertRaisesRegex(ValueError, "no longer in your repertoire"):
            self.service.preferences({"repertoire": stale_editor})
        self.assertEqual(before, (self.root / "data/state.json").read_bytes())

    def test_create_cannot_overwrite_legacy_identity_and_save_needs_explicit_intent(self):
        before = (self.root / "data/state.json").read_bytes()
        invalid = [self.change(id="later", existing=False, requestId="create-collision"), self.change(existing="yes")]
        omitted = self.change()
        omitted.pop("existing")
        invalid.append(omitted)
        for payload in invalid:
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                self.service.preferences({"repertoire": payload})
        self.assertEqual(before, (self.root / "data/state.json").read_bytes())

    def test_edit_preserves_other_fields_and_stable_section_identity(self):
        state = self.read("data/state.json")
        state["pieces"][0]["security"] = 42
        self.write("data/state.json", state)
        edited = self.save(id="near", requestId="edit", title="Renamed work", composer="Any composer",
                           focus="Hear the bass", movements=[{"id": "mvt-1", "title": "Opening"}, {"title": "My difficult ending"}])
        self.assertEqual(42, edited["security"])
        self.assertEqual("Renamed work", edited["short"])
        self.assertEqual("mvt-1", edited["movements"][0]["id"])
        self.assertEqual("Original check", edited["movements"][0]["planning"]["passTest"])
        self.assertAlmostEqual(1, sum(m["planning"]["weight"] for m in edited["movements"]))
        validate_planning_state(self.read("data/state.json"))

    def test_removed_section_retains_notes_event_scope_and_can_be_restored_by_identity(self):
        notebook = PracticeNotebook(self.root, self.service.lock, now_fn=lambda: NOW)
        notebook.note({"clientId": "note", "pieceId": "near", "movementId": "mvt-1", "text": "Need to review bars 1–4"})
        saved_notes = (self.root / "data/notebook.json").read_bytes()
        original_year = (self.root / YEAR).read_bytes()
        piece = self.save(id="near", requestId="remove-section", title="Near piece", movements=[])
        self.assertEqual("mvt-1", piece["archivedMovements"][0]["id"])
        self.assertFalse(any(r["pieceId"] == "near" for r in notebook.get()["routes"]))
        piece = self.save(id="near", expectedRevision=1, requestId="restore-section", title="Near piece",
                          movements=[{"id": "mvt-1", "title": "Opening restored"}])
        self.assertEqual([], piece["archivedMovements"])
        self.assertEqual("Original focus", piece["movements"][0]["planning"]["focus"])
        self.assertEqual(saved_notes, (self.root / "data/notebook.json").read_bytes())
        self.assertEqual(original_year, (self.root / YEAR).read_bytes())

    def test_archive_restore_preserves_history_and_started_work(self):
        _, block = self.begin_current_playing()
        before = next(b for s in self.service.get()["sessions"] for b in s["blocks"] if b["id"] == block["id"])
        pid = block["pieceId"]
        archived = self.save(id=pid, action="archive", requestId="archive")
        self.assertFalse(archived["active"])
        planned = self.service.get()
        self.assertEqual(before, next(b for s in planned["sessions"] for b in s["blocks"] if b["id"] == block["id"]))
        self.assertFalse(any(b.get("pieceId") == pid and b["status"] == "planned" for s in planned["sessions"] for b in s["blocks"]))
        restored = self.save(id=pid, action="restore", expectedRevision=1, requestId="restore")
        self.assertTrue(restored["active"])
        self.assertEqual(2, restored["revision"])

    def test_archiving_last_piece_clears_unstarted_work_and_reconciles_cancellation(self):
        self.service.get()
        for pid in ("near", "later"):
            self.save(id=pid, action="archive", requestId="archive-" + pid)
        self.assertFalse(any(s["blocks"] for s in self.service.get()["sessions"]))
        self.service.snapshot["reservations"] = self.service.snapshot["reservations"][1:]
        updated = self.service.get()
        self.assertEqual("cancelled", next(s for s in updated["sessions"] if s["id"] == "asimut:1")["bookingStatus"])

    def test_saved_piece_returns_success_when_followup_replan_fails(self):
        with patch.object(self.service, "_plan", side_effect=OSError("temporary planning failure")):
            response = self.service.preferences({"repertoire": self.change(id="durable")})
        self.assertIn("planningWarning", response["repertoire"])
        self.assertEqual("durable", self.piece("durable")["id"])
        self.assertTrue(self.service.preferences({"repertoire": self.change(id="durable")})["repertoire"]["replayed"])

    def test_mixed_settings_are_rejected_without_partial_writes(self):
        before = (self.root / "data/state.json").read_bytes()
        with self.assertRaises(ValueError):
            self.service.preferences({"repertoire": self.change(), "dailyTargetMinutes": {"min": 1, "max": 2}})
        self.assertEqual(before, (self.root / "data/state.json").read_bytes())

    def test_duplicate_pieces_and_movement_identities_are_rejected(self):
        state = self.read("data/state.json")
        state["pieces"].append(copy.deepcopy(state["pieces"][0]))
        with self.assertRaisesRegex(ValueError, "distinct identity"):
            validate_planning_state(state)
        state["pieces"].pop()
        state["pieces"][0]["archivedMovements"] = copy.deepcopy(state["pieces"][0]["movements"])
        with self.assertRaisesRegex(ValueError, "distinct identity"):
            validate_planning_state(state)

    def run_coach(self, concurrent=None):
        self.prepare_coach_files()
        def runner(stage, job):
            path = Path(stage) / "data/state.json"
            state = json.loads(path.read_text(encoding="utf-8"))
            state["pieces"][0].update(title="Coach title", short="Coach short", security=65)
            state["pieces"][0]["planning"].update(focus="Coach focus", weight=2)
            path.write_text(json.dumps(state), encoding="utf-8")
            if concurrent:
                concurrent()
            chat = Path(stage) / "data/chat.json"
            doc = json.loads(chat.read_text(encoding="utf-8"))
            doc["messages"].append({"role": "coach", "ts": job["acceptedAt"], "text": "Updated the practice focus."})
            chat.write_text(json.dumps(doc), encoding="utf-8")
        queue = CoachQueue(self.root, runner, lock=self.service.lock)
        queue.accept("Update focus", "coach-message")
        queue.drain_until_idle(ignore_retry_time=True)
        self.assertEqual("done", queue.snapshot()["jobs"][0]["state"])

    def test_coach_result_preserves_concurrent_user_edit_and_new_piece(self):
        def concurrent():
            self.save(id="near", requestId="user-edit", title="My title", focus="My focus", movements=[])
            self.save(id="added-during-coach", requestId="add-during", title="Brand new piece")
        self.run_coach(concurrent)
        piece = self.piece("near")
        self.assertEqual("My title", piece["title"])
        self.assertEqual("My focus", piece["planning"]["focus"])
        self.assertEqual([], piece["movements"])
        self.assertEqual(65, piece["security"])
        self.assertEqual(2, piece["planning"]["weight"])
        self.assertEqual("Brand new piece", self.piece("added-during-coach")["title"])
        self.assertTrue(self.service.preferences({"repertoire": self.change(id="added-during-coach", requestId="add-during", title="Brand new piece")})["repertoire"]["replayed"])

    def test_coach_result_cannot_undo_concurrent_archive(self):
        self.run_coach(lambda: self.save(id="near", action="archive", requestId="archive-during-coach"))
        self.assertFalse(self.piece("near")["active"])
        self.assertEqual("retired", self.piece("near")["status"])

    def test_coach_edit_invalidates_older_editor_revision(self):
        self.run_coach()
        self.assertEqual(1, self.piece("near")["revision"])
        with self.assertRaisesRegex(ValueError, "changed on another device"):
            self.save(id="near", requestId="stale-editor")

    def test_coach_cannot_reactivate_an_already_archived_piece(self):
        self.save(id="near", action="archive", requestId="archive-before-coach")
        original = self.piece("near")
        self.run_coach()
        self.assertEqual(original, self.piece("near"))

    def test_legacy_coach_classification_recognises_archived_identity(self):
        self.save(id="near", action="archive", requestId="archive-before-classify")
        state = self.read("data/state.json")
        manager = RepertoireChangeManager(self.root)
        ledger = {"version": 1, "pending": [], "changes": []}
        self.assertNotIn("near", _active_ids(state))
        dropped = manager.classify("Drop Near piece", state, ledger)
        self.assertEqual("noop", dropped["kind"])
        addition = manager.classify("Add Near piece to my programme", state, ledger)
        self.assertEqual("already-archived", addition["reason"])
        self.assertIn("Restore", render_repertoire_prompt(addition))

    def test_nested_coach_stage_preserves_archived_rows_before_year_validation(self):
        self.prepare_coach_files()
        self.save(id="near", action="archive", requestId="archive-nested")
        original = self.piece("near")
        pipeline = ObservationPipeline(self.root)
        pipeline.migrate()
        def coach(stage, batch):
            path = Path(stage) / "data/state.json"
            state = json.loads(path.read_text(encoding="utf-8"))
            state["pieces"] = [p for p in state["pieces"] if p["id"] != "near"]
            path.write_text(json.dumps(state), encoding="utf-8")
        result = pipeline.process_for_coach(coach, source_key="archived-inner-stage", is_debrief=False, now=NOW)
        self.assertEqual("processed", result["status"], result)
        self.assertEqual(original, self.piece("near"))

    def test_confirmed_coach_repertoire_merge_keeps_concurrent_addition(self):
        base = self.read("data/state.json")
        result = copy.deepcopy(base)
        result["pieces"] = result["pieces"][:1]
        self.save(id="fresh", requestId="fresh")
        current = self.read("data/state.json")
        merged = protect_live_repertoire(base, current, _merge_repertoire_state(base, result, current))
        self.assertEqual({"near", "fresh"}, {p["id"] for p in merged["pieces"]})

    def test_section_rename_keeps_concurrent_coach_evidence_on_same_identity(self):
        base = self.read("data/state.json")
        result = copy.deepcopy(base)
        result["pieces"][0]["movements"][0].update(title="Coach section", security=72)
        self.save(id="near", requestId="rename-section", title="Near piece", movements=[{"id": "mvt-1", "title": "My section"}])
        current = self.read("data/state.json")
        merged = protect_live_repertoire(base, current, _three_way(base, result, current))
        movement = merged["pieces"][0]["movements"][0]
        self.assertEqual("My section", movement["title"])
        self.assertEqual(72, movement["security"])

    def test_study_mode_uses_metadata_instead_of_special_piece_name(self):
        state = {"pieces": [{"id": "lecture-recital", "title": "A piano piece"},
                             {"id": "research", "title": "Research", "planning": {"offBench": True}}]}
        self.assertEqual(["playing", "study"], [c["kind"] for c in _candidates(state, NOW, {"deadlines": []})])
