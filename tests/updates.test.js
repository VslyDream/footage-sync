"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const U=require("../plugin/core/updates");
const {create}=require("../plugin/host/updates");
const H=U.DAY/24;
const rel=(tag,extra={})=>({tag_name:tag,draft:false,prerelease:true,html_url:"https://github.com/VslyDream/footage-sync/releases/tag/"+tag,...extra});

function memoryIO(initial) {
  const files=new Map(initial?[["plugin-data:/updates.json",JSON.stringify(initial)]]:[]);
  return {files,
    readFile:async p=>{if(!files.has(p))throw Object.assign(new Error("not found"),{code:"ENOENT"});return files.get(p);},
    writeFile:async(p,v)=>{files.set(p,v);},
    rename:async(a,b)=>{files.set(b,files.get(a));files.delete(a);}};
}
function host({releases=[rel("v0.3.0"),rel("v0.2.0")],status=200,body,fetch,now=1_000*U.DAY,state,uxp,nav,os,current="0.2.0",timeoutMs}={}) {
  let calls=0,clock=now;
  const io=memoryIO(state);
  const fetchImpl=fetch||(async()=>{calls++;const text=body!==undefined?body:JSON.stringify(releases);return {ok:status>=200&&status<300,status,text:async()=>text};});
  const counted=async(...a)=>{if(fetch)calls++;return fetchImpl(...a);};
  const u=create({io,fetch:counted,now:()=>clock,currentVersion:current,uxp,navigator:nav,os,timeoutMs});
  return {u,io,get calls(){return calls;},tick(ms){clock+=ms;}};
}

