"use strict";
// SPEC §20.1 / §20.2 regressions: remembered per-file decisions survive a new scan, a closed
// window (new ChangesState) and a restart (new Controller on the same settings file); a changed
// file asks again; problems of one path never hold back the rest; Ask again; pruning; the
// per-scan timeout limit; fragmented statistics once per file version.
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const {ChangesState,summary}=require("../plugin/core/changes-view");
const Decisions=require("../plugin/core/file-decisions");
const {planSync}=require("../plugin/core/planner");
const P=require("../plugin/core/paths");

const target={projectPath:"D:/Prod/Selects.prproj",projectName:"Selects",sequenceId:"sequence",sequenceName:"Footage"};
const file=(name,extra={})=>({path:"D:/Media/"+name,rel:name,size:100,mtime:1,identity:name,...extra});
const frag=(extra={})=>file("a.mp4",{fragmented:true,...extra});
const wav=()=>file("b.wav");

function setup({markers,settings={},links}={}) {
  const project={path:"D:/Prod/Footage.prproj",name:"Footage"},log=[],disk={saved:null};
  const base={version:1,links:links||[{id:"a",binId:"b",binPath:"Video",folderPath:"D:/Media",subfolders:true}],settings:{mode:"ASK",mp4:"ASK",...settings},records:{},history:[]};
  const inv={bins:[{id:"b",path:"Video"}],clips:[],handles:new Map()};
  const state={files:[wav()],problems:[],txts:[]};
  const host={resolveProject:async binding=>binding?.path===project.path?project:null,inventory:async()=>{if(state.fail)throw new Error(state.fail);return inv;},
    applyChange:async(p,c)=>{log.push(c);if(c.kind==="new-file"||c.kind==="fragmented")inv.clips.push({id:"c"+log.length,mediaPath:c.path,parentPath:c.target});}};
  const store={loadWorkspace:async()=>({version:1,importProject:{path:project.path,name:project.name}}),saveWorkspace:async()=>{},
    defaults:()=>JSON.parse(JSON.stringify(base)),load:async()=>JSON.parse(disk.saved||JSON.stringify(base)),save:async(_,value)=>{disk.saved=JSON.stringify(value);},diagnostic:async()=>{}};
  const sequence={receipts:[],async readReceipts(){return {imports:this.receipts};},async snapshot(){return {ledger:{imports:this.receipts},fingerprint:JSON.stringify(this.receipts)};},
    async apply(entry,item,save){await save();log.push({kind:"append",path:entry.path});this.receipts.push({key:entry.key});},async keep(entry){this.receipts.push({key:entry.key});}};
  class Scanner {
    async scan(){return {root:"D:/Media",dirs:[{rel:"",identity:"dir"}],files:state.files,txts:state.txts,problems:state.problems,...(state.error?{error:state.error}:{})};}
    async validate(f){if(f.path.endsWith(".txt"))return;if(!state.files.some(x=>x.path===f.path&&x.size===f.size&&x.mtime===f.mtime))throw new Error("Source changed after analysis.");}
    async txt(p){return state.txt?.(p)||{path:p,error:"missing"};}
  }
  const marker=markers||{analyze:async()=>({media:[],warnings:[],changes:[]})};
  const filename=path.resolve("plugin/controller.js"),mod={exports:{}};
  vm.runInThisContext("(function(require,module,exports){"+fs.readFileSync(filename,"utf8")+"\n})",{filename})(
    id=>id==="./host/premiere"?host:id==="./host/store"?store:id==="./host/sequence"?sequence:id==="./host/filesystem"?{Scanner}:id==="./host/marker-service"?marker:id==="./host/stats"?null:require(path.resolve("plugin",id)),mod,mod.exports);
  const counts=[];
  const make=()=>new mod.exports.Controller({stats:{recordFragmented:label=>counts.push(label)}});
  return {c:make(),restart:()=>make(),log,inv,disk,state,counts,sequence,imported:()=>log.filter(c=>["new-file","fragmented"].includes(c.kind)).map(c=>path.basename(c.path))};
}
const kinds=batch=>batch.changes.map(c=>c.kind).sort();
// Runs one 5-second poll of start(): the interval callback is captured instead of waiting for
// real time, and the test awaits that callback itself (scan + automatic apply), so the result
// never depends on how many event-loop turns the machine needs.
async function poll(t,c){
  let tick=null;
  const interval=t.mock.method(globalThis,"setInterval",fn=>{tick=fn;return 1;});
  const clear=t.mock.method(globalThis,"clearInterval",()=>{});
  try{c.start();assert.equal(typeof tick,"function","start() schedules the 5-second poll");await tick();}
  finally{c.stop();interval.mock.restore();clear.mock.restore();}
}

