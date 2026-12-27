// Performance evidence is keyed to the original recording clock, including silence.
const limit = (n, a, b) => Math.max(a, Math.min(n, b));
const stamp = (t) =>
  Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
const fine = (t) =>
  stamp(Math.round(t * 100) / 100) +
  "." +
  String(Math.round(t * 100) % 100).padStart(2, "0");
const median = (values) => {
  const a = values.slice().sort((a, b) => a - b);
  return a.length
    ? (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2
    : null;
};
const signed = (x) => (x > 0 ? "+" : "") + x;

export function estimateMap(report) {
  if (report.profile === "ensemble" || !report.notes.length)
    throw Error("This recording has no isolated piano part.");
  const pages = Math.ceil(report.duration / 10);
  return {
    format: "roll",
    pages,
    duration: report.duration,
    bars: Array.from({ length: pages }, (_, i) => ({
      t: i * 10,
      label: stamp(i * 10),
    })),
    pedal: report.pedal,
    notes: report.notes.map(([t, end, key, v]) => {
      const bar = Math.floor(t / 10);
      return { t, end, key, v, bar, page: bar + 1, staff: 1 };
    }),
  };
}

// Carry the value before the window across rests. No observation is different from pedal up.
export function valueAt(events, t) {
  let lo = 0,
    hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid][0] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo ? events[lo - 1][1] : null;
}

export function passageEvidence(report, start, end, includeNotes = true) {
  const hz = report.levelHz;
  const left = Math.floor(start * hz);
  const levels = report.level
    .slice(left, Math.ceil(end * hz))
    .map((v, i) => [Math.max(start, (left + i) / hz), v]);
  const peak = levels.reduce(
    (best, v) => (!best || v[1] > best[1] ? v : best),
    null,
  );
  if (!includeNotes) return { levels, peak };
  const notes = report.notes.filter((n) => n[0] >= start && n[0] < end);
  const groups = [];
  for (const n of notes) {
    if (!groups.length || n[0] - groups.at(-1)[0][0] > 0.065) groups.push([]);
    groups.at(-1).push(n);
  }
  const pairs = groups.flatMap((group) => {
    if (group.length < 2) return [];
    const ordered = group.slice().sort((a, b) => a[2] - b[2]);
    const low = ordered[0],
      high = ordered.at(-1);
    if (high[2] - low[2] < 7) return [];
    return [
      {
        t: group[0][0],
        low,
        high,
        balance: high[3] - low[3],
        delay: Math.round((high[0] - low[0]) * 1000),
      },
    ];
  });
  const pedal = report.pedal.filter((r) => r[0] > start && r[0] < end);
  const initial = valueAt(report.pedal, start);
  if (initial != null) pedal.unshift([start, initial]);
  let down = false;
  const releases = [];
  for (const [t, v] of pedal) {
    if (down && v <= 42) {
      releases.push(t);
      down = false;
    }
    if (v >= 84) down = true;
  }
  const balance = median(pairs.map((p) => p.balance)),
    delay = median(pairs.map((p) => p.delay));
  return { levels, peak, notes, pedal, releases, pairs, balance, delay };
}

// The overview is intentionally decimated separately from the detailed evidence.
function overview(report, begin, end) {
  const n = 640;
  const points = Array.from({ length: n }, (_, i) => {
    const a = Math.floor((begin + (i * (end - begin)) / n) * report.levelHz);
    const b = Math.ceil(
      (begin + ((i + 1) * (end - begin)) / n) * report.levelHz,
    );
    const v = Math.max(-64, ...report.level.slice(a, b));
    return i + "," + Math.round(limit((v + 64) / 64, 0, 1) * 44);
  });
  return `<svg viewBox="0 0 640 48" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,0 ${points.join(" ")} 640,0" transform="translate(0,48) scale(1,-1)" fill="currentColor"/></svg>`;
}

