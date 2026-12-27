import { openStudy, estimateMap } from "./reference.js?v=2";
import {
  clamp,
  neutral,
  segment,
  perform,
  listen,
  stop,
} from "./performance.js?v=2";
const $ = (id) => document.getElementById(id),
  main = $("main"),
  modal = $("modal");
const esc = (s) =>
  String(s ?? "").replace(
    /[<>&"']/g,
    (c) =>
      ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const btn = (action, title, type = "", id = "", attr = "") =>
  `<button type="button" class="${type}" data-act="${action}" data-id="${esc(id)}" ${attr}>${esc(title)}</button>`;
const help = (s, title) =>
  btn("help", "?", "help-button", s, `aria-label="${esc(title)}"`);
const opt = (id, title, selected) =>
  `<option value="${esc(id)}" ${selected ? "selected" : ""}>${esc(title)}</option>`;
const select = (id, items, value, label) =>
  `<select aria-label="${esc(label)}" id="${id}">${items.map(([k, t]) => opt(k, t, k === value)).join("")}</select>`;
const field = (id, label, value = "", type = "text", extra = "") =>
  `<label>${esc(label)}<input id="${id}" type="${type}" value="${esc(value)}" ${extra}></label>`;
const uid = () => crypto.randomUUID();
const keyName = (n) =>
  ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"][n % 12] +
  (Math.floor(n / 12) - 1);
const noteName = (note) => note.spelling || keyName(note.key);
const time = (t) =>
  Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
const endpoint = (op, params = {}) =>
  "/api/studio?" +
  new URLSearchParams({
    op,
    ...params,
    // A project may have just been revised on another device or by Codex.
    ...(["index", "project"].includes(op) ? { read: uid() } : {}),
  });
async function api(url, payload, extra = {}) {
  const response = await fetch(url, {
    cache: "no-store",
    ...(payload
      ? {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Practice-Room": "studio",
          },
          body: JSON.stringify(payload),
        }
      : {}),
    ...extra,
  });
  const obj = await response
    .json()
    .catch(() => ({ error: "The server did not respond. Please retry." }));
  if (!response.ok || obj.error) throw Error(obj.error || "Try again.");
  return obj;
}
let library,
  doc,
  map,
  asset,
  piece,
  view = "library",
  tool = "shape",
  page = 1,
  first = 0,
  last = 0,
  selection = [],
  pen = "select",
  params = neutral(),
  staff = 0;
let trim = null,
  review = false;
let mode = "timing",
  playback = "",
  loop = false,
  showInk = true,
  zoom = 1,
  controller,
  recorder,
  session,
  uploading = false;
let piano = localStorage.getItem("studio-piano") || "",
  blind = null,
  choice = "",
  dirty = false,
  conflict = false,
  retryFn,
  loading = false;
const active = (p) => p.active !== false && p.status !== "retired";
const byId = (id) => library.pieces.find((p) => p.id === id);
const state = () => doc.state;
let shared = [],
  sharedClips = {};
function clipInfo(id) {
  const { title, profile, primary, artist } = sharedClips[id] || {};
  return { title, profile, primary, artist, ...state().clips[id] };
}
function requests() {
  return (state().referenceRequests || []).filter(
    (r) => !audio().some((a) => clipInfo(a.id).artist === r.artist),
  );
}
const audio = () =>
  [
    ...doc.assets.filter((a) => a.format === "audio"),
    ...shared.filter((a) => !doc.assets.some((x) => x.id === a.id)),
  ].sort(
    (a, b) =>
      Number(!!clipInfo(b.id).primary) - Number(!!clipInfo(a.id).primary),
  );
const scores = () => [
  ...(state().studies || []),
  ...doc.assets.filter((a) => a.format !== "audio"),
];
const editable = () => !!map?.notes;
const layer = () =>
  (state().sheets[asset?.id || "blank"] ??= {
    edits: [],
    marks: [],
    versions: [],
  });
const dateText = (d) =>
  d.windowLabel ||
  new Date((d.date || d.month + "-01") + "T12:00:00").toLocaleDateString(
    "en-GB",
    { ...(d.date ? { day: "numeric" } : {}), month: "long", year: "numeric" },
  );
const dates = (id) =>
  library.dates
    .filter((d) => !d.archived && (!id || d.pieceIds?.includes(id)))
    .sort((a, b) => a.month.localeCompare(b.month));
const projects = (p) =>
  Object.values(library.projects).filter((d) => d.piece === p);
const draftKey = () => JSON.stringify(["studio-v1", doc.piece, doc.movement]);
const storeDraft = () =>
  localStorage.setItem(
    draftKey(),
    JSON.stringify({ revision: doc.revision, state: doc.state }),
  );
let noticeTimer;
function tell(message = "", error = false, retry) {
  clearTimeout(noticeTimer);
  retryFn = retry;
  const n = $("notice");
  n.hidden = !message;
  n.className = error ? "error" : "";
  n.innerHTML =
    esc(message) +
    (retry ? btn("retry", "Retry") : "") +
    (message
      ? btn("clear", "×", "plain", "", 'aria-label="Close message"')
      : "");
  if (message && !error)
    noticeTimer = setTimeout(() => {
      n.hidden = true;
    }, 4500);
}
function fail(e, fn) {
  if (e.name === "AbortError") return;
  if (modal.open) {
    $("dialogError").textContent = e.message;
    return;
  }
  tell(e.message, true, fn);
}
function dialog(title, body, button, fn) {
  modal.innerHTML = `<form><div class="row"><h2>${esc(title)}</h2>${btn("close", "×", "plain close", "", 'aria-label="Close"')}</div>${body}<span id="dialogError" role="alert"></span>${button ? `<button class="primary">${esc(button)}</button>` : ""}</form>`;
  modal.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    if (!fn) return;
    const b = e.submitter;
    if (b) b.disabled = true;
    try {
      await fn();
      modal.close();
    } catch (e) {
      fail(e);
    } finally {
      if (b) b.disabled = false;
    }
  };
  if (!modal.open) modal.showModal();
}
let saving = Promise.resolve();
function save(message = "Saved") {
  const d = doc;
  if (conflict)
    return Promise.reject(
      Error("Resolve the unsaved local draft before editing."),
    );
  storeDraft();
  dirty = true;
  const snapshot = JSON.stringify(d.state);
  const run = async () => {
    const result = await api(endpoint("save"), {
      piece: d.piece,
      movement: d.movement,
      revision: d.revision,
      state: JSON.parse(snapshot),
    });
    d.revision = result.revision;
    d.updated = result.updated;
    if (d !== doc) return;
    if (JSON.stringify(d.state) === snapshot) {
      localStorage.removeItem(draftKey());
      dirty = false;
    } else storeDraft();
    tell(message);
  };
  saving = saving.then(run, run);
  return saving;
}
async function loadIndex() {
  library = await api(endpoint("index"));
  if (!library.pianos.includes(piano)) piano = "";
}
function shell(name) {
  view = name;
  document
    .querySelectorAll("nav button")
    .forEach((b) =>
      b.setAttribute("aria-current", b.dataset.act === name ? "page" : "false"),
    );
  $("player").hidden = true;
  document.body.className = name;
  $("helpPopover").hidden = true;
  window.scrollTo(0, 0);
}
function ordered() {
  return library.pieces
    .filter(active)
    .sort((a, b) =>
      (dates(a.id)[0]?.month || "z").localeCompare(
        dates(b.id)[0]?.month || "z",
      ),
    );
}
function pieceInfo(p) {
  const sep =
    p.composer || !p.title.includes(" — ") ? [p.title] : p.title.split(" — ");
  return [p.composer || (sep.length > 1 ? sep[0] : ""), sep.at(-1)];
}
function book(p) {
  const [author, name] = pieceInfo(p),
    files = [
      ...new Map(
        projects(p.id)
          .flatMap((x) => x.files || [])
          .map((x) => [x.id, x.format]),
      ).values(),
    ],
    count = files.filter((x) => x === "pdf" || x === "engraved").length,
    rolls = files.filter((x) => x === "roll").length,
    recordings = files.filter((x) => x === "audio").length;
  const details = [
    author,
    p.movements?.length ? `${p.movements.length} movements` : "",
    count ? `${count} score${count > 1 ? "s" : ""}` : "",
    rolls ? `${rolls} MIDI${rolls === 1 ? "" : " files"}` : "",
    recordings ? `${recordings} recording${recordings === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return `<article class="book" data-search="${esc(p.title + " " + author)}">
 <button class="openbook" data-act="open" data-id="${esc(p.id)}"><span><strong>${esc(name)}</strong><small>${esc(details.join("   ·   ") || "Whole work")}</small></span><span class="dates">${dates(
   p.id,
 )
   .map((d) => esc(dateText(d)))
   .join("<br>")}</span></button>
 ${btn("open", files.length ? "Open studio" : "Open", "secondary", p.id)}${btn("edit", "•••", "plain", p.id, `aria-label="Edit ${esc(name)}"`)}</article>`;
}
function recentProject() {
  const lastVisit = JSON.parse(localStorage.getItem("studio-last") || "[]");
  return (
    projects(lastVisit[0]).find(
      (x) =>
        x.movement === lastVisit[1] && byId(x.piece) && active(byId(x.piece)),
    ) ||
    Object.values(library.projects)
      .filter(
        (x) =>
          byId(x.piece) &&
          active(byId(x.piece)) &&
          x.assets.some((a) => ["roll", "engraved"].includes(a)),
      )
      .sort((a, b) => b.updated.localeCompare(a.updated))[0]
  );
}
async function home() {
  await loadIndex();
  shell("library");
  const pieces = ordered(),
    retired = library.pieces.filter((p) => !active(p));
  const recent = recentProject();
  main.innerHTML = `<div class="row heading"><h1>Library</h1><div>${btn("add", "+  Add piece", "primary")}</div></div>
 ${recent ? `<button class="resume" data-act="open" data-id="${esc(recent.piece)}" data-movement="${esc(recent.movement)}"><span><small>CONTINUE IN STUDIO</small><strong>${esc(byId(recent.piece).short || byId(recent.piece).title)}</strong></span>${pianoArt()}<span class="arrow">→</span></button>` : ""}
 <div class="row tools"><h2>Current programme</h2>${btn("dates", "Performances", "plain")}</div>
 ${pieces.length > 6 ? '<input type="search" id="search" placeholder="Find a piece or composer" aria-label="Find piece">' : ""}
 <section class="list">${pieces.map(book).join("") || "<p>Add a piece to start your library.</p>"}</section>
 <div class="row tools">${retired.length ? btn("archive", "Archive (" + retired.length + ")", "plain") : ""}${btn("journal", "Practice history", "plain")}</div>`;
}
function pianoArt() {
  return `<svg viewBox="0 0 400 100" aria-hidden="true">${Array.from({ length: 24 }, (_, i) => `<rect x="${i * 17}" y="-8" width="16" height="102" rx="2" fill="white" stroke="#ccd8f4"/>${[2, 6].includes(i % 7) ? "" : `<rect x="${i * 17 + 11}" y="-6" width="10" height="67" rx="1" fill="#315fd0"/>`}`).join("")}</svg>`;
}
function editPiece(p) {
  const [composer, title] = p ? pieceInfo(p) : ["", ""];
  dialog(
    p ? "Edit piece" : "Add piece",
    field("title", "Title", title, "text", 'required maxlength="250"') +
      field("composer", "Composer", composer) +
      `<label>Movements, one per line<textarea id="moves" rows="4">${esc(p?.movements?.map((m) => m.title).join("\n"))}</textarea></label>${p ? btn("retire", "Archive piece", "plain", p.id) : ""}`,
    "Save piece",
    async () => {
      const names = $("moves")
        .value.split("\n")
        .map((t) => t.trim())
        .filter(Boolean);
      const prior = p?.movements || [];
      if (new Set(names).size !== names.length)
        throw Error("Give each movement a unique name.");
      const movements = names.map((title, i) => ({
        title,
        id:
          prior.find((m) => m.title === title)?.id ||
          (!names.includes(prior[i]?.title) ? prior[i]?.id : undefined),
      }));
      const change = {
        action: "save",
        id: p?.id || uid(),
        existing: !!p,
        requestId: uid(),
        expectedRevision: p?.revision || 0,
        title: $("title").value,
        composer: $("composer").value,
        movements,
      };
      await api("/api/preferences", { repertoire: change });
      await home();
    },
  );
}
function dateDialog(id) {
  const d = dates().find((x) => x.id === id);
  dialog(
    d ? "Edit performance" : "New performance",
    field("label", "Performance", d?.label, "text", "required") +
      field("month", "Planning month", d?.month, "month", "required") +
      field("window", "Window, if approximate", d?.windowLabel) +
      field("date", "Exact date, if confirmed", d?.date, "date") +
      `<fieldset><legend>Programme</legend>${ordered()
        .map(
          (p) =>
            `<label class="check"><input type="checkbox" name="work" value="${esc(p.id)}" ${d?.pieceIds.includes(p.id) ? "checked" : ""}>${esc(p.short || p.title)}</label>`,
        )
        .join("")}</fieldset>`,
    "Save performance",
    async () => {
      const ids = [...modal.querySelectorAll("[name=work]:checked")].map(
        (e) => e.value,
      );
      if (!ids.length) throw Error("Choose at least one work.");
      await api("/api/preferences", {
        performance: {
          id: d?.id || uid(),
          revision: d?.revision || 0,
          requestId: uid(),
          priority: d?.priority || "medium",
          label: $("label").value,
          month: $("month").value,
          date: $("date").value || null,
          windowLabel: $("window").value,
          pieceIds: ids,
          movementIdsByPiece: Object.fromEntries(
            Object.entries(d?.movementIdsByPiece || {}).filter(([k]) =>
              ids.includes(k),
            ),
          ),
        },
      });
      await home();
    },
  );
}
async function openWork(id, movement, where = "studio") {
  if (!library) await loadIndex();
  const p = byId(id);
  if (!p || !active(p)) return home();
  const mv =
    movement ??
    (
      projects(id).find((a) => !a.movement) ||
      projects(id).sort((a, b) => b.updated.localeCompare(a.updated))[0]
    )?.movement ??
    "";
  const [d, whole] = await Promise.all([
    api(endpoint("project", { piece: id, movement: mv })),
    mv ? api(endpoint("project", { piece: id })) : null,
  ]);
  sharedClips = whole?.state.clips || {};
  shared = whole?.assets.filter((a) => a.role === "reference") || [];
  piece = p;
  doc = d;
  conflict = false;
  dirty = false;
  const local = JSON.parse(localStorage.getItem(draftKey()) || "null");
  if (local && local.revision === d.revision) {
    doc.state = local.state;
    dirty = true;
    tell("Unsaved changes recovered.", true, () => save());
  } else if (local) {
    conflict = true;
    dialog(
      "A newer version is available",
      "<p>Your local draft has been kept. Download it before continuing with the version saved on the PC.</p>" +
        btn("draft", "Download my draft"),
      "Use saved version",
      async () => {
        localStorage.removeItem(draftKey());
        conflict = false;
        render();
      },
    );
  }
  const s = state();
  s.sheets ??= {};
  s.ideas ??= [];
  s.clips ??= {};
  localStorage.setItem("studio-last", JSON.stringify([id, mv]));
  tool = "shape";
  choice = "";
  blind = null;
  pen = "select";
  params = neutral();
  staff = 0;
  zoom = 1;
  const pos = JSON.parse(localStorage.getItem(draftKey() + "position") || "{}");
  await loadScore(pos.score || s.score);
  if (asset && asset.id === pos.score) {
    page = clamp(pos.page, 1, map.pages);
    if (map.format === "pdf") readSketch();
    if (editable()) {
      first = clamp(pos.first, 0, map.bars.length - 1);
      last = clamp(pos.last, first, map.bars.length - 1);
      const [a, b] = segment(map, first, last);
      trim = pos.trim && pos.trim[0] >= a && pos.trim[1] <= b ? pos.trim : null;
    }
    choice = pos.choice;
  }
  if (where === "practice") {
    const pinned = state().ideas.find((i) => i.id === state().pin);
    if (pinned) await jumpIdea(pinned);
  }
  shell(where);
  render();
}
async function loadScore(id, report) {
  trim = null;
  review = false;
  const a = scores().find((x) => x.id === id) || scores().at(-1);
  const m = a?.ref
    ? estimateMap(
        report ||
          (await api(endpoint("analysis", { id: a.ref, profile: a.profile }))),
      )
    : a && (await api(endpoint("map", { id: a.id })));
  asset = a;
  map = m;
  selection = [];
  page = 1;
  first = 0;
  last = 0;
  const sheet = layer();
  if (m?.notes) {
    first = clamp(sheet.first || 0, 0, m.bars.length - 1);
    last = clamp(
      sheet.last ?? (m.format === "roll" ? first : first + 3),
      first,
      m.bars.length - 1,
    );
    page = m.notes.find((n) => n.bar >= first)?.page || 1;
    trim = sheet.trim || null;
  } else if (m) {
    page = clamp(sheet.page || 1, 1, m.pages);
    readSketch();
  }
}
function titlebar() {
  const [author, title] = pieceInfo(piece);
  return `<div class="row worktitle"><div><small>${esc(author || "My library")}</small><h1>${esc(title)}</h1></div><div class="inline">
 ${piece.movements?.length ? select("movement", [["", "Whole work"], ...piece.movements.map((m) => [m.id, m.title])], doc.movement, "Movement") : ""}
 ${btn("import", "Add files", "secondary")}${view === "studio" ? btn("practice", "Practise", "primary") : btn("studio", "Open studio", "primary")}</div></div>`;
}
function render() {
  if (view === "library") return;
  if ($("left")?.dataset.scope === draftKey() + view) {
    drawSheet();
    panel();
    transport();
    return;
  }
  main.innerHTML =
    titlebar() +
    `<div class="workspace"><div class="left" id="left"></div><aside id="side"></aside></div>`;
  $("left").dataset.scope = draftKey() + view;
  drawSheet();
  panel();
  transport();
}
function scoreTabs() {
  const files = scores();
  if (files.length < 2) return "";
  return (
    '<div class="scoreTabs">' +
    files
      .map((a, i) =>
        btn(
          "sheet",
          a.ref
            ? a.name
            : a.format === "pdf"
              ? "Score"
              : a.format === "roll"
                ? "Performance MIDI"
                : "Notation",
          asset?.id === a.id ? "tinted" : "plain",
          a.id,
          'title="' + esc(a.name) + '"',
        ),
      )
      .join("") +
    "</div>"
  );
}
function drawSheet() {
  const p = $("left");
  const old = $("sheetScroll"),
    key = asset?.id + ":" + page;
  const same = old?.dataset.source === key;
  const y = same ? old.scrollTop / old.scrollWidth : 0,
    x = same ? old.scrollLeft / old.scrollWidth : 0;
  if (!asset) {
    p.innerHTML = `<section class="empty">${pianoArt()}<h2>Bring in your score</h2><p>Mark up a PDF, shape a MusicXML score or edit a MIDI performance.</p>${btn("import", "Add score", "primary")}${audio().length ? btn("compare", "Listen to recordings", "plain") : ""}</section>`;
    return;
  }
  const label = map.format === "roll" ? "Section" : "Bar";
  const opts = editable() ? map.bars.map((b, i) => [i, b.label]) : [];
  p.innerHTML = `${scoreTabs()}<div class="bar"><div class="inline">${btn("prev", "‹", "plain", "", 'aria-label="Previous page"')}<span>${map.format === "roll" ? "View" : "Page"} ${select(
    "page",
    Array.from({ length: map.pages }, (_, i) => [i + 1, i + 1]),
    page,
    "Page number",
  )} / ${map.pages}</span>${btn("next", "›", "plain", "", 'aria-label="Next page"')}</div>
 ${
   editable() && map.format !== "pdf"
     ? `<div class="inline">${label} ${select("from", opts, first, "Start " + label)} to ${select(
         "to",
         opts.map(([k, v]) => [
           k,
           map.format === "roll"
             ? Math.min(map.duration, (k + 1) * 10).toFixed(1) + " s"
             : v,
         ]),
         last,
         "End " + label,
       )}</div>`
     : ""
 }
 <div class="inline">${btn("smaller", "−", "plain", "", 'aria-label="Zoom out"')}${btn("larger", "+", "plain", "", 'aria-label="Zoom in"')}${btn("files", "•••", "plain", "", 'aria-label="Score and print options"')}</div></div>
 ${proposed() ? `<section class="review"><b>Suggested fingerings · page ${page}</b>${proposed().note ? `<p>${esc(proposed().note)}</p>` : ""}<div class="inline">${btn("previewDigits", review ? "Show original" : "Preview", "secondary")}${review ? btn("keepDigits", "Accept", "primary") : ""}${btn("rejectDigits", "Discard", "plain")}</div></section>` : ""}
 <div id="sheetScroll"><div id="sheet" style="width:${zoom * 100}%;">${sheetMarkup(page)}</div></div>
 <div class="inline sheetfoot">${editable() ? btn("limits", "Fine loop", trim ? "tinted" : "plain") : ""}${btn("mark", "Annotate", tool === "mark" ? "tinted" : "plain")}${btn("ink", showInk ? "Hide marks" : "Show marks", "plain")}${selection.length ? btn("unselect", "Clear " + selection.length + " selected", "plain") : ""}
 ${help("Select notes to edit their voicing, onset or length. Timing and pedal apply to the entire passage. Use Annotate to write on the score.", "Working with this page")}</div>`;
  const sc = $("sheetScroll");
  sc.dataset.source = key;
  const img = sc.querySelector("img");
  const restore = () => {
    sc.scrollLeft = x * sc.scrollWidth;
    sc.scrollTop = y * sc.scrollWidth;
  };
  if (img && !img.complete)
    img.addEventListener("load", restore, { once: true });
  else restore();
  if (img)
    img.onerror = () =>
      tell("Could not load this score page.", true, drawSheet);
  bindSheet();
}
function proposed() {
  return layer().suggestions?.[page];
}
function pageMarks(pg) {
  const all = layer().marks.filter((m) => m.page === pg);
  if (!review || pg !== page || !proposed()) return all;
  const { originals, digits } = proposed();
  const before = originals.map((m) => JSON.stringify(m));
  return [
    ...all.filter((m) => {
      const i = before.indexOf(JSON.stringify(m));
      if (i < 0) return true;
      before.splice(i, 1);
      return false;
    }),
    ...digits,
  ];
}
function sheetMarkup(pg) {
  let contents;
  if (map.format === "roll") {
    const keys = map.notes.filter((n) => n.page === pg).map((n) => n.key);
    const low = Math.min(...keys, 55) - 2,
      high = Math.max(...keys, 72) + 2;
    contents = `<svg class="roll" viewBox="0 0 960 480" role="img" aria-label="Performed notes by pitch and time">${Array.from(
      { length: high - low + 1 },
      (_, i) => {
        const k = high - i,
          y = 26 + (i * 420) / (high - low);
        return `<path d="M40 ${y}H955" stroke="${k % 12 === 0 ? "#cdd6e6" : "#f1f4f9"}"/>${k % 12 === 0 ? `<text x="8" y="${y + 4}" font-size="13">${keyName(k)}</text>` : ""}`;
      },
    ).join(
      "",
    )}${Array.from({ length: 10 }, (_, i) => `<text x="${46 + 90 * i}" y="470" font-size="13">${(pg - 1) * 10 + i}s</text>`).join("")}
 ${map.notes
   .map((n, id) => {
     if (n.page !== pg) return "";
     const x = 46 + (n.t % 10) * 90,
       y = 26 + ((high - n.key) * 420) / (high - low);
     n.x = (x + 3) / 960;
     n.y = y / 480;
     return `<rect data-note="${id}" x="${x}" y="${y - 4}" rx="3" width="${Math.max(6, Math.min(956 - x, (n.end - n.t) * 90))}" height="8" opacity="${0.36 + n.v / 195}" fill="${selection.includes(id) ? "#163681" : "#315fd0"}"/>`;
   })
   .join("")}</svg>`;
  } else
    contents = `<img draggable="false" alt="Score page ${pg}" src="${endpoint("page", { id: asset.id, page: pg })}">`;
  const dots = (map.notes || [])
    .map((n, i) =>
      n.page === pg && n.x != null
        ? `<span class="key ${selection.includes(i) ? "selected" : n.bar >= first && n.bar <= last && (!trim || (n.t >= trim[0] && n.t < trim[1])) ? "included" : ""}" data-note="${i}" style="left:${n.x * 100}%;top:${n.y * 100}%"></span>`
        : "",
    )
    .join("");
  const marks = showInk
    ? pageMarks(pg)
        .map((m) =>
          m.points
            ? `<svg class="ink" viewBox="0 0 1000 1000" preserveAspectRatio="none"><polyline points="${esc(m.points)}" stroke="#315fd0" fill="none" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`
            : `<span class="mark ${m.finger ? "digit" : ""}" style="left:${Number(m.x) * 100}%;top:${Number(m.y) * 100}%">${esc(m.text)}</span>`,
        )
        .join("")
    : "";
  return contents + dots + marks;
}
function bindSheet() {
  const sheet = $("sheet");
  sheet.classList.toggle("writing", pen === "draw");
  let points, line;
  const pos = (e) => {
    const r = sheet.getBoundingClientRect();
    return [
      clamp((e.clientX - r.left) / r.width, 0, 1),
      clamp((e.clientY - r.top) / r.height, 0, 1),
    ];
  };
  sheet.onpointerdown = (e) => {
    if (review) return;
    if (pen !== "draw") return;
    sheet.setPointerCapture(e.pointerId);
    points = [];
    sheet.insertAdjacentHTML(
      "beforeend",
      '<svg class="ink" viewBox="0 0 1000 1000" preserveAspectRatio="none"><polyline stroke="#315fd0" stroke-width="2" vector-effect="non-scaling-stroke" fill="none"/></svg>',
    );
    line = sheet.lastElementChild.firstElementChild;
  };
  sheet.onpointermove = (e) => {
    if (!points) return;
    points.push(
      pos(e)
        .map((v) => Math.round(v * 1000))
        .join(","),
    );
    line.setAttribute("points", points.join(" "));
  };
  sheet.onpointerup = async () => {
    if (!points) return;
    if (points.length > 1) {
      layer().marks.push({ page, points: points.join(" ") });
      save().catch((e) => fail(e, () => save()));
    }
    points = null;
  };
  sheet.onpointercancel = () => {
    points = null;
    line?.remove();
  };
  sheet.onclick = (e) => {
    if (review)
      return tell("Accept the preview or show the original to keep marking.");
    if (pen === "draw") return;
    const [x, y] = pos(e);
    if (pen === "pitch") return noteDialog(x, y);
    if (pen === "finger" || pen === "text") {
      const finger = pen === "finger",
        value = $("markText").value.trim();
      if (!value || (finger && !/^[1-5](?:[-–][1-5])?$/.test(value)))
        return tell(
          finger
            ? "Choose a finger from 1 to 5, or a substitution such as 3–4."
            : "Enter the text first.",
          true,
        );
      layer().marks.push({ page, x, y, text: value, finger });
      showInk = true;
      drawSheet();
      save().catch((e) => fail(e, () => save()));
      return;
    }
    if (!editable()) return;
    const r = sheet.getBoundingClientRect();
    let idx = e.target.dataset.note,
      distance = 19;
    if (idx == null)
      map.notes.forEach((n, i) => {
        if (n.page !== page || n.x == null) return;
        const d = Math.hypot((n.x - x) * r.width, (n.y - y) * r.height);
        if (d < distance) {
          distance = d;
          idx = i;
        }
      });
    if (idx == null) return;
    halt();
    choice = "mine";
    blind = null;
    idx = Number(idx);
    const n = map.notes[idx];
    if (
      pending() &&
      (n.bar < first ||
        n.bar > last ||
        (trim && (n.t < trim[0] || n.t >= trim[1])))
    ) {
      return tell(
        "Apply or reset the current preview before changing passages.",
        true,
      );
    }
    if (n.bar < first || n.bar > last) {
      first = last = n.bar;
      selection = [];
      trim = null;
    }
    if (trim && (n.t < trim[0] || n.t >= trim[1])) {
      trim = null;
      selection = [];
    }
    selection = selection.includes(idx)
      ? selection.filter((i) => i !== idx)
      : [...selection, idx];
    staff = 0;
    tool = "shape";
    mode = "voicing";
    if ($("from")) {
      $("from").value = first;
      $("to").value = last;
    }
    drawSheet();
    panel();
    transport();
  };
}

function range(k, title, min, max, unit) {
  return `<label class="range"><span>${title}</span><output id="out-${k}">${params[k] === -1 && k === "pedal" ? "As played" : params[k] + unit}</output><input type="range" data-param="${k}" data-unit="${unit}" value="${params[k]}" min="${min}" max="${max}"></label>`;
}
function span() {
  return trim || segment(map, first, last);
}
function limits() {
  const [a, b] = segment(map, first, last);
  const [x, y] = span();
  dialog(
    "Fine loop",
    `<p>Set the start and end on the source clock, from ${a.toFixed(2)} to ${b.toFixed(2)} seconds.</p>` +
      field(
        "lo",
        "Start, seconds",
        x,
        "number",
        'min="0" step="any" required',
      ) +
      field("hi", "End, seconds", y, "number", 'min="0" step="any" required') +
      btn("whole", "Use full selection", "plain"),
    "Set passage",
    async () => {
      const a1 = +$("lo").value,
        b1 = +$("hi").value;
      if (a1 < a - 0.0001 || b1 > b + 0.0001 || b1 - a1 < 0.08)
        throw Error("Choose at least 0.08 seconds inside the selection.");
      trim = [a1, b1];
      selection = [];
      render();
    },
  );
}
function passage() {
  if (trim) return trim.map((t) => +t.toFixed(2) + " s").join(" – ");

  if (map?.format === "pdf") return "Page " + page;
  if (!editable()) return map ? "Page " + page : "Whole work";
  const [a, b] = span();
  return map.format === "roll"
    ? time(a) + " – " + time(b)
    : first === last
      ? "Bar " + map.bars[first].label
      : "Bars " + map.bars[first].label + "–" + map.bars[last].label;
}
function panel() {
  const side = $("side");
  if (view === "practice") {
    practicePanel();
    return;
  }
  const current = performanceLayer();
  let content = "";
  if (tool === "shape" && editable()) {
    const title =
      selection.length === 1
        ? noteName(map.notes[selection[0]]) + " selected"
        : selection.length
          ? selection.length + " notes selected"
          : passage();
    const staffs = [...new Set(map.notes.map((n) => n.staff))];
    content = `<div class="row"><h2>${esc(title)}</h2>${help("Play to audition your changes. Apply adds them to this reading. Save a version to keep a separate copy.", "Saving a reading")}</div>
 ${selection.length ? btn("noteLoop", "Loop from selected notes", "secondary") : map.format === "pdf" ? `<small>${esc(current.label || "Entered notes")} · ${current.bpm} bpm</small>` : ""}
 <div class="switches">${["timing", "voicing", "pedal"].map((t) => btn("mode", t[0].toUpperCase() + t.slice(1), mode === t ? "tinted" : "plain", t)).join("")}</div>`;
    if (mode === "timing")
      content += `<div class="row"><b>Rubato</b>${help("Drag up to move on or down to linger. Five points change local speed by up to 35% across the passage.", "Draw rubato")}</div>
 <svg id="curve" role="img" aria-label="Rubato curve" viewBox="0 0 300 114"></svg>
 <div class="curve-points">${params.curve.map((v, i) => `<label><input type="number" aria-label="Speed change at point ${i + 1} in percent" data-point="${i}" min="-35" max="35" value="${v}">%</label>`).join("")}</div>
 ${range("tempo", "Overall speed", 40, 160, "%")}`;
    if (mode === "voicing")
      content += `<div class="row">${selection.length ? "Selected notes" : select("staff", [[0, "All notes"], ...staffs.map((k) => [k, map.format === "pdf" ? (k === 1 ? "Right hand" : "Left hand") : (map.format === "roll" ? "Channel " : "Staff ") + k])], staff, "Edit scope")}${help("Touch changes MIDI velocity, from 1 to 127. Top voice lifts the highest note of each chord and eases the others. Positive spread plays bass first.", "Voicing and touch")}</div>
 ${range("level", "Touch", -45, 45, " steps")}${range("swell", "Change towards end", -40, 40, " steps")}${range("voice", "Top voice", -30, 30, " steps")}
 <details><summary>Attack & release</summary>${range("delay", "Placement", -120, 160, " ms")}${range("spread", "Chord spread", -120, 160, " ms")}${range("length", "Key length", 20, 180, "%")}</details>`;
    if (mode === "pedal")
      content += `<p>${map.pedal.length ? "Original pedal data available." : "This score has no performed pedal data."}</p>${range("pedal", "Sustain depth", -1, 100, "%")}${range("catch", "Delay after start", 0, 800, " ms")}<p class="muted">Depth holds for this passage. Select a shorter span to change it again.</p>`;
    content += `<div class="inline">${btn("reset", "Reset", "plain")}${btn("undo", "Undo", "plain", "", current.edits.length ? "" : "disabled")}${btn("apply", "Apply", "primary")}</div>
 <div class="row section"><b>My reading</b>${btn("version", "Save version", "secondary")}</div>
 ${current.versions.map((v) => `<div class="row">${btn("audition", "▶ " + v.name, choice === v.id ? "track tinted" : "track", v.id)}${btn("restore", "Use", "plain", v.id)}</div>`).join("")}`;
  } else if (tool === "mark" && asset) {
    content = `<h2>On the page</h2><div class="switches">${[
      ["select", "Move"],
      ["finger", "Finger"],
      ["text", "Text"],
      ["draw", "Draw"],
    ]
      .map(([id, t]) => btn("pen", t, id === pen ? "tinted" : "plain", id))
      .join("")}</div>
 ${pen === "finger" ? `<div class="inline">${[1, 2, 3, 4, 5].map((n) => btn("digit", n, "secondary", n)).join("")}</div>` : ""}
 ${map.format === "pdf" ? btn("pen", "Enter playable notes", pen === "pitch" ? "tinted" : "secondary", "pitch") : ""}
 ${pen === "pitch" ? sketchTools() : ["finger", "text"].includes(pen) ? field("markText", pen === "finger" ? "Finger or substitution" : "Write a marking", pen === "finger" ? "1" : "", "text", 'maxlength="160"') + "<p>Tap the score to place it.</p>" : pen === "draw" ? "<p>Draw directly on the page. Choose Move to scroll again.</p>" : "<p>Hide marks to see the original edition.</p>"}
 <div class="inline">${btn("undoMark", "Undo mark", "secondary") + btn("print", "Print score", "plain")}</div>`;
  } else if (tool === "ideas") {
    content = `<h2>Sketchbook</h2>${field("question", "Musical question or title", "", "text", 'placeholder="Where should I breathe?"')}<label>What to try<textarea id="idea" placeholder="Let the bass carry on while the melody waits." rows="3"></textarea></label>
 ${btn("idea", "Save idea with passage", "primary")}${ideas()}`;
  } else if (tool === "compare") {
    content = comparison();
  } else {
    content = `<h2>${asset ? "Your edition" : "Start a reading"}</h2><p>${asset ? "Tap Mark to write fingerings or enter playable notes on this page." : "Add a score or recording, or save a musical idea for later."}</p>${asset ? btn("mark", "Mark the score", "primary") : btn("ideas", "Write an idea", "primary")}${audio().length ? btn("compare", "Compare recordings", "plain") : ""}`;
  }
  const tabs = [
    ["shape", "Shape"],
    ["compare", "Listen"],
    ["ideas", "Ideas"],
    ["mark", "Mark"],
  ];
  side.innerHTML = `<div class="tabs">${tabs.map(([id, name]) => btn(id, name, tool === id ? "chosen" : "plain")).join("")}</div><div class="inside">${content}</div>`;
  if ($("curve")) bindCurve();
  if (tool === "compare" && !blind)
    for (const button of side.querySelectorAll('[data-act="study"]')) {
      const id = button.dataset.id,
        profile = clipInfo(id).profile || "solo";
      api(endpoint("analysis-status", { id, profile, read: uid() }))
        .then((s) => {
          button.textContent =
            s.status === "ready"
              ? "Study"
              : s.status === "running"
                ? "Progress"
                : "Analyse";
        })
        .catch(() => {});
    }
  if ($("idea"))
    for (const id of ["idea", "question"]) {
      const field = $(id),
        key = draftKey() + id;
      field.value = localStorage.getItem(key) || "";
      field.oninput = () => localStorage.setItem(key, field.value);
    }
}
function bindCurve() {
  const el = $("curve");
  function update() {
    const pts = params.curve.map((v, i) => [10 + 70 * i, 57 - 1.35 * v]);
    el.innerHTML = `<path d="M10 10H290 M10 104H290 M10 57H290" stroke="#dae2ef"/><path d="M10 57 L${pts.map((p) => p.join(" ")).join(" L")} V57 Z" fill="#edf2ff"/><polyline points="${pts.map((p) => p.join(",")).join(" ")}" fill="none" stroke="#315fd0" stroke-width="2.5"/>${pts.map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="5" fill="white" stroke="#315fd0" stroke-width="2"/>`).join("")}`;
  }
  let drag = false;
  const change = (e) => {
    if (!drag) return;
    if (choice !== "mine") {
      choice = "mine";
      transport();
    }
    const r = el.getBoundingClientRect(),
      i = clamp(
        Math.round((((e.clientX - r.left) / r.width) * 300 - 10) / 70),
        0,
        4,
      );
    params.curve[i] = clamp(
      Math.round(((0.5 - (e.clientY - r.top) / r.height) * 114) / 1.35),
      -35,
      35,
    );
    document.querySelector('[data-point="' + i + '"]').value = params.curve[i];
    update();
  };
  el.onpointerdown = (e) => {
    halt();
    drag = true;
    el.setPointerCapture(e.pointerId);
    change(e);
  };
  el.onpointermove = change;
  el.onpointercancel = el.onpointerup = () => (drag = false);
  el.parentElement.querySelectorAll("[data-point]").forEach(
    (e) =>
      (e.onchange = () => {
        halt();
        choice = "mine";
        transport();
        params.curve[e.dataset.point] = clamp(+e.value, -35, 35);
        e.value = params.curve[e.dataset.point];
        update();
      }),
  );
  update();
}

const pending = () => JSON.stringify(params) !== JSON.stringify(neutral());
function edits() {
  if (!pending() || !editable()) return performanceLayer().edits;
  const [start, stop] = span();
  return [
    ...performanceLayer().edits,
    { ...structuredClone(params), ids: [...selection], staff, start, stop },
  ];
}
function commitEdits() {
  const sheet = layer();
  if (editable()) {
    performanceLayer().edits = edits();
    sheet.first = first;
    sheet.last = last;
  }
  sheet.page = page;
  sheet.trim = trim;
  params = neutral();
}
function versions() {
  const rows = editable()
    ? [
        {
          id: "base",
          name: asset?.ref
            ? "Estimated notes"
            : map.format === "roll"
              ? "Imported performance"
              : "Score timing",
          edits: [],
        },
        { id: "mine", name: "My reading", edits: edits() },
        ...performanceLayer().versions,
      ]
    : [];
  return [
    ...rows,
    ...audio().map((a) => ({
      ...a,
      name: clipInfo(a.id).title || a.name,
    })),
  ];
}
function ideas() {
  return (
    state()
      .ideas.map(
        (i) =>
          `<article class="idea"><small>${esc(i.where)}</small><h3>${esc(i.title)}</h3><p>${esc(i.text)}</p><div class="inline">${btn("useIdea", "Open idea", "plain", i.id)}${btn("pin", state().pin === i.id ? "Unpin" : "Practise this", "secondary", i.id)}</div></article>`,
      )
      .join("") || "<p>No ideas here yet.</p>"
  );
}
function comparison() {
  const rows = versions();
  return `<div class="row"><h2>Compare</h2>${btn("blind", blind ? "Reveal" : "Hide names", "plain", "", rows.length < 2 ? "disabled" : "")}</div>
 <p>${esc(passage())}${map?.format === "pdf" && editable() && sketch().label ? " · " + esc(sketch().label) : ""}</p>
 ${(blind || rows).map((r, i) => `<div class="compare"><button class="track ${r.id === choice ? "tinted" : ""}" data-act="audition" data-id="${esc(r.id)}"><span>▶</span>${blind ? "Reading " + String.fromCharCode(65 + i) : esc(r.name)}</button>${r.role && !blind ? `<div class="trackActions">${library.analysis ? btn("study", "Study", "tinted", r.id) : ""}${btn("align", "Set cue", "plain", r.id)}</div>` : ""}</div>`).join("")}
 ${
   !blind
     ? requests()
         .map((r, i) => btn("wanted", "Add " + r.artist, "secondary", i))
         .join("")
     : ""
 }
 ${!blind ? btn("reference", "+ Add reference", "plain") : ""}
 ${!blind && audio().length ? "<small>Set a start and end cue for each recording to compare this passage at its own tempo.</small>" : ""}`;
}
function study(id, startAt) {
  const track = versions().find((v) => v.id === id && v.role);
  if (!track) throw Error("Choose a recording first.");
  const info = clipInfo(id);
  const marker = () => (state().clips[id] ??= {});
  openStudy({
    api,
    endpoint,
    esc,
    help,
    keyName,
    track,
    profile: info.profile || "solo",
    cue: info.movementCue,
    location:
      piece.movements?.find((m) => m.id === doc.movement)?.title ||
      piece.short ||
      piece.title,
    initial:
      startAt ??
      info.cues?.[cueKey()] ??
      (asset?.ref === id ? clip(track) : null),
    link(start, end) {
      const url = new URL(window.location.href);
      url.hash = new URLSearchParams({
        study: doc.piece,
        movement: doc.movement,
        source: id.slice(0, 16),
        at: start.toFixed(3),
        until: end.toFixed(3),
      });
      return url.href;
    },
    beats: info.beats,
    async onProfile(profile) {
      marker().profile = profile;
      await save("Recording type saved");
    },
    async onCue(start, end) {
      const cues = (marker().cues ??= {});
      cues[cueKey()] = { start, end, volume: clip(track).volume ?? 100 };
      choice = id;
      await save("Recording cue saved");
      panel();
      transport();
    },
    async onShape(start, end, report) {
      const studies = (state().studies ??= []);
      const studyId = "study-" + id + "-" + report.profile;
      if (!studies.some((s) => s.id === studyId)) {
        studies.push({
          id: studyId,
          ref: id,
          profile: report.profile,
          format: "roll",
          name: "Estimate · " + track.name.split(" · ")[0],
        });
      }
      await loadScore(studyId, report);
      first = Math.floor(start / 10);
      last = Math.min(map.pages - 1, Math.ceil(end / 10) - 1);
      page = first + 1;
      trim = [start, end];
      Object.assign(layer(), { first, last, trim });
      reset();
      choice = "mine";
      tool = "shape";
      pen = "select";
      blind = null;
      render();
      await save("Ready to shape · choose Listen to compare with the original");
    },
    onClose() {
      if (tool === "compare") panel();
    },
  });
}
function cueKey() {
  return (
    (asset?.id || "blank") +
    ":" +
    (trim
      ? trim.join("s-") + "s"
      : editable() && map.format !== "pdf"
        ? first + "-" + last
        : page)
  );
}
function clip(v) {
  const info = clipInfo(v.id),
    saved = info.cues?.[cueKey()];
  if (saved) return saved;
  if (asset?.ref === v.id) {
    const [start, end] = span();
    return { start, end, volume: 100 };
  }
  if (info.movementCue) return info.movementCue;
  if (!info.primary && !asset?.ref && map?.format === "roll" && v.role) {
    const [start, end] = span();
    return { start, end, volume: 100 };
  }
  return { start: 0, end: null, volume: 100 };
}
function align(v) {
  const c = clip(v);
  dialog(
    "Set recording cue",
    field("clipTitle", "Name", v.name) +
      `<audio controls preload="metadata" id="cueAudio" src="${endpoint("audio", { id: v.id })}"></audio>
 <p>${esc(passage())} · Play the recording and mark each boundary.${c.estimated ? " The movement boundaries are estimates from pauses in the recording." : ""}</p>` +
      field(
        "in",
        "Start, seconds",
        c.start,
        "number",
        'min="0" step="any" required',
      ) +
      btn("cueIn", "Use current time", "plain") +
      field(
        "out",
        "End, seconds (blank for full length)",
        c.end,
        "number",
        'min="0" step="any"',
      ) +
      btn("cueOut", "Use current time", "plain") +
      (doc.movement
        ? `<label class="check"><input id="movementCue" type="checkbox" ${c === state().clips[v.id]?.movementCue ? "checked" : ""}>Use as the default for this movement</label>`
        : "") +
      field(
        "volume",
        "Playback level, %",
        c.volume,
        "number",
        'min="1" max="180" required',
      ),
    "Save cue",
    async () => {
      const start = +$("in").value,
        end = +$("out").value || null;
      if (
        (end && end <= start) ||
        start >= $("cueAudio").duration ||
        (end && end > $("cueAudio").duration + 0.01)
      )
        throw Error("Choose a start before the end, inside the recording.");
      const a = (state().clips[v.id] ??= {});
      a.title = $("clipTitle").value;
      a.cues ??= {};
      const cue = { start, end, volume: +$("volume").value };
      if ($("movementCue")?.checked) {
        a.movementCue = cue;
        delete a.cues[cueKey()];
      } else a.cues[cueKey()] = cue;
      await save();
      panel();
      transport();
    },
  );
  const el = $("cueAudio");
  el.onloadedmetadata = () => {
    if (c.start < el.duration) el.currentTime = c.start;
  };
}
let streamControls = null;
function halt() {
  streamControls = null;
  stop();
  playback = "";
  if ($("play")) {
    $("play").textContent = "▶";
    $("play").setAttribute("aria-label", "Play");
    $("playing").textContent = "";
    $("seek").value = 0;
    if ($("seek").type === "range") $("seek").disabled = true;
  }
  document
    .querySelectorAll(".sounding")
    .forEach((n) => n.classList.remove("sounding"));
}
function remember() {
  if (asset && !blind)
    localStorage.setItem(
      draftKey() + "position",
      JSON.stringify({ score: asset.id, page, first, last, trim, choice }),
    );
}
function transport() {
  const bar = $("player"),
    rows = versions();
  bar.hidden = !rows.length;
  document.body.classList.toggle("hasPlayer", !!rows.length);
  if (!rows.length) {
    remember();
    return;
  }
  if (!rows.some((v) => v.id === choice))
    choice = rows.find((v) => v.id === "mine")?.id || rows[0].id;
  remember();
  bar.innerHTML = `<div class="transport">${btn("play", "▶", "play", "", 'id="play" aria-label="Play"')}<div class="clock"><b>${esc(passage())}</b><small id="playing" role="status"></small></div>
 ${rows.find((v) => v.id === choice)?.role ? '<input type="range" disabled min="0" max="1" step="any" id="seek" aria-label="Seek in recording" value="0">' : '<progress id="seek" max="1" value="0" aria-label="Passage playback"></progress>'}
 ${btn("loop", "Loop", loop ? "tinted" : "plain", "", `aria-pressed="${loop}"`)}
 ${select(
   "choice",
   (blind || rows).map((v, i) => [
     v.id,
     blind ? "Reading " + String.fromCharCode(65 + i) : v.name,
   ]),
   choice,
   "Version to hear",
 )}
 ${editable() && !blind && !rows.find((v) => v.id === choice)?.role ? select("piano", [["", library.samples ? "Quick · Yamaha" : "Synth preview"], ...library.pianos.map((k) => [k, k])], piano, "Piano") : ""}</div>`;
}
async function play(id) {
  halt();
  choice = id || choice;
  transport();
  const v = versions().find((r) => r.id === choice);
  if (!v) return;
  const c = clip(v);
  const music = v.role ? null : perform(map, first, last, v.edits, trim);
  const bank = music ? piano : "";
  playback = "loading";
  $("play").textContent = "■";
  $("play").setAttribute("aria-label", "Stop");
  $("playing").textContent = bank ? "Rendering piano…" : "Loading…";
  let lights = [],
    prev = -1;
  await listen({
    music,
    bank,
    url: v.role ? endpoint("audio", { id: v.id }) : null,
    offset: c.start,
    end: c.end,
    volume: c.volume / 100,
    loop,
    samples: library.samples,
    onReady: (duration, controls) => {
      playback = "playing";
      if (controls) {
        streamControls = controls;
        $("play").textContent = "Ⅱ";
        $("play").setAttribute("aria-label", "Pause");
        $("seek").disabled = false;
      }
    },
    onError: (message) => {
      halt();
      tell(message, true, () => play(choice));
    },
    onEnd: halt,
    onTick: (t, d) => {
      if (!$("seek")) return;
      if (!$("seek").matches(":active")) $("seek").value = t / d;
      if (streamControls)
        $("seek").setAttribute("aria-valuetext", time(t) + " of " + time(d));
      if (Math.floor(t * 24) === prev) return;
      prev = Math.floor(t * 24);
      $("playing").textContent = time(t) + " / " + time(Math.ceil(d));
      if (!music || blind) return;
      const now = music.notes
        .filter((n) => n[0] <= t && n[1] > t)
        .map((n) => n[4]);
      if (now.join() === lights.join()) return;
      lights = now;
      document
        .querySelectorAll(".sounding")
        .forEach((el) => el.classList.remove("sounding"));
      if (now.length && map.notes[now[0]].page !== page && pen === "select") {
        review = false;
        page = map.notes[now[0]].page;
        drawSheet();
      }
      for (const id of now)
        document
          .querySelector('.key[data-note="' + id + '"]')
          ?.classList.add("sounding");
    },
  });
}

function practicePanel() {
  const goal = state().ideas.find(
    (i) =>
      i.id === state().pin &&
      i.score === asset?.id &&
      i.first === first &&
      i.last === last &&
      i.page === page,
  );
  $("side").innerHTML =
    `<section class="inside"><small>AT THE PIANO</small><h2>${esc(goal?.title || passage())}</h2><p>${esc(goal?.text || "Listen to the phrase, then try your own take.")}</p>
 <div class="inline">${btn("record", recorder ? "Stop recording" : "Record a take", "primary") + btn("take", "Import take", "plain")}</div>
 ${audio()
   .filter((v) => v.role === "take")
   .map(
     (a) =>
       `<button class="track" data-act="audition" data-id="${a.id}">▶ ${esc(a.name)}</button>`,
   )
   .join("")}
 ${btn("compare", "Compare takes", "plain")}<div class="section"><h3>Practice note</h3><textarea id="practiceText" aria-label="Practice note" rows="3" placeholder="What held up? What needs another go?"></textarea>${btn("note", "Save note", "secondary")}</div><div class="section" id="agenda">Checking bookings…</div></section>`;
  const box = $("practiceText"),
    key = draftKey() + "practice";
  box.value = localStorage.getItem(key) || "";
  box.oninput = () => localStorage.setItem(key, box.value);
  agenda().catch((e) => {
    if ($("agenda"))
      $("agenda").innerHTML = esc(e.message) + btn("refresh", "Retry", "plain");
  });
}
async function agenda() {
  session = await api("/api/sessions");
  if (!$("agenda")) return;
  const upcoming = session.sessions.filter(
    (s) =>
      !["cancelled", "removed"].includes(s.bookingStatus) &&
      (new Date(s.end) > new Date() ||
        s.blocks?.some((b) => ["active", "paused"].includes(b.status))),
  );
  const dt = (t) =>
    new Date(t).toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Europe/London",
    });
  $("agenda").innerHTML =
    `<div class="row"><h3>Rooms</h3>${btn("refresh", "Refresh", "plain")}</div>
 <small>ASIMUT · ${session.sync?.status === "current" ? "Checked" : "Check availability"} ${session.sync?.observedAt ? new Date(session.sync.observedAt).toLocaleString("en-GB") : ""}</small>
 ${
   upcoming
     .slice(0, 12)
     .map(
       (s) =>
         `<details><summary>${esc(s.date)} · ${dt(s.start)} · ${esc(s.room)}</summary>${s.blocks.map((b) => `<p>${esc(b.title)} · ${b.mins} min<br>${esc(b.status)} ${(b.status === "planned" ? ["start", "skip"] : b.status === "active" ? ["pause", "complete"] : b.status === "paused" ? ["resume", "complete"] : []).map((action) => btn("session", action, "plain", JSON.stringify([s.id, b.id, action]))).join("")}</p>`).join("")}</details>`,
     )
     .join("") || "<p>No upcoming room in the saved plan.</p>"
 }
 <a href="https://lox-pc.tail89d19b.ts.net:10443/" target="_blank" rel="noopener">Open Booker ↗</a>`;
}
async function attach(file, role, request) {
  if (!file || !file.size) throw Error("Choose a file first.");
  const { piece, movement, revision } = doc;
  const previous = audio().map((a) => a.id);
  const url = endpoint("upload", {
    piece,
    movement,
    revision,
    name: file.name,
    role,
  });
  uploading = true;
  try {
    const response = await new Promise((resolve, reject) => {
      const xhr = (controller = new XMLHttpRequest());
      xhr.open("POST", url);
      xhr.setRequestHeader("X-Practice-Room", "studio");
      xhr.upload.onprogress = (e) => {
        $("uploadStatus").textContent =
          e.loaded === e.total
            ? "Preparing file…"
            : "Uploading " + Math.round((e.loaded / e.total) * 100) + "%";
      };
      xhr.onerror = () =>
        reject(Error("Upload interrupted. Retry with the same file."));
      xhr.onabort = () => reject(Error("Upload cancelled."));
      xhr.onload = () => {
        try {
          const result = JSON.parse(xhr.responseText);
          if (xhr.status === 200) resolve(result);
          else reject(Error(result.error));
        } catch {
          reject(Error("Could not open the file. Try again."));
        }
      };
      xhr.send(file);
    });
    doc = response;
    state().sheets ??= {};
    state().ideas ??= [];
    state().clips ??= {};
    const newAsset =
      doc.assets.find((a) => a.id === doc.uploaded) || doc.assets.at(-1);
    delete doc.uploaded;
    if (role === "score") {
      await loadScore(newAsset.id);
      state().score = asset.id;
      reset();
      tool = editable() ? "shape" : "mark";
      await save("Score ready");
    } else {
      tool = "compare";
      choice = newAsset.id;
      if (request && role === "reference") {
        if (previous.includes(choice))
          throw Error(
            "This file is already in Listen. Choose a different recording.",
          );
        state().clips[choice] = {
          ...state().clips[choice],
          primary: true,
          profile: request.kind,
          artist: request.artist,
          title: request.artist + " · " + newAsset.name,
        };
        state().referenceRequests = state().referenceRequests.filter(
          (r) => r.artist !== request.artist,
        );
        await save("Reference ready");
      }
    }
    blind = null;
    pen = "select";
    render();
  } finally {
    uploading = false;
    controller = null;
  }
}
function importDialog(role, request) {
  dialog(
    request
      ? "Add " + request.artist
      : "Add to " + (piece.short || piece.title),
    `<label ${request ? "hidden" : ""}>File type${select(
      "role",
      [
        ["score", "Score or performance MIDI"],
        ["reference", "Reference recording"],
        ["take", "My take"],
      ],
      role,
      "File type",
    )}</label><input id="file" type="file" required aria-label="Choose file"><small>PDF, MusicXML, MXL, MIDI or audio · up to 240 MB</small><div role="status" id="uploadStatus"></div>`,
    "Import",
    () => attach($("file").files[0], $("role").value, request),
  );
}
async function record() {
  if (recorder) {
    recorder.stop();
    return;
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      autoGainControl: false,
      noiseSuppression: false,
    },
  });
  let r;
  try {
    r = recorder = new MediaRecorder(stream);
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    throw e;
  }
  const chunks = [];
  r.ondataavailable = (e) => chunks.push(e.data);
  r.onstop = () => {
    stream.getTracks().forEach((t) => t.stop());
    recorder = null;
    practicePanel();
    const ext = r.mimeType.includes("mp4")
      ? "m4a"
      : r.mimeType.includes("ogg")
        ? "ogg"
        : "webm";
    const file = new File(
      chunks,
      [
        "Take " +
          new Date().toISOString().slice(0, 19).replaceAll(":", "-") +
          "." +
          ext,
      ],
      { type: r.mimeType },
    );
    const url = URL.createObjectURL(file);
    dialog(
      "Review your take",
      `<audio src="${url}" controls></audio><a download="${file.name}" href="${url}">Download recording</a><span id="uploadStatus"></span>`,
      "Keep take",
      () => attach(file, "take"),
    );
    modal.addEventListener("close", () => URL.revokeObjectURL(url), {
      once: true,
    });
  };
  r.start();
  practicePanel();
}
async function printScore(all) {
  if (review)
    throw Error("Accept the fingerings or show the original before printing.");
  const pr = $("print");
  const pages = all
    ? Array.from({ length: map.pages }, (_, i) => i + 1)
    : [page];
  pr.innerHTML = pages
    .map((pg) => `<article>${sheetMarkup(pg)}</article>`)
    .join("");
  for (const img of pr.querySelectorAll("img")) await img.decode();
  try {
    window.print();
  } finally {
    pr.replaceChildren();
  }
}
function showHelp(b) {
  const h = $("helpPopover");
  $("helpText").textContent = b.dataset.id;
  h.hidden = false;
  const r = b.getBoundingClientRect();
  h.style.left = clamp(r.left - 160, 8, innerWidth - h.offsetWidth - 8) + "px";
  h.style.top = clamp(r.bottom + 8, 8, innerHeight - h.offsetHeight - 8) + "px";
}
function reset() {
  params = neutral();
  staff = 0;
  selection = [];
}
function returnToStudio() {
  shell("studio");
  render();
}
async function jumpIdea(i) {
  if (i.score && i.score !== asset?.id) await loadScore(i.score);
  review = false;
  first = i.first;
  last = i.last;
  page = i.page;
  readSketch();
  trim = i.trim || null;
  choice = i.version || "mine";
  reset();
}