test("fragmented Skip is remembered across a new scan, a closed window and a restart",async()=>{
  const x=setup();x.state.files=[frag(),wav()];
  let batch=await x.c.scan();
  const media=batch.changes.find(c=>c.kind==="fragmented");
  assert.equal(await x.c.rememberDecisions(batch,[media],"defer"),true);
  assert.deepEqual(kinds(batch),["new-file"],"the row leaves Needs you at once");
  assert.equal(batch.hasBlocking,false);assert.equal(summary(batch).needs,0);
  batch=await x.c.scan();assert.deepEqual(kinds(batch),["new-file"]);
  assert.equal(new ChangesState().selection(batch).waiting,0,"a new window has nothing waiting");
  const reopened=x.restart();batch=await reopened.scan();
  assert.deepEqual(kinds(batch),["new-file"]);
  assert.deepEqual(reopened.skippedFiles().map(s=>[s.kind,s.path,s.decision]),[["fragmented","D:/Media/a.mp4","skip"]]);
  assert.ok(reopened.skippedFiles()[0].at);
  await reopened.apply(batch);assert.deepEqual(x.imported(),["b.wav"]);
});

test("a changed file asks again and its stale entry is pruned",async()=>{
  const x=setup();x.state.files=[frag(),wav()];
  let batch=await x.c.scan();await x.c.rememberDecisions(batch,batch.changes.filter(c=>c.kind==="fragmented"),"defer");
  x.state.files=[frag({mtime:2,size:200}),wav()];
  batch=await x.c.scan();
  assert.deepEqual(kinds(batch),["fragmented","new-file"]);assert.equal(batch.hasBlocking,true);
  assert.deepEqual(x.c.skippedFiles(),[]);assert.deepEqual(JSON.parse(x.disk.saved).fileDecisions,{});
});

test("Import original is remembered: no repeated question, imported by Automatically",async t=>{
  const x=setup({settings:{mode:"AUTO"}});x.state.files=[frag(),wav()];
  let batch=await x.c.scan();assert.equal(batch.autoWaits,false,"an open fragmented question waits alone (SPEC §6, 2026-12-09)");
  await x.c.rememberDecisions(batch,batch.changes.filter(c=>c.kind==="fragmented"),"original");
  const reopened=x.restart();batch=await reopened.scan();
  const media=batch.changes.find(c=>c.kind==="fragmented");
  assert.equal(media.blocking,false);assert.equal(batch.hasBlocking,false);assert.equal(new ChangesState().selected(media,batch),true);
  await poll(t,reopened);
  assert.deepEqual(x.imported().sort(),["a.mp4","b.wav"]);
});

