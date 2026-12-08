"use strict";
// SPEC §20.2: a link whose bin is gone — Links row, Needs-you row and Edit link.
const test=require("node:test"),assert=require("node:assert/strict");
const {setup}=require("./helpers/ui");
const LinkBins=require("../plugin/core/link-bins");

function lostBin(){
  const x=setup(),calls={recreate:[],choose:[]};
  x.c.data.links=[{id:"a",binId:"gone",binPath:"Footage/Video",folderPath:"D:/Media",subfolders:true},{id:"b",binId:"aud",binPath:"Audio",folderPath:"D:/Audio",subfolders:true}];
  x.c.batch.links=x.c.data.links;
  x.c.batch.changes=[{id:"0",kind:"bin-missing",linkId:"a",path:"Footage/Video",folder:"D:/Media",blocking:true,reason:"missing",canCreate:true,message:LinkBins.message("missing")},{id:"1",kind:"new-file",linkId:"b",path:"D:/Audio/s.wav",target:"Audio",file:{size:1,mtime:1}}];
  x.c.batch.hasBlocking=true;
  x.c.recreateLinkBin=async id=>{calls.recreate.push(id);};
  x.c.chooseLinkBin=async(id,bin)=>{calls.choose.push([id,bin.id]);};
  x.host.inventory=async()=>({bins:[{id:"v2",name:"Video 2",path:"Footage/Video 2",parentPath:""}],clips:[]});
  return {x,calls};
}

test("Links: a link without its bin shows Bin missing with the fixes in the row and no pending count",async()=>{
  const {x,calls}=lostBin();let opened=0;
  x.ui.interact=async(title,d)=>{
    if(title==="Choose Premiere bin"){await d.querySelector("#bin-0").click();return;}
    opened++;
    const rows=d.querySelector("#rows").innerHTML;
    // SPEC §20.3: alphabetical by bin path, so Audio comes before Footage/Video.
    const [other,lost]=rows.split('<div class="link-row').slice(1);
    assert.match(lost,/^ unavailable-row"/,"tinted like Unavailable");
    assert.match(lost,/state-dot red"><\/span><span[^>]*>Bin missing<\/span>/);
    assert.match(lost,/id="choose-bin-1"[^>]*>Choose bin…/);assert.match(lost,/id="create-bin-1"[^>]*>Create bin again/);
    assert.doesNotMatch(lost,/pending|Active/);
    assert.match(lost,/title="The linked bin is no longer in the project/);
    assert.match(other,/Active<span class="muted"> · 1 pending/,"the other link goes on");
    if(opened===1){await d.querySelector("#create-bin-1").click();await d.querySelector("#choose-bin-1").click();}
    else await d.querySelector("#close").click();
  };
  await x.ui.management();
  assert.deepEqual(calls.recreate,["a"]);assert.deepEqual(calls.choose,[["a","v2"]]);assert.equal(opened,2);
  // An ambiguous or taken path offers only Choose bin.
  const y=lostBin();Object.assign(y.x.c.batch.changes[0],{reason:"ambiguous",canCreate:false});
  y.x.ui.interact=async(title,d)=>{assert.equal(d.querySelector("#create-bin-1"),null);assert.ok(d.querySelector("#choose-bin-1"));await d.querySelector("#close").click();};
  await y.x.ui.management();
});

test("Changes: the Needs-you row of a missing bin offers Choose bin and Create bin again, not Ignore…",async()=>{
  const {x,calls}=lostBin();
  x.ui.services={updates:{openFolder:async p=>{calls.open=p;return {ok:true,reason:""};}}};
  x.ui.interact=async(title,d)=>{
    if(title==="Choose Premiere bin"){await d.querySelector("#cancel").click();return;}
    const html=d.querySelector("#management-content").innerHTML;
    assert.match(html,/<strong>Bin missing · Footage\/Video<\/strong>/);
    assert.ok(d.querySelector("#open-0"),"Open folder stays");assert.equal(d.querySelector("#ignore-0"),null,"no Ignore… for the whole link");
    assert.ok(d.querySelector("#choose-bin-0"));
    await d.querySelector("#open-0").click();
    await d.querySelector("#create-bin-0").click();
    await d.querySelector("#close").click();
  };
  await x.ui.review(x.c.batch);
  assert.deepEqual(calls.recreate,["a"]);assert.equal(calls.open,"D:\\Media");
});

test("Edit link: a missing bin leaves the bin field empty and shows the saved path as a hint",async()=>{
  const {x}=lostBin();let seen=false;
  x.ui.interact=async(title,d)=>{
    assert.equal(title,"Edit link");seen=true;
    assert.match(d.innerHTML,/id="choose-existing"[^>]*>Choose bin ▾/);
    assert.match(d.querySelector("#existing-example").textContent,/missing\. It was “Footage\/Video”\. Choose a bin\./);
    assert.equal(d.querySelector("#analyze").disabled,true);
    await d.querySelector("#cancel").click();
  };
  await x.ui.existing(x.c.data.links[0]);
  assert.equal(seen,true);
});
