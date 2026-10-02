/* B: a short practice list, a piece notebook and expandable preparation routes. */
let notebook = { notes: [], tasks: [], routes: [], history: [], revision: 0 },
  notebookError = "", noteSaving = false;
const NOTE_DRAFTS = "practice-room-free-notes-v1", NOTE_CHOICE = "practice-room-note-choice-v1";
let noteChoice = readLocal(NOTE_CHOICE, { pieceId: "", movementId: "" });
const expandedStages = new Set(), expandedPractice = new Set(), expandedSections = new Set(), expandedPieces = new Set();

function activePieces() {
  return (state().pieces || []).filter(p => p.active !== false && p.status !== "retired");
}
function practicePiece(id) { return activePieces().find(p => p.id === id); }
function availablePracticeScope(item) {
  const p = practicePiece(item.pieceId);
  return !!p && (!item.movementId || (p.movements || []).some(m => m.id === item.movementId));
}
function noteKey(choice = noteChoice) { return `${choice.pieceId}:${choice.movementId || ""}`; }
function taskById(id) { return (notebook.tasks || []).find(t => t.id === id); }
function stageById(id) { return (notebook.routes || []).flatMap(r => r.stages).find(s => s.id === id); }
function noteTime(n) { return n.createdAt || n.ts || n.date || ""; }
function notesForPiece(id) {
  return [...(notebook.notes || []), ...(notebook.history || [])].filter(n => n.pieceId === id)
    .sort((a,b) => noteTime(b).localeCompare(noteTime(a)));
}
function noteRows(notes) {
  return notes.map(n => `<article class="saved-note"><p>${esc(n.text)}</p><small>${esc([n.bars ? `Bars ${n.bars}` : "", n.movement, noteTime(n) ? new Date(noteTime(n)).toLocaleDateString("en-GB", {day:"numeric",month:"short"}) : ""].filter(Boolean).join(" · "))}</small></article>`).join("");
}
function notebookProblem() {
  return notebookError ? `<div class="inline-error" role="status">${esc(notebookError)} <button class="text-button" data-notebook-retry>Retry</button></div>` : "";
}
function taskButtons(t) {
  return `<div class="task-actions"><button class="text-button" data-task-edit="${esc(t.id)}">Edit</button><button class="text-button" data-task-state="dismissed" data-task-id="${esc(t.id)}">Dismiss</button><button class="text-button" data-task-state="resolved" data-task-id="${esc(t.id)}">Improved</button></div>`;
}
function followupRow(t, compact=false) {
  const p = practicePiece(t.pieceId);
  return `<details class="practice-item" data-practice-id="${esc(t.id)}" ${expandedPractice.has(t.id) ? "open" : ""}><summary><span><strong>${esc(p?.short || p?.title || "Piece")}</strong><span>${esc(t.title)}</span></span><span class="task-duration">${fmt(t.minutes)}<span class="expand-icon" aria-hidden="true">⌄</span></span></summary><div class="practice-item-body"><p>${esc(t.instruction)}</p>${t.notBefore > ukDate() ? `<small>From ${esc(dateLabel(t.notBefore))}</small>` : ""}${taskButtons(t)}${!compact ? `<button class="text-button" data-note-piece="${esc(t.pieceId)}" data-note-movement="${esc(t.movementId || "")}">Write a note</button>` : ""}</div></details>`;
}
function renderPracticeList(date, rows, next) {
  const now = new Date();
  const currentSession = rows.find(s => (s.blocks || []).some(b => ["active", "paused"].includes(b.status))) || next;
  const scheduled = (currentSession ? [currentSession] : []).flatMap(s => (s.blocks || []).filter(b => ["playing", "study"].includes(b.kind) && ["planned", "active", "paused"].includes(b.status) && (b.status !== "planned" || availablePracticeScope(b)) && (new Date(b.end) > now || b.status !== "planned")).map(b => ({s,b})));
  const preview = scheduled.slice(0, 4);
  const tasks = (notebook.tasks || []).filter(t => t.status === "open" && t.notBefore <= date && availablePracticeScope(t));
  const room = currentSession && scheduled.length ? `${clockLabel(currentSession.start)}–${clockLabel(currentSession.end)} · ${currentSession.room}` : "";
  let html = `<div class="list-heading"><h2>${scheduled.length ? "Next up" : "Your practice"}</h2>${help("The list is guidance. Choose any piece and save notes at any time; room bookings only shape the scheduled time.", "About today's list")}</div>${room ? `<p class="room-line">${esc(room)}</p>` : ""}${notebookProblem()}`;
  if (preview.length) {
    const occurrences = new Map();
    html += preview.map(({s,b}) => {
      const t = taskById(b.taskId), p = practicePiece(b.pieceId);
      const base = `${s.id}:${b.taskId || `${b.pieceId}:${b.movementId}:${b.kind}`}`;
      const occurrence = occurrences.get(base) || 0; occurrences.set(base, occurrence+1);
      const viewId = `${base}:${occurrence}`;
      const target = t?.title || b.movement || p?.planning?.focus || "Continue the next section";
      return `<details class="practice-item" data-practice-id="${esc(viewId)}" ${expandedPractice.has(viewId) ? "open" : ""}><summary><span><strong>${esc(p?.short || p?.title || b.title)}</strong><span>${esc(target)}</span></span><span class="task-duration">${fmt(b.mins)}<span class="expand-icon" aria-hidden="true">⌄</span></span></summary><div class="practice-item-body">${instructions(b)}<div class="task-actions">${canStart(s,b) || ["active","paused"].includes(b.status) ? button(b.status === "planned" ? "Start" : "Open session", `data-focus-session="${esc(s.id)}" data-focus-block="${esc(b.id)}"`) : ""}${availablePracticeScope(b) ? `<button class="text-button" data-note-piece="${esc(b.pieceId)}" data-note-movement="${esc(b.movementId || "")}">Write a note</button>` : ""}</div>${t ? taskButtons(t) : ""}</div></details>`;
    }).join("");
    html += `<button class="text-button" data-open-session="${esc(currentSession.id)}">${scheduled.length > 4 ? `View all ${scheduled.length} tasks in this session` : "View session"}</button>`;
  } else if (tasks.length) html += tasks.slice(0,4).map(t => followupRow(t)).join("");
  else html += `<p class="quiet-empty">${activePieces().length ? "Choose a piece and start where you need to." : "Start with any piece you want to practise."}</p>`;
  html += activePieces().length ? `<button class="button secondary choose-piece" data-choose-piece>Choose a piece</button>` : `<button class="button primary" data-add-piece>Add your first piece</button>`;
  $("todayContent").innerHTML = html;
}

