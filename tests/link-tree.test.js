"use strict";
// SPEC §20.3: the Links row expands into the folders and files of the link.
const test=require("node:test"),assert=require("node:assert/strict");
const T=require("../plugin/core/link-tree"),Sort=require("../plugin/core/sort");
const {setup}=require("./helpers/ui");

const ROOT="D:/Media";
const scanOf=(files,dirs)=>({root:ROOT,files:files.map(rel=>({path:ROOT+"/"+rel,rel,size:1,mtime:1})),dirs:(dirs||[...new Set(files.map(rel=>rel.split("/").slice(0,-1)).filter(p=>p.length).flatMap(p=>p.map((_,i)=>p.slice(0,i+1).join("/"))))]).map(rel=>({rel,path:ROOT+"/"+rel})),txts:[],problems:[]});
function sample(){
  const scan=scanOf(["Day 01/A/a1.mp4","Day 01/A/a2.mp4","Day 01/B/b1.mp4","Day 02/c1.mp4","Day 02/c2.mp4","Day 10/d1.mp4","root.mp4"]);
  const changes=[
    {id:"0",kind:"new-file",linkId:"l",path:ROOT+"/Day 02/c1.mp4",file:{size:1,mtime:1}},
    {id:"1",kind:"fragmented",linkId:"l",path:ROOT+"/Day 01/A/a2.mp4",blocking:true,file:{size:1,mtime:1},message:"Fragmented MP4 requires a decision before import."},
    {id:"2",kind:"append-footage",path:ROOT+"/Day 02/c1.mp4"},
    {id:"3",kind:"new-folder",linkId:"l",path:"Footage/Day 02"},
    {id:"4",kind:"new-file",linkId:"other",path:"E:/Else/x.mp4"}
  ];
  const skipped=[{key:"media-error|d:/media/day 02/c2.mp4",path:ROOT+"/Day 02/c2.mp4",kind:"media-error",decision:"skip"}];
  const ignored=[{kind:"file",path:ROOT+"/Day 10/d1.mp4"},{kind:"folder",path:ROOT+"/Proxies",linkId:"l",origin:"excluded"}];
  return T.buildLinkTree({root:ROOT,scan,changes,skipped,ignored,linkId:"l"});
}
const find=(node,name)=>node.children.find(c=>c.name===name);
const names=rows=>rows.map(r=>(r.type==="file"?"  ":"")+(r.type==="problem"?"!"+r.entry.kind:r.type==="more"?"+"+r.hidden:r.node.name));

test("Each folder sums its subtree: pending, problems, skipped and ignored files",()=>{
  const tree=sample(),day1=find(tree.root,"Day 01"),day2=find(tree.root,"Day 02");
  assert.deepEqual(tree.counts,{pending:1,problems:1,skipped:1,ignored:2,files:7});
  assert.deepEqual({...day1.counts},{pending:0,problems:1,skipped:0,ignored:0,files:3});
  assert.equal(day1.state,"problem");assert.equal(find(day1,"A").state,"problem");assert.equal(find(day1,"B").state,"quiet");
  assert.deepEqual({...day2.counts},{pending:1,problems:0,skipped:1,ignored:0,files:2});assert.equal(day2.state,"pending");
  assert.deepEqual(day2.files.map(f=>[f.name,f.state]),[["c1.mp4","pending"],["c2.mp4","skipped"]]);
  assert.equal(find(tree.root,"Day 10").files[0].state,"ignored");
  const proxies=find(tree.root,"Proxies");assert.equal(proxies.state,"ignored");assert.equal(proxies.ignored.origin,"excluded");
  const a2=find(day1,"A").files.find(f=>f.name==="a2.mp4");assert.equal(a2.state,"problem");assert.equal(a2.problems[0].label,"Fragmented MP4");
  // The timeline append and the new bin follow their file; changes of other links stay out.
  assert.equal(day2.files[0].pending.length,1);
  assert.equal(tree.files,7);
});

