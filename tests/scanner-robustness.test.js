"use strict";
// SPEC §20.2 regressions: time limits on disk operations, per-path problems instead of a
// whole-link Unavailable, loop protection with unreliable identities, polling never stops.
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const {planSync}=require("../plugin/core/planner");

function loadFilesystem(io) {
  const mod={exports:{}},filename=path.resolve("plugin/host/filesystem.js");
  vm.runInThisContext("(function(require,module,exports){"+fs.readFileSync(filename,"utf8")+"\n})",{filename})(id=>id==="./io"?io:require(path.resolve("plugin/host",id)),mod,mod.exports);
  Object.assign(mod.exports.LIMITS,{timeoutMs:40,pauseMs:10000,maxPauseMs:10000});
  return mod.exports;
}
const stat=(dir,ino,extra={})=>({ino,dev:1,birthtimeMs:1,size:16,mtimeMs:1000,isFile:()=>!dir,isDirectory:()=>dir,isSymbolicLink:()=>false,...extra});
// A fake disk: `tree` maps a path to {dir, ino, entries}; `hang` holds paths whose next
// operation never answers until released; `fail` holds paths whose operations throw.
function disk(tree) {
  const hang=new Map(),fail=new Set(),calls=[];
  const gate=(p,op)=>{calls.push(op+" "+p);if(fail.has(p))return Promise.reject(new Error("Network error"));const h=hang.get(p);if(h&&(!h.ops||h.ops.includes(op)))return h.promise;return null;};
  const io={
    lstat:async p=>{const g=gate(p,"lstat");if(g)return g;const n=tree[p];if(!n){const e=new Error("no such file");e.code="ENOENT";throw e;}return stat(n.dir,n.ino??0);},
    readdir:async p=>{const g=gate(p,"readdir");if(g)return g;return tree[p].entries;},
    readFile:async p=>{const g=gate(p,"readFile");if(g)return g;return tree[p].text||"";},
    open:async p=>{const g=gate(p,"open");if(g)return g;return {p};},read:async()=>({bytesRead:0}),close:async()=>{}
  };
  const hold=p=>{let release;const promise=new Promise(r=>release=r);hang.set(p,{promise});return value=>{hang.delete(p);release(value);};};
  return {io,hang,fail,calls,hold};
}
const media=()=>({
  "D:/Media":{dir:true,ino:1,entries:["a.wav","bad.wav","Sub","Other"]},
  "D:/Media/a.wav":{ino:2},"D:/Media/bad.wav":{ino:3},
  "D:/Media/Sub":{dir:true,ino:4,entries:["s.wav"]},"D:/Media/Sub/s.wav":{ino:5},
  "D:/Media/Other":{dir:true,ino:6,entries:["o.wav"]},"D:/Media/Other/o.wav":{ino:7}
});
const link={id:"a",folderPath:"D:/Media",subfolders:true,binPath:"Video",binId:"b"};
const inventory=()=>({bins:[{id:"b",path:"Video"},{id:"sb",path:"Video/Sub"},{id:"ob",path:"Video/Other"}],clips:[]});