function renderNotebook(force = false) {
  if (!$("notePiece")) return;
  const pieces = activePieces();
  const editing = document.activeElement?.closest?.(".quick-notebook");
  // Never relabel an in-progress draft when its piece is archived elsewhere.
  if (!pieces.some(p => p.id === noteChoice.pieceId) && !editing && !noteSaving) noteChoice = {pieceId: pieces[0]?.id || "", movementId: ""};
  const piece = practicePiece(noteChoice.pieceId);
  if (!editing && !noteSaving) {
    $("notePiece").innerHTML = pieces.length ? pieces.map(p => `<option value="${esc(p.id)}">${esc(p.short || p.title)}</option>`).join("") : '<option value="">Add a piece to get started</option>';
    $("notePiece").disabled = !pieces.length;
    $("notePiece").value = noteChoice.pieceId;
    renderMovementChoice(piece);
    restoreFreeDraft();
  }
  $("freeNoteSave").disabled = !piece || noteSaving;
  $("freeNoteText").disabled = $("freeNoteBars").disabled = !piece && !editing;
  const notes = notesForPiece(noteChoice.pieceId);
  $("pieceNotes").innerHTML = notes.length ? noteRows(notes) : '<p class="quiet-empty">No notes yet.</p>';
  const tasks = (notebook.tasks || []).filter(t => practicePiece(t.pieceId));
  const open = tasks.filter(t => t.status === "open" && availablePracticeScope(t));
  const closed = tasks.filter(t => t.status !== "open");
  if ($("taskLibrary") && (force || !document.activeElement?.closest?.("#taskLibrary"))) $("taskLibrary").innerHTML = open.map(t => followupRow(t,true)).join("") +
    (closed.length ? `<details class="closed-tasks"><summary>Dismissed & improved (${closed.length})</summary>${closed.map(t => `<div class="closed-task"><span>${esc(t.title)}<small>${t.status === "resolved" ? "Improved" : "Dismissed"}</small></span><button class="text-button" data-task-state="open" data-task-id="${esc(t.id)}">Restore</button></div>`).join("")}</details>` : "") +
    (!open.length && !closed.length ? '<p class="quiet-empty">Future work from your notes will appear here.</p>' : "");
}
function renderMovementChoice(piece) {
  const movements = piece?.movements || [];
  if (!movements.some(m => m.id === noteChoice.movementId)) noteChoice.movementId = "";
  $("noteMovement").innerHTML = '<option value="">Whole piece</option>' + movements.map(m => `<option value="${esc(m.id)}">${esc(m.title)}</option>`).join("");
  $("noteMovement").value = noteChoice.movementId;
  $("noteMovement").hidden = $("noteMovementLabel").hidden = !movements.length;
  $("freeNoteSave").disabled = !piece || noteSaving;
}
function restoreFreeDraft() {
  const draft = readLocal(NOTE_DRAFTS, {})[noteKey()] || {};
  $("freeNoteText").value = draft.text || "";
  $("freeNoteBars").value = draft.bars || "";
}
function captureFreeDraft() {
  const all = readLocal(NOTE_DRAFTS, {}), prior = all[noteKey()];
  const text = $("freeNoteText").value, bars = $("freeNoteBars").value;
  const draft = {text, bars, clientId: prior?.text === text && prior?.bars === bars ? prior.clientId : crypto.randomUUID()};
  all[noteKey()] = draft;
  try {
    localStorage.setItem(NOTE_DRAFTS, JSON.stringify(all));
    $("freeNoteResult").textContent = "";
  } catch { $("freeNoteResult").textContent = "Could not keep a local draft. Leave this page open until saved."; }
  return draft;
}
async function saveFreeNote() {
  if (noteSaving || !$("freeNoteText").value.trim()) return;
  const choice = {...noteChoice}, key = noteKey(choice), draft = captureFreeDraft();
  noteSaving = true;
  $("freeNoteSave").disabled = true;
  $("freeNoteResult").textContent = "Saving…";
  try {
    const result = await api("/api/notebook/note", {...choice, text: draft.text.trim(), bars: draft.bars.trim(), clientId: draft.clientId});
    notebook = result.notebook;
    notebookError = "";
    const all = readLocal(NOTE_DRAFTS, {});
    const unchanged = all[key]?.clientId === draft.clientId && (noteKey() !== key || ($("freeNoteText").value === draft.text && $("freeNoteBars").value === draft.bars));
    if (unchanged) {
      delete all[key]; saveLocal(NOTE_DRAFTS, all);
      if (noteKey() === key) { $("freeNoteText").value = ""; $("freeNoteBars").value = ""; }
    }
    $("freeNoteResult").textContent = unchanged ? "Saved" : "Saved. Your new draft is kept.";
    saveCache();
    await refreshQuiet();
  } catch (error) { $("freeNoteResult").textContent = `${error.message} Tap Save note to retry.`; }
  finally { noteSaving = false; $("freeNoteSave").disabled = false; renderNotebook(); }
}
function chooseNotePiece(id, movementId = "", focus = true) {
  if (!practicePiece(id)) return;
  noteChoice = {pieceId:id, movementId};
  saveLocal(NOTE_CHOICE, noteChoice);
  switchView("today");
  $("notePiece").value = id;
  renderMovementChoice(practicePiece(id)); restoreFreeDraft(); renderNotebook();
  $("freeNoteResult").textContent = "";
  if (focus) { $("freeNoteText").focus(); $("freeNoteText").scrollIntoView({block:"center",behavior:"smooth"}); }
}