export function beatData(beats, a, b) {
  return (beats?.times || []).slice(0, -1).flatMap((t, i) => {
    const next = beats.times[i + 1];
    return t >= a && t < b && next > t
      ? [
          {
            t,
            next,
            seconds: +(next - t).toFixed(3),
            bar: beats.firstBar + Math.floor(i / beats.metre),
            beat: (i % beats.metre) + 1,
          },
        ]
      : [];
  });
}
function plots(ev, start, end, help, keyName) {
  const x = (t) => +((1000 * (t - start)) / (end - start)).toFixed(2);
  const y = (v) => +(96 - limit(v / 127, 0, 1) * 92).toFixed(2);
  const lane = (
    title,
    hint,
    description,
    chart,
    kind = "",
    labels = "",
  ) => `<div class="studyLane ${kind}">
    <div class="row"><strong>${title} ${help(description, title + " details")}</strong><small>${hint}</small></div>
    <div class="studyData">${labels}<svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">${chart}</svg></div></div>`;
  let graph = lane(
    "Recording level",
    "dBFS · measured",
    "Stereo RMS level in 100 ms windows. This includes the room, the recording chain and any other players. The graph is clipped below −60 dBFS.",
    `<polygon points="0,100 ${ev.levels.map(([t, v]) => x(t) + "," + limit(-v / 0.6, 0, 100).toFixed(1)).join(" ")} 1000,100"/>`,
    "level",
    "<span><b>0</b><b>−60</b></span>",
  );
  if (ev.beats?.length) {
    const values = ev.beats.map((p) => p.seconds);
    const min = Math.min(...values),
      max = Math.max(...values);
    graph += lane(
      "Rubato",
      min.toFixed(2) + "–" + max.toFixed(2) + " s per beat",
      "Time from the first attack of one beat to the next. Taller bars mean more time. The darkest bar starts each measure.",
      ev.beats
        .map((p) => {
          const h = ((90 * p.seconds) / max).toFixed(1);
          return `<rect data-beat="${p.t}" x="${x(p.t)}" y="${100 - h}" width="${Math.max(1, x(p.next) - x(p.t) - 2)}" height="${h}" opacity="${p.beat === 1 ? 1 : 0.58}"/>`;
        })
        .join(""),
      "rubato",
    );
  }
  if (!ev.notes) return graph;
  const { notes, pedal } = ev;
  const low = Math.min(48, ...notes.map((r) => r[2])) - 1,
    high = Math.max(72, ...notes.map((r) => r[2])) + 1;
  const pitch = (k) => +(96 - (92 * (k - low)) / (high - low)).toFixed(2);
  graph += lane(
    "Touch",
    "velocity · 1–127",
    "Estimated MIDI key velocity for each attack. Look for contrasts within a phrase. Piano tone and microphone placement can affect these estimates.",
    `<path d="${notes.map(([t, , , v]) => "M" + x(t) + " 100V" + y(v)).join("")}"/>`,
    "touch",
    "<span><b>127</b><b>1</b></span>",
  );
  graph += lane(
    "Sustain",
    "CC64 · 0–127",
    "Estimated damper pedal control. A higher line suggests more sustain. Room resonance and held keys can resemble pedalling.",
    pedal.length
      ? `<path d="M${x(pedal[0][0])} 100 ${pedal.map(([t, v]) => "H" + x(t) + "V" + y(v)).join("")}H1000V100Z"/>`
      : "",
    "sustain",
    "<span><b>127</b><b>0</b></span>",
  );
  graph += lane(
    "Voicing",
    "pitch · darker is stronger",
    "Bars run from estimated attack to key release. Select an attack to inspect its pitch and velocity. High and low notes are registers, not automatic voice labels.",
    notes
      .map(
        ([t, off, k, v], i) =>
          `<rect data-hit="${i}" x="${x(t)}" y="${pitch(k) - 2}" width="${Math.max(5, x(off) - x(t))}" height="5" opacity="${(0.24 + v / 155).toFixed(2)}" rx="2"/>`,
      )
      .join(""),
    "voicing",
    `<span><b>${keyName(high)}</b><b>${keyName(low)}</b></span>`,
  );
  return graph;
}