test("Automatically applies the rest while an open fragmented MP4 waits with its timeline append (SPEC §6, 2026-12-09)",async t=>{
  const x=setup({settings:{mode:"AUTO",sequenceTarget:target}});x.state.files=[file("2026-10-27/a.mp4",{fragmented:true}),file("2026-10-27/c.mp4"),wav()];
  const batch=await x.c.scan();
  assert.equal(batch.autoWaits,false);assert.equal(batch.hasBlocking,true,"manual Sync still opens Changes");
  assert.deepEqual(Decisions.automatic(batch.changes).map(c=>c.kind+" "+path.basename(c.path)).sort(),["append-footage c.mp4","new-file b.wav","new-file c.mp4"]);
  await poll(t,x.c);
  assert.deepEqual(x.imported().sort(),["b.wav","c.mp4"]);
  assert.deepEqual(x.log.filter(c=>c.kind==="append").map(c=>path.basename(c.path)),["c.mp4"],"no append for the waiting file");
  assert.deepEqual(kinds(x.c.batch),["append-footage","fragmented"],"the file and its append wait in Needs you");
  assert.equal(summary(x.c.batch).needs,1,"attention stays on the panel");
  assert.equal(x.c.data.history.filter(h=>h.trigger==="Automatic sync").length,1);
  // A decision item (marker TXT choice) still holds the whole batch.
  const held=Decisions.applyToBatch({changes:[...x.c.batch.changes,{kind:"marker-choice",blocking:true,path:"D:/Media/b.wav"},{kind:"new-file",path:"D:/Media/d.wav"}]},{});
  assert.equal(held.autoWaits,true);
});

test("a skipped fragmented MP4 does not hold Automatically and gives no attention",async t=>{
  const x=setup({settings:{mode:"AUTO"}});x.state.files=[frag(),wav()];
  const batch=await x.c.scan();await x.c.rememberDecisions(batch,batch.changes.filter(c=>c.kind==="fragmented"),"defer");
  const c=x.restart();await poll(t,c);
  assert.deepEqual(x.imported(),["b.wav"]);assert.equal(c.batch.hasBlocking,false);assert.equal(summary(c.batch).needs,0);
});

test("a skipped video gets no timeline append",async()=>{
  const x=setup({settings:{sequenceTarget:target}});x.state.files=[file("2026-10-27/a.mp4",{fragmented:true}),file("2026-10-27/c.mp4")];
  let batch=await x.c.scan();
  assert.equal(batch.changes.filter(c=>c.kind==="append-footage").length,2);
  await x.c.rememberDecisions(batch,batch.changes.filter(c=>c.kind==="fragmented"),"defer");
  assert.deepEqual(batch.changes.filter(c=>c.kind==="append-footage").map(c=>path.basename(c.path)),["c.mp4"]);
  await x.c.apply(batch);
  assert.deepEqual(x.log.filter(c=>c.kind==="append").map(c=>path.basename(c.path)),["c.mp4"]);
});

test("a broken MP4 header does not hold the rest; Skip hides it until the file changes",async t=>{
  const x=setup({settings:{mode:"AUTO"}});x.state.files=[file("bad.mp4",{issue:"Incomplete or invalid MP4 container."}),wav()];
  let batch=await x.c.scan();
  assert.equal(batch.hasBlocking,true,"still visible: manual Sync opens Changes");assert.equal(batch.autoWaits,false);assert.equal(summary(batch).needs,1);
  await poll(t,x.c);
  assert.deepEqual(x.imported(),["b.wav"]);assert.deepEqual(kinds(x.c.batch),["media-error"],"the problem stays visible");
  assert.equal(await x.c.rememberDecisions(x.c.batch,x.c.batch.changes,"skip"),true);
  batch=await x.restart().scan();assert.deepEqual(batch.changes,[]);
  x.state.files=[file("bad.mp4",{issue:"Incomplete or invalid MP4 container.",mtime:5}),wav()];
  assert.deepEqual(kinds(await x.c.scan()),["media-error"]);
});

test("manual Sync without a selection applies everything except problems of single paths",async()=>{
  const x=setup();x.state.files=[file("bad.mp4",{issue:"MP4 box scan limit reached."}),wav()];
  const batch=await x.c.scan();await x.c.apply(batch);
  assert.deepEqual(x.imported(),["b.wav"]);assert.deepEqual(kinds(x.c.batch),["media-error"]);
  const fragmented=setup();fragmented.state.files=[frag(),wav()];
  await assert.rejects(async()=>fragmented.c.apply(await fragmented.c.scan()),/Resolve blocking/,"a decision item still stops an unselected Sync");
  assert.deepEqual(fragmented.imported(),[]);
});

