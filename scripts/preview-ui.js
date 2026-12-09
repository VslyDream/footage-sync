"use strict";
// Browser-only review fixture: real UI source, fake Premiere/UXP data, no project mutations.
const fs=require("node:fs"),path=require("node:path"),http=require("node:http");
const sources={};
for(const name of ["core/paths","core/sort","core/file-decisions","core/footage-dates","core/ignore","core/ui-data","core/changes-view","core/preview-tree","core/link-tree","core/exclude-tree","core/process-view","core/panel-layout","core/progress","core/stats","core/updates","main-panel","workspace-ui","ui"])sources["./"+name]=fs.readFileSync(path.join(__dirname,"../plugin",name+".js"),"utf8");
const css=fs.readFileSync(path.join(__dirname,"../plugin/style.css"),"utf8")+fs.readFileSync(path.join(__dirname,"../plugin/redesign.css"),"utf8");
const html=`<!doctype html><meta charset="utf-8"><title>Footage Sync · UI review fixture</title><style>${css}
body{padding:24px}button{margin:8px;padding:12px;background:#303034;color:#eee;border:1px solid #555;border-radius:4px}dialog{position:fixed;inset:0;margin:auto}sp-button{display:inline-block;padding:9px 14px;background:#353539;border:1px solid #555;border-radius:4px;text-align:center;cursor:pointer}sp-button[variant=cta]{background:#2671c4}sp-button[disabled]{opacity:.5;pointer-events:none}sp-textfield{display:block}sp-textfield input{box-sizing:border-box;width:100%;padding:9px;background:#1e1e22;color:#eee;border:1px solid #555;border-radius:4px}sp-checkbox{display:inline-flex;align-items:center;margin-top:10px}sp-checkbox input{margin-right:6px}.preview-note{max-width:700px}</style>
<h1>Footage Sync · UI review fixture</h1><p class="preview-note">Browser rendering of current plugin UI with simulated data. No Premiere API, disk picker or media changes. This is not native UXP acceptance.</p>
<button id="preview-management">Import and sequence targets</button><button id="preview-bin">Choose Premiere bin</button><button id="preview-link">Link existing bin</button><button id="preview-markers">Add markers</button><button id="preview-status">Live progress</button>
<script>
customElements.define('sp-button',class extends HTMLElement{get disabled(){return this.hasAttribute('disabled')}set disabled(v){this.toggleAttribute('disabled',!!v)}});
customElements.define('sp-textfield',class extends HTMLElement{connectedCallback(){this.input=document.createElement('input');this.input.value=this.getAttribute('value')||'';this.input.placeholder=this.getAttribute('placeholder')||'';this.append(this.input)}get value(){return this.input.value}set value(v){this.input.value=v}set disabled(v){this.input.disabled=v}});
customElements.define('sp-checkbox',class extends HTMLElement{connectedCallback(){this.input=document.createElement('input');this.input.type='checkbox';this.input.checked=this.hasAttribute('checked');this.prepend(this.input)}get checked(){return this.input.checked}set checked(v){this.input.checked=v}set disabled(v){this.input.disabled=v}});
const nativeClose=HTMLDialogElement.prototype.close;
HTMLDialogElement.prototype.close=function(value){this.result=value;nativeClose.call(this)};
HTMLDialogElement.prototype.uxpShowModal=function(){this.showModal();return new Promise(resolve=>this.addEventListener('close',()=>resolve(this.result),{once:true}))};
const sources=${JSON.stringify(sources).replace(/</g,"\\u003c")},cache={};
const bins=[{id:'footage',name:'Footage',path:'Footage',parentPath:''},{id:'video',name:'Video',path:'Footage/Video',parentPath:'Footage'},{id:'day',name:'Day 01',path:'Footage/Video/Day 01',parentPath:'Footage/Video'},{id:'audio',name:'Audio',path:'Footage/Audio',parentPath:'Footage'},{id:'exports',name:'Exports',path:'Exports',parentPath:''}];
const project={name:'Footage.prproj',guid:'preview',path:'D:/Production/Footage.prproj'};
let picked={nativePath:'D:/Media/Interview.txt'};
const media=[{path:'D:/Media/Interview.mp4',name:'Interview.mp4',itemId:'clip-1',projectPath:project.path,projectId:'preview'},{path:'D:/Media/B-roll.mp4',name:'B-roll.mp4',itemId:'clip-2',projectPath:project.path,projectId:'preview'}];
const c={project,path:project.path,workspace:{importProject:project},busy:false,dialogOpen:false,error:null,data:{settings:{sequenceTarget:{projectName:'Selects.prproj',projectPath:'D:/Production/Selects.prproj',sequenceName:'Footage',sequenceId:'preview-sequence'}},links:[{id:'link',binPath:'Footage/Video',folderPath:'D:/Media'}],history:[{time:new Date().toISOString(),message:'Sync completed',count:2}]},batch:{changes:[],warnings:[],media},listeners:[],onChange(fn){this.listeners.push(fn)},emit(){this.listeners.forEach(fn=>fn())},async context(){return project},async selectProject(p){this.workspace.importProject=p},async selectSequence(s){this.data.settings.sequenceTarget=s},async scan(){return this.batch},async persist(){},async chooseMarkers(entry,txt){window.savedSelection={entry,txt}},async apply(){},async analyze(){return this.batch}};
function load(name){if(name==='uxp')return {clipboard:{async setContent(v){window.copied=v}},storage:{localFileSystem:{async getFileForOpening(){return picked},async getFolder(){return {nativePath:'D:/Media'}}}}};if(name==='./host/premiere')return {async inventory(){return {bins,clips:[]}},async openProjects(){return [{...project,async getSequences(){return [{name:'Footage',guid:'preview-sequence'}]}}]}};if(name==='./host/folder-summary')return {async folderSummary(root,options){const day=(name,entries)=>({path:root+'/'+name,depth:1,parent:root,files:entries.length,size:entries.reduce((s,e)=>s+e.size,0),entries,listed:true,complete:true}),clips=(name,list)=>list.map(([file,size])=>({path:root+'/'+name+'/'+file,name:file,size}));const days=['2026-03-25','2026-03-29','2026-10-01','2026-11-11','2026-11-10','2026-09-30','2026-11-19','2026-03-02'].map((name,i)=>day(name,name==='2026-11-10'?clips(name,[['C0012.MP4',1840000000],['C0003.MP4',912000000],['C0010.MP4',2210000000],['interview 2.wav',96000000],['interview 10.wav',88000000]]):clips(name,[['C0001.MP4',400000000*(i+1)]])));const nodes=[{path:root,depth:0,parent:null,files:days.reduce((s,n)=>s+n.files,0),size:days.reduce((s,n)=>s+n.size,0),entries:[],listed:true,complete:true},...days];options.onUpdate(nodes);return nodes}};if(name==='fs'||name==='./host/io')return {async lstat(){return {isDirectory:()=>true,isSymbolicLink:()=>false}}};if(cache[name])return cache[name].exports;const m={exports:{}};cache[name]=m;new Function('require','module','exports',sources[name])((id)=>load(name.startsWith('./core/')?'./core/'+id.slice(2):id),m,m.exports);return m.exports}
const originalLoad=load;load=function(name){return name==='./host/sequence'?{async context(){return {}}}:originalLoad(name)};
c.setSequenceEnabled=async value=>{c.data.settings.sequenceEnabled=value};
c.setExcluded=async (link,paths,files=[])=>{c.data.ignored=[...paths.map(path=>({path,kind:'folder',linkId:link.id,origin:'excluded'})),...files.map(path=>({path,kind:'file',linkId:link.id,origin:'excluded'}))]};
c.data.settings.mode='ASK';c.data.settings.mp4='ASK';c.data.records={};c.batch.reused=[];c.batch.links=c.data.links;c.batch.scans={};c.batch.projectPath=project.path;c.batch.projectId=project.guid;c.assertContext=async()=>{};
c.data.ignored=[];c.setIgnored=async (value,remove=false)=>{c.data.ignored=remove?c.data.ignored.filter(r=>r.path!==value.path||r.kind!==value.kind):c.data.ignored.concat(value)};
const {UI}=load('./ui'),{Progress}=load('./core/progress'),U=load('./core/updates'),Stats=load('./core/stats'),updateState={current:'0.3.0',latest:'0.3.0',available:false,bannerPending:false,badge:false,releaseUrl:U.RELEASES_PAGE,checkedAt:Date.now(),error:null},
updates={async openFolder(p){window.opened=p;return window.openResult||{ok:true,reason:''}},async copy(text){window.copied=text;return window.copyResult||{ok:true,reason:''}},
  async check({force}={}){(window.checks=window.checks||[]).push(Boolean(force));return {...updateState}},async markBannerShown(){window.bannerShown=(window.bannerShown||0)+1;updateState.bannerPending=false;return {...updateState}},
  async agentPrompt(){return U.agentPrompt({current:updateState.current,installPath:'C:\\\\Program Files\\\\Common Files\\\\Adobe\\\\UXP\\\\Plugins\\\\External\\\\com.vsly.footage-sync_0.3.0',platform:'win32'})},
  async installPath(){return null},async openUrl(url){(window.openedUrls=window.openedUrls||[]).push(url);return window.urlResult||{ok:true,reason:''}},
  setState(patch){Object.assign(updateState,patch)}},
statsState=Stats.emptyState();Stats.recordSync(statsState,{mode:'manual',files:{video:42,audio:6,other:1},timelineClips:38,markers:12,ms:5200});Stats.recordSync(statsState,{mode:'auto',files:{video:3},timelineClips:3,ms:2100});Stats.recordScan(statsState,{ms:800});Stats.recordFragmented(statsState,'seen',2);Stats.recordFragmented(statsState,'skip',1);Stats.recordProblem(statsState,'marker-txt','warning',2);Stats.recordSettings(statsState,{links:2,timeline:true,auto:false});statsState.installId='3f2a7c1e-9b4d-4e8a-a1c2-5d6e7f809a1b';
c.stats={async summary(){return Stats.summary(statsState)},async nextPayloadText(){return Stats.payloadText(Stats.buildPayload(statsState,{installId:statsState.installId,now:Date.now(),plugin:'0.3.0',premiere:'25.6.2',os:'win'}))},isSendingEnabled:()=>statsState.enabled!==false,async setSendingEnabled(v){statsState.enabled=v===true}},
ui=new UI(c,{updates});window.fixture={ui,c,bins,media,setPicked(value){picked=value}};
document.querySelector('#preview-management').onclick=()=>ui.management();
document.querySelector('#preview-bin').onclick=()=>ui.chooseBin();
document.querySelector('#preview-link').onclick=()=>ui.existing();
document.querySelector('#preview-markers').onclick=()=>ui.addMarkers(c.batch);
document.querySelector('#preview-status').onclick=()=>{c.busy=true;c.operation=new Progress('Sync');c.operation.startedAt-=23000;c.operation.update('Importing media',{current:'D:/Media/Interview.mp4',completed:2,total:5});c.operation.warn('Line 4: Invalid color index. Video import can continue.','D:/Media/B-roll.txt');ui.status()};
</script>`;
module.exports={html};
if(require.main===module) {
  if(process.argv[2]==="--write") {
    fs.writeFileSync(process.argv[3],html,"utf8");console.log("Wrote standalone UI review fixture.");
  } else {
    const server=http.createServer((req,res)=>{res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});res.end(html);});
    server.listen(4318,"127.0.0.1",()=>console.log("UI review fixture: http://127.0.0.1:4318 (Ctrl+C to stop)"));
  }
}
