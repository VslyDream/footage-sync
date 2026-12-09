"use strict";
// v0.3 Settings and Main Panel (SPEC §20.2, §20.4–§20.7): timeline switch, updates, bug report,
// usage statistics and Browse that always opens or explains.
const test=require("node:test"),assert=require("node:assert/strict");
const {setup}=require("./helpers/ui");
const {create}=require("../plugin/host/updates");

const target={projectName:"Selects",projectPath:"D:/Selects.prproj",sequenceName:"Footage",sequenceId:"seq"};
// What a user can read: text and tooltips, not ids or class names.
const visible=html=>html.replace(/<[^>]*?\btitle="([^"]*)"[^>]*>/g," $1 ").replace(/<[^>]+>/g," ");
function updatesFake(state={},extra={}){
  const calls={check:[],banner:0,copy:[],open:[]};let s={current:"0.3.0",latest:"0.4.0",available:true,bannerPending:true,badge:true,releaseUrl:"https://github.com/VslyDream/footage-sync/releases/tag/v0.4.0",checkedAt:1,error:null,...state};
  return {calls,host:{
    async check({force}={}){calls.check.push(Boolean(force));return {...s};},
    async markBannerShown(){calls.banner++;s={...s,bannerPending:false};return {...s};},
    async agentPrompt(){return "Update Footage Sync from https://github.com/VslyDream/footage-sync in the folder C:/Plugins/FS";},
    async copy(text){calls.copy.push(text);return extra.copy||{ok:true,reason:""};},
    async openUrl(url){calls.open.push(url);return extra.open||{ok:true,reason:""};},
    async openFolder(){return {ok:true,reason:""};}
  }};
}
function statsFake(){
  const calls={send:[]};let on=true;
  return {calls,stats:{
    async summary(){return [{label:"Syncs (manual)",value:"3"},{label:"Clips added to timeline",value:"5"},{label:"Sending",value:on?"On":"Off"}];},
    async nextPayloadText(){return '{\n  "schema": 1,\n  "counters": {"syncManual": 3}\n}';},
    isSendingEnabled:()=>on,
    async setSendingEnabled(v){calls.send.push(v);on=v===true;}
  }};
}

