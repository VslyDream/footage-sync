"use strict";
// SPEC §8 «Exclude subfolders», §20.3: one alphabetical tree of folders and files, file rules,
// footer and Links labels; the window flow saves file rules only on Save.
const test=require("node:test"),assert=require("node:assert/strict");
const X=require("../plugin/core/exclude-tree"),LinkTree=require("../plugin/core/link-tree");
const {setup}=require("./helpers/ui");
const root="D:/Footage";
// The folder summary in disk order, as in the user's screenshot.
const DISK=["2026-03-25","2026-03-29","2026-10-01","2026-11-11","2026-11-10","2026-09-30","2026-11-19","2026-03-02"];
function summary({listed=true}={}){
  const folder=(name,entries=[])=>({path:root+"/"+name,parent:root,depth:1,files:entries.length,size:entries.reduce((s,e)=>s+e.size,0),entries:listed?entries:[],listed,complete:listed});
  const day=DISK.map(name=>folder(name,name==="2026-11-10"?[{path:root+"/2026-11-10/clip 10.mp4",name:"clip 10.mp4",size:3e6},{path:root+"/2026-11-10/B.mp4",name:"B.mp4",size:2e6},{path:root+"/2026-11-10/clip 2.mp4",name:"clip 2.mp4",size:1e6},{path:root+"/2026-11-10/a.MOV",name:"a.MOV",size:4e6}]:[{path:root+"/"+name+"/x.mp4",name:"x.mp4",size:1e6}]));
  const top={path:root,parent:null,depth:0,files:2,size:2e6,entries:[{path:root+"/Zed.mp4",name:"Zed.mp4",size:1e6},{path:root+"/alpha.mp4",name:"alpha.mp4",size:1e6}],listed:true,complete:true};
  top.files+=day.reduce((s,n)=>s+n.files,0);top.size+=day.reduce((s,n)=>s+n.size,0);
  return [top,...day];
}
const names=rows=>rows.map(r=>r.type==="file"?r.node.name:r.type==="folder"?r.node.name+"/":r.type);

test("Exclude tree sorts the screenshot's folders naturally, folders before files, and shows files only in open folders",()=>{
  const built=X.summaryTree(root,summary()),view=LinkTree.treeState();
  assert.deepEqual(names(X.rows(built,view).rows),["2026-03-02/","2026-03-25/","2026-03-29/","2026-09-30/","2026-10-01/","2026-11-10/","2026-11-11/","2026-11-19/","alpha.mp4","Zed.mp4"]);
  const day=built.tree.root.children.find(n=>n.name==="2026-11-10");
  assert.equal(X.canOpen(day,built.info),true);
  LinkTree.toggle(day,view);
  assert.deepEqual(names(X.rows(built,view).rows).slice(5,11),["2026-11-10/","a.MOV","B.mp4","clip 2.mp4","clip 10.mp4","2026-11-11/"]);
  // A file row knows its size from the summary listing.
  assert.equal(built.info.get("d:/footage/2026-11-10/clip 10.mp4").size,3e6);
});

test("Exclude tree: a folder opened before the summary listed it says so; the filter finds files of listed branches",()=>{
  const nodes=summary({listed:false});nodes[0].listed=true;
  const built=X.summaryTree(root,nodes),view=LinkTree.treeState(),day=built.tree.root.children[0];
  LinkTree.toggle(day,view);
  assert.deepEqual(names(X.rows(built,view).rows).slice(0,2),["2026-03-02/","loading"]);
  const listed=X.summaryTree(root,summary());
  assert.deepEqual(names(X.rows(listed,LinkTree.treeState(),"CLIP").rows),["clip 2.mp4","clip 10.mp4"]);
  assert.deepEqual(names(X.rows(listed,LinkTree.treeState(),"2026-11-1").rows),["2026-11-10/","2026-11-11/","2026-11-19/"]);
  const capped=X.rows(listed,LinkTree.treeState(),"x.mp4",{matches:3});
  assert.equal(capped.rows.length,3);assert.equal(capped.total,7);
});

