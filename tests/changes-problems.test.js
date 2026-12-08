"use strict";
// SPEC §20.1 / §20.3: problem rows in Changes (Open folder, Ignore…, Skip / Got it, group
// actions), the Skipped (N) list, and the shared alphabetical order.
const test=require("node:test"),assert=require("node:assert/strict");
const Sort=require("../plugin/core/sort");
const V=require("../plugin/core/changes-view");
const Decisions=require("../plugin/core/file-decisions");
const {setup}=require("./helpers/ui");

test("natural order: numbers as numbers, case-insensitive, stable ties",()=>{
  const names=["clip10.mp4","Clip2.mp4","clip1.mp4","a.mp4","A1.mp4","b.MP4","Day 2","day 10","Day"];
  assert.deepEqual([...names].sort(Sort.compareText),["a.mp4","A1.mp4","b.MP4","clip1.mp4","Clip2.mp4","clip10.mp4","Day","Day 2","day 10"]);
  assert.equal(Sort.compareText("File","file")!==0,true,"case-only ties still have a fixed order");
  assert.equal(Sort.compareText("a01","a1")<0,true);
  assert.equal(Sort.compareText("x9","x010")<0,true);
});

test("folders before files, at every level of a path",()=>{
  const entries=[{name:"b.mp4"},{name:"Z",folder:true},{name:"a.mp4"},{name:"day 10",folder:true},{name:"Day 2",folder:true}];
  assert.deepEqual(entries.sort(Sort.compareEntries).map(e=>e.name),["Day 2","day 10","Z","a.mp4","b.mp4"]);
  const paths=["D:/M/z.mp4","D:/M/Day 10/a.mp4","D:/M/a.mp4","D:/M/Day 2/b.mp4","D:/M"];
  assert.deepEqual(Sort.sortBy(paths,p=>p,Sort.comparePaths),["D:/M","D:/M/Day 2/b.mp4","D:/M/Day 10/a.mp4","D:/M/a.mp4","D:/M/z.mp4"]);
  assert.equal(Sort.comparePaths("D:\\M\\a.mp4","D:/M/a.mp4"),0);
});

test("Ready to apply groups list folders and files alphabetically; the timeline keeps its order",()=>{
  const changes=[["0","new-file","D:/M/Day 10/c.mp4"],["1","new-file","D:/M/Day 2/b10.mp4"],["2","new-file","D:/M/Day 2/B2.mp4"],["3","new-file","D:/M/a.mp4"],["4","append-footage","D:/M/z.mp4"],["5","append-footage","D:/M/a.mp4"]].map(([id,kind,path])=>({id,kind,path,entry:{key:id}}));
  const [files,timeline]=V.groups(changes,"Type");
  assert.deepEqual(files.items.map(c=>c.id),["3","2","1","0"]);
  assert.deepEqual(timeline.items.map(c=>c.id),["4","5"]);
  assert.deepEqual(V.folderRows(files.items).map(f=>[f.name,f.items.map(c=>c.id)]),[["D:/M",["3"]],["D:/M/Day 2",["2","1"]],["D:/M/Day 10",["0"]]]);
  assert.deepEqual(V.groups(changes,"Folder").map(g=>g.name),["D:/M","D:/M/Day 2","D:/M/Day 10","Add new videos to timeline"]);
});

const problems=()=>[
  {id:"0",kind:"fragmented",path:"D:/M/b.mp4",blocking:true,file:{size:1,mtime:1}},
  {id:"1",kind:"fragmented",path:"D:/M/a.mp4",blocking:true,file:{size:1,mtime:1}},
  {id:"2",kind:"media-error",path:"D:/M/x/broken.mp4",blocking:true,message:"Damaged",file:{size:1,mtime:1}},
  {id:"3",kind:"scan-timeout",path:"D:/M/Slow/c.mp4",blocking:true,message:"Timed out"},
  {id:"4",kind:"scan-slow",path:"D:/M/Slow",blocking:true,message:"Too slow"},
  {id:"5",kind:"conflict",path:"D:/M/dup.mp4",blocking:true,message:"Used by 2 project items."},
  {id:"6",kind:"media-error",path:"D:/M/copying.mp4",blocking:true,transient:true,message:"Source is still being written."},
  {id:"7",kind:"new-file",path:"D:/M/ok.mp4"}
];