test("Opening a link opens only the branches that lead to a problem",()=>{
  const tree=sample(),state=T.treeState();
  assert.deepEqual(names(T.visibleRows(tree,state)),["Day 01","A","  a1.mp4","  a2.mp4","B","Day 02","Day 10","Proxies","  root.mp4"]);
  // The user closes the problem branch and opens a quiet one; a redraw keeps both choices.
  T.toggle(find(tree.root,"Day 01"),state);T.toggle(find(tree.root,"Day 02"),state);
  assert.deepEqual(names(T.visibleRows(sample(),state)),["Day 01","Day 02","  c1.mp4","  c2.mp4","Day 10","Proxies","  root.mp4"]);
  T.toggle(find(tree.root,"Day 01"),state);T.toggle(find(tree.root,"Day 02"),state);
  assert.equal(state.expanded.size+state.collapsed.size,0,"back to the default needs no memory");
});

test("Problems only keeps the path to each problem and the problem files",()=>{
  const tree=sample(),rows=T.visibleRows(tree,T.treeState(),{problemsOnly:true});
  assert.deepEqual(names(rows),["Day 01","A","  a2.mp4"]);
  // Without problems the switch has no effect.
  const quiet=T.buildLinkTree({root:ROOT,scan:scanOf(["x.mp4"])});
  assert.deepEqual(names(T.visibleRows(quiet,T.treeState(),{problemsOnly:true})),["  x.mp4"]);
});

test("Folder problems, marker TXT and folder-date warnings and bin conflicts are shown",()=>{
  const scan=scanOf(["Cards/A/a.mp4","Cards/B/b.mp4","c.mp4"]);
  const tree=T.buildLinkTree({root:ROOT,scan,linkId:"l",changes:[
    {id:"0",kind:"scan-timeout",linkId:"l",path:ROOT+"/Cards/B",blocking:true,message:"Reading took too long."},
    {id:"1",kind:"conflict",linkId:"l",path:"Footage/Cards",blocking:true,message:"More than one bin has this path."},
    {id:"2",kind:"new-file",linkId:"l",path:ROOT+"/c.mp4",blocking:true,transient:true,message:"still being written"}
  ],warnings:[{path:ROOT+"/Cards/A/a.mp4",txtPath:ROOT+"/Cards/A/a.txt",message:"Line 4",decision:{kind:"marker-txt",path:ROOT+"/Cards/A/a.mp4",version:"1"}}],
  sequenceWarnings:[{path:ROOT+"/c.mp4",message:"No date",decision:{kind:"folder-date",path:ROOT+"/c.mp4",version:"1"}}]});
  assert.equal(tree.counts.problems,4);
  const rows=T.visibleRows(tree,T.treeState());
  assert.deepEqual(names(rows),["!conflict","Cards","A","  a.mp4","B","!scan-timeout","  b.mp4","  c.mp4"]);
  assert.equal(rows[3].node.problems[0].label,"Marker TXT problem");
  // A file that is still being copied waits quietly and is not a problem of its own.
  const c=tree.root.files[0];assert.equal(c.state,"problem");assert.deepEqual(c.problems.map(p=>p.kind),["folder-date"]);assert.equal(c.pending.length,1);
});

test("Folders before files, natural and case-insensitive order",()=>{
  const tree=T.buildLinkTree({root:ROOT,scan:scanOf(["day 10/x.mp4","Day 2/x.mp4","b.mp4","A10.mp4","a2.mp4"])});
  const state=T.treeState();state.expanded.add(find(tree.root,"Day 2").key);
  assert.deepEqual(names(T.visibleRows(tree,state)),["Day 2","  x.mp4","day 10","  a2.mp4","  A10.mp4","  b.mp4"]);
});

test("Links are sorted by bin path level by level, Project root first",()=>{
  const bins=["Footage/Video","Footage 2","","Footage/Audio","footage/Video/Day 10","Footage/Video/Day 2"];
  assert.deepEqual([...bins].sort(Sort.compareLevels),["","Footage/Audio","Footage/Video","Footage/Video/Day 2","footage/Video/Day 10","Footage 2"]);
});