test("scan-timeout and scan-error paths do not hold Automatically and stay visible",async t=>{
  const x=setup({settings:{mode:"AUTO"}});
  x.state.problems=[{kind:"scan-timeout",path:"D:/Media/Slow",rel:"Slow",message:"The disk did not answer within 10 s (read folder).",unobserved:true},
    {kind:"scan-error",path:"D:/Media/x.wav",rel:"x.wav",message:"Network error",unobserved:true}];
  const batch=await x.c.scan();assert.equal(batch.autoWaits,false);assert.equal(batch.hasBlocking,true);
  await poll(t,x.c);
  assert.deepEqual(x.imported(),["b.wav"]);assert.deepEqual(kinds(x.c.batch),["scan-error","scan-timeout"]);
  assert.equal(x.c.data.history.length,1,"no empty Sync every poll");
  await x.c.rememberDecisions(x.c.batch,x.c.batch.changes.filter(c=>c.kind==="scan-error"),"skip");
  assert.deepEqual(kinds(await x.c.scan()),["scan-timeout"]);
  x.state.problems=x.state.problems.filter(p=>p.kind==="scan-timeout");
  await x.c.scan();assert.deepEqual(x.c.skippedFiles(),[],"the path reads fine again: entry removed");
});

test("still being written is a footnote: no attention, no hold, not rememberable",async t=>{
  const x=setup({settings:{mode:"AUTO"}});x.state.files=[file("c.mov",{issue:"Source is still being written. Wait for the next scan.",transient:true}),wav()];
  const batch=await x.c.scan(),waiting=batch.changes.find(c=>c.kind==="media-error");
  assert.equal(waiting.transient,true);assert.equal(batch.hasBlocking,false);assert.equal(summary(batch).needs,0);
  assert.equal(new ChangesState().selection(batch).waiting,0);
  assert.equal(await x.c.rememberDecisions(batch,[waiting],"skip"),false);
  assert.equal(x.c.operation.warnings.length,0);
  await poll(t,x.c);assert.deepEqual(x.imported(),["b.wav"]);
});

test("marker TXT problems can be acknowledged per TXT version",async()=>{
  let version="v1";
  const markers={analyze:async()=>({media:[],changes:[],warnings:[{path:"D:/Media/b.wav",txtPath:"D:/Media/b.txt",message:"Line 2: invalid color.",decision:{kind:"marker-txt",path:"D:/Media/b.wav",version}}]})};
  const x=setup({markers});
  let batch=await x.c.scan();assert.equal(batch.warnings.length,1);assert.equal(x.c.operation.warnings.length,1);
  await x.c.rememberDecisions(batch,batch.warnings,"acknowledged");
  assert.equal(batch.warnings.length,0);
  batch=await x.c.scan();assert.equal(batch.warnings.length,0);assert.equal(x.c.operation.warnings.length,0);
  batch=await x.restart().scan();assert.equal(batch.warnings.length,0);
  assert.deepEqual(x.c.skippedFiles().map(s=>[s.kind,s.decision]),[["marker-txt","acknowledged"]]);
  version="v2";batch=await x.c.scan();assert.equal(batch.warnings.length,1,"an edited TXT is reported again");
});