function observations(e, help, keyName) {
  const jump = (t, label) =>
    `<button class="plain" data-jump="${t}">${label} · ${fine(t)}</button>`;
  let html =
    e.peak && e.peak[1] > -100
      ? jump(e.peak[0], "Peak " + e.peak[1] + " dBFS")
      : "";
  if (!e.notes) return html;
  const p = e.pairs
    .slice()
    .sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance))[0];
  if (p) {
    html += jump(
      p.t,
      keyName(p.high[2]) +
        " vs " +
        keyName(p.low[2]) +
        " · " +
        signed(p.balance) +
        " velocity",
    );
  }
  if (e.releases.length) html += jump(e.releases[0], "First pedal lift");
  const balance = e.balance
    ? Math.abs(e.balance) +
      " velocity units " +
      (e.balance > 0 ? "stronger" : "softer")
    : "at the same velocity";
  const timing = e.delay
    ? Math.abs(e.delay) + " ms " + (e.delay > 0 ? "later" : "earlier")
    : "at the same time";
  const summary = p
    ? `Across ${e.pairs.length} wide ${e.pairs.length === 1 ? "chord" : "chords"}, the top note is ${e.pairs.length === 1 ? "" : "typically "}${balance} and arrives ${timing} relative to the bass. ` +
      help(
        "Median differences between highest and lowest notes at least seven semitones apart, attacked within 65 ms. A pedal lift is estimated when CC64 falls from 84 or above to 42 or below.",
        "How comparisons work",
      )
    : "No wide chords detected here.";
  return `<div class="studySummary">${summary}</div>${html}`;
}

