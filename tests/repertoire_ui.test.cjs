/* Synthetic repertoire interaction contracts. No live records or services. */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const source = ['app.js','notebook-ui.js'].map(name => fs.readFileSync(path.join(__dirname,'..',name),'utf8')).join('\n');
function fixture() {
  const elements = {}, storage = new Map();
  for (const id of ['pieceTitle','pieceComposer','pieceFocus','pieceHeading','savePiece','pieceSections','pieceSectionsPanel','archivePiece','pieceArchiveConfirm','pieceSectionRemoval','pieceResult','pieceInputs','closePiece','reloadPiece','pieceReloadConfirm','repertoireResult','pieces','pieceFilters','deadlineOverview','todayContent']) elements[id] = {value:'',focus(){},innerHTML:'',textContent:''};
  elements.pieceDialog = {showModal(){this.open=true;},close(){this.open=false;}};
  const context = vm.createContext({console,Date,Intl,Math,JSON,Number,String,Array,Map,Set,Promise,crypto,setTimeout,setInterval(){},clearInterval(){},requestAnimationFrame:fn=>fn(),localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,String(value))},window:{addEventListener(){},scrollTo(){},innerWidth:1200},document:{getElementById:id=>elements[id],querySelectorAll:()=>[],querySelector:()=>null,activeElement:{closest:()=>null}}});
  vm.runInContext(source,context);
  const run = code=>vm.runInContext(code,context);
  run(`docs[FILES.state]={obj:{pieces:[]}};academic={deadlines:[]};saveCache=()=>{};renderAll=()=>{};refreshQuiet=async()=>{};switchView=v=>{currentView=v;};`);
  return {elements,storage,context,run};
}
test('repertoire search accepts reordered composer, title and section words with accents and a small typo',()=>{
  const {run,context}=fixture();
  context.piece={title:'Piano Suite No. 2',composer:'Béla Bartók',movements:[{title:'Evening chorus'}]};
  assert.equal(run(`matchesRepertoire(piece,'chorus bartok piano')`),true);
  assert.equal(run(`matchesRepertoire(piece,'bartk suite')`),true);
  assert.equal(run(`matchesRepertoire(piece,'violin chorus')`),false);
});
test('a title-only piece has no required deadline and section IDs survive arbitrary names',()=>{
  const {run,elements}=fixture();
  run('openPieceEditor()'); elements.pieceTitle.value='A new tune';
  let payload=JSON.parse(run('JSON.stringify(repertoirePayload())'));
  assert.equal(payload.title,'A new tune'); assert.deepEqual(payload.movements,[]); assert.equal(payload.expectedRevision,0);
  assert.equal('deadline' in payload,false);
  run(`pieceSectionRows=()=>[{id:'verse-id',title:'Verse 2'},{id:'passage-id',title:'Opening → coda'}]`);
  payload=JSON.parse(run('JSON.stringify(repertoirePayload())'));
  assert.deepEqual(payload.movements,[{id:'verse-id',title:'Verse 2'},{id:'passage-id',title:'Opening → coda'}]);
});
test('failed saves keep the draft and retry identity, including reopening the editor',async()=>{
  const {run,elements,storage}=fixture();
  run(`openPieceEditor();api=async(path,body)=>{globalThis.sent=body;throw new Error('Connection lost')}`);
  elements.pieceTitle.value='Unfinished tune'; elements.pieceFocus.value='Keep this carefully';
  await run('saveRepertoire()'); const first=run('sent.repertoire.requestId');
  run('openPieceEditor()'); await run('saveRepertoire()');
  assert.equal(run('sent.repertoire.requestId'),first);
  assert.equal(elements.pieceTitle.value,'Unfinished tune');
  assert.equal(elements.pieceFocus.value,'Keep this carefully');
  assert.equal(elements.pieceInputs.disabled,false);
  assert.match(elements.pieceResult.textContent,/Your changes are kept/);
  assert.match(storage.get('practice-room-piece-drafts-v1'),/Keep this carefully/);
});
test('accepted saves reconcile the piece before a failed follow-up refresh',async()=>{
  const {run,elements}=fixture();
  run(`pieceFilter='2099-01';repertoireSearch='other';openPieceEditor();api=async(path,body)=>({academic:{deadlines:[]},repertoire:{piece:{id:body.repertoire.id,title:body.repertoire.title,revision:1,movements:[]}}});refreshQuiet=async()=>{};`);
  elements.pieceTitle.value='Saved tune'; await run('saveRepertoire()');
  assert.equal(run('state().pieces[0].title'),'Saved tune');
  assert.equal(elements.pieceDialog.open,false);
  assert.equal(run('currentView'),'programme');
  assert.equal(run('pieceFilter'),'all'); assert.equal(run('repertoireSearch'),'');
  assert.match(elements.repertoireResult.textContent,/Piece saved/);
});
test('archive and restore send the current revision and preserve unrelated pieces',async()=>{
  const {run}=fixture();
  run(`docs[FILES.state].obj.pieces=[{id:'p',title:'Tune',revision:4},{id:'other',title:'Other tune'}];openPieceEditor('p');
    api=async(path,body)=>{globalThis.sent=body.repertoire;return {academic:{deadlines:[]},repertoire:{piece:{id:'p',title:'Tune',revision:sent.expectedRevision+1,active:sent.action==='restore',status:sent.action==='restore'?'active':'retired'}}}};`);
  await run(`saveRepertoire('archive')`);
  assert.equal(run('sent.expectedRevision'),4); assert.equal(run('activePieces().length'),1);
  await run(`saveRepertoire('restore','p')`);
  assert.equal(run('sent.expectedRevision'),5); assert.equal(run('activePieces().length'),2);
  assert.equal(run('state().pieces[1].title'),'Other tune');
});
test('a stale draft keeps its revision until explicit discard reloads the authoritative piece',async()=>{
  const {run,elements,storage}=fixture();
  run(`docs[FILES.state].obj.pieces=[{id:'p',title:'Old title',revision:1}];openPieceEditor('p');`);
  elements.pieceTitle.value='My draft'; run(`capturePieceDraft();docs[FILES.state].obj.pieces[0]={id:'p',title:'Changed elsewhere',revision:2};openPieceEditor('p')`);
  assert.equal(elements.pieceTitle.value,'My draft'); assert.equal(run('pieceEdit.expectedRevision'),1);
  run(`ghGet=async()=>({obj:{pieces:[{id:'p',title:'Latest server version',revision:3}]}})`);
  await run('reloadSavedPiece()');
  assert.equal(elements.pieceTitle.value,'Latest server version'); assert.equal(run('pieceEdit.expectedRevision'),3);
  assert.deepEqual(JSON.parse(storage.get('practice-room-piece-drafts-v1')),{});
});
test('polling preserves editor input and filtered cards distinguish archived and undated pieces',()=>{
  const {run,elements}=fixture();
  run(`docs[FILES.state].obj.pieces=[{id:'p',title:'Undated tune',composer:'A Composer'},{id:'old',title:'Old tune',active:false,status:'retired'}];openPieceEditor('p')`);
  elements.pieceTitle.value='Still typing';run('renderTimeline()');
  assert.equal(elements.pieceTitle.value,'Still typing');
  assert.match(elements.pieces.innerHTML,/No performance date set/);
  assert.match(elements.pieces.innerHTML,/data-piece-restore="old"/);
  assert.doesNotMatch(elements.pieces.innerHTML,/data-piece-edit="old"/);
  run(`repertoireSearch='composer';renderTimeline()`);assert.match(elements.pieces.innerHTML,/Undated tune/);
  run(`repertoireSearch='unmatched';renderTimeline()`);assert.match(elements.pieces.innerHTML,/No matching pieces/);
});
test('upcoming cards omit dates whose only scoped section was removed',()=>{
  const {run,elements}=fixture();
  run(`docs[FILES.state].obj.pieces=[{id:'p',title:'Suite',movements:[{id:'kept',title:'Kept section'}]}];academic.deadlines=[{id:'d',label:'Removed-section recital',date:'2099-01-01',month:'2099-01',pieceIds:['p'],movementIdsByPiece:{p:['removed']}}];renderTimeline()`);
  assert.match(elements.pieces.innerHTML,/No performance date set/);
  assert.doesNotMatch(elements.pieces.innerHTML,/Removed-section recital/);
});
test('Today scopes planned tasks to one session and keeps active archived work accessible',()=>{
  const {run,context,elements}=fixture();
  run(`docs[FILES.state].obj.pieces=[{id:'p',title:'Current'}];instructions=()=>'';canStart=()=>false;`);
  context.rows=[{id:'first',start:'2099-01-01T10:00:00Z',end:'2099-01-01T10:30:00Z',room:'First room',blocks:[{id:'a',pieceId:'p',kind:'playing',status:'planned',end:'2099-01-01T10:30:00Z',mins:20,title:'Current'}]},{id:'second',start:'2099-01-01T14:00:00Z',end:'2099-01-01T15:00:00Z',room:'Later room',blocks:[{id:'b',pieceId:'p',kind:'playing',status:'planned',end:'2099-01-01T15:00:00Z',mins:40,title:'Later work'}]}];
  run(`renderPracticeList('2099-01-01',rows,rows[0])`);
  assert.match(elements.todayContent.innerHTML,/data-open-session="first"/);
  assert.doesNotMatch(elements.todayContent.innerHTML,/Later room|40 min/);
  context.rows[0].blocks[0].pieceId='archived'; run(`renderPracticeList('2099-01-01',rows,rows[0])`);
  assert.doesNotMatch(elements.todayContent.innerHTML,/data-open-session="first"/);
  context.rows[0].blocks[0].status='paused';run(`renderPracticeList('2099-01-01',rows,rows[1])`);
  assert.match(elements.todayContent.innerHTML,/data-open-session="first"/);
});

test('archiving a piece elsewhere cannot relabel a note draft being typed',()=>{
  const {run,elements}=fixture();
  for(const id of ['notePiece','freeNoteSave','freeNoteText','freeNoteBars','pieceNotes']) elements[id]={value:''};
  elements.freeNoteText.value='Keep this with the original piece';
  run(`docs[FILES.state].obj.pieces=[{id:'original',title:'Original',active:false},{id:'other',title:'Other'}];
    noteChoice={pieceId:'original',movementId:''};document.activeElement={closest:()=>({})};renderNotebook();`);
  assert.equal(run('noteChoice.pieceId'),'original');
  assert.equal(elements.freeNoteSave.disabled,true);
  assert.equal(elements.freeNoteText.value,'Keep this with the original piece');
});