test("a failed marker import is not retried after a restart until the TXT changes or is chosen again",async()=>{
  const source={path:"D:/Media/b.txt",signature:"sig",size:4,mtime:1,identity:"t",markers:[{seconds:1,color:1,line:1}]};
  const markers={analyze:async()=>({media:[],warnings:[],changes:[{kind:"clip-markers",path:"D:/Media/b.wav",itemId:"clip",source,blocking:false,message:"1 markers"}]}),apply:async()=>{throw new Error("Premiere refused the marker.");}};
  const x=setup({markers});x.inv.clips.push({id:"clip",mediaPath:"D:/Media/b.wav",parentPath:"Video"});x.inv.handles.set("clip",{});
  x.state.txt=()=>({...source});
  await x.c.apply(await x.c.scan());
  const c=x.restart();let batch=await c.scan();
  assert.equal(batch.changes.some(ch=>ch.kind==="clip-markers"),false);
  assert.match(batch.warnings[0].message,/refused/);
  await c.rememberDecisions(batch,batch.warnings,"acknowledged");
  batch=await c.scan();assert.equal(batch.warnings.length,0);assert.equal(batch.changes.length,0);
  await c.chooseMarkers({path:"D:/Media/b.wav",itemId:"clip"},"D:/Media/b.txt");
  batch=await c.scan();assert.equal(batch.changes.filter(ch=>ch.kind==="clip-markers").length,1,"choosing the TXT again retries");
});

test("the missing folder date warning can be acknowledged per file version",async()=>{
  const x=setup({settings:{sequenceTarget:target}});x.state.files=[file("Developer/a.mp4")];
  let batch=await x.c.scan();
  assert.equal(batch.sequenceWarnings.length,1);assert.equal(x.c.operation.warnings.length,1);
  await x.c.rememberDecisions(batch,batch.sequenceWarnings,"acknowledged");
  batch=await x.restart().scan();assert.equal(batch.sequenceWarnings.length,0);
  assert.equal(batch.changes.filter(c=>c.kind==="append-footage").length,1,"acknowledging does not skip the import or its append");
  batch=await x.c.scan();assert.equal(x.c.operation.warnings.length,0);
});

test("Ask again returns one question or all of them on the next scan",async()=>{
  const x=setup();x.state.files=[frag(),file("c.mp4",{fragmented:true}),wav()];
  let batch=await x.c.scan();await x.c.rememberDecisions(batch,batch.changes.filter(c=>c.kind==="fragmented"),"defer");
  assert.equal(x.c.skippedFiles().length,2);
  const [first]=x.c.skippedFiles();
  assert.equal(await x.c.askAgain(first.key),true);
  assert.deepEqual(x.c.batch.changes.filter(c=>c.kind==="fragmented").map(c=>c.path),[first.path]);
  assert.equal(x.c.skippedFiles().length,1);
  await x.c.askAgain();
  assert.equal(x.c.batch.changes.filter(c=>c.kind==="fragmented").length,2);assert.deepEqual(x.c.skippedFiles(),[]);
  assert.equal(await x.c.askAgain(),false);
});

test("entries for removed files are pruned; paused or unreadable scopes keep theirs",async()=>{
  const x=setup();x.state.files=[frag(),wav()];
  let batch=await x.c.scan();await x.c.rememberDecisions(batch,batch.changes.filter(c=>c.kind==="fragmented"),"defer");
  // The folder holding the file is not readable this time: the entry is kept.
  x.state.files=[wav()];x.state.problems=[{kind:"scan-timeout",path:"D:/Media",rel:"",message:"slow",unobserved:true}];
  await x.c.scan();assert.equal(x.c.skippedFiles().length,1);
  x.state.problems=[];x.c.data.links[0].paused=true;await x.c.scan();assert.equal(x.c.skippedFiles().length,1);
  x.c.data.links[0].paused=false;await x.c.scan();
  assert.deepEqual(x.c.skippedFiles(),[]);assert.deepEqual(JSON.parse(x.disk.saved).fileDecisions,{});
  // A decision made in a new-link preview that was cancelled is kept: no saved link ever read it.
  await x.c.rememberDecisions(null,[{kind:"fragmented",path:"E:/Elsewhere/p.mp4",file:{size:1,mtime:1}}],"defer");
  assert.equal(x.c.skippedFiles().length,1);await x.c.scan();assert.equal(x.c.skippedFiles().length,1);
});