test("1. a hung file is abandoned after the limit, counted, and not called again while it hangs",async()=>{
  const d=disk(media()),F=loadFilesystem(d.io),events=[];F.onScanTimeout(e=>events.push(e));
  const release=d.hold("D:/Media/bad.wav");
  const started=Date.now(),first=await new F.Scanner().scan(link,"D:/P.prproj");
  assert.ok(Date.now()-started<2000);
  assert.equal(first.error,undefined);
  assert.deepEqual(first.files.map(f=>f.rel).sort(),["Other/o.wav","Sub/s.wav","a.wav"]);
  assert.deepEqual(first.problems.map(p=>[p.kind,p.path]),[["scan-timeout","D:/Media/bad.wav"]]);
  assert.equal(F.scanTimeouts(),1);assert.equal(events.length,1);assert.equal(events[0].path,"D:/Media/bad.wav");
  // While the old call still hangs, the next scan does not start a new call on that path.
  const second=await new F.Scanner().scan(link,"D:/P.prproj");
  assert.equal(d.calls.filter(c=>c==="lstat D:/Media/bad.wav").length,1);
  assert.equal(second.problems[0].kind,"scan-timeout");assert.equal(F.scanTimeouts(),1);
  // Once the hung call finally answers, the path is read again on the next scan.
  release(stat(false,3));await new Promise(r=>setTimeout(r,0));
  const third=await new F.Scanner().scan(link,"D:/P.prproj");
  assert.deepEqual(third.problems,[]);assert.equal(third.files.length,4);
});
test("1. after the pause a still-hung path is retried once, with a growing pause",async()=>{
  const d=disk(media()),F=loadFilesystem(d.io);Object.assign(F.LIMITS,{pauseMs:60,maxPauseMs:1000});
  d.hold("D:/Media/bad.wav");
  await new F.Scanner().scan(link,"D:/P.prproj");
  await new Promise(r=>setTimeout(r,80));
  await new F.Scanner().scan(link,"D:/P.prproj");
  assert.equal(d.calls.filter(c=>c==="lstat D:/Media/bad.wav").length,2);assert.equal(F.scanTimeouts(),2);
  await new Promise(r=>setTimeout(r,80)); // second pause is 120 ms: still waiting
  await new F.Scanner().scan(link,"D:/P.prproj");
  assert.equal(d.calls.filter(c=>c==="lstat D:/Media/bad.wav").length,2);
});
test("1. hung folder listing, MP4 header and marker TXT are each limited",async()=>{
  const tree={...media(),"D:/Media":{dir:true,ino:1,entries:["a.wav","clip.mp4","a.txt","Sub"]},"D:/Media/clip.mp4":{ino:8},"D:/Media/a.txt":{ino:9,text:"00:00:01 x"}};
  const d=disk(tree),F=loadFilesystem(d.io);F.LIMITS.maxScanTimeouts=10; // three hangs in a row would otherwise end this scan early (see the limit test)
  // File info answers; only the listing, the MP4 header and the TXT contents hang.
  const never=new Promise(()=>{});
  d.hang.set("D:/Media/Sub",{promise:never,ops:["readdir"]});
  d.hang.set("D:/Media/clip.mp4",{promise:never,ops:["open"]});
  d.hang.set("D:/Media/a.txt",{promise:never,ops:["readFile"]});
  const r=await new F.Scanner().scan(link,"D:/P.prproj");
  assert.equal(r.error,undefined);
  assert.deepEqual(r.problems.map(p=>[p.kind,p.path]),[["scan-timeout","D:/Media/Sub"]]);
  const clip=r.files.find(f=>f.rel==="clip.mp4");assert.equal(clip.issueKind,"scan-timeout");assert.match(clip.issue,/did not answer/);
  assert.match(r.txts[0].error,/did not answer/);
  assert.ok(r.files.some(f=>f.rel==="a.wav"));assert.equal(F.scanTimeouts(),3);
});
test("2. a failing file or subfolder is a path problem; the rest of the link is planned as usual",async()=>{
  const d=disk(media()),F=loadFilesystem(d.io);d.fail.add("D:/Media/bad.wav");d.fail.add("D:/Media/Sub");
  const scan=await new F.Scanner().scan(link,"D:/P.prproj");
  assert.equal(scan.error,undefined);
  assert.deepEqual(scan.problems.map(p=>[p.kind,p.rel]),[["scan-error","bad.wav"],["scan-error","Sub"]]);
  // Sub/s.wav and the Sub bin were synced before; Other/o.wav has no identity record yet.
  const records={a:{files:[{path:"D:/Media/Sub/s.wav",rel:"Sub/s.wav",itemId:"c1",size:16,mtime:1000,identity:null}],dirs:[{path:"D:/Media/Sub",rel:"Sub",binId:"sb",binPath:"Video/Sub",identity:null}]}};
  const inv=inventory();inv.clips.push({id:"c1",mediaPath:"D:/Media/Sub/s.wav",parentPath:"Video/Sub"});
  const plan=planSync({links:[link],scans:{a:scan},inventory:inv,records});
  assert.ok(!plan.changes.some(c=>c.kind==="unavailable"));
  assert.ok(!plan.changes.some(c=>c.kind==="conflict"),JSON.stringify(plan.changes));
  assert.deepEqual(plan.changes.filter(c=>c.kind==="new-file").map(c=>c.path).sort(),["D:/Media/Other/o.wav","D:/Media/a.wav"]);
  const problems=plan.changes.filter(c=>c.kind==="scan-error");
  assert.deepEqual(problems.map(c=>[c.path,c.blocking]),[["D:/Media/bad.wav",true],["D:/Media/Sub",true]]);
  // The unread folder keeps its record for the next scan.
  assert.ok(plan.next.a.files.some(f=>f.itemId==="c1"));
});
test("2. only the link root decides Unavailable",async()=>{
  const d=disk(media()),F=loadFilesystem(d.io);d.fail.add("D:/Media");
  let scan=await new F.Scanner().scan(link,"D:/P.prproj");
  assert.match(scan.error,/Network error/);
  assert.deepEqual(planSync({links:[link],scans:{a:scan},inventory:inventory()}).changes.map(c=>c.kind),["unavailable"]);
  d.fail.delete("D:/Media");d.hold("D:/Media");
  scan=await new F.Scanner().scan(link,"D:/P.prproj");
  assert.equal(scan.errorKind,"scan-timeout");
  assert.deepEqual(planSync({links:[link],scans:{a:scan},inventory:inventory()}).changes.map(c=>c.kind),["unavailable"]);
});
test("3. unreliable folder identities on network volumes do not stop the scan",async()=>{
  // Every folder reports the same dev:ino, as some network/cloud drives do.
  const tree=media();for(const value of Object.values(tree))if(value.dir)value.ino=1;
  tree["D:/Media/Sub"].entries=["s.wav","Deep"];tree["D:/Media/Sub/Deep"]={dir:true,ino:1,entries:["d.wav"]};tree["D:/Media/Sub/Deep/d.wav"]={ino:9};
  const F=loadFilesystem(disk(tree).io),r=await new F.Scanner().scan(link,"D:/P.prproj");
  assert.equal(r.error,undefined);assert.deepEqual(r.problems,[]);
  assert.deepEqual(r.files.map(f=>f.rel).sort(),["Other/o.wav","Sub/Deep/d.wav","Sub/s.wav","a.wav","bad.wav"]);
  // Colliding identities are not trusted for folder rename detection.
  for(const dir of r.dirs.filter(x=>["","Sub","Sub/Deep"].includes(x.rel)))assert.equal(dir.identity,null,dir.rel);
});
test("3. a real loop back to an ancestor is still caught, below the root",async()=>{
  const tree=media();tree["D:/Media/Sub"].entries=["s.wav","Back"];tree["D:/Media/Sub/Back"]={dir:true,ino:4,entries:["s.wav","Back"]};
  const F=loadFilesystem(disk(tree).io),r=await new F.Scanner().scan(link,"D:/P.prproj");
  assert.equal(r.error,undefined);
  assert.deepEqual(r.problems.map(p=>[p.kind,p.path]),[["scan-error","D:/Media/Sub/Back"]]);assert.match(r.problems[0].message,/folder loop/);
  assert.equal(r.files.filter(f=>f.rel==="Sub/s.wav").length,1);
});

