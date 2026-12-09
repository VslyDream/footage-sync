"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {redesign}=require("../plugin/workspace-ui");

function workspace(actions,selection,changes=[{id:"file",kind:"new-file"},{id:"append",kind:"append-footage"}]){
  const draft={id:"draft",folderPath:"D:/Media",binPath:"Media"};
  const batch={changes};
  const controller={busy:false,path:"D:/Projects/Footage.prproj",data:{links:[],ignored:[]},scan:async()=>batch};
  const titles=[];
  let complete,applyStarted=false,flows=0;
  controller.apply=async()=>{
    applyStarted=true;
    controller.busy=true;
    await new Promise(resolve=>{complete=resolve;});
    controller.busy=false;
  };
  class Base {
    constructor(c){this.c=c;}
    async dialogFlow(run){flows++;try{return await run();}finally{flows--;}}
    async modal(title){
      titles.push(title);
      const action=actions.shift();
      if(action==="draft")return {draft};
      if(action==="apply")return {action,batch,selection};
      return action?{action}:null;
    }
  }
  const UI=redesign(Base,{H:{inventory:async()=>({bins:[]})}});
  const ui=new UI(controller);
  controller.context=async()=>({guid:"project"});
  return {ui,controller,titles,started:()=>applyStarted,flows:()=>flows,complete:()=>complete()};
}
const selection=(selected,options={})=>({selected,options,count:1,decisions:{}});

test("Changes Apply closes the management flow during an actual append and Status can reopen it",async()=>{
  const x=workspace(["apply"],selection(["file","append"]));
  await x.ui.openWindow();
  assert.ok(x.started());
  assert.ok(x.controller.busy);
  assert.deepEqual(x.titles,["Footage Sync"]);
  assert.equal(x.flows(),0);
  await x.ui.status();
  assert.deepEqual(x.titles,["Footage Sync","Footage Sync"]);
  x.complete();
});

test("New link with timeline appends exits both the preview and the parent Links flow",async()=>{
  const x=workspace(["add","draft","apply"],selection(["file","append"]));
  await x.ui.openWindow("links");
  assert.ok(x.started());
  assert.ok(x.controller.busy);
  assert.deepEqual(x.titles,["Footage Sync","Add link","New link"]);
  assert.equal(x.flows(),0);
  x.complete();
});

// P2-02 (Premiere 25.6.2): with the timeline switched off the import waited for the window to
// close. Every Apply now leaves the window the way a timeline Apply does (issue #1).
const applies={
  "timeline off: one new video":[[{id:"file",kind:"new-file"}],["file"],{}],
  "Import files only":[undefined,["file"],{filesOnly:true}],
  "partial selection":[[{id:"file",kind:"new-file"},{id:"other",kind:"new-file"}],["other"],{}],
  "clip markers only":[[{id:"markers",kind:"clip-markers"}],["markers"],{}],
  "Create bin again, then Apply":[[{id:"bin",kind:"new-folder"},{id:"file",kind:"new-file"}],["bin","file"],{}]
};
for(const [name,[changes,selected,options]] of Object.entries(applies)){
  test("Changes Apply without a timeline append closes the window too: "+name,async()=>{
    const x=workspace(["apply"],selection(selected,options),changes);
    await x.ui.openWindow();
    assert.ok(x.started());
    assert.ok(x.controller.busy,"the window returned while Apply is still running");
    assert.deepEqual(x.titles,["Footage Sync"],"the window is not reopened over the running import");
    assert.equal(x.flows(),0);
    await x.ui.status();
    assert.deepEqual(x.titles,["Footage Sync","Footage Sync"],"Status still shows the progress");
    x.complete();
  });
}

test("New link without timeline appends returns to the editor while Apply runs",async()=>{
  const x=workspace(["add","draft","apply"],selection(["file"],{filesOnly:true}));
  await x.ui.openWindow("links");
  assert.ok(x.started());
  assert.ok(x.controller.busy);
  assert.deepEqual(x.titles,["Footage Sync","Add link","New link"]);
  assert.equal(x.flows(),0);
  x.complete();
});

test("Sync from the panel closes an open window before it applies",async()=>{
  const x=workspace([],selection([]));const order=[];
  x.controller.scan=async()=>({changes:[{id:"file",kind:"new-file"}],hasBlocking:false});
  x.controller.apply=async()=>{order.push(x.ui.windowDialog?"open":"closed");};
  x.ui.windowDialog={querySelector:()=>null,close(){order.push("close");x.ui.windowDialog=null;}};
  await x.ui.sync();
  assert.deepEqual(order,["close","closed"]);
});