// Tester regression (Premiere 25.6.2): Skip → the link's bin is deleted → Bin missing must not
// drop the decision; after the bin is back the unchanged file is not in Needs you again.
async function skipped(x){
  x.state.files=[frag(),wav()];
  const batch=await x.c.scan();
  assert.equal(await x.c.rememberDecisions(batch,batch.changes.filter(c=>c.kind==="fragmented"),"defer"),true);
  return Object.keys(JSON.parse(x.disk.saved).fileDecisions);
}
const keeps=(x,keys,why)=>{assert.deepEqual(Object.keys(JSON.parse(x.disk.saved).fileDecisions),keys,why);assert.equal(x.c.skippedFiles().length,1,why);};
for(const how of ["create","choose"])test("Skip survives Bin missing and "+(how==="create"?"Create bin again":"Choose bin…"),async()=>{
  const x=setup(),keys=await skipped(x);
  x.inv.bins.length=0;
  let batch=await x.c.scan();
  assert.ok(batch.changes.some(c=>c.kind==="bin-missing"));
  keeps(x,keys,"the decision stays while the bin is missing");
  if(how==="create")await x.c.recreateLinkBin("a");
  else{x.inv.bins.push({id:"n",path:"Other"});await x.c.chooseLinkBin("a",{id:"n",path:"Other"});}
  batch=x.c.batch;
  assert.equal(batch.changes.some(c=>c.kind==="fragmented"),false,"the unchanged file is not asked again");
  assert.equal(summary(batch).needs,0);keeps(x,keys,"the decision stays after recovery");
});
test("a decision is kept while its link or path is not read or planned completely",async()=>{
  const cases=[
    ["unavailable link",x=>{x.state.files=[];x.state.error="Source unavailable";}],
    ["paused link",x=>{x.state.files=[wav()];x.c.data.links[0].paused=true;}],
    ["scan-slow link",x=>{x.state.files=[wav()];x.state.problems=[{kind:"scan-slow",path:"D:/Media",message:"slow",unobserved:true}];}],
    ["scan-timeout path",x=>{x.state.files=[wav()];x.state.problems=[{kind:"scan-timeout",path:"D:/Media/a.mp4",message:"slow",unobserved:true}];}],
    ["scan-error path",x=>{x.state.files=[wav()];x.state.problems=[{kind:"scan-error",path:"D:/Media/a.mp4",message:"failed",unobserved:true}];}],
    ["ignored file",x=>{x.c.data.ignored=[{kind:"file",path:"D:/Media/a.mp4"}];}],
    ["ignored folder",x=>{x.c.data.ignored=[{kind:"folder",path:"D:/Media"}];}],
  ];
  for(const [name,change] of cases){
    const x=setup(),keys=await skipped(x);
    change(x);await x.c.scan();keeps(x,keys,name);
  }
  // A failed analysis prunes nothing, even when the file looks gone.
  const x=setup(),keys=await skipped(x);
  x.state.files=[wav()];x.state.fail="Premiere is busy";
  await assert.rejects(x.c.scan(),/busy/);keeps(x,keys,"failed analyze");
});
test("a decision is dropped when its file is deleted or changed, or its link is removed",async()=>{
  let x=setup();await skipped(x);
  x.state.files=[wav()];await x.c.scan();assert.deepEqual(x.c.skippedFiles(),[],"deleted from disk");
  x=setup();await skipped(x);
  x.state.files=[frag({mtime:5}),wav()];await x.c.scan();assert.deepEqual(x.c.skippedFiles(),[],"changed on disk");
  x=setup();await skipped(x);
  x.c.data.links=[];x.c.data.records={};await x.c.scan();
  assert.deepEqual(x.c.skippedFiles(),[]);assert.deepEqual(JSON.parse(x.disk.saved).fileDecisions,{},"removed link");
});

