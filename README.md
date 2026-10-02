# Practice Room

An adaptive practice notebook that connects your pieces to the rooms you have actually booked.

Today shows the next booking's tasks and a quick note for any piece. Repertoire offers a searchable list with each piece's current focus and next date; expand Preparation details for sections and its timeline. Plan shows confirmed sessions with separate playing, study and rest time.

Add a piece with just its title. Composer, a practice focus, named movements or sections, and performance dates are optional. Edits preserve section identities and notes. Archive pieces to leave future plans, then restore them when needed; started work and history remain available. Unfinished edits stay on the device, and changes from another device are checked before saving.

## Booking-aware planning

The app reads the existing ASIMUT Booker's validated agenda once a minute. New, moved, shortened or removed bookings automatically redistribute unfinished work without requiring an AI call. The planner respects clashes, room boundaries, daily limits and prior actions. Unknown or stale dates remain visibly uncertain. It never creates or changes an ASIMUT reservation.

The coach shapes priorities and instructions from dated observations. The scheduler fits them into real time. Unknown readiness and exact dates stay unknown; elapsed time is never converted into an invented success percentage.

## Run locally

```powershell
python -m pip install -r requirements.txt
python server.py --no-browser
```

Private state belongs in `data-repo/`, linked or cloned from the private data repository. The local site uses http://127.0.0.1:8977/. It uses the signed-in local Codex or Claude command-line runtime; no API credential is sent to the browser.

The established phone address is https://lox-pc.tail89d19b.ts.net:10000/. Deployment uses the existing phone gateway and preserves unrelated services, score files and browser storage. Read AGENTS.md before deploying.

## Verify

```powershell
python -m unittest discover -s tests -v
node --check app.js
node --check notebook-ui.js
node --test tests/frontend_contract.test.cjs tests/repertoire_ui.test.cjs tests/gateway.test.mjs
node --check scripts/music-home-server.mjs
```

Tests use small isolated fixtures. Live reservations and the user's coach history must not be used for test writes.

For connected browser checks, run `python tests/preview_fixture.py --port 8997` (add `--empty` to start without pieces). It serves the real APIs with invented data in a disposable folder and starts no coach or booking worker. Stop with Ctrl+C or POST `/api/fixture/shutdown`; the temporary data is removed on exit.