test("every Needs-you row gets its in-row actions; groups and order follow the contract",()=>{
  const rows=V.needsRows(problems());
  assert.deepEqual(rows.map(r=>r.id),["all","2","3","5","4"],"group first, then alphabetical by file name; no row for a self-resolving wait");
  const [group,media,timeout,conflict,slow]=rows;
  assert.deepEqual(group.items.map(c=>c.id),["1","0"]);
  assert.deepEqual(group.options,[["original","Import originals"],["defer","Skip"]]);
  assert.equal(group.folder,"D:/M","files of one folder: the group row opens it");
  assert.deepEqual(media.options,[["defer","Skip"]]);assert.equal(media.folder,"D:/M/x");
  assert.deepEqual(timeout.options,[["defer","Skip"]]);
  assert.deepEqual(conflict.options,[],"a conflict is resolved by Ignore… only");
  assert.equal(slow.folder,"D:/M/Slow","a whole-folder problem opens that folder");
  const perFile=V.needsRows(problems(),{perFile:true});
  assert.deepEqual(perFile.map(r=>r.id),["1","0","2","3","5","4"]);
  assert.deepEqual(perFile[0].options,[["original","Import original"],["defer","Skip"]]);
  assert.equal(V.needsRows([{id:"9",kind:"fragmented",path:"D:/A/a.mp4",blocking:true},{id:"8",kind:"fragmented",path:"D:/B/b.mp4",blocking:true}])[0].folder,null,"different folders: no single folder to open");
});

test("marker TXT and folder-date warnings close with Got it",()=>{
  const batch={warnings:[{path:"D:/M/v.mp4",txtPath:"D:/M/v.txt",message:"Line 4: bad",decision:{kind:"marker-txt",path:"D:/M/v.mp4",version:"1"}},{path:"D:/M/w.mp4",txtPath:"D:/M/w.txt",message:"still written",transient:true}],sequenceWarnings:[{path:"D:/M/Day/a.mp4",message:"No date",decision:{kind:"folder-date",path:"D:/M/Day/a.mp4",version:"1:1:"}}]};
  const rows=V.warningRows(batch);
  assert.deepEqual(rows.map(r=>[r.name,r.kind,r.options.map(o=>o[1]).join()]),[["a.mp4","folder-date","Got it"],["v.txt","marker-txt","Got it"],["w.txt","marker-txt",""]]);
  assert.equal(rows[1].folder,"D:/M");
  assert.deepEqual(V.rowDecision([batch.warnings[0]],"acknowledged"),{decision:"acknowledged",remember:[batch.warnings[0]]});
});

test("a group action remembers every file of the group; batch-only choices remember nothing",()=>{
  const all=problems(),group=V.needsRows(all)[0];
  const skip=V.rowDecision(group.items,"defer");
  assert.equal(skip.decision,"skip");assert.deepEqual(skip.remember.map(c=>c.id),["1","0"]);
  assert.deepEqual(V.rowDecision(group.items,"original").remember.map(c=>c.id),["1","0"]);
  assert.equal(V.rowDecision([all[2]],"defer").decision,"skip");
  assert.equal(V.rowDecision([all[6]],"defer").decision,null,"a self-resolving wait is never remembered");
  assert.equal(V.rowDecision([all[2]],"original").decision,null);
  assert.equal(V.rowDecision([{id:"m",kind:"marker-choice",path:"D:/M/v.mp4",blocking:true}],"replace").decision,null);
});

test("skipped files leave every count and are listed alphabetically",()=>{
  const batch={changes:problems().filter(c=>c.id!=="6")};
  let store={};
  for(const c of batch.changes.filter(c=>["0","1","2"].includes(c.id)))store=Decisions.remember(store,Decisions.ref(c),"skip");
  Decisions.applyToBatch(batch,store);
  assert.deepEqual(V.summary(batch),{count:4,needs:3,unavailable:0},"badge/tab: only scan-timeout, scan-slow and conflict remain (+ the new file)");
  assert.equal(new V.ChangesState().selection(batch).waiting,3,"footer hint");
  const rows=V.skippedRows(batch.skipped);
  assert.deepEqual(rows.map(r=>[r.name,r.folder,r.label,r.openFolder]),[["a.mp4","D:/M","Fragmented MP4","D:/M"],["b.mp4","D:/M","Fragmented MP4","D:/M"],["broken.mp4","D:/M/x","Damaged or unfinished video","D:/M/x"]]);
});