test("Exclude selection: unchecking a file makes a file rule, rechecking removes it; an excluded folder keeps an earlier file rule inside",()=>{
  const rules=[{kind:"folder",path:root+"/2026-03-02",linkId:"l",origin:"excluded"},{kind:"file",path:root+"/2026-03-02/x.mp4"},{kind:"file",path:"D:/Elsewhere/y.mp4"},{kind:"folder",path:root}];
  const sel=X.selection(rules,root);
  assert.deepEqual([...sel.folders],[root+"/2026-03-02"]);assert.deepEqual([...sel.files.values()],[root+"/2026-03-02/x.mp4"]);
  // The file inside the excluded folder: excluded, its checkbox cannot bring it back alone.
  assert.deepEqual(X.state(sel,root+"/2026-03-02/x.mp4",false),{excluded:true,covered:true,own:true});
  // Checking the folder again keeps the file's own rule.
  X.setFolder(sel,root+"/2026-03-02",true);
  assert.equal(sel.folders.size,0);assert.deepEqual(X.state(sel,root+"/2026-03-02/x.mp4",false),{excluded:true,covered:false,own:true});
  X.setFile(sel,root+"/2026-03-02/x.mp4",true);assert.equal(sel.files.size,0);
  X.setFile(sel,root+"/2026-11-10/B.mp4",false);X.setFile(sel,root+"/2026-11-10/clip 2.mp4",false);X.setFolder(sel,root+"/2026-03-25",false);
  const built=X.summaryTree(root,summary()),sum=X.totals(sel,built.info);
  assert.deepEqual(sum,{folders:1,files:2,media:3,size:4e6,complete:true});
  assert.equal(X.label(sum.folders,sum.files),"1 folder, 2 files excluded");
  assert.equal(X.label(2,3),"2 folders, 3 files excluded");assert.equal(X.label(0,1),"1 file excluded");assert.equal(X.label(0,0),"");
});

test("Links row label counts folders and files excluded for that link",()=>{
  const rules=[{kind:"folder",path:"D:/A/1",linkId:"l",origin:"excluded"},{kind:"folder",path:"D:/A/2",linkId:"l",origin:"excluded"},
    {kind:"file",path:"D:/A/a.mp4",linkId:"l",origin:"excluded"},{kind:"file",path:"D:/A/b.mp4",linkId:"l",origin:"excluded"},{kind:"file",path:"D:/A/c.mp4",linkId:"l",origin:"excluded"},
    {kind:"file",path:"D:/A/d.mp4"},{kind:"folder",path:"D:/B/1",linkId:"other",origin:"excluded"}];
  assert.equal(X.linkLabel(rules,"l"),"2 folders, 3 files excluded");assert.equal(X.linkLabel(rules,"none"),"");
});

// The window flow with the real UI source and a fake folder summary.
function flow(){
  const x=setup(),summaryHost=require("../plugin/host/folder-summary"),original=summaryHost.folderSummary;
  summaryHost.folderSummary=async(path,{onUpdate})=>{const nodes=summary();onUpdate(nodes);return nodes;};
  const link={id:"l",binPath:"Footage",folderPath:root,subfolders:true};x.c.data.links=[link];
  x.c.setExcluded=async(l,folders,files)=>{x.log.push({excluded:{folders,files}});};
  return {x,link,restore:()=>{summaryHost.folderSummary=original;}};
}
const rowIndex=(d,name)=>{const html=d.querySelector("#folder-nodes").innerHTML,parts=html.split('class="folder-summary-row');const i=parts.findIndex(p=>p.includes('title="'+root+"/"+name+'"'));return /id="(?:folder|file)-sync-(\d+)"/.exec(parts[i])[1];};