async function act(b) {
  const { act: k, id, movement } = b.dataset;
  if (k === "help") return showHelp(b);
  if (k === "clear") return tell();
  if (k === "retry") return retryFn?.();
  if (k === "close") {
    if (uploading) controller.abort();
    else modal.close();
    return;
  }
  if (k === "dismiss") {
    $("helpPopover").hidden = true;
    return;
  }
  if (uploading || loading) return;
  if (
    [
      "library",
      "open",
      "sheet",
      "import",
      "take",
      "reference",
      "wanted",
      "study",
      "useIdea",
      "pin",
      "next",
      "prev",
      "page",
      "limits",
      "noteLoop",
    ].includes(k)
  ) {
    if (dirty) await saving;
    if (pending() && view !== "library") {
      if (
        !confirm(
          "Apply your preview to this reading before moving on? Cancel to stay here.",
        )
      ) {
        if ($("page")) $("page").value = page;
        return;
      }
      commitEdits();
      await save();
    }
  }
  if (recorder && k !== "record")
    return tell("Stop the recording before leaving this take.", true);
  if (k === "play" && streamControls) {
    const pause = playback === "playing";
    if (pause) streamControls.pause();
    else await streamControls.resume();
    if (!streamControls) return;
    playback = pause ? "paused" : "playing";
    $("play").textContent = pause ? "▶" : "Ⅱ";
    $("play").setAttribute("aria-label", pause ? "Resume" : "Pause");
    return;
  }
  if (k === "play") return playback ? halt() : play(choice);
  if (k === "audition") {
    choice = id;
    panel();
    return play(id);
  }
  const follow =
    streamControls &&
    !blind &&
    map?.format === "pdf" &&
    [
      "next",
      "prev",
      "page",
      "larger",
      "smaller",
      "ink",
      "pen",
      "digit",
    ].includes(k);
  if (k === "loop" && streamControls) {
    loop = !loop;
    streamControls.setLoop(loop);
    b.className = loop ? "tinted" : "plain";
    b.setAttribute("aria-pressed", String(loop));
    return;
  }
  if (!follow && !["cueIn", "cueOut"].includes(k)) halt();
  if (k === "library") {
    blind = null;
    return home();
  }
  if (k === "add" || k === "edit") return editPiece(byId(id));
  if (k === "open") return openWork(id, movement);
  if (k === "archive")
    return dialog(
      "Archived works",
      library.pieces
        .filter((p) => !active(p))
        .map(
          (p) =>
            `<div class="row">${esc(p.title)}${btn("unretire", "Restore", "secondary", p.id)}</div>`,
        )
        .join(""),
    );
  if (k === "retire" || k === "unretire") {
    const p = byId(id);
    return dialog(
      k === "retire" ? "Archive this work?" : "Restore this work?",
      `<b>${esc(p.title)}</b><p>Scores, readings and history stay intact. ${k === "retire" ? "The work leaves future plans." : "The work returns to your programme."}</p>`,
      k === "retire" ? "Archive" : "Restore",
      async () => {
        await api("/api/preferences", {
          repertoire: {
            action: k === "retire" ? "archive" : "restore",
            id,
            requestId: uid(),
            expectedRevision: p.revision || 0,
          },
        });
        await home();
      },
    );
  }
  if (k === "dates")
    return dialog(
      "Performances",
      dates()
        .map(
          (d) =>
            `<article class="idea"><div class="row"><b>${esc(d.label)}</b>${btn("date", "Edit", "plain", d.id)}</div><small>${esc(dateText(d))}</small><p>${esc(d.pieceIds?.map((id) => byId(id)?.short || byId(id)?.title).join(" · "))}</p></article>`,
        )
        .join("") + btn("date", "Add performance", "primary"),
    );
  if (k === "date") return dateDialog(id);
  if (k === "journal") {
    const n = await api("/api/notebook");
    return dialog(
      "Practice history",
      (n.notes || [])
        .slice()
        .reverse()
        .map(
          (r) =>
            `<article class="idea"><b>${esc(byId(r.pieceId)?.short || byId(r.pieceId)?.title)}</b><small>${esc(r.bars)}</small><p>${esc(r.text)}</p></article>`,
        )
        .join("") || "<p>Your saved practice notes will appear here.</p>",
    );
  }
  if (k === "settings")
    return dialog(
      "Playback settings",
      `<label>Preview piano${select("bank", [["", library.samples ? "Quick preview · Yamaha" : "Synth preview"], ...library.pianos.map((n) => [n, n])], piano, "Preview piano")}</label><p>Quick preview responds to edits immediately after its samples load. Concert pianos render up to 90 seconds on the PC.</p><small>Yamaha preview uses Salamander Grand Piano v3 by Alexander Holm, CC BY 3.0. Samples are trimmed, repitched and layered. <a href="https://creativecommons.org/licenses/by/3.0/">Licence</a></small>`,
      "Done",
      async () => {
        piano = $("bank").value;
        localStorage.setItem("studio-piano", piano);
        if (view !== "library") transport();
      },
    );
  if (k === "studio" || k === "practice") {
    if (view === "library") {
      const prev = JSON.parse(localStorage.getItem("studio-last") || "[]");
      const recent = recentProject();
      const target =
        byId(prev[0]) && active(byId(prev[0]))
          ? prev
          : [recent?.piece || ordered()[0]?.id, recent?.movement];
      if (!target[0]) return editPiece();
      return openWork(target[0], target[1], k);
    }
    blind = null;
    pen = "select";
    if (k === "practice") {
      const pinned = state().ideas.find((i) => i.id === state().pin);
      if (pinned && !pending()) await jumpIdea(pinned);
    }
    shell(k);
    render();
    return;
  }
  if (k === "draft") {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([localStorage.getItem(draftKey())], {
        type: "application/json",
      }),
    );
    a.download = "Studio draft.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    return;
  }
  if (conflict) throw Error("Resolve the unsaved local draft before editing.");
  if (k === "wanted") return importDialog("reference", requests()[Number(id)]);
  if (k === "study") return study(id);
  if (k === "import" || k === "reference" || k === "take")
    return importDialog(k === "import" ? "score" : k);
  if (k === "files")
    return dialog(
      "Scores & performances",
      scores()
        .map(
          (a) =>
            `<div class="row"><button data-act="sheet" data-id="${esc(a.id)}" class="plain">${esc(a.name)}</button>${a.ref ? "<small>Estimate</small>" : `<a href="${endpoint("download", { id: a.id })}" download>Original</a>`}</div>`,
        )
        .join("") +
        btn("print", "Print current page", "secondary") +
        btn("printAll", "Print all pages", "plain"),
    );
  if (k === "sheet") {
    if (modal.open) modal.close();
    await loadScore(id);
    reset();
    choice = "";
    blind = null;
    pen = "select";
    tool = "shape";
    render();
    return;
  }
  if (k === "print" || k === "printAll") {
    modal.close();
    return printScore(k === "printAll");
  }
  if (k === "prev" || k === "next" || k === "page") {
    review = false;
    trim = null;
    page =
      k === "page" ? +id : clamp(page + (k === "next" ? 1 : -1), 1, map.pages);
    if (map.format === "pdf") {
      readSketch();
      blind = null;
      if (!follow) choice = "";
    } else if (editable()) {
      const i = map.notes.find((n) => n.page === page)?.bar;
      if (i != null) first = last = i;
    }
    selection = [];
    drawSheet();
    panel();
    if (follow) {
      document.querySelector(".clock b").textContent = passage();
      remember();
    } else transport();
    return;
  }
  if (k === "smaller" || k === "larger") {
    zoom = clamp(zoom + (k === "larger" ? 0.5 : -0.5), 1, 5);
    drawSheet();
    return;
  }
  if (k === "ink") {
    showInk = !showInk;
    drawSheet();
    return;
  }
  if (k === "pen") {
    pen = id;
    panel();
    bindSheet();
    return;
  }
  if (k === "digit") {
    $("markText").value = id;
    return;
  }
  if (k === "eraseNote") {
    const s = sketch();
    if (s.versions.length || s.edits.length)
      throw Error(
        "Keep the played notes used by saved readings. Set Touch lower to soften the note.",
      );
    s.notes.pop();
    selection = [];
    readSketch();
    render();
    return save();
  }
  if (k === "previewDigits") {
    showInk = true;
    review = !review;
    drawSheet();
    return;
  }
  if (k === "keepDigits" || k === "rejectDigits") {
    if (k === "keepDigits" && review) {
      const other = layer().marks.filter((m) => m.page !== page);
      layer().marks = [...other, ...pageMarks(page)];
    }
    delete layer().suggestions[page];
    review = false;
    drawSheet();
    await save(
      k === "keepDigits" ? "Fingerings accepted" : "Suggestion discarded",
    );
    return;
  }
  if (k === "undoMark" && review)
    return tell("Show the original to edit the page.");
  if (k === "undoMark") {
    const a = layer().marks,
      i = a.findLastIndex((m) => m.page === page);
    if (i >= 0) {
      a.splice(i, 1);
      drawSheet();
      await save();
    }
    return;
  }
  if (["shape", "ideas", "compare", "mark"].includes(k)) {
    pen = "select";
    tool = k;
    blind = null;
    if (view === "practice") returnToStudio();
    else {
      panel();
      drawSheet();
      transport();
    }
    if (matchMedia("(max-width:800px)").matches && k !== "mark")
      $("side").scrollIntoView({ block: "nearest" });
    return;
  }
  if (k === "noteLoop") {
    const chosen = selection.map((i) => map.notes[i]);
    if (!chosen.length) return;
    const [a, b] = segment(map, first, last);
    const left = Math.min(...chosen.map((n) => n.t));
    const right = Math.max(...chosen.map((n) => n.end));
    trim = [Math.max(a, left), Math.min(b, Math.max(left + 0.08, right))];
    loop = true;
    selection = [];
    render();
    return;
  }
  if (k === "limits") return limits();
  if (k === "whole") {
    trim = null;
    selection = [];
    modal.close();
    render();
    return;
  }
  if (k === "loop") {
    loop = !loop;
    transport();
    return;
  }
  if (k === "unselect") {
    selection = [];
    drawSheet();
    panel();
    return;
  }
  if (k === "mode") {
    mode = id;
    panel();
    return;
  }
  if (k === "reset") {
    reset();
    render();
    return;
  }
  if (k === "apply" || k === "undo") {
    if (k === "undo") performanceLayer().edits.pop();
    else commitEdits();
    choice = "mine";
    render();
    await save(k === "undo" ? "Last edit undone" : "Reading saved");
    return;
  }
  if (k === "version")
    return dialog(
      "Save a version",
      field(
        "versionName",
        "Name",
        "",
        "text",
        'required maxlength="100" placeholder="More space before the return"',
      ),
      "Save version",
      async () => {
        commitEdits();
        const v = {
          id: uid(),
          name: $("versionName").value,
          edits: structuredClone(performanceLayer().edits),
        };
        performanceLayer().versions.unshift(v);
        choice = v.id;
        await save("Version saved");
        render();
      },
    );
  if (k === "restore") {
    const s = performanceLayer();
    s.versions.unshift({
      id: uid(),
      name: "Before switch · " + new Date().toLocaleTimeString(),
      edits: structuredClone(edits()),
    });
    s.edits = structuredClone(s.versions.find((v) => v.id === id).edits);
    reset();
    choice = "mine";
    render();
    return save();
  }
  if (k === "idea") {
    const title = $("question").value.trim(),
      text = $("idea").value.trim();
    if (!title && !text) throw Error("Add a question or idea.");
    commitEdits();
    const idea = {
      id: uid(),
      score: asset?.id,
      title: title || "Practice idea",
      text,
      first,
      last,
      page,
      trim,
      where: passage(),
      version: choice,
    };
    if (editable() && (!choice || choice === "mine")) {
      idea.version = uid();
      performanceLayer().versions.unshift({
        id: idea.version,
        name: idea.title,
        edits: structuredClone(performanceLayer().edits),
      });
    }
    state().ideas.unshift(idea);
    await save("Idea saved");
    for (const key of ["idea", "question"])
      localStorage.removeItem(draftKey() + key);
    panel();
    transport();
    return;
  }
  if (k === "pin" || k === "useIdea") {
    const i = state().ideas.find((i) => i.id === id);
    if (k === "pin") {
      state().pin = state().pin === id ? null : id;
      await save();
      if (!state().pin) {
        panel();
        return;
      }
      shell("practice");
    }
    await jumpIdea(i);
    render();
    return;
  }
  if (k === "blind") {
    if (blind) blind = null;
    else {
      blind = versions();
      for (let i = blind.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [blind[i], blind[j]] = [blind[j], blind[i]];
      }
      choice = blind[0].id;
    }
    panel();
    transport();
    return;
  }
  if (k === "align") return align(versions().find((v) => v.id === id));
  if (k === "cueIn" || k === "cueOut") {
    $(k === "cueIn" ? "in" : "out").value =
      $("cueAudio").currentTime.toFixed(3);
    return;
  }
  if (k === "record") return record();
  if (k === "note") {
    const text = $("practiceText").value.trim();
    if (!text) throw Error("Write a note first.");
    await api("/api/notebook/note", {
      pieceId: piece.id,
      movementId: doc.movement,
      bars: passage(),
      clientId: uid(),
      text,
    });
    localStorage.removeItem(draftKey() + "practice");
    $("practiceText").value = "";
    tell("Note saved");
    return;
  }
  if (k === "refresh") {
    await api("/api/sessions/refresh", {});
    await agenda();
    setTimeout(() => {
      if ($("agenda")) practicePanel();
    }, 1500);
    return;
  }
  if (k === "session") {
    const [sessionId, blockId, action] = JSON.parse(id);
    await api("/api/sessions/action", { sessionId, blockId, action });
    return agenda();
  }
}
document.onclick = async (e) => {
  const b = e.target.closest("[data-act]");
  if (!e.target.closest(".help-popover")) $("helpPopover").hidden = true;
  if (!b) return;
  const busy = [
    "library",
    "practice",
    "studio",
    "open",
    "sheet",
    "apply",
    "undo",
    "note",
    "session",
    "idea",
    "pin",
    "useIdea",
  ].includes(b.dataset.act);
  if (busy && loading) return;
  try {
    const task = act(b);
    if (busy) loading = true;
    await task;
  } catch (err) {
    fail(err, dirty ? () => save() : undefined);
  } finally {
    if (busy) loading = false;
  }
};
document.oninput = (e) => {
  const b = e.target;
  if (b.id === "seek") return streamControls?.seek(+b.value);
  if (b.id === "search")
    document
      .querySelectorAll(".book")
      .forEach(
        (el) =>
          (el.hidden = !el.dataset.search
            .toLowerCase()
            .includes(b.value.toLowerCase())),
      );
  const k = b.dataset.param;
  if (k) {
    halt();
    params[k] = +b.value;
    $("out-" + k).textContent =
      k === "pedal" && params[k] === -1
        ? "As played"
        : b.value + b.dataset.unit;
    choice = "mine";
    transport();
  }
};
document.onchange = async (e) => {
  const b = e.target;
  try {
    if (b.id === "page")
      return await act({ dataset: { act: "page", id: b.value } });
    if (["movement", "to", "from"].includes(b.id) && pending()) {
      if (!confirm("Apply this preview first? Cancel to keep editing.")) {
        b.value = { movement: doc.movement, from: first, to: last }[b.id];
        return;
      }
      commitEdits();
      await save();
    }
    if (b.id === "movement") {
      if (loading || recorder || uploading) {
        b.value = doc.movement;
        return;
      }
      loading = true;
      try {
        halt();
        if (dirty) await saving;
        await openWork(piece.id, b.value, view);
      } catch (error) {
        b.value = doc.movement;
        throw error;
      } finally {
        loading = false;
      }
    }
    if (b.id === "staff") {
      halt();
      staff = +b.value;
    }
    if (b.id === "from" || b.id === "to") {
      halt();
      trim = null;
      if (b.id === "from") {
        first = +b.value;
        last = Math.max(last, first);
      } else {
        last = +b.value;
        first = Math.min(first, last);
      }
      review = false;
      page = map.notes.find((n) => n.bar >= first)?.page || page;
      selection = [];
      render();
    }
    if (b.id === "piano") {
      halt();
      piano = b.value;
      localStorage.setItem("studio-piano", piano);
      transport();
    }
    if (b.id === "choice") {
      halt();
      choice = b.value;
      panel();
      transport();
    }
  } catch (err) {
    fail(err);
  }
};
document.onmouseover = (e) => {
  if (e.target.matches(".help-button")) showHelp(e.target);
};
document.onfocusin = (e) => {
  if (e.target.matches(".help-button")) showHelp(e.target);
  else if (!e.target.closest(".help-popover")) $("helpPopover").hidden = true;
};
document.onmouseout = (e) => {
  if (
    e.target.matches(".help-button") &&
    e.target !== document.activeElement &&
    !e.relatedTarget?.closest?.(".help-popover")
  )
    $("helpPopover").hidden = true;
};
document.onkeydown = (e) => {
  if (e.key === "Escape") {
    if (!$("helpPopover").hidden) {
      e.preventDefault();
      $("helpPopover").hidden = true;
      return;
    }
    halt();
  }
};
modal.oncancel = (e) => {
  if (uploading) {
    e.preventDefault();
    controller.abort();
  }
};
modal.onclose = () => {
  modal.querySelector("audio")?.pause();
};
window.addEventListener("beforeunload", (e) => {
  if (recorder || dirty || uploading || pending()) {
    e.preventDefault();
    e.returnValue = true;
  }
});
// Open only an existing project and attached reference. A link never starts a job or playback.
async function entry() {
  const q = new URLSearchParams(location.hash.slice(1));
  const key = q.get("study") || q.get("listen");
  if (!key) return home();
  await loadIndex();
  const work = byId(key),
    mv = q.get("movement") || "";
  if (
    !work ||
    !active(work) ||
    (mv && !work.movements?.some((m) => m.id === mv))
  )
    return home();
  await openWork(key, mv);
  if (conflict || modal.open) return;
  tool = "compare";
  panel();
  if (!q.has("study")) return;
  const prefix = q.get("source");
  const ref = audio().find((a) =>
    prefix ? a.id.startsWith(prefix) : clipInfo(a.id).primary,
  );
  if (!ref) return tell("That recording is not attached here.", true);
  const start = Number(q.get("at")),
    end = Number(q.get("until"));
  study(
    ref.id,
    q.has("at") && Number.isFinite(start)
      ? { start, end: Number.isFinite(end) && end > start ? end : null }
      : null,
  );
}
entry().catch((e) => fail(e, home));

