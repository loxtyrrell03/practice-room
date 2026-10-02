/* Synthetic browser-contract checks. No live server, files or coach writes. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8") + "\n" + fs.readFileSync(path.join(__dirname, "..", "notebook-ui.js"), "utf8");

function fixture() {
  const storage = new Map(),
    elements = {};
  const context = vm.createContext({
    console,
    Date,
    Intl,
    Math,
    JSON,
    Number,
    String,
    Array,
    Map,
    Set,
    Promise,
    crypto,
    localStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, v) => storage.set(key, String(v)),
      removeItem: (key) => storage.delete(key),
    },
    window: { addEventListener() {}, scrollTo() {}, innerWidth: 1200 },
    document: {
      getElementById: (id) => elements[id],
      activeElement: { tagName: "BODY", closest: () => null },
    },
    requestAnimationFrame: (fn) => fn(),
    setInterval() {},
    clearInterval() {},
    setTimeout,
    fixtureElements: elements,
  });
  vm.runInContext(source, context);
  const run = (code) => vm.runInContext(code, context);
  run(`sessionsDoc={sessions:[],sync:{status:'current'}};offline=false;`);
  return { context, run, elements, storage };
}

test("start eligibility follows time, freshness, booking state and authoritative block permission", () => {
  const { context, run } = fixture();
  context.session = {
    id: "fixture",
    start: new Date(Date.now() - 60000).toISOString(),
    end: new Date(Date.now() + 3600000).toISOString(),
    bookingStatus: "confirmed",
  };
  assert.equal(run('canStart(session,{status:"planned",canStart:true})'), true);
  assert.equal(
    run('canStart(session,{status:"planned",canStart:false})'),
    false,
  );
  assert.equal(
    run('sessionsDoc.sync.status="stale";canStart(session,{canStart:true})'),
    false,
  );
  assert.equal(
    run(
      'sessionsDoc.sync.status="current";offline=true;canStart(session,{canStart:true})',
    ),
    false,
  );
  run("offline=false");
  context.session.start = new Date(Date.now() + 60000).toISOString();
  assert.equal(run("canStart(session,{canStart:true})"), false);
  context.session.start = new Date(Date.now() - 60000).toISOString();
  context.session.needsAttention = true;
  assert.equal(run("canStart(session,{canStart:true})"), false);
});

test("active timer uses server-capped end and never automatically completes a block", () => {
  const { context, run, elements } = fixture();
  elements.focusTimer = {};
  elements.timerStatus = {};
  context.block = {
    id: "block",
    status: "active",
    mins: 25,
    end: new Date(Date.now() + 90000).toISOString(),
  };
  run(
    'sessionsDoc.sessions=[{id:"session",blocks:[block]}];focusRef={sessionId:"session",blockId:"block"};tickTimer()',
  );
  assert.match(elements.focusTimer.textContent, /^1:(29|30)$/);
  context.block.end = new Date(Date.now() - 1000).toISOString();
  run("tickTimer()");
  assert.equal(elements.focusTimer.textContent, "0:00");
  assert.equal(context.block.status, "active");
  assert.match(elements.timerStatus.textContent, /finish when ready/);
});

test("paused timing survives a fresh device without local timer state", () => {
  const { context, run, elements } = fixture();
  elements.focusTimer = {};
  elements.timerStatus = {};
  context.block = {
    id: "block",
    status: "paused",
    mins: 25,
    elapsedSeconds: 420,
  };
  run(
    'sessionsDoc.sessions=[{id:"session",blocks:[block]}];focusRef={sessionId:"session",blockId:"block"};tickTimer()',
  );
  assert.equal(elements.focusTimer.textContent, "18:00");
  assert.equal(elements.timerStatus.textContent, "Paused");
});

test("missed and skipped work do not inflate totals or become the next task", () => {
  const { context, run } = fixture();
  context.sample = {
    id: "session",
    room: "Fixture room",
    start: new Date(Date.now() - 60000).toISOString(),
    end: new Date(Date.now() + 3600000).toISOString(),
    bookingStatus: "confirmed",
    bookedMinutes: 60,
    blocks: [
      {
        id: "missed",
        status: "missed",
        kind: "playing",
        mins: 25,
        title: "Missed",
        start: new Date().toISOString(),
      },
      {
        id: "done",
        status: "done",
        done: true,
        kind: "playing",
        mins: 25,
        actualMinutes: 7,
        title: "Done",
        start: new Date().toISOString(),
      },
      {
        id: "skipped",
        status: "skipped",
        kind: "playing",
        mins: 25,
        title: "Skipped",
        start: new Date().toISOString(),
      },
      {
        id: "next",
        status: "planned",
        kind: "playing",
        mins: 10,
        title: "Next",
        start: new Date().toISOString(),
      },
    ],
  };
  assert.equal(run("sessionTotals(sample).playing"), 17);
  const html = run("sessionDetail(sample)");
  assert.match(html, /data-focus-block="next"/);
  assert.doesNotMatch(html, /data-focus-block="missed"/);
  assert.match(html, /Playing · Missed/);
});

test("saving an observation preserves text typed while the request is in flight", async () => {
  const { context, run, storage } = fixture();
  const input = {
      value: "First note",
      events: {},
      addEventListener(name, fn) {
        this.events[name] = fn;
      },
    },
    save = {
      events: {},
      addEventListener(name, fn) {
        this.events[name] = fn;
      },
    },
    result = {};
  const row = {
    dataset: { noteBlock: "block", noteSession: "session" },
    querySelector: (selector) =>
      selector === "input" ? input : selector === ".note-save" ? save : result,
  };
  context.noteRoot = { querySelectorAll: () => [row] };
  context.release = null;
  run(
    'sessionsDoc.sessions=[{id:"session",date:"2026-09-22",blocks:[{id:"block",title:"Fixture"}]}];api=()=>new Promise(resolve=>{release=resolve});saveCache=()=>{};wireNotes(noteRoot)',
  );
  input.events.input();
  const pending = save.events.click();
  input.value = "A newer note";
  input.events.input();
  run('release({observation:{id:"saved",text:"First note"}})');
  await pending;
  assert.equal(input.value, "A newer note");
  assert.equal(
    JSON.parse(storage.get("practice-room-note-drafts-v1")).block.text,
    "A newer note",
  );
  assert.match(result.textContent, /new draft is kept/);
});

test("refresh does not replace a note editor while the pianist is typing", () => {
  const { context, run } = fixture();
  context.counts = { week: 0, today: 0 };
  run(
    'document.activeElement={tagName:"INPUT",closest:s=>s===".note-control"?({closest:selector=>selector==="#view-week"}):null};renderWeek=()=>counts.week++;renderToday=()=>counts.today++;renderProgramme=()=>{};renderCoach=()=>{};renderJournal=()=>{};renderYear=()=>{};tickTimer=()=>{};renderAll()',
  );
  assert.equal(context.counts.week, 0);
  assert.equal(context.counts.today, 1);
});

test("chat acceptance preserves a newer composer draft", async () => {
  const { context, run, elements, storage } = fixture();
  elements.input = { value: "Submitted text" };
  elements.send = {};
  run(
    "docs[FILES.chat]={obj:{messages:[]}};api=()=>new Promise(resolve=>{release=resolve});renderCoach=()=>{};startPolling=()=>{}",
  );
  const pending = run("sendMessage()");
  elements.input.value = "Newer unsent text";
  storage.set("practice-room-chat-draft", "Newer unsent text");
  run(
    'release({job:{id:"job",state:"queued",message:{id:"message",text:"Submitted text",role:"user"}}})',
  );
  await pending;
  assert.equal(elements.input.value, "Newer unsent text");
  assert.equal(storage.get("practice-room-chat-draft"), "Newer unsent text");
});

test("provisional months and shared deadlines are rendered from data", () => {
  const { run } = fixture();
  assert.equal(run('performancePriority({})'), "medium");
  assert.equal(run('performancePriority({priority:"high"})'), "high");
  assert.equal(run('priorityLabel({priority:"high"})'), "High importance");
  assert.equal(run('monthLabel("2027-10")'), "October 2027");
  run(
    'academic.deadlines=[{id:"first",month:"2027-02",pieceIds:["p"]},{id:"final",month:"2027-05",pieceIds:["p"]}]',
  );
  assert.equal(
    run('pieceDeadlineLabel({id:"p",deadlineIds:["obsolete"]})'),
    "February 2027 + May 2027",
  );
});

test("coach history is partitioned at the academic-year boundary in London time without changing messages", () => {
  const { context, run } = fixture();
  context.messages = [
    { ts: "2026-09-21T22:59:00Z", text: "Earlier programme" },
    { ts: "2026-09-21T23:00:00Z", text: "First message of the new UK day" },
    { ts: "2026-09-22T12:00:00Z", text: "Current practice" },
    { ts: "invalid", text: "Uncertain date" },
    { text: "No date recorded" },
  ];
  const original = JSON.stringify(context.messages);
  assert.equal(
    run('conversationGroups(messages,"2026-09-22").current.length'),
    2,
  );
  assert.equal(
    run('conversationGroups(messages,"2026-09-22").previous.length'),
    3,
  );
  assert.equal(
    run('conversationGroups(messages,"2026-09-22").current[0].text'),
    "First message of the new UK day",
  );
  assert.equal(JSON.stringify(context.messages), original);
});

test("earlier coach messages render only in a collapsed archive with a current-year empty prompt", () => {
  const { context, run, elements } = fixture();
  class Element {
    constructor() {
      this.children = [];
      this.open = false;
      this.scrollHeight = 0;
      this.scrollTop = 0;
      this.clientHeight = 500;
    }
    set innerHTML(value) {
      this.html = value;
      this.children = [];
    }
    get innerHTML() {
      return this.html || "";
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    append(...children) {
      this.children.push(...children);
    }
    querySelector(selector) {
      return (
        this.children.find((child) => selector === "." + child.className) ||
        null
      );
    }
    querySelectorAll() {
      return [];
    }
  }
  elements.thread = new Element();
  context.makeElement = () => new Element();
  run(
    'document.createElement=makeElement;academic.startDate="2026-09-22";docs[FILES.chat]={obj:{messages:[{ts:"2026-08-01T12:00:00Z",text:"Old programme instruction"}]}};bubble=message=>({className:"msg",text:message.text});renderCoach()',
  );
  const archive = elements.thread.children[0];
  assert.equal(archive.className, "conversation-archive");
  assert.equal(archive.open, false);
  assert.match(
    archive.children[0].textContent,
    /Previous programme conversations/,
  );
  assert.equal(
    archive.children[2].children[0].text,
    "Old programme instruction",
  );
  assert.equal(
    elements.thread.children[1].className,
    "empty-panel current-year-coach",
  );
  assert.match(elements.thread.children[1].innerHTML, /CURRENT ACADEMIC YEAR/);
  assert.equal(run("chat().messages.length"), 1);
  archive.open = true;
  run("renderCoach()");
  assert.equal(elements.thread.children[0].open, true);
});


test('background refresh releases the refresh control after completion',async()=>{
  const {run,elements}=fixture();
  elements.banner={textContent:''};
  run('loadAll=async()=>{};renderAll=()=>{};var syncStates=[];renderSync=()=>syncStates.push(refreshing)');
  await run('refreshQuiet()');
  assert.equal(run('refreshing'),false);
  assert.equal(run('syncStates.at(-1)'),false);
});


test('cancelled bookings are hidden from both planning views without deleting stored practice',()=>{
  const {context,run,elements}=fixture();
  for(const id of ['weekTitle','weekSubtitle','weekMetrics','coverageNote','dayStrip','agendaDate','sessionList','sessionDetail','todayDate','todayContent'])elements[id]={};
  context.sampleSessions=[{id:'kept',date:'2026-09-22',end:'2026-09-22T20:00:00Z',bookingStatus:'confirmed',blocks:[]},{id:'removed',date:'2026-09-22',end:'2026-09-22T20:00:00Z',bookingStatus:'cancelled',blocks:[{id:'history',done:true}]}];
  run('sessionsDoc={sessions:sampleSessions,days:[],today:"2026-09-22",sync:{coveredDates:["2026-09-22"]}};selectedDate="2026-09-22";weekStart="2026-09-21";selectedSessionId="removed";renderSync=()=>{};sessionRow=s=>s.id;sessionDetail=s=>s.id;wireNotes=()=>{}');
  assert.equal(run('currentSession()'),undefined);
  run('renderWeek();renderToday()');
  assert.equal(elements.sessionList.innerHTML,'kept');
  assert.equal(elements.sessionDetail.innerHTML,'kept');
  assert.doesNotMatch(elements.todayContent.innerHTML,/removed/);
  assert.equal(context.sampleSessions.length,2);
  assert.equal(context.sampleSessions[1].blocks[0].done,true);
  context.sampleSessions.splice(0,1);
  run('renderWeek();renderToday()');
  assert.doesNotMatch(elements.sessionList.innerHTML,/removed/);
  assert.doesNotMatch(elements.todayContent.innerHTML,/removed/);
  assert.equal(elements.sessionDetail.innerHTML,'');
});


test('ended empty sessions do not render allocation notices, zero counters or disabled actions',()=>{
  const {run,context}=fixture();
  context.ended={id:'ended',bookingStatus:'confirmed',room:'Fixture room',start:'2026-01-01T10:00:00Z',end:'2026-01-01T11:00:00Z',bookedMinutes:60,blocks:[],notice:'No additional work fits: remaining time, conflicts, your limit or daily cap.'};
  const html=run('sessionDetail(ended)');
  assert.match(html,/Fixture room/);
  assert.doesNotMatch(html,/No additional work|0 min|Shorten session|BOOKED SESSION/);
  context.ended.needsAttention=true;context.ended.notice='Booking changed around started practice.';
  assert.match(run('sessionDetail(ended)'),/Booking changed around started practice/);
});

test('free notes keep a newer draft when an earlier save finishes',async()=>{
  const {run,context,elements,storage}=fixture();
  for(const id of ['freeNoteText','freeNoteBars','freeNoteSave','freeNoteResult']) elements[id]={value:''};
  elements.freeNoteText.value='First note';
  run('noteChoice={pieceId:"piece-a",movementId:"first"};saveCache=()=>{};renderNotebook=()=>{};refreshQuiet=async()=>{}');
  let resolveSave;
  context.pendingSave=new Promise(resolve=>{resolveSave=resolve;});
  run('api=()=>pendingSave');
  const saving=run('saveFreeNote()');
  elements.freeNoteText.value='Second thought';
  run('captureFreeDraft()');
  resolveSave({notebook:{notes:[{text:'First note'}],tasks:[],routes:[]}});
  await saving;
  assert.equal(elements.freeNoteText.value,'Second thought');
  assert.equal(JSON.parse(storage.get('practice-room-free-notes-v1'))['piece-a:first'].text,'Second thought');
  assert.match(elements.freeNoteResult.textContent,/new draft is kept/);
});

test('failed free-note saves keep the same retry identity and full text',async()=>{
  const {run,elements,storage}=fixture();
  for(const id of ['freeNoteText','freeNoteBars','freeNoteSave','freeNoteResult']) elements[id]={value:''};
  elements.freeNoteText.value='LH weak'; elements.freeNoteBars.value='20–30';
  run('noteChoice={pieceId:"piece-a",movementId:""};renderNotebook=()=>{};api=async()=>{throw new Error("Offline")};');
  await run('saveFreeNote()');
  const first=JSON.parse(storage.get('practice-room-free-notes-v1'))['piece-a:'];
  await run('saveFreeNote()');
  const again=JSON.parse(storage.get('practice-room-free-notes-v1'))['piece-a:'];
  assert.equal(first.clientId,again.clientId);
  assert.equal(elements.freeNoteText.value,'LH weak');
  assert.equal(again.bars,'20–30');
  assert.match(elements.freeNoteResult.textContent,/retry/);
});

test('timeline renders scoped expandable stages and retains expanded state on refresh',()=>{
  const {run,context,elements}=fixture();
  elements.deadlineOverview={};elements.pieces={};
  context.fixtureRoute={id:'p:due',pieceId:'p',title:'Piece',deadlineMonth:'2027-02',scope:'I',stages:[{id:'p:due:learn',label:'Learn',title:'Learn sections',startDate:'2026-09-22',endDate:'2026-11-30',focus:'Named passage',checkpoint:'Return later',kind:'work',movementIds:['one'],targets:[]}]};
  run('docs[FILES.state]={obj:{pieces:[{id:"p",title:"Piece"}]}};academic={startDate:"2026-09-22",deadlines:[]};notebook.routes=[fixtureRoute];expandedStages.add("p:due:learn");renderTimeline()');
  assert.match(elements.pieces.innerHTML,/aria-expanded="true"/);
  assert.match(elements.pieces.innerHTML,/data-stage-id="p:due:learn" open/);
  assert.match(elements.pieces.innerHTML,/Named passage/);
  assert.match(elements.pieces.innerHTML,/Return later/);
  assert.match(elements.pieces.innerHTML,/Movements I/);
  run('renderTimeline()');
  assert.match(elements.pieces.innerHTML,/data-stage-id="p:due:learn" open/);
});

test('performance payload carries selected movement scope and rejects an empty selection',()=>{
  const {run,elements}=fixture();
  for(const [id,value] of Object.entries({performanceTiming:'exact',performanceDate:'2026-10-15',performanceName:'Class',performancePriority:'medium'})) elements[id]={value};
  run(`docs[FILES.state]={obj:{pieces:[{id:'p',title:'Sonata',movements:[{id:'i'},{id:'ii'}]}]}};
    performanceEdit={id:'event',revision:2};
    document.querySelectorAll=s=>s==='[data-performance-piece]:checked'?[{dataset:{performancePiece:'p'}}]:[{dataset:{performanceParent:'p',performanceMovement:'ii'}}];`);
  const payload=JSON.parse(run('JSON.stringify(performancePayload())'));
  assert.deepEqual(payload.movementIdsByPiece,{p:['ii']});
  assert.equal(payload.date,'2026-10-15');
  assert.equal(payload.priority,'medium');
  run('document.querySelectorAll=()=>[]');
  assert.throws(()=>run('performancePayload()'),/Choose at least one piece/);
});

test('failed performance saves preserve input and reuse identity without multiplying events',async()=>{
  const {run,elements}=fixture();
  for(const id of ['performanceResult','performanceInputs','closePerformance']) elements[id]={};
  run(`performancePayload=()=>({id:'event',revision:0,label:'Class',date:'2026-10-15',priority:'medium'});
    api=async(path,body)=>{captured=body;throw new Error('Connection lost. Retry.');};`);
  await run('savePerformance()');
  const first=run('captured.performance.requestId');
  await run('savePerformance()');
  assert.equal(first,run('captured.performance.requestId'));
  assert.equal(run('captured.performance.label'),'Class');
  assert.equal(elements.performanceInputs.disabled,false);
  assert.match(elements.performanceResult.textContent,/Connection lost/);
});

test('removed dates stay out of repertoire filters and remain restorable',()=>{
  const {run,elements}=fixture();
  for(const id of ['performanceList','performanceListTitle','deadlineOverview','pieceFilters','pieces']) elements[id]={};
  run(`docs[FILES.state]={obj:{pieces:[{id:'p',title:'Sonata'}]}};academic={startDate:'2026-09-22',deadlines:[
    {id:'a',label:'Class',date:'2027-10-15',month:'2027-10',priority:'medium',pieceIds:['p']},
    {id:'b',label:'Removed recital',month:'2027-12',archived:true,pieceIds:['p']} ]};
    performancePiece='p';renderPerformanceList();renderTimeline();`);
  assert.match(elements.performanceList.innerHTML,/data-performance-restore="b"/);
  assert.match(elements.pieceFilters.innerHTML,/Oct 2027/);
  assert.doesNotMatch(elements.pieceFilters.innerHTML,/2027-12/);
  assert.doesNotMatch(elements.deadlineOverview.innerHTML,/Removed recital/);
  assert.match(elements.deadlineOverview.innerHTML,/Next deadline/);
  assert.doesNotMatch(elements.deadlineOverview.innerHTML,/Medium importance|priority/);
});

test('a performance save refresh waits out an earlier poll then reads the new state',async()=>{
  const {run,context,elements}=fixture();
  elements.banner={textContent:''};
  let finishPoll;
  context.pendingPoll=new Promise(resolve=>{finishPoll=resolve;});
  run(`var reads=0;loadAll=async()=>{if(++reads===1) await pendingPoll;};renderAll=()=>{};renderSync=()=>{};`);
  const old=run('refreshQuiet()');
  const fresh=run('refreshQuiet(true)');
  assert.equal(run('reads'),1);
  finishPoll();
  await Promise.all([old,fresh]);
  assert.equal(run('reads'),2);
  assert.equal(run('refreshing'),false);
});

test('opening a planned session selects its actual day and week',()=>{
  const {run}=fixture();
  run(`sessionsDoc.sessions=[{id:'chosen',date:'2027-03-18',bookingStatus:'confirmed'},
    {id:'removed',date:'2027-04-01',bookingStatus:'cancelled'}];
    switchView=v=>currentView=v;renderWeek=()=>{};openPlannedSession('chosen');`);
  assert.equal(run('selectedSessionId'),'chosen');
  assert.equal(run('selectedDate'),'2027-03-18');
  assert.equal(run('weekStart'),'2027-03-15');
  assert.equal(run('currentView'),'week');
  run("openPlannedSession('removed')");
  assert.equal(run('selectedSessionId'),'chosen');
});

test('partial startup failure keeps newly loaded repertoire instead of reverting it to cache',async()=>{
  const {run,storage}=fixture();
  storage.set('practice-room-academic-cache-v1',JSON.stringify({
    docs:{'data/state.json':{obj:{pieces:[{id:'cached',title:'Cached piece'}]}}}
  }));
  run(`banner=()=>{};restoreTimer=()=>{};renderAll=()=>{};
    loadAll=async()=>{docs[FILES.state]={obj:{pieces:[{id:'fresh',title:'Fresh piece'}]}};
    throw new Error('Bookings unavailable');};`);
  await run('start()');
  assert.equal(run('state().pieces[0].id'),'fresh');
  assert.equal(run('offline'),true);
});

test('failed repertoire read retains pieces and marks them as saved data',async()=>{
  const {run}=fixture();
  run(`docs[FILES.state]={obj:{pieces:[{id:'kept',title:'Kept piece'}]}};
    api=async path=>path==='/api/sessions'?{sessions:[],sync:{status:'current'}}:{};
    ghGet=async path=>{if(path===FILES.state)throw new Error('Cannot read pieces');return {obj:{}};};
    saveCache=()=>{};configureCoachModels=()=>{};`);
  await run('loadAll()');
  assert.equal(run('state().pieces[0].id'),'kept');
  assert.match(run('repertoireError'),/could not be refreshed/);
});

test('preparation summary follows current programme and does not invent fixed deadlines',()=>{
  const {run,elements}=fixture();
  elements.yearRoute={};
  run(`academic={phases:[{title:'Current programme'}]};
    docs[FILES.weekly]={obj:{phases:[{title:'Old programme'}]}};renderYear();`);
  assert.match(elements.yearRoute.innerHTML,/Current programme/);
  assert.doesNotMatch(elements.yearRoute.innerHTML,/Old programme/);
  run('academic={phases:[]};renderYear()');
  assert.match(elements.yearRoute.innerHTML,/without a deadline/);
  assert.doesNotMatch(elements.yearRoute.innerHTML,/February|May/);
});
