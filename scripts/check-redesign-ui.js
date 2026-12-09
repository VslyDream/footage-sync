"use strict";
// Real UI source + simulated host, browser-only regression/visual evidence.
const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
async function main(){
 const {chromium}=require(process.env.PLAYWRIGHT_PATH||"playwright");
 const browser=await chromium.launch({executablePath:"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",headless:true});
 const out=path.resolve("artifacts/ui-redesign"),page=await browser.newPage({viewport:{width:1200,height:820}}),errors=[],captures=[];
 page.on("pageerror",e=>errors.push(e.message));page.on("console",m=>{if(m.type()==="error")errors.push(m.text());});
 const click=async id=>{await page.locator("dialog #"+id).click();};const capture=async name=>{await page.locator("dialog").screenshot({path:path.join(out,name+".png")});captures.push(name);};
 const dialogInterior=async source=>{
   const {x,y,width,height}=await source.locator("dialog").boundingBox();
   // Rounded outer corners show the page behind the dialog.
   return source.screenshot({clip:{x:x+6,y:y+6,width:width-12,height:height-12}});
 };
 try{
  await page.goto("file:///"+path.join(out,"preview.html").replace(/\\/g,"/"));
  await page.locator("#preview-management").click();await page.locator("dialog #tab-links.active").waitFor();await capture("links");
  await click("tab-settings");assert.equal(await page.locator("#mode-MANUAL").count(),0);await click("mode-AUTO");assert.equal(await page.evaluate(()=>fixture.c.data.settings.mode),"AUTO");await capture("settings");
  await click("tab-changes");await page.getByRole("heading",{name:"Up to date",exact:true}).waitFor();await capture("up-to-date");
  await page.evaluate(()=>{const {c}=fixture;c.batch.changes=[{id:"0",kind:"fragmented",path:"D:/Media/Day 01/a.mp4",blocking:true},{id:"1",kind:"fragmented",path:"D:/Media/Day 01/b.mp4",blocking:true},{id:"2",kind:"new-file",path:"D:/Media/Day 01/c.mp4",file:{size:120000}},{id:"3",kind:"append-footage",path:"D:/Media/Day 01/c.mp4",entry:{key:"c"}},{id:"4",kind:"marker-choice",path:"D:/Media/interview.mp4",blocking:true,message:"TXT changed"}];c.batch.hasBlocking=true;c.emit();});
  await capture("changes");await click("decision-all-original");assert.equal(await page.evaluate(()=>fixture.ui.view.changes.selection(fixture.c.batch).decisions["0"]),"original");
  await click("expand-group-0");await capture("changes-expanded");await click("file-more-0");await capture("file-menu");await click("menu-dismiss");
  await click("window-more");await capture("window-menu");await click("menu-item-0");await page.locator("#clip-search").waitFor();await click("cancel");await page.locator("#decision-all-original.selected").waitFor();
  assert.equal(await page.locator("dialog").count(),1);await click("tab-links");await click("add");await page.locator("#folder").waitFor();await capture("add-link");
  await page.locator("#folder input").fill("D:/Media");await click("choose-existing");await page.locator("#project-root").waitFor();await capture("bin-tree");await click("bin-expand-1");assert.deepEqual(await page.locator("dialog .bin-options .bin-label").allTextContents(),["Exports","Footage","Audio","Video"],"bins alphabetically (SPEC §20.3)");await click("bin-select-3");
  await page.waitForFunction(()=>!document.querySelector("#analyze").disabled);await click("browse");await page.locator("#folder").waitFor();assert.equal(await page.locator("#folder input").inputValue(),"D:/Media");assert.match(await page.locator("#choose-existing").textContent(),/Footage\/Video/);await click("cancel");
  // SPEC §20.4: one timeline switch, in Settings; Links shows only the targets.
  assert.equal(await page.locator("dialog #sequence-enabled").count(),0);await click("tab-settings");
  await page.locator("dialog #timeline-on input").uncheck();await page.waitForFunction(()=>fixture.c.data.settings.sequenceEnabled===false);
  await page.locator("dialog #timeline-on input").check();await page.waitForFunction(()=>fixture.c.data.settings.sequenceEnabled===true);await click("tab-links");
  await click("link-menu-0");await click("menu-item-1");await page.locator("#folder-nodes").waitFor();await capture("exclude-subfolders");await page.locator("#folder-sync-1 input").uncheck();await click("save-exclusions");await page.waitForFunction(()=>fixture.c.data.ignored.some(r=>r.origin==="excluded"));assert.equal(await page.evaluate(()=>fixture.c.data.ignored[0].origin),"excluded");
  await click("tab-history");await page.evaluate(()=>{const {c}=fixture;c.data.history=[{time:new Date().toISOString(),trigger:"Sync",count:2,duration:4400,status:"completed",project:"Footage",changes:[{kind:"new-file",path:"D:/Media/c.mp4",timeline:true},{kind:"clip-markers",path:"D:/Media/interview.mp4",markers:7}]},{time:new Date().toISOString(),trigger:"Sync",count:1,status:"failed",error:"The project is read-only",stage:"Importing files",changes:[{kind:"new-file",path:"D:/Media/a.mp4"}]}];c.emit();});await click("history-group-0");await capture("history");await click("history-run-1");await capture("history-failed");await click("close");await page.waitForFunction(()=>document.querySelectorAll("dialog").length===0);
  await page.evaluate(()=>{
    const {c,ui}=fixture,root="D:/Motion",ignore=load("./core/ignore");
    const draft={id:"preview",binPath:"Motion",folderPath:"../Motion",relative:true,subfolders:true};
    const files=["Outro/Assets/audio.wav","Intro/Assets/anim.mp4","Outro/Assets/anim.mp4"];
    const batch={...c.batch,links:[draft],next:{},warnings:[],changes:files.map((rel,i)=>({
      id:String(i),kind:"new-file",path:root+"/"+rel,linkId:draft.id,file:{size:12800000}
    })),reused:Array.from({length:372},(_,i)=>({kind:"file",path:root+"/Archive/Day "+i+"/existing.mp4"}))};
    batch.reused.push({kind:"file",path:root+"/Intro/Assets/logo.png"});
    c.scan=async()=>({
      ...batch,
      changes:batch.changes.filter(cg=>!ignore.matches(cg.path,c.data.ignored)).map((cg,i)=>({...cg,id:String(i)})),
      reused:batch.reused.filter(file=>!ignore.matches(file.path,c.data.ignored))
    });
    c.apply=async (reviewed,selected)=>{
      c.data.links=reviewed.links;
      window.previewApplied=reviewed.changes.filter(cg=>selected.includes(cg.id)).map(cg=>cg.path);
    };
    ui.initial([draft]);
  });
  await page.locator(".preview-intro").waitFor();
  assert.match(await page.locator(".preview-intro h1").textContent(),/Motion ↔ \.\.\/Motion/);
  const folder=path=>page.locator('.preview-folder[title="'+path+'"]');
  const toggle=async path=>folder(path).locator("[aria-expanded]").click();
  assert.equal(await folder("D:/Motion/Archive").count(),0);
  assert.equal(await page.locator("#preview-reuse").getAttribute("aria-expanded"),"false");
  for(const parent of ["Intro","Outro"]){await toggle("D:/Motion/"+parent);await toggle("D:/Motion/"+parent+"/Assets");}
  assert.equal(await page.locator(".file-name").filter({hasText:"anim.mp4"}).count(),2);
  assert.match(await folder("D:/Motion/Intro/Assets").textContent(),/1 reused/);
  await page.mouse.move(0,0);
  await page.evaluate(()=>document.activeElement?.blur());
  const staticHtml=await page.evaluate(()=>{
    const dialog=document.querySelector("dialog").cloneNode(true);
    dialog.querySelectorAll("input").forEach(input=>input.toggleAttribute("checked",input.checked));
    return "<!doctype html><html lang=en><meta charset=utf-8><title>New link preview</title><style>"+[...document.querySelectorAll("style")].map(s=>s.textContent).join("\n")+"</style><body>"+dialog.outerHTML+"</body></html>";
  });
  const twinPath=path.join(out,"new-link-preview-tree.html");
  fs.writeFileSync(twinPath,staticHtml);
  const twin=await browser.newPage({viewport:page.viewportSize()});
  try {
    await twin.goto(require("node:url").pathToFileURL(twinPath).href);
    assert.ok((await dialogInterior(twin)).equals(await dialogInterior(page)),"The standalone frame differs inside the live dialog");
    await twin.locator("dialog").screenshot({path:path.join(out,"new-link-preview-tree.png")});
    captures.push("new-link-preview-tree");
  } finally {
    await twin.close();
  }
  await folder("D:/Motion/Intro/Assets").locator(".more").click();
  assert.match(await page.locator("#menu-item-1").textContent(),/Show all 2 files/);
  await click("menu-item-1");
  await page.locator('.reused-file [title="D:/Motion/Intro/Assets/logo.png"]').waitFor();
  await click("preview-reuse");
  await page.locator("#change-1 input").uncheck();
  await toggle("D:/Motion/Intro");assert.equal(await page.locator("#change-1").count(),0);
  await click("preview-reuse");assert.equal(await folder("D:/Motion/Archive").count(),1);await click("preview-reuse");
  await click("group-by-Type");await click("group-by-Folder");await toggle("D:/Motion/Intro");
  assert.equal(await page.locator("#change-1 input").isChecked(),false);
  await folder("D:/Motion/Outro/Assets").locator(".more").click();await click("menu-item-2");
  await page.locator("#ignore-search input").fill("audio.wav");await click("ignore-target-0");
  assert.equal(await page.locator("#ignore-path input").inputValue(),"D:/Motion/Outro/Assets/audio.wav");
  await click("ignore-confirm");await page.locator(".preview-intro").waitFor();
  assert.equal(await page.locator("#change-0 input").isChecked(),false);
  assert.equal(await page.locator("#change-1 input").isChecked(),true);
  assert.equal(await page.locator(".file-name").filter({hasText:"audio.wav"}).count(),0);
  await folder("D:/Motion/Outro/Assets").locator(".more").click();await click("menu-item-0");
  await folder("D:/Motion/Outro/Assets").filter({hasText:"excluded"}).waitFor();
  assert.equal(await page.evaluate(()=>fixture.c.data.ignored.some(r=>r.linkId==="preview")),false);
  assert.equal(await page.locator("#change-0 input").isChecked(),false);
  await click("apply");
  await page.waitForFunction(()=>Array.isArray(window.previewApplied));
  assert.deepEqual(await page.evaluate(()=>window.previewApplied),[]);
  assert.equal(await page.evaluate(()=>fixture.c.data.ignored.some(r=>r.linkId==="preview"&&r.path==="D:/Motion/Outro/Assets")),true);
  await page.waitForFunction(()=>document.querySelectorAll("dialog").length===0);
  await page.evaluate(()=>{const {c,ui}=fixture;c.busy=true;const {Progress}=load('./core/progress');c.operation=new Progress('Sync');c.operation.update('Importing media',{current:'D:/Media/c.mp4',completed:1,total:3});ui.status();});await page.locator(".process-card").waitFor();await capture("changes-syncing");assert.equal(await page.locator("#check-now").evaluate(el=>el.disabled),true);await click("close");
  await page.waitForFunction(()=>document.querySelectorAll("dialog").length===0);
  // v0.3 (SPEC §20.1): problem rows with Open folder / Ignore… / Skip / Got it, and Skipped (N).
  const v03=path.resolve("artifacts/v0.3-acceptance/ui");fs.mkdirSync(v03,{recursive:true});
  await page.evaluate(()=>{const {c,ui}=fixture,at=new Date().toISOString(),v={size:1,mtime:1};c.busy=false;c.operation=null;window.remembered=[];window.askedAgain=[];window.openResult={ok:false,reason:"The user declined to open the folder."};
    c.batch.changes=[{id:"0",kind:"fragmented",path:"D:/Media/Day 01/A003_C010_1103XK.mp4",blocking:true,file:v},{id:"1",kind:"fragmented",path:"D:/Media/Day 01/A003_C002_1103XK.mp4",blocking:true,file:v},{id:"2",kind:"media-error",path:"D:/Media/Day 02/Broken clip with a very long name from the camera card 0001.mp4",blocking:true,file:v,message:"The MP4 header could not be read. The file may be damaged or still copying from the card."},{id:"3",kind:"conflict",path:"D:/Media/Day 01/dup.mp4",blocking:true,message:"Used by 2 project items. Remove the duplicate in Premiere, then check again."},{id:"4",kind:"new-file",path:"D:/Media/Day 10/c.mp4",file:{size:120000}},{id:"5",kind:"new-file",path:"D:/Media/Day 2/b.mp4",file:{size:120000}}];
    c.batch.warnings=[{path:"D:/Media/interview.mp4",txtPath:"D:/Media/interview.txt",message:"Line 4: Invalid color index.",decision:{kind:"marker-txt",path:"D:/Media/interview.mp4",version:"1"}}];
    c.batch.sequenceWarnings=[{path:"D:/Media/Selects/e.mp4",message:"No date in the folder name. Using folder name: Selects",decision:{kind:"folder-date",path:"D:/Media/Selects/e.mp4",version:"1:1:"}}];
    c.batch.hasBlocking=true;
    c.skippedFiles=()=>[{key:"fragmented|d:/media/day 03/a010.mp4",path:"D:/Media/Day 03/A010.mp4",kind:"fragmented",decision:"skip",at},{key:"media-error|d:/media/day 03/a2.mp4",path:"D:/Media/Day 03/A2.mp4",kind:"media-error",decision:"skip",at},{key:"folder-date|d:/media/selects/b.mp4",path:"D:/Media/Selects/b.mp4",kind:"folder-date",decision:"acknowledged",at:"2026-12-01T10:00:00Z"}];
    c.rememberDecisions=async(batch,items,value)=>{window.remembered.push([items.length,value]);return true;};c.askAgain=async keys=>{window.askedAgain.push(keys??"all");return true;};
    ui.status();});
  await page.locator("#needs-block").waitFor();
  for(const id of ["open-all","ignore-all","decision-all-defer","open-2","ignore-2","decision-2-defer","ignore-3","open-w0","ignore-w0","decision-w0-acknowledged","decision-w1-acknowledged","skipped-toggle"])assert.equal(await page.locator("dialog #"+id).count(),1,id);
  assert.equal(await page.locator("dialog #ask-again-0").count(),0,"Skipped is collapsed by default");
  await click("open-2");await page.getByText("Couldn't open the folder").waitFor();
  assert.equal(await page.evaluate(()=>window.opened),"D:\\Media\\Day 02");
  await click("decision-all-defer");assert.deepEqual(await page.evaluate(()=>window.remembered),[[2,"skip"]]);
  await page.locator("dialog").screenshot({path:path.join(v03,"changes-needs-you.png")});captures.push("v0.3/changes-needs-you");
  await click("skipped-toggle");await page.locator("dialog #ask-again-0").waitFor();
  assert.deepEqual(await page.locator("dialog .decision-box").last().locator("strong").allTextContents(),["A2.mp4","A010.mp4","b.mp4"]);
  await page.locator("#view-scroll").evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await page.locator("dialog").screenshot({path:path.join(v03,"changes-skipped.png")});captures.push("v0.3/changes-skipped");
  await click("ask-again-all");assert.deepEqual(await page.evaluate(()=>window.askedAgain),["all"]);
  await click("close");
  // v0.3 (SPEC §20.2): Links · Bin missing, fixed from the row; the same fix in Needs you.
  await page.waitForFunction(()=>document.querySelectorAll("dialog").length===0);
  await page.evaluate(()=>{const {c,ui}=fixture;window.binFix=[];
    c.data.links=[{id:"link",binId:"gone",binPath:"Footage/Video",folderPath:"D:/Media",subfolders:true},{id:"audio",binId:"audio",binPath:"Footage/Audio",folderPath:"D:/Audio",subfolders:true}];
    c.batch.links=c.data.links;c.batch.warnings=[];c.batch.sequenceWarnings=[];c.skippedFiles=()=>[];
    c.batch.changes=[{id:"0",kind:"bin-missing",linkId:"link",path:"Footage/Video",folder:"D:/Media",blocking:true,reason:"missing",canCreate:true,message:"The linked bin is no longer in the project. Choose a bin or create it again."},{id:"1",kind:"new-file",linkId:"audio",path:"D:/Audio/interview.wav",target:"Footage/Audio",file:{size:120000}}];
    c.batch.hasBlocking=true;c.recreateLinkBin=async id=>{window.binFix.push(["create",id]);};c.chooseLinkBin=async(id,bin)=>{window.binFix.push(["choose",id,bin.path]);};
    ui.management();});
  // SPEC §20.3: links alphabetically by bin path — Footage/Audio before Footage/Video.
  await page.locator("dialog #create-bin-1").waitFor();
  assert.match(await page.locator("dialog #rows .link-row").nth(1).textContent(),/Bin missing\s*Choose bin…\s*Create bin again/);
  assert.match(await page.locator("dialog #rows .link-row").first().textContent(),/Active · 1 pending/);
  // The expand arrow and ⋯ leave room for the Bin missing fixes: nothing overlaps.
  const box=async sel=>page.locator("dialog #rows .link-row").nth(1).locator(sel).boundingBox();
  const [arrow,mapping,create,more]=[await box(".link-toggle"),await box(".mapping"),await box("#create-bin-1"),await box("#link-menu-1")];
  assert.ok(arrow.x+arrow.width<=mapping.x,"arrow before the bin path");assert.ok(create.x+create.width+4<=more.x,"Create bin again clears ⋯ ("+(more.x-create.x-create.width)+" px)");
  await page.mouse.move(0,0);
  await page.locator("dialog").screenshot({path:path.join(v03,"links-bin-missing.png")});captures.push("v0.3/links-bin-missing");
  await click("create-bin-1");await click("choose-bin-1");await page.locator("dialog #bin-1").click();await page.locator("dialog #create-bin-1").waitFor();
  assert.deepEqual(await page.evaluate(()=>window.binFix.map(f=>f.slice(0,2))),[["create","link"],["choose","link"]]);
  await click("tab-changes");await page.locator("dialog #choose-bin-0").waitFor();
  assert.equal(await page.locator("dialog #ignore-0").count(),0);assert.equal(await page.locator("dialog #open-0").count(),1);
  await page.locator("dialog").screenshot({path:path.join(v03,"changes-bin-missing.png")});captures.push("v0.3/changes-bin-missing");
  await click("close");
  // v0.3 (SPEC §20.3): a Links row expands into the folders and files of its link.
  await page.waitForFunction(()=>document.querySelectorAll("dialog").length===0);
  await page.evaluate(()=>{const {c,ui}=fixture,root="D:/Media",v={size:1,mtime:1};window.remembered=[];window.askedAgain=[];window.openResult={ok:true,reason:""};
    c.data.links=[{id:"link",binId:"video",binPath:"Footage/Video",folderPath:root,subfolders:true},{id:"audio",binId:"audio",binPath:"Footage/Audio",folderPath:"D:/Audio",subfolders:true}];
    const rels=["Day 01/CamA/A001_C001.mp4","Day 01/CamA/A001_C002.mp4","Day 01/CamA/A001_C010.mp4","Day 01/CamB/B001_C001.mp4","Day 01/Sound/take 1.wav","Day 02/A002_C001.mp4","Day 02/A002_C002.mp4","Day 02/A002_C003.mp4","Day 02/notes.mp4","Day 10/A010_C001.mp4","Interview.mp4"];
    for(let d=3;d<=9;d++)rels.push("Day 0"+d+"/A00"+d+"_C001.mp4");
    const dirs=[...new Set(rels.flatMap(r=>{const p=r.split("/").slice(0,-1);return p.map((_,i)=>p.slice(0,i+1).join("/"));}))];
    c.batch.links=c.data.links;c.batch.warnings=[];c.batch.sequenceWarnings=[];
    c.batch.scans={link:{root,files:rels.map(rel=>({path:root+"/"+rel,rel,...v})),dirs:dirs.map(rel=>({rel,path:root+"/"+rel})),txts:[],problems:[]},audio:{root:"D:/Audio",files:[{path:"D:/Audio/interview.wav",rel:"interview.wav",...v}],dirs:[],txts:[],problems:[]}};
    c.batch.changes=[{id:"0",kind:"fragmented",linkId:"link",path:root+"/Day 01/CamA/A001_C010.mp4",blocking:true,file:v,message:"Fragmented MP4 requires a decision before import."},{id:"1",kind:"new-file",linkId:"link",path:root+"/Day 02/A002_C002.mp4",file:v},{id:"2",kind:"new-file",linkId:"link",path:root+"/Day 02/A002_C003.mp4",file:v},{id:"3",kind:"new-file",linkId:"audio",path:"D:/Audio/interview.wav",file:v}];
    c.batch.hasBlocking=true;
    c.data.ignored=[{kind:"folder",path:root+"/Proxies",linkId:"link",origin:"excluded"},{kind:"file",path:root+"/Day 02/notes.mp4"}];
    c.skippedFiles=()=>[{key:"media-error|d:/media/day 02/a002_c001.mp4",path:root+"/Day 02/A002_C001.mp4",kind:"media-error",decision:"skip",at:new Date().toISOString()}];
    c.rememberDecisions=async(batch,items,value)=>{window.remembered.push([items.map(i=>i.path),value]);return true;};c.askAgain=async keys=>{window.askedAgain.push(keys??"all");return true;};
    ui.management();});
  await page.locator("dialog #link-expand-1").waitFor();
  assert.equal(await page.locator("dialog .link-tree").count(),0,"collapsed by default");
  await click("link-expand-1");await page.locator("dialog #link-tree-1").waitFor();
  const tree=page.locator("dialog #link-tree-1"),treeRow=name=>tree.locator('.tree-row[title="D:/Media/'+name+'"]'),file=name=>tree.locator('.tree-file').filter({hasText:name});
  // The path to the nested problem is open; quiet branches stay closed.
  assert.equal(await treeRow("Day 01").locator("[aria-expanded]").getAttribute("aria-expanded"),"true");
  assert.equal(await treeRow("Day 01/CamA").locator("[aria-expanded]").getAttribute("aria-expanded"),"true");
  assert.equal(await treeRow("Day 01/CamB").locator("[aria-expanded]").getAttribute("aria-expanded"),"false");
  assert.match(await file("A001_C010.mp4").textContent(),/Fragmented MP4\s*Open folder\s*Ignore…\s*Import original\s*Skip/);
  assert.deepEqual((await tree.locator(".tree-row .group-label").allTextContents()).map(s=>s.replace(/[▸▾\s]+/g," ").trim()),["Day 01","CamA","CamB","Sound","Day 02","Day 03","Day 04","Day 05","Day 06","Day 07","Day 08","Day 09","Day 10","Proxies"]);
  await treeRow("Day 02").locator("[aria-expanded]").click();
  assert.match(await file("A002_C001.mp4").textContent(),/skipped\s*Ask again/);assert.match(await file("A002_C002.mp4").textContent(),/pending/);assert.match(await file("notes.mp4").textContent(),/ignored\s*Restore/);
  assert.match(await treeRow("Proxies").textContent(),/excluded/);
  // Polling redraws keep the open branches and the scroll position.
  await page.locator("dialog #view-scroll").evaluate(el=>{el.scrollTop=120;});
  const scrolled=await page.locator("dialog #view-scroll").evaluate(el=>el.scrollTop);
  assert.ok(scrolled>0,"the expanded tree scrolls");
  await page.evaluate(()=>{fixture.c.emit();fixture.c.emit();});
  assert.equal(await page.locator("dialog #view-scroll").evaluate(el=>el.scrollTop),scrolled,"scroll kept across polling");
  assert.equal(await treeRow("Day 02").locator("[aria-expanded]").getAttribute("aria-expanded"),"true","branch kept across polling");
  await click("tab-changes");await click("tab-links");
  assert.equal(await treeRow("Day 02").locator("[aria-expanded]").getAttribute("aria-expanded"),"true","branch kept across tabs");
  assert.equal(await page.locator("dialog #view-scroll").evaluate(el=>el.scrollTop),scrolled,"scroll kept across tabs");
  await page.locator("dialog #view-scroll").evaluate(el=>{el.scrollTop=0;});
  await page.mouse.move(0,0);
  await page.locator("dialog").screenshot({path:path.join(v03,"links-tree.png")});captures.push("v0.3/links-tree");
  // Problems only: just the path to the problem file.
  await click("lt1-only");
  assert.equal(await tree.locator(".tree-row").count(),2);assert.equal(await tree.locator(".tree-file").count(),1);
  await page.mouse.move(0,0);
  await page.locator("dialog").screenshot({path:path.join(v03,"links-tree-problems.png")});captures.push("v0.3/links-tree-problems");
  // The problem answer is the one of Changes and is remembered for the file.
  await file("A001_C010.mp4").getByText("Skip",{exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.remembered),[[["D:/Media/Day 01/CamA/A001_C010.mp4"],"skip"]]);
  await click("lt1-all");await file("A001_C002.mp4").locator(".more").click();
  assert.deepEqual((await page.locator("dialog #active-menu .menu-item").allTextContents()).map(s=>s.split(/(?=The folder|Hidden)/)[0]),["Open folder","Ignore…"]);
  await click("menu-item-0");assert.equal(await page.evaluate(()=>window.opened),"D:\\Media\\Day 01\\CamA");
  await file("A002_C001.mp4").getByText("Ask again").click();
  assert.deepEqual(await page.evaluate(()=>window.askedAgain),["media-error|d:/media/day 02/a002_c001.mp4"]);
  await click("close");
  // v0.3 (SPEC §8, §20.3): Exclude subfolders — alphabetical tree with files; one file excluded.
  await page.waitForFunction(()=>document.querySelectorAll("dialog").length===0);
  await page.evaluate(()=>{const {c,ui}=fixture;c.data.ignored=[];c.data.links=[{id:"link",binId:"video",binPath:"Footage/Video",folderPath:"D:/Media",subfolders:true}];c.batch.links=c.data.links;ui.excludeSubfolders(c.data.links[0]);});
  await page.locator("dialog #folder-nodes .folder-summary-row").first().waitFor();
  const excludeRow=p=>page.locator("dialog #folder-nodes .folder-summary-row").filter({has:page.locator('[title="D:/Media/'+p+'"]')});
  assert.deepEqual(await page.locator("dialog #folder-nodes .path").allTextContents(),["Media","2026-03-02","2026-03-25","2026-03-29","2026-09-30","2026-10-01","2026-11-10","2026-11-11","2026-11-19"]);
  await excludeRow("2026-11-10").locator(".bin-arrow").click();
  assert.deepEqual(await page.locator("dialog #folder-nodes .file-row .path").allTextContents(),["C0003.MP4","C0010.MP4","C0012.MP4","interview 2.wav","interview 10.wav"]);
  await excludeRow("2026-11-10/C0010.MP4").locator("input").uncheck();
  assert.equal(await page.locator("dialog #exclude-summary").textContent(),"1 file excluded · 1 file · 2.2 GB not synced");
  await page.mouse.move(0,0);
  await page.locator("dialog").screenshot({path:path.join(v03,"exclude-files.png")});captures.push("v0.3/exclude-files");
  await page.locator("dialog #folder-filter input").fill("interview");
  assert.deepEqual(await page.locator("dialog #folder-nodes .path").allTextContents(),["interview 2.wav","interview 10.wav"]);
  await page.locator("dialog #folder-filter input").fill("");
  await click("save-exclusions");
  await page.waitForFunction(()=>document.querySelectorAll("dialog").length===0);
  assert.deepEqual(await page.evaluate(()=>fixture.c.data.ignored),[{path:"D:/Media/2026-11-10/C0010.MP4",kind:"file",linkId:"link",origin:"excluded"}]);
  await page.evaluate(()=>{fixture.ui.management();});await page.locator("dialog #rows .link-row").first().waitFor();
  assert.match(await page.locator("dialog #rows .link-row").first().textContent(),/1 file excluded/);
  await click("close");
  // v0.3 (SPEC §20.5): a new version — banner once, update window, then only the marks stay.
  await page.waitForFunction(()=>document.querySelectorAll("dialog").length===0);
  await page.evaluate(async()=>{const {c,ui}=fixture;c.busy=false;c.operation=null;c.error=null;c.skippedFiles=()=>[];c.batch.warnings=[];c.batch.sequenceWarnings=[];c.batch.hasBlocking=false;c.data.ignored=[];
    c.data.links=[{id:"link",binId:"video",binPath:"Footage/Video",folderPath:"D:/Media",subfolders:true},{id:"audio",binId:"audio",binPath:"Footage/Audio",folderPath:"D:/Audio",subfolders:true}];c.batch.links=c.data.links;c.batch.scans={};
    c.batch.changes=[{id:"0",kind:"new-file",linkId:"link",path:"D:/Media/2026-12-08/A001_C001.mp4",file:{size:2.1e9}},{id:"1",kind:"append-footage",linkId:"link",path:"D:/Media/2026-12-08/A001_C001.mp4",entry:{key:"a"}},{id:"2",kind:"new-file",linkId:"audio",path:"D:/Audio/interview.wav",file:{size:3.2e7}}];
    c.data.settings.sequenceEnabled=true;c.data.history=[{time:new Date().toISOString(),trigger:"Sync",count:2,duration:4400,status:"completed",project:"Footage",sequence:"Selects / Footage",changes:[{kind:"new-file",path:"D:/Media/c.mp4",timeline:true}]}];
    window.checks=[];window.bannerShown=0;
    const updates=ui.services.updates;updates.setState({latest:"0.4.0",available:true,bannerPending:true,badge:true,releaseUrl:"https://github.com/VslyDream/footage-sync/releases/tag/v0.4.0"});
    await ui.checkUpdates(false);ui.status();});
  await page.locator("dialog #update-banner .update-dot").waitFor();
  assert.match(await page.locator("dialog #update-banner").textContent(),/Version 0\.4\.0 is available\s*Update…/);
  assert.equal(await page.evaluate(()=>window.bannerShown),1);assert.equal(await page.locator("dialog #tab-update").isVisible(),true);
  await page.mouse.move(0,0);await page.locator("dialog").screenshot({path:path.join(v03,"update-banner.png")});captures.push("v0.3/update-banner");
  await click("banner-update");await page.locator("dialog #agent-prompt").waitFor();
  assert.match(await page.locator("dialog #agent-prompt").inputValue(),/github\.com\/VslyDream\/footage-sync.*com\.vsly\.footage-sync_0\.3\.0/s);
  await click("copy-prompt");await page.waitForFunction(()=>document.querySelector("dialog #copy-prompt").textContent==="Copied");
  await page.evaluate(()=>{fixture.ui.lastSettingsCheck=0;window.urlResult={ok:false,reason:"The user declined."};});await click("open-release");await page.locator("dialog #release-url").waitFor({state:"visible"});
  await page.mouse.move(0,0);await page.locator("dialog").screenshot({path:path.join(v03,"update-dialog.png")});captures.push("v0.3/update-dialog");
  await click("close");await page.locator("dialog #tab-changes").waitFor();
  assert.equal(await page.locator("dialog #update-banner").isVisible(),false,"the banner is shown once");assert.equal(await page.locator("dialog #tab-update").isVisible(),true);
  // Settings: the whole tab (dialog stretched to its content) and the normal, scrolling size.
  await click("tab-settings");await page.locator("dialog #stats-summary .stats-item").first().waitFor();
  await page.waitForFunction(()=>window.checks.includes(true),null,{timeout:3000});
  assert.match(await page.locator("dialog .settings-body").textContent(),/Version 0\.3\.0\s*Version 0\.4\.0 is available · Update…\s*Check for updates\s*Report a bug/);
  assert.match(await page.locator("dialog .settings-body").textContent(),/Changes apply in the background\. A file that needs a decision waits in Changes while the rest applies/);
  await page.mouse.move(0,0);
  const overflow=await page.locator("dialog #view-scroll").evaluate(el=>el.scrollHeight-el.clientHeight);
  await page.locator("dialog").screenshot({path:path.join(v03,"settings-scroll.png")});
  await page.setViewportSize({width:1200,height:Math.max(820,670+overflow+60)});
  await page.evaluate(extra=>{const d=document.querySelector("dialog");d.style.height=(670+extra)+"px";},overflow);
  await page.locator("dialog").screenshot({path:path.join(v03,"settings.png")});captures.push("v0.3/settings");
  await page.evaluate(()=>{document.querySelector("dialog").style.height="670px";});await page.setViewportSize({width:1200,height:820});
  // Report a bug: declined browser → the address as text.
  await click("report-bug");await page.locator("dialog #bug-url").waitFor();assert.equal(await page.locator("dialog #bug-url").inputValue(),"https://github.com/VslyDream/footage-sync/issues/new");
  await page.evaluate(()=>{window.urlResult=null;});await click("report-bug");await page.locator("dialog #bug-url").waitFor({state:"detached"});
  // Statistics: the switch saves at once; What is sent shows the next payload.
  await page.locator("dialog #stats-send input").uncheck();await page.waitForFunction(()=>fixture.c.stats.isSendingEnabled()===false);await page.locator("dialog #stats-send input").check();
  await click("stats-what");await page.locator("dialog #stats-payload").waitFor();
  const payload=JSON.parse(await page.locator("dialog #stats-payload").inputValue());assert.equal(payload.counters.filesVideo,45);assert.equal(JSON.stringify(payload).includes("D:/"),false);
  await page.mouse.move(0,0);await page.locator("dialog").screenshot({path:path.join(v03,"stats-what-is-sent.png")});captures.push("v0.3/stats-what-is-sent");
  await click("close");await page.locator("dialog #tab-settings.active").waitFor();
  // SPEC §20.4: timeline Off — no timeline words anywhere outside the Settings switch.
  await page.locator("dialog #timeline-on input").uncheck();await page.waitForFunction(()=>fixture.c.data.settings.sequenceEnabled===false);
  await page.evaluate(()=>{const {c}=fixture;c.batch.changes=c.batch.changes.filter(x=>x.kind!=="append-footage");c.emit();});
  const words=/timeline|sequence/i,seen={};
  for(const tab of ["changes","history","links"]){await click("tab-"+tab);seen[tab]=await page.locator("dialog").evaluate(d=>d.innerText+" "+[...d.querySelectorAll("[title]")].map(e=>e.title).join(" "));}
  await click("window-more");seen.menu=await page.locator("dialog #active-menu").innerText();await click("menu-dismiss");
  for(const [k,v] of Object.entries(seen))assert.doesNotMatch(v,words,k+": "+(v.match(words)||[])[0]);
  assert.match(seen.menu,/Change import project…/);
  await click("tab-links");await page.mouse.move(0,0);await page.locator("dialog").screenshot({path:path.join(v03,"settings-timeline-off-links.png")});captures.push("v0.3/settings-timeline-off-links");
  await click("tab-settings");const settingsText=await page.locator("dialog .settings-body").innerText();
  assert.doesNotMatch(settingsText.replace(/Timeline\s*Add new videos to a timeline\s*Off:[^\n]*/,""),words);
  await page.evaluate(()=>{fixture.c.data.settings.sequenceEnabled=true;});await click("close");
  // Main Panel: the update dot on Links next to the blue count and the amber attention, column and row.
  await page.waitForFunction(()=>document.querySelectorAll("dialog").length===0);
  await page.evaluate(m=>{window.panelMarkup=m;},fs.readFileSync(path.resolve("plugin/index.html"),"utf8").match(/<main[^>]*>([\s\S]*)<\/main>/)[1]);
  await page.evaluate(()=>{
    const markup=s=>'<div style="display:inline-block;vertical-align:top;margin:0 28px 0 0;background:#232323;border:1px solid #3a3a3a"><div style="font:11px Segoe UI;color:#8f8f96;padding:4px 6px">'+s.label+'</div><div style="width:'+s.w+'px;height:'+s.h+'px;position:relative"><main id="main-panel" class="main-panel vertical" style="width:100%;height:100%;background:#232323">'+document.querySelector("#panel-template").innerHTML+'</main></div></div>';
    const host=document.createElement("div");host.id="panel-shot";host.style.cssText="position:fixed;left:0;top:0;padding:16px;background:#1b1b1b;z-index:10";
    const tpl=document.createElement("template");tpl.id="panel-template";tpl.innerHTML=window.panelMarkup;document.body.appendChild(tpl);
    const sizes=[{label:"column 52 × 262",w:52,h:262},{label:"row 300 × 70",w:300,h:70},{label:"column, update only",w:52,h:262}];
    host.innerHTML=sizes.map(markup).join("");document.body.appendChild(host);
    const {MainPanel}=load("./main-panel");
    [...host.querySelectorAll("main")].forEach((root,i)=>{const p=new MainPanel(root);p.start();p.update(i<2?{batch:{changes:[{id:"0",kind:"new-file",path:"a"},{id:"1",kind:"new-file",path:"b"},{id:"2",kind:"conflict",path:"c",blocking:true}],hasBlocking:true}}:{batch:{changes:[]}});p.setUpdate({badge:true,latest:"0.4.0"});});
  });
  await page.waitForTimeout(150);
  assert.equal(await page.locator("#panel-shot .update-dot").first().isVisible(),true);
  assert.match(await page.locator("#panel-shot #links").first().getAttribute("title"),/Version 0\.4\.0 is available/);
  await page.locator("#panel-shot").screenshot({path:path.join(v03,"main-panel-update.png")});captures.push("v0.3/main-panel-update");
  await page.evaluate(()=>document.querySelector("#panel-shot").remove());
  assert.deepEqual(errors,[]);fs.writeFileSync(path.join(out,"browser-result.json"),JSON.stringify({passed:true,screens:captures.length,captures,checks:["four tabs","autosave","grouped decisions","row and window menus","picker restoration","bin tree","saved exclusions","timeline toggle","single modal","history success/failure","new-link preview","live progress","links tree"],errors},null,2));console.log("Browser UI checks passed; screenshots in artifacts/ui-redesign.");
 }catch(e){console.error(await page.evaluate(()=>({error:window.fixture?.c.error,text:document.querySelector('dialog')?.innerText})));await page.screenshot({path:path.join(out,"failure.png")});throw e;}finally{await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