test("A large link (thousands of files) builds quickly and draws only its open part",()=>{
  const rels=[];for(let d=0;d<400;d++)for(let f=0;f<15;f++)rels.push(`Card ${d}/Clip ${f}/C${f}.mp4`);
  const scan=scanOf(rels),problem=ROOT+"/Card 399/Clip 14/C14.mp4";
  const started=Date.now();
  const tree=T.buildLinkTree({root:ROOT,scan,linkId:"l",changes:[{id:"0",kind:"media-error",linkId:"l",path:problem,blocking:true,file:{size:1,mtime:1},message:"Damaged"}]});
  const rows=T.visibleRows(tree,T.treeState());
  const ms=Date.now()-started;
  assert.equal(tree.files,6000);assert.equal(tree.folders,6401);
  assert.ok(ms<1500,"built in "+ms+" ms");
  // 400 card folders, the open path to the problem (Clip 0…14 inside Card 399) and its file.
  assert.equal(rows.length,400+15+1);
  assert.equal(rows.at(-1).node.path,problem);
  // A folder with many files shows the first ones and a Show all row.
  const flat=T.buildLinkTree({root:ROOT,scan:scanOf(Array.from({length:450},(_,i)=>"f"+i+".mp4"))}),state=T.treeState();
  const limited=T.visibleRows(flat,state);assert.equal(limited.length,201);assert.equal(limited.at(-1).hidden,250);
  state.more.add(flat.root.key);assert.equal(T.visibleRows(flat,state).length,450);
});

// ---- Links tab ----
function linksFixture(){
  const x=setup(),calls={remember:[],ask:[]};
  x.c.data.links=[{id:"l",binId:"v",binPath:"Footage/Video",folderPath:ROOT,subfolders:true}];
  x.c.batch.links=x.c.data.links;
  x.c.batch.scans={l:scanOf(["Day 01/A/a1.mp4","Day 01/A/a2.mp4","Day 02/c1.mp4","Day 02/c2.mp4"])};
  x.c.batch.changes=[{id:"0",kind:"fragmented",linkId:"l",path:ROOT+"/Day 01/A/a2.mp4",blocking:true,file:{size:1,mtime:1},message:"Fragmented MP4 requires a decision before import."},{id:"1",kind:"new-file",linkId:"l",path:ROOT+"/Day 02/c1.mp4",file:{size:1,mtime:1}}];
  x.c.data.ignored=[{kind:"file",path:ROOT+"/Day 02/c2.mp4"}];
  x.c.skippedFiles=()=>[];
  x.c.rememberDecisions=async(batch,items,value)=>{calls.remember.push([items.map(i=>i.path),value]);return true;};
  x.c.askAgain=async key=>{calls.ask.push(key);return true;};
  return {x,calls};
}