function changesWindow({skipped=[],open={ok:true,reason:""}}={}){
  const x=setup(),calls={remember:[],ask:[],open:[],copy:[]};
  x.c.batch.changes=problems();x.c.batch.hasBlocking=true;
  x.c.batch.warnings=[{path:"D:/M/v.mp4",txtPath:"D:/M/v.txt",message:"Line 4: bad",decision:{kind:"marker-txt",path:"D:/M/v.mp4",version:"1"}}];
  x.c.rememberDecisions=async(batch,items,value)=>{calls.remember.push([items.map(i=>i.id||i.txtPath),value]);return true;};
  x.c.skippedFiles=()=>skipped;x.c.askAgain=async keys=>{calls.ask.push(keys===undefined?"all":keys);return true;};
  x.ui.services={updates:{openFolder:async p=>{calls.open.push(p);return open;},copy:async t=>{calls.copy.push(t);return {ok:true,reason:""};}}};
  return {x,calls};
}

test("Changes window: in-row actions call the API; Open folder failure is a note in the row",async()=>{
  const {x,calls}=changesWindow({open:{ok:false,reason:"The user declined."}});
  let html="";
  x.ui.interact=async(title,d)=>{
    const q=id=>d.querySelector("#"+id);
    for(const id of ["open-all","ignore-all","decision-all-original","decision-all-defer","open-2","ignore-2","decision-2-defer","open-5","ignore-5","open-w0","ignore-w0","decision-w0-acknowledged"])assert.ok(q(id),id+" is shown");
    await q("decision-all-defer").click();
    await q("decision-w0-acknowledged").click();
    await q("open-2").click();
    html=d.querySelector("#management-content").innerHTML;
    assert.match(html,/Couldn't open the folder · The user declined\./);
    assert.match(html,/decision-all-defer" class="segment selected"/,"the group decision is kept after the redraw");
    await q("file-more-0")?.click();
    await q("close").click();
  };
  await x.ui.review(x.c.batch);
  assert.deepEqual(calls.remember,[[["1","0"],"skip"],[["D:/M/v.txt"],"acknowledged"]]);
  assert.deepEqual(calls.open,["D:\\M\\x"]);
  assert.equal(x.log.filter(v=>v==="Footage Sync").length,1,"no extra modal window");
});

test("Changes window: Skipped (N) is collapsed by default, expands, and asks again",async()=>{
  const at=new Date().toISOString();
  const {x,calls}=changesWindow({skipped:[{key:"fragmented|d:/m/z.mp4",path:"D:/M/z.mp4",kind:"fragmented",decision:"skip",at},{key:"folder-date|d:/m/a.mp4",path:"D:/M/a.mp4",kind:"folder-date",decision:"acknowledged",at}]});
  x.ui.interact=async(title,d)=>{
    const q=id=>d.querySelector("#"+id),html=()=>d.querySelector("#management-content").innerHTML;
    assert.match(html(),/SKIPPED<\/div><span class="count">2<\/span>/);
    assert.equal(q("ask-again-0"),null,"collapsed by default");
    assert.match(html(),/<span class="hint">6 items wait for you<\/span>/,"the hint counts only open rows, not the Skipped list");
    await q("skipped-toggle").click();
    assert.match(html(),/<strong>a\.mp4<\/strong><div class="muted path"[^>]*>No date in the folder name · dismissed today/);
    assert.ok(html().indexOf("<strong>a.mp4")<html().indexOf("<strong>z.mp4"));
    await q("ask-again-1").click();
    await q("ask-again-all").click();
    await q("open-s0").click();
    await q("close").click();
  };
  await x.ui.review(x.c.batch);
  assert.deepEqual(calls.ask,["fragmented|d:/m/z.mp4","all"]);
  assert.deepEqual(calls.open,["D:\\M"]);
});

test("Copy full path copies the native path from the row menu",async()=>{
  const {x,calls}=changesWindow();
  x.c.batch.changes=[{id:"0",kind:"new-file",path:"D:/M/Day 2/a.mp4"}];x.c.batch.warnings=[];x.c.batch.hasBlocking=false;
  x.ui.interact=async(title,d)=>{
    const q=id=>d.querySelector("#"+id);
    await q("expand-group-0").click();await q("file-more-0").click();
    const host=d.querySelector("#menu-host");
    assert.doesNotMatch(host.innerHTML,/menu-item disabled[^"]*">Copy full path/);
    const index=[...host.innerHTML.matchAll(/id="(menu-item-\d+)"[^>]*>([^<]*)/g)].find(m=>m[2]==="Copy full path")[1];
    await host.querySelector("#"+index).click();
    assert.match(d.querySelector("#management-content").innerHTML,/path copied/);
    await q("close").click();
  };
  await x.ui.review(x.c.batch);
  assert.deepEqual(calls.copy,["D:\\M\\Day 2\\a.mp4"]);
});