test("statistics count a fragmented MP4 once per version, not per Sync",async()=>{
  const x=setup();x.state.files=[frag(),wav()];
  await x.c.apply(await x.c.scan(),[]);await x.c.apply(await x.c.scan(),[]);
  assert.deepEqual(x.counts,["seen","skip"]);
  const c=x.restart();await c.apply(await c.scan(),[]);assert.deepEqual(x.counts,["seen","skip"],"also after a restart");
  const batch=await c.scan();await c.rememberDecisions(batch,batch.changes.filter(ch=>ch.kind==="fragmented"),"defer");
  assert.deepEqual(x.counts,["seen","skip"]);
  await c.askAgain();await c.rememberDecisions(c.batch,c.batch.changes.filter(ch=>ch.kind==="fragmented"),"original");
  await c.apply(await c.scan());assert.deepEqual(x.counts,["seen","skip","original"]);
  x.state.files=[frag({mtime:9}),wav()];x.inv.clips.length=0;await c.apply(await c.scan(),[]);
  assert.deepEqual(x.counts,["seen","skip","original","seen","skip"],"a new version is a new file");
});

test("file decisions core: refs, transient waits and the default Sync selection",()=>{
  const changes=[{kind:"fragmented",blocking:true,path:"D:/a.mp4",file:{size:1,mtime:2,identity:"x"}},{kind:"media-error",blocking:true,transient:true,path:"D:/b.mov"},{kind:"scan-slow",blocking:true,path:"D:/M"},{kind:"unavailable",blocking:true,path:"D:/N"},{kind:"new-file",blocking:false,path:"D:/c.wav"}];
  assert.deepEqual(Decisions.ref(changes[0]),{kind:"fragmented",path:"D:/a.mp4",version:"1:2:x"});
  assert.equal(Decisions.ref(changes[1]),null);
  assert.deepEqual(Decisions.unattended(changes).map(c=>c.kind),["fragmented","unavailable","new-file"]);
  const batch=Decisions.applyToBatch({changes:changes.slice(1)},{});
  assert.equal(batch.autoWaits,true,"an unavailable link still holds Automatically");
  assert.equal(Decisions.applyToBatch({changes:changes.slice(1,3)},{}).autoWaits,false);
});

// The real scanner with a fake disk: three timeouts in a row end the scan of the link.
function loadFilesystem(io) {
  const mod={exports:{}},filename=path.resolve("plugin/host/filesystem.js");
  vm.runInThisContext("(function(require,module,exports){"+fs.readFileSync(filename,"utf8")+"\n})",{filename})(id=>id==="./io"?io:require(path.resolve("plugin/host",id)),mod,mod.exports);
  Object.assign(mod.exports.LIMITS,{timeoutMs:30,pauseMs:10000,maxPauseMs:10000});
  return mod.exports;
}
test("three timeouts in a row stop the scan of a link with one problem and no removals",async()=>{
  const names=["a.wav","h1.mp4","h2.mp4","h3.mp4","h4.mp4","z.wav"],calls=[],never=new Promise(()=>{});
  const stat=(dir,ino)=>({ino,dev:1,birthtimeMs:1,size:16,mtimeMs:1000,isFile:()=>!dir,isDirectory:()=>dir,isSymbolicLink:()=>false});
  const io={lstat:async p=>{calls.push("lstat "+p);return p==="D:/Media"?stat(true,1):stat(false,names.indexOf(path.posix.basename(p))+2);},
    readdir:async()=>names,open:async p=>{calls.push("open "+p);return never;},read:async()=>({bytesRead:0}),close:async()=>{},readFile:async()=>""};
  const F=loadFilesystem(io),link={id:"a",folderPath:"D:/Media",subfolders:true,binPath:"Video",binId:"b"};
  const scan=await new F.Scanner().scan(link,"D:/P.prproj");
  assert.equal(scan.error,undefined,"the link stays available");
  assert.deepEqual(scan.problems.map(p=>[p.kind,p.path,p.unobserved]),[["scan-slow","D:/Media",true]]);
  assert.match(scan.problems[0].message,/too slowly/);
  assert.deepEqual(scan.files.map(f=>f.rel),["a.wav"]);
  assert.equal(calls.includes("open D:/Media/h4.mp4"),false);assert.equal(calls.includes("lstat D:/Media/z.wav"),false);
  // A previously imported file that was not read this time is neither missing nor in conflict.
  const plan=planSync({links:[link],scans:{a:scan},inventory:{bins:[{id:"b",path:"Video"}],clips:[{id:"z",mediaPath:"D:/Media/z.wav",parentPath:"Video"}]},
    records:{a:{files:[{path:"D:/Media/z.wav",rel:"z.wav",itemId:"z",identity:"z",size:16}],dirs:[]}}});
  assert.deepEqual(plan.changes.map(c=>c.kind).sort(),["new-file","scan-slow"]);
  assert.equal(plan.next.a.files.some(f=>f.itemId==="z"),true);
  assert.equal(Decisions.waits(plan.changes.find(c=>c.kind==="scan-slow")),false);
});