test("timeline Off: Links, Changes, History and the window menu say nothing about a timeline; the target is kept",async()=>{
  const x=setup(),seen={};
  Object.assign(x.c.data.settings,{sequenceTarget:target,sequenceEnabled:false});
  x.c.data.links=[{id:"a",binPath:"Footage",folderPath:"D:/Media",subfolders:true}];x.c.batch.links=x.c.data.links;
  x.c.batch.changes=[{id:"0",kind:"new-file",linkId:"a",path:"D:/Media/2026-12-01/a.mp4",file:{size:1,mtime:1}}];
  x.c.data.history=[{time:new Date().toISOString(),trigger:"Sync",count:1,status:"completed",project:"Footage",sequence:"Selects / Footage",changes:[{kind:"new-file",path:"D:/Media/a.mp4",timeline:true}]}];
  const st=statsFake();x.c.stats=st.stats;
  x.ui.interact=async(title,d)=>{
    if(title!=="Footage Sync")return;
    const content=()=>d.querySelector("#management-content").innerHTML;
    for(const tab of ["changes","links","history","settings"]){await d.querySelector("#tab-"+tab).click();await new Promise(r=>setImmediate(r));seen[tab]=content();if(tab==="settings")seen.stats=d.querySelector("#stats-summary").innerHTML;}
    await d.querySelector("#window-more").click();seen.menu=d.querySelector("#menu-host").innerHTML;
    await d.querySelector("#close").click();
  };
  await x.ui.openWindow("changes");
  for(const tab of ["changes","links","history","menu"])assert.doesNotMatch(visible(seen[tab]),/timeline|sequence/i,tab);
  assert.match(seen.links,/Into <strong class="value"[^>]*>Footage<\/strong><\/span>/);assert.match(visible(seen.menu),/Change import project…/);
  // Settings: only the switch itself names the timeline, shown Off; the statistics hide the timeline count.
  const others=seen.settings.replace(/<strong>Timeline<\/strong>[\s\S]*?(?=<div class="setting-row)/,"");
  assert.doesNotMatch(visible(others),/timeline|sequence/i);
  assert.match(seen.settings,/<sp-checkbox id="timeline-on" >Add new videos to a timeline/);
  assert.match(visible(seen.stats),/Syncs \(manual\)\s+3/);assert.doesNotMatch(seen.stats,/timeline|Sending/i);
  assert.deepEqual(x.c.data.settings.sequenceTarget,target,"the saved timeline is not forgotten");
});

test("timeline On: Links shows the target; the Settings switch is the same saved value and Off pauses appends",async()=>{
  const x=setup(),calls=[];let links="",settingsHtml="";
  Object.assign(x.c.data.settings,{sequenceTarget:target});
  x.c.setSequenceEnabled=async on=>{calls.push(on);x.c.data.settings.sequenceEnabled=on;};
  x.ui.interact=async(title,d)=>{
    if(title!=="Footage Sync")return;
    await d.querySelector("#tab-links").click();links=d.querySelector("#management-content").innerHTML;
    await d.querySelector("#tab-settings").click();settingsHtml=d.querySelector("#management-content").innerHTML;
    const box=d.querySelector("#timeline-on");box.checked=false;await box.change();
    await d.querySelector("#close").click();
  };
  await x.ui.openWindow("links");
  assert.match(visible(links),/· new videos[\s\S]*→ Selects \/ Footage/);assert.doesNotMatch(links,/sequence-enabled/,"one switch: Settings");
  assert.match(settingsHtml,/<sp-checkbox id="timeline-on" checked>/,"default On");
  assert.deepEqual(calls,[false]);assert.ok(x.log.includes("scan"));
});

test("the update banner shows once, then only the dot on Main Panel and the Settings tab stays",async()=>{
  const x=setup(),u=updatesFake(),panel=[];x.ui.services={updates:u.host};x.ui.mainPanel={update(){},setUpdate:s=>panel.push(Boolean(s?.badge))};
  await x.ui.checkUpdates(false);assert.deepEqual(u.calls.check,[false]);assert.deepEqual(panel,[true]);
  const banners=[];
  x.ui.interact=async(title,d)=>{if(title!=="Footage Sync")return;await new Promise(r=>setImmediate(r));banners.push([d.querySelector("#update-banner").innerHTML,d.querySelector("#tab-update").style.display]);await d.querySelector("#close").click();};
  await x.ui.openWindow("changes");await x.ui.openWindow("changes");
  assert.match(visible(banners[0][0]),/Version 0\.4\.0 is available\s+Update…/);assert.equal(u.calls.banner,1);
  assert.equal(banners[1][0],"","not offered again");assert.equal(banners[1][1],"inline-block","Settings tab keeps the mark");
});

test("banner Update… opens the update window: agent task with Copy, then the release page",async()=>{
  const x=setup(),u=updatesFake();x.ui.services={updates:u.host};await x.ui.checkUpdates(false);let html="",after={};
  x.ui.interact=async(title,d)=>{
    if(title==="Footage Sync"){if(d.querySelector("#banner-update"))await d.querySelector("#banner-update").click();else await d.querySelector("#close").click();return;}
    assert.equal(title,"Update Footage Sync");html=d.innerHTML;
    await d.querySelector("#copy-prompt").click();after.copy=d.querySelector("#copy-prompt").textContent;
    await d.querySelector("#open-release").click();after.field=d.querySelector("#release-url").style.display;
  };
  await x.ui.openWindow("changes");
  assert.match(html,/UPDATE WITH AN AI AGENT/);assert.match(html,/<textarea id="agent-prompt"[^>]*readonly>Update Footage Sync from https:\/\/github.com\/VslyDream\/footage-sync in the folder C:\/Plugins\/FS<\/textarea>/);
  assert.match(html,/Open release page/);
  assert.equal(after.copy,"Copied");assert.deepEqual(u.calls.copy,["Update Footage Sync from https://github.com/VslyDream/footage-sync in the folder C:/Plugins/FS"]);
  assert.deepEqual(u.calls.open,["https://github.com/VslyDream/footage-sync/releases/tag/v0.4.0"]);assert.notEqual(after.field,"block");
});

test("update window with the real host: the folder is in the task when known, and refusals leave text to copy",async()=>{
  const prompt=async path=>{
    const host=create({currentVersion:"0.3.0",io:{readFile:async()=>{throw Error("none");}},os:{platform:()=>"win32"},
      uxp:{storage:{localFileSystem:{getEntryWithUrl:async()=>{if(!path)throw Error("unknown");return {nativePath:path};}}},shell:{openExternal:async()=>"The user declined."}},
      navigator:{clipboard:{setContent:async()=>{throw Error("Clipboard denied");}}}});
    const x=setup();x.ui.services={updates:host};x.ui.updateState={current:"0.3.0",latest:"0.4.0",available:true};let seen={};
    x.ui.interact=async(title,d)=>{seen.html=d.innerHTML;await d.querySelector("#copy-prompt").click();seen.copy=[d.querySelector("#copy-prompt").textContent,d.querySelector("#copy-note").textContent];await d.querySelector("#open-release").click();seen.open=[d.querySelector("#release-note").textContent,d.querySelector("#release-url").style.display];};
    await x.ui.updateDialog();return seen;
  };
  const withPath=await prompt("C:\\Program Files\\Common Files\\Adobe\\UXP\\Plugins\\External\\com.vsly.footage-sync");
  assert.match(withPath.html,/in the folder C:\\Program Files\\Common Files\\Adobe\\UXP\\Plugins\\External\\com\.vsly\.footage-sync/);
  assert.deepEqual(withPath.copy,["Copy","Couldn't copy. Select the text above and copy it manually."]);
  assert.deepEqual(withPath.open,["Couldn't open the browser. Copy this address:","block"]);
  assert.match(withPath.html,/<input id="release-url" class="copy-field" readonly value="https:\/\/github.com\/VslyDream\/footage-sync\/releases"/);
  const without=await prompt(null);
  assert.doesNotMatch(without.html,/in the folder/);assert.match(without.html,/Currently installed: version 0\.3\.0 on Windows/);
});

test("Settings: forced check on opening with a clear result, Report a bug falls back to the address",async()=>{
  const x=setup(),u=updatesFake({available:false,latest:"0.3.0",bannerPending:false,badge:false},{open:{ok:false,reason:"The user declined."}});x.ui.services={updates:u.host};const seen=[];
  x.ui.interact=async(title,d)=>{
    await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));
    seen.push(visible(d.querySelector("#management-content").innerHTML));
    await d.querySelector("#report-bug").click();seen.push(d.querySelector("#management-content").innerHTML);
    await d.querySelector("#close").click();
  };
  await x.ui.openWindow("settings");
  assert.deepEqual(u.calls.check,[true]);assert.match(seen[0],/Version 0\.3\.0\s+Up to date\s+Check for updates\s+Report a bug/);
  assert.deepEqual(u.calls.open,["https://github.com/VslyDream/footage-sync/issues/new"]);
  assert.match(seen[1],/Couldn't open the browser \(The user declined\)/);assert.match(seen[1],/value="https:\/\/github.com\/VslyDream\/footage-sync\/issues\/new"/);
  // A failed check says so instead of claiming the version is current.
  const y=setup();y.ui.services={updates:{...u.host,async check(){return {current:"0.3.0",latest:null,available:false,error:"timeout"};}}};
  await y.ui.checkUpdates(true);y.ui.view.tab="settings";let text="";
  y.ui.interact=async(title,d)=>{text=visible(d.querySelector("#management-content").innerHTML);await d.querySelector("#close").click();};y.ui.lastSettingsCheck=Date.now();
  await y.ui.openWindow("settings");assert.match(text,/Couldn't check\. Try again later\./);
});

test("usage statistics: summary, the sending switch saves at once and What is sent shows the exact payload",async()=>{
  const x=setup(),st=statsFake();x.c.stats=st.stats;let payload="",settingsText="";
  x.ui.interact=async(title,d)=>{
    if(title==="What is sent"){payload=d.innerHTML;return;}
    if(x.ui.statsOpened){await d.querySelector("#close").click();return;}
    x.ui.statsOpened=true;await new Promise(r=>setImmediate(r));
    settingsText=visible(d.querySelector("#management-content").innerHTML+d.querySelector("#stats-summary").innerHTML);
    const send=d.querySelector("#stats-send");assert.equal(send.checked,true,"On by default");send.checked=false;await send.change();
    await d.querySelector("#stats-what").click();
  };
  await x.ui.openWindow("settings");
  assert.match(settingsText,/Send anonymous usage statistics\s+What is sent/);assert.match(settingsText,/Clips added to timeline\s+5/);assert.doesNotMatch(settingsText,/Sending/);
  assert.deepEqual(st.calls.send,[false]);
  assert.match(payload,/&quot;syncManual&quot;: 3/,"exact JSON, HTML-escaped inside the read-only field");assert.match(payload,/only numbers, versions and a random install ID\. No file names, paths or project names\./);
});

test("Browse in Add link: a failed or cancelled picker brings the form back with the same values",async()=>{
  for(const folder of [new Error("Picker is busy"),null]){
    const x=setup({folder});let forms=0;const seen=[];
    x.host.inventory=async()=>({bins:[{id:"v",name:"Video",path:"Footage/Video",parentPath:""}],clips:[]});
    x.ui.interact=async(title,d)=>{
      if(title!=="Add link")return;forms++;
      seen.push({folder:d.innerHTML.match(/id="folder" value="([^"]*)"/)[1],subfolders:/id="subfolders" checked/.test(d.innerHTML),relative:/id="relative" checked/.test(d.innerHTML),error:d.innerHTML.match(/id="form-error" class="issue-text">([^<]*)</)[1],bin:d.innerHTML.match(/id="choose-existing"[^>]*>([^<]*)/)[1]});
      if(forms===1){
        d.querySelector("#folder").value="D:/Typed/Folder";d.querySelector("#relative").checked=true;d.querySelector("#subfolders").checked=false;
        await d.querySelector("#choose-existing").click();await d.querySelector("#bin-select-0").click();
        await d.querySelector("#browse").click();
      }else await d.querySelector("#cancel").click();
    };
    await x.ui.add();
    assert.equal(forms,2,"the form came back");assert.ok(x.log.includes("folder-picker")||folder instanceof Error);
    assert.deepEqual({...seen[1],error:undefined},{folder:"D:/Typed/Folder",subfolders:false,relative:true,error:undefined,bin:"Footage/Video ▾"});
    if(folder instanceof Error)assert.match(seen[1].error,/Couldn&#39;t open the folder picker: Picker is busy|Couldn't open the folder picker: Picker is busy/);else assert.equal(seen[1].error,"");
    assert.equal(x.c.dialogOpen,false);
  }
});

test("Preview link explains why it is not available yet",async()=>{
  const x=setup();let hint="";
  x.ui.interact=async(title,d)=>{if(title!=="Add link")return;hint=d.querySelector("#analyze-hint").textContent;await d.querySelector("#cancel").click();};
  await x.ui.add();assert.equal(hint,"Choose a folder first");
});

test("Folder unavailable: a failing picker is explained in the dialog, Cancel returns to it",async()=>{
  for(const folder of [new Error("Picker is busy"),null]){
    const x=setup({folder}),link={id:"a",binPath:"Footage",folderPath:"D:/Gone"};let shown=0,second="";
    x.ui.interact=async(title,d)=>{if(title!=="Folder unavailable")return;shown++;if(shown===1)await d.querySelector("#choose-folder").click();else{second=d.innerHTML;await d.querySelector("#close").click();}};
    await x.ui.unavailable(link);
    assert.equal(shown,2);assert.ok(x.log.includes("folder-picker")||folder instanceof Error);
    if(folder instanceof Error)assert.match(second,/Couldn't open the folder picker: Picker is busy\. Use Edit link… to type the path instead\./);else assert.doesNotMatch(second,/issue-text/);
    assert.equal(x.c.error,undefined,"not a Sync error");
  }
});

test("Add markers: a failing TXT picker is explained, not reported as Sync stopped",async()=>{
  // A thenable that rejects: the helper's getFileForOpening returns it, so the picker throws.
  const y=setup({picked:{then(_,reject){reject(new Error("Picker is busy"));}}});
  y.ui.notice=async(title,message)=>{y.log.push({notice:title,message});};
  await y.ui.addMarkers(y.c.batch);
  assert.deepEqual(y.log.find(v=>v.notice),{notice:"Couldn't open the file picker",message:"Picker is busy. Try again, or put the TXT next to its video so Sync finds it."});
  assert.equal(y.c.error,undefined);assert.equal(y.c.dialogOpen,false);
});

test("Main Panel: the update dot sits on Links with its own tooltip",()=>{
  const {MainPanel}=require("../plugin/main-panel");
  const el=()=>({style:{},attrs:{},setAttribute(k,v){this.attrs[k]=v;},querySelectorAll:()=>[]});
  const parts={"#links":el(),"#update-dot":el(),"#sync-spinner":el()};
  const panel=new MainPanel({querySelector:s=>parts[s]||el(),querySelectorAll:()=>[]});
  panel.setUpdate({badge:true,latest:"0.4.0"});
  assert.equal(parts["#update-dot"].style.display,"block");assert.match(parts["#links"].attrs.title,/Version 0\.4\.0 is available, see Settings/);
  panel.setUpdate({badge:false});assert.equal(parts["#update-dot"].style.display,"none");assert.equal(parts["#links"].attrs.title,"Links — manage linked folders");
});