test("semver x.y.z comparison is numeric and ignores a leading v",()=>{
  assert.deepEqual(U.parseVersion("v1.10.2"),[1,10,2]);
  assert.equal(U.parseVersion("1.2"),null);
  assert.equal(U.parseVersion("1.2.3-beta"),null);
  assert.equal(U.compare("0.10.0","0.9.9"),1);
  assert.equal(U.compare("v0.2.0","0.2.0"),0);
  assert.equal(U.compare("1.0.0","1.0.1"),-1);
  assert.equal(U.compare("junk","0.0.1"),-1);
});
test("latest release counts GitHub pre-releases, skips drafts and malformed tags, and is not order dependent",()=>{
  const list=[rel("v0.2.0"),rel("v0.10.0",{draft:true}),rel("v0.9.0",{prerelease:false}),rel("v0.3.0"),rel("nightly"),null,"x",rel("v0.4.0-rc1")];
  assert.deepEqual(U.pickLatest(list),{version:"0.9.0",tag:"v0.9.0",url:"https://github.com/VslyDream/footage-sync/releases/tag/v0.9.0"});
  assert.equal(U.pickLatest([rel("v1.0.0",{draft:true})]),null);
  assert.equal(U.pickLatest({message:"API rate limit exceeded"}),null);
  assert.equal(U.pickLatest([rel("v1.0.0",{html_url:"https://evil.example/x"})]).url,U.RELEASES_PAGE);
});
test("check runs at most once a day unless forced",async()=>{
  const x=host();
  const first=await x.u.check();
  assert.equal(x.calls,1);
  assert.equal(first.latest,"0.3.0");assert.equal(first.available,true);
  x.tick(23*H);
  assert.equal((await x.u.check()).latest,"0.3.0");
  assert.equal(x.calls,1);
  await x.u.check({force:true});
  assert.equal(x.calls,2);
  x.tick(24*H);
  await x.u.check();
  assert.equal(x.calls,3);
});
test("a clock moved backwards makes the check due again",()=>{
  assert.equal(U.isDue(2*U.DAY,U.DAY),true);
  assert.equal(U.isDue(null,U.DAY),true);
  assert.equal(U.isDue(U.DAY,U.DAY+H),false);
});
test("banner is pending once per found version, then only the badge stays",async()=>{
  const x=host();
  let s=await x.u.check();
  assert.equal(s.bannerPending,true);assert.equal(s.badge,true);
  s=await x.u.markBannerShown();
  assert.equal(s.bannerPending,false);assert.equal(s.badge,true);
  s=await x.u.check({force:true});
  assert.equal(s.bannerPending,false);assert.equal(s.badge,true);
  const y=host({releases:[rel("v0.4.0")],state:JSON.parse(x.io.files.get("plugin-data:/updates.json"))});
  s=await y.u.check({force:true});
  assert.equal(s.latest,"0.4.0");assert.equal(s.bannerPending,true);
});
test("installed latest or newer version shows neither banner nor badge",async()=>{
  for(const current of ["0.3.0","0.5.0"]){
    const s=await host({current}).u.check();
    assert.equal(s.available,false);assert.equal(s.bannerPending,false);assert.equal(s.badge,false);
  }
});
test("network errors, rate limits, timeouts and garbage are silent and keep the last known version",async()=>{
  const state={version:1,checkedAt:1,latest:"0.3.0",releaseUrl:"https://github.com/VslyDream/footage-sync/releases/tag/v0.3.0"};
  const cases=[
    {fetch:async()=>{throw new TypeError("Network request failed");}},
    {status:403},{status:429},{status:500},
    {body:"<html>oops</html>"},{body:"{\"message\":\"Not Found\"}"},{body:""},
    {fetch:async()=>null},
    {fetch:()=>new Promise(()=>{}),timeoutMs:20}
  ];
  for(const c of cases){
    const x=host({...c,state});
    const s=await x.u.check();
    assert.ok(s.error,"error is reported for diagnostics");
    assert.equal(s.latest,"0.3.0");assert.equal(s.available,true);
    // failure counts as today's attempt: no retry until tomorrow
    const before=x.calls;await x.u.check();assert.equal(x.calls,before);
  }
});
test("empty or broken private state behaves like a first run",async()=>{
  const x=host();x.io.files.set("plugin-data:/updates.json","{broken");
  assert.equal((await x.u.check()).latest,"0.3.0");
  const y=host({fetch:async()=>{throw new Error("offline");}});
  const s=await y.u.check();
  assert.equal(s.latest,null);assert.equal(s.available,false);assert.equal(s.releaseUrl,U.RELEASES_PAGE);
  const z=host();z.io.writeFile=async()=>{throw new Error("read-only");};
  assert.equal((await z.u.check()).latest,"0.3.0");
});
test("concurrent checks share one request",async()=>{
  const x=host();
  await Promise.all([x.u.check({force:true}),x.u.check({force:true})]);
  assert.equal(x.calls,1);
});
test("opening links and folders reports a declined consent dialog without throwing",async()=>{
  const seen=[];
  const shell={openExternal:async(url,t)=>{seen.push(["url",url,t]);return "";},openPath:async(p,t)=>{seen.push(["path",p,t]);return "User declined";}};
  const uxp={shell,storage:{localFileSystem:{getEntryWithUrl:async u=>({nativePath:u==="plugin:/"?"C:\\Plugins\\com.vsly.footage-sync_0.2.0":"x"})}}};
  const x=host({uxp});
  assert.deepEqual(await x.u.openUrl("https://github.com/VslyDream/footage-sync/releases"),{ok:true,reason:""});
  assert.deepEqual(await x.u.openFolder(),{ok:false,reason:"User declined"});
  assert.equal(seen[1][1],"C:\\Plugins\\com.vsly.footage-sync_0.2.0");
  assert.ok(seen.every(s=>s[2].length>0),"developer text is passed to the consent dialog");
  assert.equal((await x.u.openUrl("file:///C:/x")).ok,false);
  shell.openExternal=async()=>{throw new Error("denied");};
  assert.deepEqual(await x.u.openUrl("https://github.com"),{ok:false,reason:"denied"});
  assert.equal((await host().u.openFolder()).ok,false);
});
test("copy prefers setContent and falls back to writeText",async()=>{
  const got=[];
  assert.deepEqual(await host({nav:{clipboard:{setContent:async v=>got.push(v)}}}).u.copy("hi"),{ok:true,reason:""});
  assert.deepEqual(got[0],{"text/plain":"hi"});
  assert.deepEqual(await host({nav:{clipboard:{setContent:async()=>{throw new Error("no");},writeText:async v=>got.push(v)}}}).u.copy("yo"),{ok:true,reason:""});
  assert.equal(got[1],"yo");
  assert.equal((await host({nav:{clipboard:{setContent:async()=>{throw new Error("blocked");}}}}).u.copy("x")).reason,"blocked");
  assert.equal((await host().u.copy("x")).ok,false);
});
test("agent prompt names the repository, the install guide, the version and the folder when known",async()=>{
  const uxp={storage:{localFileSystem:{getEntryWithUrl:async()=>({nativePath:"C:\\Users\\me\\AppData\\Roaming\\Adobe\\UXP\\Plugins\\External\\com.vsly.footage-sync_0.2.0"})}}};
  const withPath=await host({uxp,os:{platform:()=>"win32"}}).u.agentPrompt();
  assert.match(withPath,/https:\/\/github\.com\/VslyDream\/footage-sync/);
  assert.match(withPath,/docs\/INSTALL_AGENT\.md/);
  assert.match(withPath,/version 0\.2\.0 in the folder C:\\Users\\me\\.*com\.vsly\.footage-sync_0\.2\.0 on Windows\./);
  assert.match(withPath,/Premiere Pro must be closed/);
  const without=await host({uxp:{storage:{localFileSystem:{getEntryWithUrl:async()=>{throw new Error("x");}}}}}).u.agentPrompt();
  assert.doesNotMatch(without,/folder/);
  assert.match(without,/version 0\.2\.0\./);
});
test("plugin version falls back to the installed manifest",async()=>{
  const io=memoryIO();io.files.set("plugin:/manifest.json",JSON.stringify({version:"0.2.0"}));
  const u=create({io,fetch:async()=>({ok:true,status:200,text:async()=>JSON.stringify([rel("v0.3.0")])}),now:()=>U.DAY});
  assert.equal((await u.check()).current,"0.2.0");
  const v=create({io,uxp:{versions:{plugin:"0.2.5"}},fetch:async()=>{throw new Error("x");},now:()=>U.DAY});
  assert.equal((await v.check()).current,"0.2.5");
});
test("manifest grants only GitHub network access, https and folder opening, and clipboard",()=>{
  const p=JSON.parse(fs.readFileSync("plugin/manifest.json","utf8")).requiredPermissions;
  assert.ok(p.network.domains.includes("https://api.github.com")); // statistics receiver is added later
  assert.deepEqual(p.launchProcess,{schemes:["https"],extensions:[""]});
  assert.equal(p.clipboard,"readAndWrite");
  assert.equal(p.localFileSystem,"fullAccess");
});