function controller(F) {
  const project={path:"D:/P.prproj",name:"P",guid:"g"};
  const data={version:1,links:[{...link}],settings:{mode:"ASK",mp4:"ASK"},records:{},history:[]};
  const host={resolveProject:async()=>project,inventory:async()=>inventory(),ppro:{Project:{getActiveProject:async()=>project}}};
  const store={loadWorkspace:async()=>({version:1,importProject:{path:project.path,name:project.name}}),saveWorkspace:async()=>{},defaults:()=>JSON.parse(JSON.stringify(data)),load:async()=>JSON.parse(JSON.stringify(data)),save:async()=>{},diagnostic:async()=>{}};
  const sequence={async readReceipts(){return {imports:[]};},async snapshot(){return {ledger:{imports:[]},fingerprint:"[]"};}};
  const markers={analyze:async()=>({media:[],warnings:[],changes:[]})};
  const filename=path.resolve("plugin/controller.js"),mod={exports:{}};
  vm.runInThisContext("(function(require,module,exports){"+fs.readFileSync(filename,"utf8")+"\n})",{filename})(id=>id==="./host/premiere"?host:id==="./host/store"?store:id==="./host/sequence"?sequence:id==="./host/filesystem"?F:id==="./host/marker-service"?markers:require(path.resolve("plugin",id)),mod,mod.exports);
  return new mod.exports.Controller();
}
test("4. polling survives a hung root and replaces a stale Unavailable with the fresh result",async()=>{
  const d=disk(media()),F=loadFilesystem(d.io),c=controller(F);
  const release=d.hold("D:/Media");
  let tick;const original=global.setInterval;global.setInterval=fn=>{tick=fn;return 1;};
  try{c.start();}finally{global.setInterval=original;}
  await tick();
  assert.equal(c.busy,false);
  assert.deepEqual(c.batch.changes.map(x=>x.kind),["unavailable"]);
  // Still hung: the next poll runs on schedule, answers at once and keeps polling.
  await tick();
  assert.equal(c.busy,false);assert.equal(d.calls.filter(x=>x==="lstat D:/Media").length,1);
  // The folder answers again: the next poll clears Unavailable without user action.
  release(stat(true,1));await new Promise(r=>setTimeout(r,0));
  await tick();
  assert.equal(c.busy,false);
  assert.ok(!c.batch.changes.some(x=>x.kind==="unavailable"));
  assert.equal(c.batch.changes.filter(x=>x.kind==="new-file").length,4);
  c.timer=null;
});
test("4. an exception inside one scan releases busy and the next poll still runs",async()=>{
  const d=disk(media()),F=loadFilesystem(d.io),c=controller(F);
  let tick;const original=global.setInterval;global.setInterval=fn=>{tick=fn;return 1;};
  try{c.start();}finally{global.setInterval=original;}
  const scan=c.scanner.scan;let thrown=false;c.scanner.scan=async(...args)=>{if(!thrown){thrown=true;throw new Error("boom");}return scan.apply(c.scanner,args);};
  await tick();
  assert.equal(c.busy,false);assert.equal(c.error,"boom");
  await tick();
  assert.equal(c.busy,false);assert.equal(c.error,null);assert.equal(c.batch.changes.filter(x=>x.kind==="new-file").length,4);
  c.timer=null;
});