test("Exclude window: an unchecked file is saved as a file rule; Cancel saves nothing; the footer counts files",async()=>{
  const {x,link,restore}=flow();
  try{
    for(const finish of ["cancel","save-exclusions"]){
      x.ui.interact=async(title,d)=>{
        await new Promise(r=>setImmediate(r));
        const i=rowIndex(d,"2026-11-10");await d.querySelector("#folder-expand-"+i).click();
        const html=d.querySelector("#folder-nodes").innerHTML;
        assert.ok(html.indexOf("2026-03-02")<html.indexOf("2026-03-25")&&html.indexOf("2026-09-30")<html.indexOf("2026-10-01"),"alphabetical");
        assert.ok(html.indexOf("a.MOV")<html.indexOf("B.mp4")&&html.indexOf("clip 2.mp4")<html.indexOf("clip 10.mp4"),"files sorted");
        const box=d.querySelector("#file-sync-"+rowIndex(d,"2026-11-10/B.mp4"));box.checked=false;await box.change();
        assert.match(d.querySelector("#exclude-summary").textContent,/^1 file excluded · 1 file · 2\.0 MB not synced$/);
        assert.match(d.querySelector("#folder-nodes").innerHTML,/B\.mp4<\/span><span class="tag amber">excluded/);
        await d.querySelector("#"+finish).click();
      };
      await x.ui.excludeSubfolders(link);
    }
    const saved=x.log.filter(v=>v.excluded);
    assert.equal(saved.length,1,"Cancel does not save");
    assert.deepEqual(saved[0].excluded,{folders:[],files:[root+"/2026-11-10/B.mp4"]});
  }finally{restore();}
});

test("Exclude window: a rechecked file drops its rule; an excluded folder shows its earlier excluded file",async()=>{
  const {x,link,restore}=flow();
  x.c.data.ignored=[{kind:"folder",path:root+"/2026-03-02",linkId:"l",origin:"excluded"},{kind:"file",path:root+"/2026-03-02/x.mp4",linkId:"l",origin:"excluded"},{kind:"file",path:root+"/2026-11-10/a.MOV",linkId:"l",origin:"excluded"}];
  try{
    x.ui.interact=async(title,d)=>{
      await new Promise(r=>setImmediate(r));
      assert.match(d.querySelector("#exclude-summary").textContent,/^1 folder, 2 files excluded/);
      await d.querySelector("#folder-expand-"+rowIndex(d,"2026-03-02")).click();
      const inside=d.querySelector("#file-sync-"+rowIndex(d,"2026-03-02/x.mp4"));
      assert.equal(inside.checked,false);assert.equal(inside.disabled,true,"covered by the excluded folder");
      await d.querySelector("#folder-expand-"+rowIndex(d,"2026-11-10")).click();
      const box=d.querySelector("#file-sync-"+rowIndex(d,"2026-11-10/a.MOV"));assert.equal(box.checked,false);
      box.checked=true;await box.change();
      assert.match(d.querySelector("#exclude-summary").textContent,/^1 folder, 1 file excluded/);
      await d.querySelector("#save-exclusions").click();
    };
    await x.ui.excludeSubfolders(link);
    assert.deepEqual(x.log.find(v=>v.excluded).excluded,{folders:[root+"/2026-03-02"],files:[root+"/2026-03-02/x.mp4"]});
  }finally{restore();}
});

test("Ignored files and folders lists rules alphabetically, folders before files",async()=>{
  const x=setup();
  x.c.data.ignored=[{kind:"file",path:"D:/Media/clip 10.mp4"},{kind:"file",path:"D:/Media/Clip 2.mp4"},{kind:"folder",path:"D:/Media/Zoom"},{kind:"folder",path:"D:/Media/day 2"},{kind:"file",path:"D:/Audio/b.wav"}];
  let order;
  x.ui.interact=async(title,d)=>{order=[...d.querySelector("#ignored-rows").innerHTML.matchAll(/<strong>([^<]+)<\/strong>/g)].map(m=>m[1]);await d.querySelector("#close").click();};
  await x.ui.ignoredPaths();
  assert.deepEqual(order,["b.wav","day 2","Zoom","Clip 2.mp4","clip 10.mp4"]);
});