export function openStudy({
  api,
  endpoint,
  esc,
  help,
  keyName,
  track,
  profile,
  cue,
  location,
  initial,
  link,
  onShape,
  onCue,
  onProfile,
  beats,
  onClose,
}) {
  const box = document.createElement("dialog");
  box.className = "study";
  box.setAttribute("aria-labelledby", "studyTitle");
  box.innerHTML = `<div class="row studyTop"><div><small>${esc(location)} · Listen</small><h2 id="studyTitle">${esc(track.name)}</h2></div>
  <div class="inline"><button id="studyLink" class="plain" hidden>Copy link</button><button id="studyClose" class="plain" aria-label="Close study">Close</button></div></div>
  <section id="studyBody"></section><p id="studyError" role="alert"></p>`;
  const get = (id) => box.querySelector("#" + id);
  let timer,
    audio,
    raf,
    report,
    showMixed = false,
    controller;
  document.body.append(box);
  const pop = document.getElementById("helpPopover"),
    parent = pop.parentNode;
  pop.hidden = true;
  box.append(pop);
  box.showModal();
  const body = get("studyBody");
  get("studyClose").onclick = () => box.close();
  const cleanup = () => {
    clearTimeout(timer);
    controller?.abort();
    cancelAnimationFrame(raf);
    if (audio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }
    pop.hidden = true;
    parent.append(pop);
    box.remove();
    onClose();
  };
  box.onclose = cleanup;
  const fail = (e) => {
    if (box.open && e.name !== "AbortError")
      get("studyError").textContent = e.message;
  };
  const query = async (op, post = false) => {
    const params = { id: track.id, profile };
    controller = new AbortController();
    return api(
      endpoint(op, post ? {} : { ...params, read: crypto.randomUUID() }),
      post ? params : null,
      { signal: controller.signal },
    );
  };
  async function check(action) {
    clearTimeout(timer);
    body.querySelectorAll("button,select").forEach((b) => (b.disabled = true));
    get("studyError").textContent = "";
    try {
      const s = action
        ? await query(action, true)
        : await query("analysis-status");
      if (!box.open) return;
      if (s.status === "ready") {
        body.innerHTML = '<p role="status">Opening performance…</p>';
        report = await query("analysis");
        if (box.open) display();
        return;
      }
      if (["running", "cancelling"].includes(s.status)) {
        const cancelling = s.status === "cancelling";
        body.innerHTML = `<div role="status">${cancelling ? "Cancelling…" : esc(s.stage || "Reading performance")} ${s.duration ? stamp(s.seconds) + " / " + stamp(s.duration) : ""}</div>
        <progress ${s.duration ? 'max="' + s.duration + '" value="' + s.seconds + '"' : ""}></progress>${cancelling ? "" : '<button class="plain" id="cancelStudy">Cancel analysis</button>'}`;
        if (!cancelling)
          get("cancelStudy").onclick = () => check("cancel-analysis");
        timer = setTimeout(() => check(), 1400);
        return;
      }
      const kinds = {
        solo: "Solo piano",
        historical: "Historical piano",
        ensemble: "Ensemble",
      };
      body.innerHTML = `<div class="inline"><select aria-label="Recording type" id="sourceType">${Object.entries(
        kinds,
      )
        .map(
          ([id, name]) =>
            `<option value="${id}" ${id === profile ? "selected" : ""}>${name}</option>`,
        )
        .join("")}</select>
      <button class="primary" id="beginStudy">${s.status === "error" ? "Retry analysis" : "Analyse recording"}</button></div>
      <p>${profile === "ensemble" ? "Measures the whole ensemble. Piano details are experimental." : "PianoLab estimates note timing, touch and sustain on this PC."} You can close this window while it runs.</p>`;
      get("beginStudy").onclick = () => check("analyse");
      get("sourceType").onchange = async (e) => {
        profile = e.target.value;
        try {
          get("sourceType").disabled = true;
          get("beginStudy").disabled = true;
          await onProfile(profile);
          check();
        } catch (error) {
          fail(error);
        }
      };
      if (s.message) fail(Error(s.message));
    } catch (e) {
      if (!box.open) return;
      body.innerHTML =
        '<button id="studyRetry" class="secondary">Retry</button>';
      get("studyRetry").onclick = () => check();
      fail(e);
    }
  }

  function display() {
    const mixed = profile === "ensemble";
    const begin = Math.max(0, cue?.start || 0),
      end = Math.min(cue?.end || Infinity, report.duration);
    if (!(end > begin))
      throw Error(
        "The movement cue is outside the recording. Set a new cue first.",
      );
    const selected = initial?.end - initial?.start;
    const length =
      selected >= 0.08 && selected <= 60 ? +selected.toFixed(4) : 15;
    const lengths = [...new Set([5, 10, 15, 30, 60, length])].sort(
      (a, b) => a - b,
    );
    let span = Math.min(length, end - begin),
      a,
      b,
      current = begin,
      ev,
      repeat = false;
    let focus =
      initial?.start >= begin && initial.start < end ? initial.start : begin;
    if (!initial && !mixed && report.notes[0]?.[0] > begin + span)
      focus = Math.max(begin, report.notes[0][0] - 1);
    body.innerHTML = `<div class="row studyTransport"><div class="inline">
      <button id="hearStudy" class="primary">Play</button><button id="repeatStudy" aria-pressed="false" class="plain">Loop</button>
      <output id="heardAt"></output></div>
      <div class="inline">
      <button class="plain" aria-label="Previous passage" id="earlier">‹</button>
      <select id="studyLength" aria-label="Passage length">${lengths.map((t) => `<option value="${t}" ${t === length ? "selected" : ""}>${t} s</option>`).join("")}</select>
      <button class="plain" aria-label="Next passage" id="later">›</button></div></div>
      <div class="studyOverview">${overview(report, begin, end)}<div id="studyWindow"></div>
      <input type="range" id="studyPosition" aria-label="Move passage within recording" min="${begin}" max="${end}" step="0.01"></div>
      <div class="row studyTimes"><span>${stamp(begin)}</span><span>${cue?.estimated ? "Approximate movement · " : ""}${mixed ? "Full ensemble" : "PianoLab estimates"}</span><span>${stamp(end)}</span></div>
      ${beats?.times?.length ? `<div class="inline"><button class="tinted" id="studyBeats">${esc(beats.label)} · Rubato</button>${help("Checked attack timings for this passage on the original recording. Tap a bar on the graph for the beat length.", "Beat timings")}</div>` : ""}
      ${mixed ? `<p class="studyCaution">Strings also trigger the piano model. Touch, pedal and pitches cannot be attributed to the pianist.</p><label class="inline"><input type="checkbox" id="mixedEstimates">Show experimental estimates</label>` : ""}
      <div id="studyPlots"></div><div id="studyReadout"></div>
      <div id="studyObservations"></div>
      <div class="row studyBottom"><div class="inline"><button class="secondary" id="keepStudy">Use as cue</button>${help("Save this window as the recording cue for the current score selection. This replaces any cue for that selection.", "Use as cue")}</div>
      ${mixed ? "" : `<div class="inline"><button class="primary" id="shapeStudy">Shape this passage</button>${help("Open the estimated notes as an editable reading. Compare your edits against the untouched recording in Listen.", "Shape estimated performance")}</div>`}</div>`;
    audio = new Audio();
    audio.preload = "metadata";
    audio.src = endpoint("audio", { id: track.id });
    audio.onerror = () => {
      if (audio.hasAttribute("src"))
        fail(
          Error(
            "This browser could not play the recording. Try a supported audio format.",
          ),
        );
    };
    audio.onloadedmetadata = () => {
      audio.currentTime = current;
    };
    const pos = get("studyPosition"),
      plot = get("studyPlots");
    const play = get("hearStudy");
    function point(t, note) {
      current = limit(t, a, b);
      get("heardAt").textContent = fine(current);
      plot.style.setProperty("--cursor", (100 * (current - a)) / (b - a) + "%");
      const db =
        report.level[
          Math.floor(
            Math.min(current, report.duration - 0.001) * report.levelHz,
          )
        ];
      let value = db == null ? "" : db + " dBFS";
      const beat = ev.beats?.find((p) => p.t <= current && current < p.next);
      if (beat)
        value +=
          " · Bar " +
          beat.bar +
          ", beat " +
          beat.beat +
          " · " +
          beat.seconds.toFixed(2) +
          " s";
      if (ev.notes) {
        const sustain = valueAt(report.pedal, current);
        const near =
          note ||
          ev.notes.findLast(
            (row) => row[0] <= current && row[0] + 0.35 > current,
          );
        if (sustain != null) value += " · CC64 " + sustain;
        if (near)
          value +=
            " · " +
            keyName(near[2]) +
            " at " +
            fine(near[0]) +
            " · velocity " +
            near[3];
      }
      get("studyReadout").textContent = value;
    }
    function seek(t, note) {
      point(t, note);
      if (audio.readyState >= 1) audio.currentTime = current;
    }
    get("studyLink").hidden = false;
    get("studyLink").onclick = async () => {
      try {
        await navigator.clipboard.writeText(link(a, b));
        get("studyLink").textContent = "Copied";
      } catch {
        fail(Error("Could not copy the link in this browser."));
      }
    };
    function windowAt(start, position = start, follow = false) {
      get("studyLink").textContent = "Copy link";
      a = limit(start, begin, end - span);
      b = Math.min(a + span, end);
      pos.value = a;
      pos.setAttribute("aria-valuetext", fine(a) + " to " + fine(b));
      get("studyWindow").style.cssText =
        `left:${(100 * (a - begin)) / (end - begin)}%;width:${(100 * (b - a)) / (end - begin)}%`;
      get("earlier").disabled = a <= begin + 0.001;
      get("later").disabled = b >= end - 0.001;
      ev = passageEvidence(report, a, b, !mixed || showMixed);
      ev.beats = beatData(beats, a, b);
      plot.innerHTML = `<div class="row studyTimes">${Array.from({ length: 5 }, (_, i) => `<span>${fine(a + (i * (b - a)) / 4)}</span>`).join("")}</div>${plots(ev, a, b, help, keyName)}`;
      get("studyObservations").innerHTML = observations(ev, help, keyName);
      if (!mixed) get("shapeStudy").disabled = !ev.notes.length;
      if (follow) point(position);
      else seek(position);
    }
    function tick() {
      if (!box.open || audio.paused) return;
      if (audio.currentTime >= b - 0.005) {
        if (repeat) seek(a);
        else if (b < end - 0.01) windowAt(b, audio.currentTime, true);
        else {
          audio.pause();
          point(b);
          return;
        }
      } else point(audio.currentTime);
      raf = requestAnimationFrame(tick);
    }
    audio.onplay = () => {
      play.textContent = "Pause";
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    audio.onpause = () => {
      play.textContent = "Play";
      cancelAnimationFrame(raf);
    };
    audio.onended = () => {
      if (!repeat && box.open) point(b);
      if (repeat && box.open) {
        seek(a);
        audio.play().catch(fail);
      }
    };
    // The media clock also advances while animation frames are suspended.
    audio.ontimeupdate = () => {
      if (audio.paused || !document.hidden) return;
      if (audio.currentTime >= b) {
        if (repeat) seek(a);
        else if (b < end - 0.01) windowAt(b, audio.currentTime, true);
        else audio.pause();
      }
    };
    play.onclick = () => {
      if (!audio.paused) {
        audio.pause();
        return;
      }
      if (current >= b - 0.02 || audio.ended) seek(a);
      if (audio.readyState >= 1) audio.currentTime = current;
      audio.play().catch(fail);
    };
    get("repeatStudy").onclick = (e) => {
      repeat = !repeat;
      e.target.setAttribute("aria-pressed", repeat);
      e.target.className = repeat ? "tinted" : "plain";
    };
    if (get("studyBeats"))
      get("studyBeats").onclick = () => windowAt(beats.times[0]);
    get("earlier").onclick = () => windowAt(Math.max(begin, a - span));
    get("later").onclick = () => windowAt(b);
    get("studyLength").onchange = (e) => {
      span = Math.min(end - begin, +e.target.value);
      windowAt(current >= a + span ? current : a, current);
    };
    pos.oninput = () => windowAt(Math.min(end - span, +pos.value));
    if (mixed)
      get("mixedEstimates").onchange = (e) => {
        showMixed = e.target.checked;
        windowAt(a, current);
      };
    plot.onclick = (e) => {
      const area = e.target.closest(".studyData");
      if (!area) return;
      const rect = area.getBoundingClientRect();
      if (e.target.dataset.beat) return seek(Number(e.target.dataset.beat));
      const note = ev.notes?.[e.target.dataset.hit];
      const t =
        note?.[0] ?? a + ((e.clientX - rect.left) / rect.width) * (b - a);
      seek(t, note);
    };
    get("studyObservations").onclick = (e) => {
      if (e.target.dataset.jump == null) return;
      seek(Math.max(a, +e.target.dataset.jump - 0.65));
      audio.play().catch(fail);
    };
    async function use(fn) {
      audio.pause();
      box.querySelectorAll("button").forEach((b) => (b.disabled = true));
      box.oncancel = (e) => e.preventDefault();
      try {
        await fn(a, b, report);
        box.close();
      } catch (e) {
        fail(e);
        box.oncancel = null;
        box.querySelectorAll("button").forEach((b) => (b.disabled = false));
        windowAt(a, current);
      }
    }
    if (!mixed) get("shapeStudy").onclick = () => use(onShape);
    get("keepStudy").onclick = () => use(onCue);
    windowAt(focus);
  }
  body.innerHTML = '<p role="status">Checking recording…</p>';
  check();
}