test("Links: the arrow opens the tree with the path to the problem; Problems only and actions work",async()=>{
  const {x,calls}=linksFixture();let step=0;
  x.ui.interact=async(title,d)=>{
    const rows=()=>d.querySelector("#rows").innerHTML;
    step++;
    assert.match(rows(),/id="link-expand-0"[^>]*aria-expanded="false"/);
    assert.doesNotMatch(rows(),/link-tree/);
    await d.querySelector("#link-expand-0").click();
    let html=rows();
    assert.match(html,/aria-expanded="true"/);
    assert.match(html,/4 files · 1 pending · 1 ignored/);assert.match(html,/tag amber">1 problem</);
    assert.match(html,/>a2\.mp4<\/span><span class="tag amber"[^>]*>Fragmented MP4</);
    assert.match(html,/Import original/);assert.match(html,/aria-expanded="false">▸ &nbsp; Day 02<\/div>/);
    assert.doesNotMatch(html,/c1\.mp4/,"a branch without problems stays closed");
    // Problems only.
    await d.querySelector("#lt0-only").click();html=rows();
    assert.doesNotMatch(html,/Day 02/);assert.match(html,/a2\.mp4/);
    await d.querySelector("#lt0-all").click();
    // Open Day 02: pending and ignored files with Restore.
    const day2=[...rows().matchAll(/id="(lt0-\d+-toggle)"[^>]*>[^<]*Day 02/g)][0][1];
    await d.querySelector("#"+day2).click();html=rows();
    assert.match(html,/c1\.mp4<\/span><span class="tag ">pending</);assert.match(html,/c2\.mp4<\/span><span class="tag ">ignored</);
    // The problem answer is the one of Changes and is remembered.
    const skip=/id="(lt0-\d+-act-defer)"/.exec(html)[1];await d.querySelector("#"+skip).click();
    assert.deepEqual(calls.remember,[[[ROOT+"/Day 01/A/a2.mp4"],"skip"]]);
    assert.equal(x.ui.view.changes.decision(x.c.batch.changes[0]),"defer");
    const restore=/id="(lt0-\d+-restore)"/.exec(rows())[1];await d.querySelector("#"+restore).click();
    assert.deepEqual(x.c.data.ignored,[]);
    // Switching tabs and polling redraws keep the tree open with the same branches.
    await d.querySelector("#tab-changes").click();await d.querySelector("#tab-links").click();x.c.emit();
    assert.match(rows(),/c1\.mp4/);assert.match(rows(),/a2\.mp4/);
    await d.querySelector("#close").click();
  };
  await x.ui.management();
  assert.equal(step,1);
});

test("Links: paused and unread links explain why there is no tree",async()=>{
  const {x}=linksFixture();x.c.data.links[0].paused=true;x.ui.view.linkTree.open.add("l");
  x.ui.interact=async(title,d)=>{assert.match(d.querySelector("#rows").innerHTML,/Paused\. The folder is not read while the link is paused\./);await d.querySelector("#close").click();};
  await x.ui.management();
  const y=linksFixture();y.x.c.batch.scans={};y.x.ui.view.linkTree.open.add("l");
  y.x.ui.interact=async(title,d)=>{assert.match(d.querySelector("#rows").innerHTML,/Not checked yet/);await d.querySelector("#close").click();};
  await y.x.ui.management();
});

// P2-01: a quiet refresh under the open window redraws the new data with the same view state.
test("Links: a background refresh shows a new file and keeps open branches, choices and checkboxes",async()=>{
  const {x}=linksFixture();let step=0;
  x.ui.interact=async(title,d)=>{
    step++;const rows=()=>d.querySelector("#rows").innerHTML;
    assert.equal(x.ui.windowIdle(),true,"only the window is open");
    await d.querySelector("#link-expand-0").click();
    const day2=[...rows().matchAll(/id="(lt0-\d+-toggle)"[^>]*>[^<]*Day 02/g)][0][1];await d.querySelector("#"+day2).click();
    await d.querySelector("#lt0-only").click();await d.querySelector("#lt0-all").click();
    const state=x.ui.view.changes,[frag,file]=x.c.batch.changes;
    state.decide(frag,"original");state.check(file,false);
    // A context menu or a nested dialog on top of the window stops the refresh.
    x.ui.menuOpen="link-menu-0";assert.equal(x.ui.windowIdle(),false);x.ui.menuOpen=false;
    x.ui.openDialogs++;assert.equal(x.ui.windowIdle(),false);x.ui.openDialogs--;
    x.c.busy=true;assert.equal(x.ui.windowIdle(),false,"Apply running");x.c.busy=false;
    // The poll replaces the batch with a new object, as Controller.refresh() does.
    const scans={l:scanOf(["Day 01/A/a1.mp4","Day 01/A/a2.mp4","Day 02/c1.mp4","Day 02/c2.mp4","Day 02/poll-probe.mp4"])};
    x.c.batch={...x.c.batch,scans,changes:[...x.c.batch.changes.map(c=>({...c})),{id:"2",kind:"new-file",linkId:"l",path:ROOT+"/Day 02/poll-probe.mp4",file:{size:1,mtime:1}}]};
    x.c.emit();
    const html=rows();
    assert.match(html,/poll-probe\.mp4/,"the new file appears without Check now");
    assert.match(html,/5 files · 2 pending · 1 ignored/);
    assert.match(html,/c1\.mp4/,"Day 02 stays open");assert.match(html,/a2\.mp4/,"the problem branch stays open");
    assert.equal(state.decision(x.c.batch.changes[0]),"original","the choice survives the new batch");
    assert.equal(state.selected(x.c.batch.changes[1],x.c.batch),false,"the unchecked file stays unchecked");
    await d.querySelector("#close").click();
  };
  await x.ui.management();
  assert.equal(step,1);
});