// A scan has no machine-readable pitches. A sketch contains only notes
// explicitly entered by the pianist. Each page keeps a separate time grid.
function sketch() {
  const sheet = layer();
  sheet.sketches ??= {};
  return (sheet.sketches[page] ??= {
    notes: [],
    versions: [],
    edits: [],
    bpm: 72,
  });
}
function performanceLayer() {
  return map?.format === "pdf" ? sketch() : layer();
}
function readSketch() {
  if (map?.format !== "pdf") return;
  trim = null;
  const s = sketch();
  const beat = 60 / s.bpm;
  map.notes = s.notes.length
    ? s.notes.map((n) => ({
        ...n,
        t: (n.beat - 1) * beat,
        end: (n.beat - 1 + n.length) * beat,
        bar: 0,
        page,
        voice: "1",
      }))
    : null;
  map.bars = [{ label: "Page " + page, t: 0 }];
  map.duration = Math.max(0, ...(map.notes || []).map((n) => n.end));
  map.pedal = [];
  first = last = 0;
}
function noteDialog(x, y) {
  const s = sketch(),
    last = s.notes.at(-1);
  const pitches = Array.from({ length: 88 }, (_, i) => [
    108 - i,
    keyName(108 - i),
  ]);
  dialog(
    "Place a played note",
    `<div class="row"><label>Pitch${select("pitch", pitches, last?.key || 60, "Pitch")}</label>
 <label>Hand${select(
   "hand",
   [
     [1, "Right"],
     [2, "Left"],
   ],
   last?.staff || 1,
   "Hand",
 )}</label></div>` +
      field(
        "beat",
        "Start beat, from 1",
        last ? Number((last.beat + last.length).toFixed(4)) : 1,
        "number",
        'min="1" max="600" step="any" required',
      ) +
      field(
        "len",
        "Length in beats",
        last?.length || 1,
        "number",
        'min="0.01" max="64" step="any" required',
      ) +
      field(
        "strength",
        "Velocity, 1–127",
        last?.v || 65,
        "number",
        'min="1" max="127" required',
      ) +
      (last
        ? ""
        : field(
            "speed",
            "Tempo, beats per minute",
            s.bpm,
            "number",
            'min="20" max="300" required',
          )) +
      "<small>Use the same beat for chord notes. Only notes you enter will play.</small>",
    "Place note",
    async () => {
      if (!last) s.bpm = +$("speed").value;
      s.notes.push({
        x,
        y,
        beat: +$("beat").value,
        length: +$("len").value,
        key: +$("pitch").value,
        staff: +$("hand").value,
        v: +$("strength").value,
      });
      readSketch();
      choice = "mine";
      await save("Note saved");
      render();
    },
  );
}
function sketchTools() {
  const s = sketch();
  return `<section class="section"><h3>Played notes · page ${page}</h3>${s.source ? `<small>${esc(s.label)} · ${esc(s.source)}</small>` : ""}<p>Tap the printed note, then enter its pitch and beat. The page plays only the notes you add.</p>
 ${
   s.notes.length
     ? `<small>${s.bpm} beats per minute · ${s.notes.length} note${s.notes.length === 1 ? "" : "s"}</small>
 ${s.notes
   .slice(-5)
   .map(
     (n) =>
       `<div>${esc(noteName(n))} · Beat ${+n.beat.toFixed(3)} · ${+n.length.toFixed(3)} beat${n.length === 1 ? "" : "s"}</div>`,
   )
   .join("")}${btn("eraseNote", "Undo last note", "secondary")}`
     : ""
 }</section>`;
}
