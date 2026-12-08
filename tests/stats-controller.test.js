"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const {createStats}=require("../plugin/host/stats");

function setup(files,{timeouts=()=>0}={}) {
  const project={path:"D:/Prod/Footage.prproj",name:"Footage"},log=[];
  const data={version:1,links:[{id:"a",binId:"b",binPath:"Video",folderPath:"D:/Media",subfolders:true}],settings:{mode:"ASK",mp4:"ASK"},records:{},history:[]};
  const inv={bins:[{id:"b",path:"Video"}],clips:[],handles:new Map()};
  const host={resolveProject:async binding=>binding?.path===project.path?project:null,inventory:async()=>inv,
    applyChange:async(p,c)=>{log.push(c);if(c.kind==="new-file"||c.kind==="fragmented")inv.clips.push({id:"c"+log.length,mediaPath:c.path,parentPath:c.target});}};
  const store={loadWorkspace:async()=>({version:1,importProject:{path:project.path,name:project.name}}),saveWorkspace:async()=>{},defaults:()=>JSON.parse(JSON.stringify(data)),load:async()=>JSON.parse(JSON.stringify(data)),save:async()=>{},diagnostic:async()=>{}};
  class Scanner {async scan(){return {dirs:[{rel:"",identity:"dir"}],files};} async validate(){}}
  const markers={analyze:async()=>({media:[],warnings:[],changes:[]})};
  const filename=path.resolve("plugin/controller.js"),mod={exports:{}};
  vm.runInThisContext("(function(require,module,exports){"+fs.readFileSync(filename,"utf8")+"\n})",{filename})(
    id=>id==="./host/premiere"?host:id==="./host/store"?store:id==="./host/filesystem"?{Scanner,scanTimeouts:timeouts}:id==="./host/marker-service"?markers:id==="./host/stats"?null:require(path.resolve("plugin",id)),mod,mod.exports);
  return {Controller:mod.exports.Controller,log};
}
const file=(name,extra={})=>({path:"D:/Media/"+name,rel:name,size:100,mtime:1,identity:name,...extra});
function memoryStats() {
  const storage={text:null,async read(){return this.text;},async write(_,t){this.text=t;}};
  return createStats({storage,fetch:async()=>({status:204}),now:()=>Date.now(),premiereVersion:()=>"25.6.2",platform:()=>"win32",pluginVersion:async()=>"0.3.0",endpoint:"",flushIntervalMs:0});
}

test("Sync with a fake host raises the counters by the expected amounts",async()=>{
  let timeouts=0;
  const x=setup([file("a.mp4"),file("b.wav"),file("c.png"),file("d.mp4",{fragmented:true}),file("e.mp4",{fragmented:true})],{timeouts:()=>timeouts});
  const stats=memoryStats(),c=new x.Controller({stats});
  timeouts=0;const batch=await c.scan();
  const fragments=batch.changes.filter(ch=>ch.kind==="fragmented");assert.equal(fragments.length,2);
  const keep=fragments.find(ch=>ch.path.endsWith("d.mp4")),selected=batch.changes.filter(ch=>ch!==fragments.find(f=>f!==keep)).map(ch=>ch.id);
  const scan=c.scanner.scan.bind(c.scanner);let slow=true;c.scanner.scan=async(...args)=>{if(slow){timeouts+=2;slow=false;}return scan(...args);};// two disk timeouts during the Sync rescan
  await c.apply(batch,selected,{[keep.id]:"original"});
  await stats.flush();
  const p=JSON.parse(await stats.nextPayloadText());
  assert.equal(p.counters.syncManual,1);assert.equal(p.counters.syncAuto,0);
  assert.deepEqual([p.counters.filesVideo,p.counters.filesAudio,p.counters.filesOther],[2,1,1]);
  assert.deepEqual([p.counters.fragmentedSeen,p.counters.fragmentedImportOriginal,p.counters.fragmentedSkipped],[2,1,1]);
  assert.equal(p.counters.scanTimeouts,2);
  assert.equal(p.timing.syncCount,1);assert.equal(p.timing.scanCount,3,"scan, Sync rescan, post-Sync analysis");
  assert.deepEqual(p.settings,{links:1,timeline:false,auto:false});
  assert.deepEqual(p.counters.warnings,{});assert.deepEqual(p.counters.errors,{});

  const autoBatch=await c.scan();assert.equal(autoBatch.changes.filter(ch=>ch.kind==="fragmented").length,1);
  await c.apply(autoBatch,autoBatch.changes.filter(ch=>ch.kind!=="fragmented").map(ch=>ch.id),{},{trigger:"Automatic sync"});
  const q=JSON.parse(await stats.nextPayloadText());
  assert.equal(q.counters.syncAuto,1);
  // SPEC §20.7: a still-waiting fragmented MP4 is counted once per file version, not per Sync.
  assert.equal(q.counters.fragmentedSeen,2);assert.equal(q.counters.fragmentedSkipped,1);assert.equal(q.counters.filesVideo,2);
});

test("a failed Sync counts one error and no Sync",async()=>{
  const x=setup([file("a.mp4")]),stats=memoryStats(),c=new x.Controller({stats});
  const batch=await c.scan();x.log.length=0;
  const apply=c.analyze.bind(c);let calls=0;c.analyze=async links=>{if(++calls===1)throw new Error("Simulated failure D:/Secret/path");return apply(links);};
  await assert.rejects(()=>c.apply(batch));
  const p=JSON.parse(await stats.nextPayloadText());
  assert.equal(p.counters.syncManual,0);assert.deepEqual(p.counters.errors,{sync:1});
  assert.equal((await stats.nextPayloadText()).includes("Secret"),false);
});

test("statistics that throw in every method do not change Sync",async()=>{
  const thrower=new Proxy({},{get:()=>()=>{throw new Error("stats broken");}});
  const rejecter=new Proxy({},{get:()=>async()=>{throw new Error("stats broken");}});
  const exploding=new Proxy({},{get:()=>{throw new Error("no property");}});
  const files=()=>[file("a.mp4"),file("b.wav"),file("d.mp4",{fragmented:true})];
  const reference=setup(files()),plain=new reference.Controller({stats:null});
  const base=await plain.scan();await plain.apply(base,base.changes.map(ch=>ch.id),{[base.changes.find(ch=>ch.kind==="fragmented").id]:"original"});
  for(const stats of [thrower,rejecter,exploding]){
    const x=setup(files(),{timeouts:()=>{throw new Error("timeouts broken");}}),c=new x.Controller({stats});
    const batch=await c.scan();
    await c.apply(batch,batch.changes.map(ch=>ch.id),{[batch.changes.find(ch=>ch.kind==="fragmented").id]:"original"});
    assert.deepEqual(x.log.map(ch=>[ch.kind,ch.path]),reference.log.map(ch=>[ch.kind,ch.path]));
    assert.equal(c.data.history[0].status,"completed");assert.equal(c.error,null);
    c.start();c.stop();
  }
});
