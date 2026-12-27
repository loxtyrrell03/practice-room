# Practice Room

A private, score-first workspace for developing a piano interpretation.

## From a score to a practice session

1. Open a work and choose a movement. Use **Add files** for a PDF, MusicXML, compressed MXL, MIDI or a recording. Each movement has its own readings and markings. References attached to the whole work also appear in each movement.
2. **Mark** a page with a pen, text or fingerings, including substitutions. Hide marks to check the edition. Scans have no timing or pitch data. For a short sketch, choose **Enter playable notes** and tap each location to enter pitch, beat, duration and hand. Use MIDI or MusicXML for longer excerpts.
3. **Shape** a passage. Tap notes and choose **Loop from selected notes** to hear the span between them with the other voices. Adjust its boundaries with **Fine loop**. Timing and pedal affect the passage. Select notes to change touch, placement or length. The piano roll is labelled in source seconds. A MusicXML export uses its own bar numbering and Verovio playback map, which can differ from another edition. Check repeats and ornaments against the printed page.
4. Play a preview. **Apply** adds it to the current reading. **Save version** keeps an independent snapshot of the edits. Play its name to listen or choose **Use** to start editing from it. The previous reading is saved automatically when switching. **Listen** switches between the source, readings and recordings. **Set cue** sets the boundaries and level of a recording by ear for this passage. For a long recording, choose a movement and save a movement default. A specific passage overrides that default. After pressing Play, use Pause and the seek slider to work inside that cue. You can turn PDF pages while listening. **Hide names** shuffles the comparison. Playback does not automatically match phrases or loudness.
5. In **Ideas**, save a question with the passage and chosen version. **Practise this** opens it alongside a recorder, practice notes and rooms. Recording starts only on request. Review a take before saving. The app reads the existing ASIMUT Booker's validated agenda and never books rooms.

## Study a recording

In **Listen**, add a reference or choose a take. Select **Analyse**, choose solo piano, historical piano or ensemble, and start analysis. Close the study while the job runs and reopen it with **Progress**. Ready files have a **Study** button. The original stays intact.

- Move the window on the overview, change its length and select a note or graph to seek. **Loop** repeats the window. Select a highlighted event for a short lead-in. **Copy link** opens this passage on another connected device.
- Recording level measures stereo energy in 100 ms windows. The velocities, pitches, attack timing and sustain control are estimates. The comparison uses highest and lowest notes within 65 ms and at least seven semitones apart. There is no automatic melody or hand assignment. The ensemble view hides piano estimates until requested.
- **Use as cue** associates the window with the current score selection. **Shape this passage** opens a separate editable solo reading on the source clock. It reopens any edits already saved for that reading. In **Listen**, switch between the original, estimated notes, your reading and saved versions.

## Local setup

```powershell
python -m pip install -r requirements.txt
python server.py --no-browser
```

The planner needs the private state in `data-repo/`. It listens at http://127.0.0.1:8977/. Read AGENTS.md before deploying to the existing private phone gateway. Keep this service private.

The default Studio folder is `Documents/Practice Room Studio`. Back it up separately from the planner data. It contains immutable `objects/`, revisioned `projects/` with `history/`, and optional `instruments.json`. Never commit those files. `PRACTICE_STUDIO_ROOT` overrides it. An isolated `PRACTICE_DATA_ROOT` defaults to a Studio folder inside the isolated root.

Playback uses a simple synth if no sample library is configured. The optional `samples` directory holds an existing local Salamander Grand Piano v3 FLAC library by Alexander Holm ([CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)), trimmed, layered and repitched during preview. The optional `host` path points to a local stereo Vienna host with `open_piano` and `play`. `pianos` maps display names to installed presets. The server renders up to 90 seconds in temporary storage, with a release tail. No instrument, performance, sample or licensed preset is supplied here. These are working auditions. The app does not edit an existing PianoLab master.

### Optional recording analysis

In the private Studio folder, `analysis.json` names the absolute `python` path for an existing PianoLab environment, `lab` directory containing its predictor and `ffmpeg` executable. Leave it out to run without the worker. Keep `analysis/` with the originals and projects when backing up. Results are indexed by file digest, extension and profile. The worker decodes from the beginning with no normalization and retains the source clock. It uses the selected audio-only prediction settings, with overlapping input and a single owner for each time range. No listening edition is rendered by analysis.

## Working with Codex

Read the live local `/api/studio?op=index` and `?op=project&piece=ID&movement=ID`. Use the empty movement for the whole work. Inspect the intended edition and page via `?op=page&id=ASSET&page=1`. Drawings in `state.sheets[ASSET].marks` have points on a 1000 by 1000 grid. Typed marks have fractional page coordinates measured from the top left. Check ink and note locations visually. Preserve uncertain marks and flag ambiguity to the pianist.

To propose clean digits, POST JSON to `/api/studio?op=fingerings` with `Content-Type: application/json` and `X-Practice-Room: studio`. This is an invented example.

```json
{
  "piece": "example", "movement": "", "score": "asset-id", "revision": 3,
  "page": 1, "digits": [{"x": 0.23, "y": 0.42, "text": "3-4"}],
  "replace": [], "note": "Try the substitution while holding the top note."
}
```

`replace` lists zero-based indices in that sheet's complete marks array. Include only the specific strokes to be replaced. Only one suggestion per page can await review. Reload the work and preview, accept or discard on the page. Acceptance keeps a prior revision. A stale request gets a conflict. Re-read and compare before resubmitting. Use the running server for writes so revision checks and locks apply. Never edit the stored source bytes.

## Verify

```powershell
python -m unittest discover -s tests
node --check studio.js
node --check performance.js
node --check reference.js
node --check scripts/music-home-server.mjs
node --test tests/frontend_contract.test.cjs tests/repertoire_ui.test.cjs tests/gateway.test.mjs tests/performance.test.mjs tests/reference.test.mjs
```

Use the isolated `tests/preview_fixture.py` server for browser test writes. Verify the connected phone route and actual APIs separately.