// ---- P2-01: the poll while the main window is open (SPEC §19, §20.3) ----
test("with only the main window open the poll refreshes data quietly and never applies",async t=>{
  const x=setup({settings:{mode:"AUTO"}});
  let batch=await x.c.scan();const op=x.c.operation;
  x.c.dialogOpen=true;x.c.canRefresh=()=>true;let emits=0,busySeen=false;x.c.onChange(()=>{emits++;busySeen||=x.c.busy;});
  x.state.files=[wav(),file("new.wav")];
  await poll(t,x.c);
  assert.deepEqual(x.c.batch.changes.map(c=>P.basename(c.path)).sort(),["b.wav","new.wav"],"the new file is found");
  assert.equal(emits,1);assert.equal(busySeen,false,"no running operation is shown");
  assert.equal(x.c.operation,op,"the window keeps the last operation details");
  assert.deepEqual(x.log,[],"Automatically does not apply under the window");
  batch=x.c.batch;await poll(t,x.c);
  assert.equal(emits,1,"an unchanged result redraws nothing");
  assert.deepEqual(x.c.batch.changes.map(c=>c.path),batch.changes.map(c=>c.path));
});
test("the poll does not read while a nested dialog, a picker or an Apply holds the window",async t=>{
  const x=setup();await x.c.scan();
  const scan=x.c.scanner.scan.bind(x.c.scanner);let reads=0;x.c.scanner.scan=async(...a)=>{reads++;return scan(...a);};
  x.c.dialogOpen=true;x.c.canRefresh=()=>false;
  await poll(t,x.c);assert.equal(reads,0,"nested dialog or folder picker");
  x.c.canRefresh=()=>true;x.c.busy=true;
  await poll(t,x.c);assert.equal(reads,0,"Apply running");
  x.c.busy=false;await poll(t,x.c);assert.equal(reads,1);
});
test("a refresh loses to an explicit scan and keeps a decision remembered meanwhile",async()=>{
  const x=setup();x.state.files=[frag(),wav()];let batch=await x.c.scan();
  x.c.canRefresh=()=>true;
  // An explicit scan started during the refresh waits for it and its own result wins.
  x.state.files=[frag(),wav(),file("c.wav")];
  const refresh=x.c.refresh(),explicit=x.c.scan();
  assert.equal(await refresh,false);const scanned=await explicit;assert.equal(x.c.batch,scanned);
  // Skip answered while the refresh reads: the refreshed batch does not ask again.
  const media=x.c.batch.changes.find(c=>c.kind==="fragmented");
  const pending=x.c.refresh();await x.c.rememberDecisions(x.c.batch,[media],"defer");await pending;
  assert.ok(!x.c.batch.changes.some(c=>c.kind==="fragmented"));
  assert.equal(x.c.batch.skipped.length,1);
});