function timelineMonths() {
  const stages = (notebook.routes || []).flatMap(r => r.stages);
  const start = [academic.startDate || ukDate(), ...stages.map(s => s.startDate)].sort()[0].slice(0,7);
  const end = [start, ...stages.map(s => s.endDate.slice(0,7))].sort().at(-1);
  const months = [];
  let d = dateObj(start + "-01");
  while (d.toISOString().slice(0,7) <= end && months.length < 36) {
    months.push(d.toISOString().slice(0,7)); d.setUTCMonth(d.getUTCMonth()+1);
  }
  return months;
}
function stageDetails(route, s) {
  const taskList = (notebook.tasks || []).filter(t => t.pieceId === route.pieceId && t.status === "open" && availablePracticeScope(t) && (!t.movementId || s.movementIds.includes(t.movementId)));
  const notes = notesForPiece(route.pieceId).filter(n => !n.movementId || s.movementIds.includes(n.movementId)).slice(0,3);
  return `<div class="stage-content"><div class="stage-goals"><div><h3>Goal</h3><p>${esc(s.focus)}</p></div><div><h3>Checkpoint</h3><p>${esc(s.checkpoint)}</p></div></div>${s.targets?.length ? `<details class="stage-movements"><summary>Movement priorities</summary>${s.targets.map(m => `<div><strong>${esc(m.title)}</strong><p>${esc(m.focus)}</p>${m.checkpoint ? `<p class="muted">Check: ${esc(m.checkpoint)}</p>` : ""}</div>`).join("")}</details>` : ""}${taskList.length ? `<details><summary>Related practice tasks (${taskList.length})</summary>${taskList.map(t => followupRow(t,true)).join("")}</details>` : ""}${notes.length ? `<details><summary>Recent notes</summary>${noteRows(notes)}</details>` : ""}<div class="task-actions"><button class="text-button" data-stage-edit="${esc(s.id)}">Edit stage</button><button class="text-button" data-note-piece="${esc(route.pieceId)}">Write a note</button></div></div>`;
}
function stageDate(s) {
  const opts = {day:"numeric",month:"short"};
  return `${dateLabel(s.startDate,opts)} – ${dateLabel(s.endDate,opts)}`;
}
function performancePriority(d) { return d.priority || "medium"; }
function priorityLabel(d) { const p = performancePriority(d); return p[0].toUpperCase()+p.slice(1)+" importance"; }
function performanceDate(d) { return d.date ? dateLabel(d.date,{day:"numeric",month:"short",year:"numeric"}) : monthLabel(d.month)+" · date to confirm"; }
function performancePast(d) { return d.date ? d.date < ukDate() : d.month < ukDate().slice(0,7); }
function sortedPerformances(rows) { return [...rows].sort((a,b) => (a.date || a.month+"-01").localeCompare(b.date || b.month+"-01")); }
let performancePiece = "", performanceEdit = null, performanceBusy = false, performanceRetry = null;
function renderPerformanceList() {
  const rows = sortedPerformances(deadlines(true).filter(d => !performancePiece || d.pieceIds?.includes(performancePiece)));
  const row = d => `<div class="performance-row"><div><strong>${esc(deadlineName(d))}</strong><span>${esc(performanceDate(d))}</span><small>${esc(priorityLabel(d))}${!performancePiece ? ` · ${esc((d.pieceIds || []).map(id => practicePiece(id)?.short || practicePiece(id)?.title || id).join(", "))}` : ""}</small></div><button class="text-button" ${d.archived ? `data-performance-restore="${esc(d.id)}"` : `data-performance-edit="${esc(d.id)}"`}>${d.archived ? "Restore" : "Edit"}</button></div>`;
  const upcoming = rows.filter(d => !d.archived && !performancePast(d));
  const past = rows.filter(d => !d.archived && performancePast(d));
  const removed = rows.filter(d => d.archived);
  $("performanceListTitle").textContent = performancePiece ? `${practicePiece(performancePiece)?.short || practicePiece(performancePiece)?.title} · dates` : "Performances & deadlines";
  $("performanceList").innerHTML = upcoming.map(row).join("") || '<p class="quiet-empty">No upcoming performances.</p>';
  if (past.length) $("performanceList").innerHTML += `<details class="performance-archive"><summary>Past performances (${past.length})</summary>${past.map(row).join("")}</details>`;
  if (removed.length) $("performanceList").innerHTML += `<details class="performance-archive"><summary>Removed (${removed.length})</summary>${removed.map(row).join("")}</details>`;
}
function openPerformances(pieceId = "") {
  performancePiece = pieceId; renderPerformanceList();
  $("performanceListResult").textContent = "";
  $("performanceListDialog").showModal();
}
function updatePerformanceTiming() {
  const exact = $("performanceTiming").value === "exact";
  $("performanceDateField").hidden = !exact; $("performanceDate").required = exact;
  $("performanceMonthField").hidden = exact; $("performanceMonth").required = !exact;
}
function openPerformanceEditor(id = "") {
  if (performanceBusy) return;
  const d = deadlines().find(d => d.id === id);
  if (id && !d) return;
  if (!$("performanceListDialog").open) performancePiece = "";
  performanceEdit = {id: d?.id || crypto.randomUUID(), revision:d?.revision || 0, existing:!!d};
  performanceRetry = null;
  $("performanceListDialog").close();
  $("performanceHeading").textContent = d ? "Edit performance" : "Add performance";
  $("performanceName").value = d ? deadlineName(d) : "";
  $("performanceDate").value = d?.date || "";
  $("performanceMonth").value = d?.month || ukDate().slice(0,7);
  $("performanceTiming").value = d && !d.date ? "window" : "exact";
  $("performancePriority").value = d ? performancePriority(d) : "medium";
  $("performancePieces").innerHTML = activePieces().map(p => {
    const selected = d ? d.pieceIds?.includes(p.id) : p.id === performancePiece;
    const scope = d?.movementIdsByPiece?.[p.id];
    return `<div class="performance-piece"><label class="check-label"><input type="checkbox" data-performance-piece="${esc(p.id)}" ${selected ? "checked" : ""}>${esc(p.short || p.title)}</label>${p.movements?.length ? `<div class="performance-movements" ${selected ? "" : "hidden"}>${p.movements.map(m => `<label class="check-label"><input type="checkbox" data-performance-movement="${esc(m.id)}" data-performance-parent="${esc(p.id)}" ${!scope || scope.includes(m.id) ? "checked" : ""}>${esc(m.title)}</label>`).join("")}</div>` : ""}</div>`;
  }).join("");
  $("removePerformance").hidden = !d;
  $("performanceRemoval").hidden = true;
  $("performanceResult").textContent = "";
  $("performanceInputs").disabled = false;
  updatePerformanceTiming(); $("performanceDialog").showModal();
}
function performancePayload() {
  const pieceIds = [...document.querySelectorAll("[data-performance-piece]:checked")].map(el => el.dataset.performancePiece);
  if (!pieceIds.length) throw new Error("Choose at least one piece.");
  const movementIdsByPiece = {};
  for (const id of pieceIds) {
    const movements = practicePiece(id)?.movements || [];
    if (!movements.length) continue;
    const selected = [...document.querySelectorAll("[data-performance-movement]:checked")].filter(el => el.dataset.performanceParent === id).map(el => el.dataset.performanceMovement);
    if (!selected.length) throw new Error(`Choose a movement for ${practicePiece(id).short || practicePiece(id).title}.`);
    if (selected.length !== movements.length) movementIdsByPiece[id] = selected;
  }
  const exact = $("performanceTiming").value === "exact";
  return {id:performanceEdit.id,revision:performanceEdit.revision,action:"save",label:$("performanceName").value.trim(),
    date:exact ? $("performanceDate").value : null,month:exact ? $("performanceDate").value.slice(0,7) : $("performanceMonth").value,
    priority:$("performancePriority").value,pieceIds,movementIdsByPiece};
}
async function savePerformance(action = "save", restoreId = "") {
  if (performanceBusy) return;
  const status = restoreId ? $("performanceListResult") : $("performanceResult");
  try {
    const d = restoreId ? deadlines(true).find(d => d.id === restoreId) : performanceEdit;
    const change = action === "save" ? performancePayload() : {id:d.id,revision:d.revision || 0,action};
    const signature = JSON.stringify(change);
    if (performanceRetry?.signature !== signature) performanceRetry = {signature,requestId:crypto.randomUUID()};
    performanceBusy = true; $("performanceInputs").disabled = true; $("closePerformance").disabled = true;
    status.textContent = "Saving…";
    academic = await api("/api/preferences",{performance:{...change,requestId:performanceRetry.requestId}});
    saveCache();
    if (!restoreId) $("performanceDialog").close();
    await refreshQuiet(true);
    openPerformances(performancePiece);
    $("performanceListResult").textContent = action === "archive" ? "Removed. You can restore it below." : "Saved. Future sessions updated.";
    renderProgramme();
  } catch(e) { status.textContent = e.message; }
  finally { performanceBusy = false; $("performanceInputs").disabled = false; $("closePerformance").disabled = false; }
}
const PIECE_DRAFTS = "practice-room-piece-drafts-v1";
let repertoireSearch = "", pieceEdit = null, pieceBusy = false, pieceRetry = null, archivedPiecesOpen = false;
function repertoireWords(value) { return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || []; }
function nearRepertoireWord(query, word) {
  if (word.includes(query)) return true;
  if (query.length < 4 || Math.abs(query.length - word.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < query.length && j < word.length) {
    if (query[i] === word[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (query.length >= word.length) i++;
    if (word.length >= query.length) j++;
  }
  return edits + (i < query.length || j < word.length ? 1 : 0) <= 1;
}
function matchesRepertoire(piece, query) {
  const words = repertoireWords([piece.title, piece.short, piece.composer, ...(piece.movements || []).map(m => m.title)].join(" "));
  return repertoireWords(query).every(term => words.some(word => nearRepertoireWord(term, word)));
}
function pieceSectionRows() {
  return [...document.querySelectorAll("[data-piece-section]")].map(row => ({id:row.dataset.pieceSection, title:row.querySelector("input").value}));
}
function renderPieceSectionRows(rows) {
  $("pieceSections").innerHTML = rows.map((m, i) => `<div class="piece-section-row" data-piece-section="${esc(m.id)}"><label>Section ${i+1}<input value="${esc(m.title)}" maxlength="200" placeholder="e.g. Opening, II. Andante, Chorus" aria-label="Section ${i+1} name"></label><button class="text-button" type="button" data-remove-piece-section="${esc(m.id)}" aria-label="Remove section ${i+1}">Remove</button></div>`).join("");
}
function capturePieceDraft() {
  if (!pieceEdit) return;
  const all = readLocal(PIECE_DRAFTS, {});
  all[pieceEdit.existing ? pieceEdit.id : "new"] = {edit:pieceEdit,retry:pieceRetry,title:$("pieceTitle").value,composer:$("pieceComposer").value,focus:$("pieceFocus").value,movements:pieceSectionRows()};
  saveLocal(PIECE_DRAFTS, all);
}
function openPieceEditor(id = "") {
  if (pieceBusy) return;
  if (typeof repertoireError !== "undefined" && repertoireError && !docs[FILES.state]) { banner("Load your repertoire before adding or editing pieces. Use Retry to reconnect.", true); return; }
  const p = activePieces().find(p => p.id === id);
  if (id && !p) return;
  const draft = readLocal(PIECE_DRAFTS, {})[id || "new"];
  pieceEdit = draft?.edit || {id:p?.id || crypto.randomUUID(),expectedRevision:p?.revision || 0,existing:!!p};
  pieceRetry = draft?.retry || null;
  $("pieceHeading").textContent = p ? "Edit piece" : "Add piece";
  $("savePiece").textContent = p ? "Save piece" : "Add piece";
  $("pieceTitle").value = draft?.title ?? p?.title ?? "";
  $("pieceComposer").value = draft?.composer ?? p?.composer ?? "";
  $("pieceFocus").value = draft?.focus ?? p?.planning?.focus ?? "";
  const sections = draft?.movements || p?.movements || [];
  renderPieceSectionRows(sections);
  $("pieceSectionsPanel").open = sections.length > 0;
  $("archivePiece").hidden = !p;
  $("reloadPiece").hidden = !p;
  $("pieceReloadConfirm").hidden = true;
  $("pieceArchiveConfirm").hidden = true;
  $("pieceSectionRemoval").hidden = true;
  $("pieceResult").textContent = draft ? "Your unfinished changes are kept here." : "";
  $("pieceDialog").showModal();
  $("pieceTitle").focus();
}
function repertoirePayload() {
  const title = $("pieceTitle").value.trim();
  if (!title) throw new Error("Enter a piece title.");
  const movements = pieceSectionRows().map(m => ({...m,title:m.title.trim()}));
  if (movements.some(m => !m.title)) throw new Error("Name each section, or remove the empty row.");
  return {action:"save",id:pieceEdit.id,existing:pieceEdit.existing,expectedRevision:pieceEdit.expectedRevision,title,composer:$("pieceComposer").value.trim(),focus:$("pieceFocus").value.trim(),movements};
}
async function reloadSavedPiece() {
  if (pieceBusy || !pieceEdit?.existing) return;
  pieceBusy = true; $("pieceInputs").disabled = true; $("closePiece").disabled = true;
  $("pieceResult").textContent = "Loading the saved piece…";
  try {
    const fresh = await ghGet(FILES.state);
    const p = fresh.obj.pieces.find(p => p.id === pieceEdit.id && p.active !== false && p.status !== "retired");
    if (!p) throw new Error("This piece is archived. Close the editor and restore it from Archived pieces first.");
    docs[FILES.state] = fresh;
    const drafts = readLocal(PIECE_DRAFTS, {}); delete drafts[pieceEdit.id]; saveLocal(PIECE_DRAFTS,drafts);
    const id = pieceEdit.id; pieceBusy = false;
    openPieceEditor(id);
    $("pieceResult").textContent = "Latest saved version loaded.";
  } catch (error) { $("pieceResult").textContent = `${error.message} Your draft is still kept.`; }
  finally { pieceBusy = false; $("pieceInputs").disabled = false; $("closePiece").disabled = false; }
}
async function saveRepertoire(action = "save", restoreId = "") {
  if (pieceBusy) return;
  const status = restoreId ? $("repertoireResult") : $("pieceResult");
  try {
    const p = restoreId ? (state().pieces || []).find(p => p.id === restoreId) : pieceEdit;
    const change = action === "save" ? repertoirePayload() : {action,id:p.id,expectedRevision:restoreId ? p.revision || 0 : p.expectedRevision};
    const signature = JSON.stringify(change);
    if (pieceRetry?.signature !== signature) pieceRetry = {signature,requestId:crypto.randomUUID()};
    if (!restoreId) capturePieceDraft();
    pieceBusy = true; $("pieceInputs").disabled = true; $("closePiece").disabled = true;
    document.querySelectorAll("[data-piece-restore]").forEach(b => b.disabled = true);
    status.textContent = action === "archive" ? "Archiving…" : action === "restore" ? "Restoring…" : "Saving…";
    const result = await api("/api/preferences",{repertoire:{...change,requestId:pieceRetry.requestId}});
    academic = result.academic;
    // Reconcile the accepted write immediately; a slow or unavailable poll must not hide it.
    const saved = result.repertoire.piece, pieces = state().pieces || [], index = pieces.findIndex(p => p.id === saved.id);
    if (index < 0) pieces.push(saved); else pieces[index] = saved;
    if (!docs[FILES.state]) docs[FILES.state] = {obj:{pieces}};
    else docs[FILES.state].obj.pieces = pieces;
    if (!restoreId) {
      const drafts = readLocal(PIECE_DRAFTS, {}); delete drafts[pieceEdit.existing ? pieceEdit.id : "new"]; saveLocal(PIECE_DRAFTS,drafts);
      if (action === "save" && !pieceEdit.existing) {
        pieceFilter = "all"; repertoireSearch = "";
        if ($("repertoireSearch")) $("repertoireSearch").value = "";
      }
      $("pieceDialog").close();
    }
    pieceRetry = null;
    saveCache(); renderAll();
    await refreshQuiet(true);
    $("repertoireResult").textContent = action === "archive" ? "Piece archived. Restore it from Archived pieces below." : action === "restore" ? "Piece restored." : "Piece saved. Ready to practise.";
    if (result.repertoire.planningWarning) $("repertoireResult").textContent += ` ${result.repertoire.planningWarning}`;
    if (action === "save" && currentView !== "programme") switchView("programme");
  } catch(error) { status.textContent = `${error.message}${restoreId ? " Try Restore again." : " Your changes are kept."}`; }
  finally {
    pieceBusy = false; $("pieceInputs").disabled = false; $("closePiece").disabled = false;
    document.querySelectorAll("[data-piece-restore]").forEach(b => b.disabled = false);
  }
}
function renderTimeline() {
  document.querySelectorAll?.("#pieces details[data-section-key]").forEach(el => {
    if (el.open) expandedSections.add(el.dataset.sectionKey); else expandedSections.delete(el.dataset.sectionKey);
  });
  const archive = document.querySelector?.("#archivedPieces");
  if (archive) archivedPiecesOpen = archive.open;
  const months = timelineMonths();
  const ds = sortedPerformances(deadlines());
  const filters = [...new Set(ds.map(d => d.month))];
  if (pieceFilter !== "all" && !filters.includes(pieceFilter)) pieceFilter = "all";
  if ($("pieceFilters")) $("pieceFilters").innerHTML = filters.length ? [{id:"all",name:"All pieces"},...filters.map(m => ({id:m,name:dateLabel(m+"-01",{month:"short",year:"numeric"})}))].map(f => `<button class="chip ${pieceFilter === f.id ? "active" : ""}" data-filter="${esc(f.id)}" aria-pressed="${pieceFilter === f.id}">${esc(f.name)}</button>`).join("") : "";
  $("deadlineOverview").innerHTML = ds.filter(d => !performancePast(d)).slice(0,3).map((d,i) => `<button class="deadline-link" data-performance-edit="${esc(d.id)}"><span>${esc(deadlineName(d))}</span><strong>${esc(performanceDate(d))}</strong>${i === 0 ? '<small>Next deadline</small>' : ""}</button>`).join("") + '<button class="text-button" data-open-performances>All performances &amp; deadlines</button>';
  const routes = (notebook.routes || []).filter(r => pieceFilter === "all" || r.deadlineMonth === pieceFilter);
  const pieces = activePieces().filter(p => (routes.some(r => r.pieceId === p.id) || pieceFilter === "all") && matchesRepertoire(p,repertoireSearch));
  const monthHead = `<div class="timeline-header"><span>Piece / preparation stage</span><div class="month-grid" style="--months:${months.length}">${months.map(m => `<span>${esc(dateLabel(m+"-01",{month:"short"}))}</span>`).join("")}</div></div>`;
  const rows = pieces.map(p => {
    const ownRoutes = routes.filter(r => r.pieceId === p.id);
    const current = ownRoutes.flatMap(r => r.stages).find(s => s.startDate <= ukDate() && s.endDate >= ukDate());
    const nextDate = ds.find(d => !performancePast(d) && d.pieceIds?.includes(p.id) && (!d.movementIdsByPiece?.[p.id] || d.movementIdsByPiece[p.id].some(id => (p.movements || []).some(m => m.id === id))));
    const focus = p.planning?.focus || current?.focus || "Choose what you want to work on next.";
    return `<article class="timeline-piece repertoire-card ${expandedPieces.has(p.id) ? "piece-expanded" : ""}" data-timeline-piece="${esc(p.id)}"><div class="timeline-piece-title"><div class="piece-identity"><h2>${esc(p.title || p.short)}</h2>${p.composer ? `<p class="piece-composer">${esc(p.composer)}</p>` : ""}</div><button class="text-button" data-piece-edit="${esc(p.id)}" aria-label="Edit ${esc(p.title || p.short)}">Edit</button></div><p class="piece-focus"><span>Current focus</span>${esc(focus)}</p><p class="piece-next-date">${nextDate ? `<span>Next date</span>${esc(deadlineName(nextDate))} · ${esc(performanceDate(nextDate))}` : "No performance date set"}</p><div class="piece-card-actions"><button class="button secondary" data-note-piece="${esc(p.id)}">Write a note</button><button class="text-button" data-piece-dates="${esc(p.id)}">${nextDate ? "Manage dates" : "Add a date"}</button><button class="text-button piece-plan-toggle" data-piece-plan="${esc(p.id)}" aria-expanded="${expandedPieces.has(p.id)}" aria-controls="piece-plan-${esc(p.id)}">Preparation details <span aria-hidden="true">${expandedPieces.has(p.id) ? "−" : "+"}</span></button></div><div class="piece-plan-body" id="piece-plan-${esc(p.id)}">${p.movements?.length ? `<div class="piece-section-summary"><h3>Movements &amp; sections</h3><ul>${p.movements.map(m => `<li><button class="text-button" data-note-piece="${esc(p.id)}" data-note-movement="${esc(m.id)}">${esc(m.title)}</button></li>`).join("")}</ul></div>` : ""}${ownRoutes.length ? monthHead + ownRoutes.map(route => {
      const bars = route.stages.map(s => {
        const start = Math.max(0, months.indexOf(s.startDate.slice(0,7))), end = Math.max(start, months.indexOf(s.endDate.slice(0,7)));
        const active = s.startDate <= ukDate() && s.endDate >= ukDate();
        return `<button class="stage-bar ${s.kind === "due" ? "due" : ""} ${active ? "current" : ""}" style="grid-column:${start+1}/${end+2}" data-stage-toggle="${esc(s.id)}" aria-expanded="${expandedStages.has(s.id)}" aria-controls="stage-${esc(s.id)}" aria-label="${esc(`${p.short || p.title}: ${s.title}, ${stageDate(s)}`)}">${esc(s.edited ? s.title : s.label)}<span aria-hidden="true">${expandedStages.has(s.id) ? "−" : "+"}</span></button>`;
      }).join("");
      return `<div class="timeline-lane"><span class="lane-scope"><button class="text-button performance-lane-title" data-performance-edit="${esc(route.deadlineId)}">${esc(route.deadlineLabel || "Performance")}</button><small>${esc(route.scope ? `Movements ${route.scope}` : "Whole work")}</small><small>${esc(route.deadlineDate ? dateLabel(route.deadlineDate,{day:"numeric",month:"short"}) : monthLabel(route.deadlineMonth))}</small></span><div class="month-grid stage-track" style="--months:${months.length}">${bars}</div></div><div class="stage-list">${route.stages.map(s => `<details id="stage-${esc(s.id)}" class="stage-detail" data-stage-id="${esc(s.id)}" ${expandedStages.has(s.id) ? "open" : ""}><summary><span>${esc(s.title)}</span><span>${esc(stageDate(s))}</span></summary>${stageDetails(route,s)}</details>`).join("")}</div>`;
    }).join("") : `<p class="quiet-empty">Practise at your own pace. Add a date whenever you want a preparation timeline.</p>`}</div></article>`;
  }).join("");
  const retired = (state().pieces || []).filter(p => (p.active === false || p.status === "retired") && matchesRepertoire(p,repertoireSearch));
  const stateProblem = typeof repertoireError !== "undefined" && repertoireError ? `<div class="inline-error" role="status">${esc(repertoireError)} <button class="text-button" data-notebook-retry>Retry</button></div>` : "";
  const empty = stateProblem ? "" : activePieces().length || repertoireSearch || pieceFilter !== "all" ? '<p class="quiet-empty">No matching pieces. Try another search or choose All pieces.</p>' : '<div class="repertoire-empty"><h2>What would you like to practise?</h2><p>Add any piece. A title is enough to get started.</p><button class="button primary" data-add-piece>Add your first piece</button></div>';
  const archived = retired.length ? `<details id="archivedPieces" class="archived-pieces" ${archivedPiecesOpen ? "open" : ""}><summary>Archived pieces (${retired.length})</summary>${retired.map(p => `<div class="performance-row"><div><strong>${esc(p.title || p.short)}</strong>${p.composer ? `<small>${esc(p.composer)}</small>` : ""}</div><button class="text-button" data-piece-restore="${esc(p.id)}" ${pieceBusy ? "disabled" : ""}>Restore</button></div>`).join("")}</details>` : "";
  $("pieces").innerHTML = stateProblem + notebookProblem() + (pieces.length ? rows : empty) + archived;
  document.querySelectorAll?.("#pieces .stage-content > details").forEach((el) => {
    const parent = el.closest("[data-stage-id]");
    const key = parent.dataset.stageId + ":" + el.querySelector("summary").textContent;
    el.dataset.sectionKey = key; el.open = expandedSections.has(key);
  });
}

function openTaskEditor(id) {
  const t = taskById(id); if (!t) return;
  for (const [element,field] of Object.entries({taskId:"id",taskRevision:"revision",taskTitle:"title",taskInstruction:"instruction",taskMinutes:"minutes",taskDate:"notBefore",taskKind:"kind"})) $(element).value = t[field];
  $("taskResult").textContent = ""; $("taskDialog").showModal();
}
function openStageEditor(id) {
  const s = stageById(id); if (!s) return;
  for (const [element,field] of Object.entries({stageId:"id",stageTitle:"title",stageStart:"startDate",stageEnd:"endDate",stageFocus:"focus",stageCheckpoint:"checkpoint"})) $(element).value = s[field];
  $("stageRevision").value = notebook.revision;
  $("stageResult").textContent = ""; $("stageDialog").showModal();
}
async function changeTaskState(id, status, control) {
  const t = taskById(id); if (!t) return;
  control.disabled = true;
  try {
    notebook = await api("/api/notebook/task", {id,revision:t.revision,status});
    saveCache(); renderToday(); renderNotebook(true); renderProgramme();
    if (status !== "open") {
      banner("");
      $("banner").hidden = false;
      $("banner").innerHTML = `${status === "dismissed" ? "Task dismissed." : "Marked improved."} <button class="text-button" data-task-state="open" data-task-id="${esc(id)}">Undo</button>`;
    } else banner("");
    await refreshQuiet();
  } catch(e) { banner(e.message,true); }
  finally { control.disabled = false; }
}
function wireNotebook() {
  $("repertoireSearch").addEventListener("input", () => { repertoireSearch = $("repertoireSearch").value; renderTimeline(); });
  $("pieceForm").addEventListener("submit", e => { e.preventDefault(); saveRepertoire(); });
  $("pieceForm").addEventListener("input",capturePieceDraft);
  $("pieceDialog").addEventListener("cancel",e => { if (pieceBusy) e.preventDefault(); });
  $("addPieceSection").addEventListener("click", () => {
    const rows = pieceSectionRows(); rows.push({id:crypto.randomUUID(),title:""}); renderPieceSectionRows(rows);
    $("pieceSectionsPanel").open = true; capturePieceDraft(); $("pieceSections").querySelector(".piece-section-row:last-child input").focus();
  });
  $("archivePiece").addEventListener("click", () => { $("pieceArchiveConfirm").hidden = false; });
  $("keepPiece").addEventListener("click", () => { $("pieceArchiveConfirm").hidden = true; });
  $("confirmArchivePiece").addEventListener("click", () => saveRepertoire("archive"));
  $("reloadPiece").addEventListener("click", () => { $("pieceReloadConfirm").hidden = false; });
  $("keepPieceDraft").addEventListener("click", () => { $("pieceReloadConfirm").hidden = true; });
  $("confirmReloadPiece").addEventListener("click",reloadSavedPiece);
  $("addPerformance").addEventListener("click",() => openPerformanceEditor());
  $("performanceTiming").addEventListener("change",updatePerformanceTiming);
  $("performancePieces").addEventListener("change",e => {
    if (!e.target.dataset.performancePiece) return;
    const group=e.target.closest(".performance-piece").querySelector(".performance-movements");
    if (group) group.hidden=!e.target.checked;
  });
  $("performanceForm").addEventListener("submit",e => {e.preventDefault();savePerformance();});
  $("performanceDialog").addEventListener("cancel",e => {if(performanceBusy) e.preventDefault();});
  $("removePerformance").addEventListener("click",() => {
    const d=deadlines().find(d => d.id===performanceEdit.id);
    $("performanceRemovalText").textContent=`Remove “${deadlineName(d)}” from ${d.pieceIds.length === 1 ? "this piece" : `all ${d.pieceIds.length} pieces`}? Its preparation stages will leave the plan. Practice history is kept.`;
    $("performanceRemoval").hidden=false;
  });
  $("keepPerformance").addEventListener("click",() => {$("performanceRemoval").hidden=true;});
  $("confirmRemovePerformance").addEventListener("click",() => savePerformance("archive"));
  $("notePiece").addEventListener("change", () => chooseNotePiece($("notePiece").value, "", false));
  $("noteMovement").addEventListener("change", () => {
    noteChoice.movementId = $("noteMovement").value;
    saveLocal(NOTE_CHOICE,noteChoice); restoreFreeDraft(); $("freeNoteResult").textContent = "";
  });
  ["freeNoteText","freeNoteBars"].forEach(id => $(id).addEventListener("input",captureFreeDraft));
  $("freeNoteSave").addEventListener("click",saveFreeNote);
  $("freeNoteText").addEventListener("keydown",e => {if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {e.preventDefault(); saveFreeNote();}});
  document.addEventListener("toggle",e => {
    const el = e.target;
    if (!el.isConnected) return;
    if (el.dataset?.stageId) {
      const id = el.dataset.stageId;
      if (el.open) expandedStages.add(id); else expandedStages.delete(id);
      document.querySelectorAll("[data-stage-toggle]").forEach(b => {if (b.dataset.stageToggle === id) {b.setAttribute("aria-expanded",String(el.open)); b.querySelector("span").textContent = el.open ? "−" : "+";}});
    }
    if (el.dataset?.practiceId) {
      if (el.open) expandedPractice.add(el.dataset.practiceId); else expandedPractice.delete(el.dataset.practiceId);
    }
  },true);
  document.addEventListener("click",e => {
    const t = e.target.closest("button"); if (!t) return;
    if (t.hasAttribute("data-add-piece")) openPieceEditor();
    if (t.dataset.pieceEdit) openPieceEditor(t.dataset.pieceEdit);
    if (t.dataset.pieceRestore) saveRepertoire("restore",t.dataset.pieceRestore);
    if (t.dataset.removePieceSection) {
      const rows = pieceSectionRows().filter(m => m.id !== t.dataset.removePieceSection); renderPieceSectionRows(rows); capturePieceDraft();
      $("pieceSectionRemoval").hidden = !pieceEdit.existing;
    }
    if (t.hasAttribute("data-choose-piece")) {$("notePiece").focus(); $("notePiece").scrollIntoView({block:"center",behavior:"smooth"});}
    if (t.dataset.notePiece) chooseNotePiece(t.dataset.notePiece,t.dataset.noteMovement || "");
    if (t.dataset.taskEdit) openTaskEditor(t.dataset.taskEdit);
    if (t.dataset.taskState) changeTaskState(t.dataset.taskId,t.dataset.taskState,t);
    if (t.dataset.stageEdit) openStageEditor(t.dataset.stageEdit);
    if (t.dataset.stageToggle) {
      const el = $("stage-"+t.dataset.stageToggle); el.open = !el.open;
      if (el.open) expandedStages.add(t.dataset.stageToggle); else expandedStages.delete(t.dataset.stageToggle);
      t.setAttribute("aria-expanded",String(el.open));
    }
    if (t.dataset.piecePlan) {
      const id = t.dataset.piecePlan, parent = t.closest(".timeline-piece");
      const open = !expandedPieces.has(id);
      if (open) expandedPieces.add(id); else expandedPieces.delete(id);
      parent.classList.toggle("piece-expanded",open); t.setAttribute("aria-expanded",String(open));
      t.querySelector("span").textContent = open ? "−" : "+";
    }
    if (t.hasAttribute("data-notebook-retry")) refreshQuiet();
    if (t.hasAttribute("data-open-performances")) openPerformances();
    if (t.dataset.pieceDates) openPerformances(t.dataset.pieceDates);
    if (t.dataset.performanceEdit) openPerformanceEditor(t.dataset.performanceEdit);
    if (t.dataset.performanceRestore) savePerformance("restore",t.dataset.performanceRestore);
  });
  $("taskForm").addEventListener("submit",async e => {
    e.preventDefault(); const btn=e.target.querySelector('[type="submit"]'); btn.disabled=true;
    try {
      notebook=await api("/api/notebook/task",{id:$("taskId").value,revision:Number($("taskRevision").value),title:$("taskTitle").value,instruction:$("taskInstruction").value,minutes:Number($("taskMinutes").value),notBefore:$("taskDate").value,kind:$("taskKind").value});
      $("taskDialog").close(); saveCache(); renderAll(); await refreshQuiet();
    } catch(e) {$("taskResult").textContent=e.message;} finally {btn.disabled=false;}
  });
  $("stageForm").addEventListener("submit",async e => {
    e.preventDefault(); const btn=e.target.querySelector('[type="submit"]'); btn.disabled=true;
    try {
      notebook=await api("/api/notebook/stage",{id:$("stageId").value,revision:Number($("stageRevision").value),title:$("stageTitle").value,startDate:$("stageStart").value,endDate:$("stageEnd").value,focus:$("stageFocus").value,checkpoint:$("stageCheckpoint").value});
      $("stageDialog").close(); saveCache(); renderProgramme(); await refreshQuiet();
    } catch(e) {$("stageResult").textContent=e.message;} finally {btn.disabled=false;}
  });
}
