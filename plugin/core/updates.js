"use strict";
// Pure update-check logic (SPEC §20.5). No UXP, network or filesystem access here;
// plugin/host/updates.js supplies the I/O.
//   parseVersion("v1.2.3") -> [1,2,3] | null      compare(a,b) -> -1|0|1 (null sorts lowest)
//   pickLatest(releases)  -> {version,url,tag} | null  (drafts skipped, GitHub pre-releases included)
//   isDue(checkedAt,now,force)                      at most once per DAY unless forced
//   view(state,current)   -> {current,latest,available,bannerPending,badge,releaseUrl,checkedAt}
//   agentPrompt({current,installPath,platform})     English task text for an AI agent
const REPO="https://github.com/VslyDream/footage-sync";
const RELEASES_API="https://api.github.com/repos/VslyDream/footage-sync/releases";
const RELEASES_PAGE=REPO+"/releases";
const DAY=24*60*60*1000;

function parseVersion(value) {
  const match=/^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/i.exec(String(value??"").trim());
  return match?match.slice(1).map(Number):null;
}
function compare(a,b) {
  const x=parseVersion(a),y=parseVersion(b);
  if(!x||!y)return x?1:y?-1:0;
  for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i]?1:-1;
  return 0;
}
const format=value=>{const v=parseVersion(value);return v?v.join("."):null;};
function safeReleaseUrl(value) {
  const url=String(value??"");
  return url.startsWith(REPO+"/releases/")&&!/[\s"'<>]/.test(url)?url:RELEASES_PAGE;
}
// GitHub marks every Footage Sync release as pre-release, so they count; drafts never do.
function pickLatest(releases) {
  if(!Array.isArray(releases))return null;
  let best=null;
  for(const release of releases) {
    if(!release||typeof release!=="object"||release.draft===true)continue;
    const version=format(release.tag_name);
    if(!version)continue;
    if(!best||compare(version,best.version)>0)best={version,tag:String(release.tag_name),url:safeReleaseUrl(release.html_url)};
  }
  return best;
}
function isDue(checkedAt,now,force=false) {
  if(force)return true;
  const last=Number(checkedAt);
  if(!Number.isFinite(last)||last<=0||last>now)return true; // never checked or clock moved back
  return now-last>=DAY;
}
function normalizeState(value) {
  const v=value&&typeof value==="object"?value:{};
  const num=x=>Number.isFinite(Number(x))&&Number(x)>0?Number(x):null;
  return {
    version:1,
    checkedAt:num(v.checkedAt),
    latest:format(v.latest),
    releaseUrl:v.releaseUrl?safeReleaseUrl(v.releaseUrl):null,
    bannerShownFor:format(v.bannerShownFor)
  };
}
// Successful check replaces the found version; a failed one only records the attempt time.
function afterCheck(state,found,now) {
  const s=normalizeState(state);
  return found?{...s,checkedAt:now,latest:found.version,releaseUrl:found.url}:{...s,checkedAt:now};
}
function markBannerShown(state) {
  const s=normalizeState(state);
  return s.latest?{...s,bannerShownFor:s.latest}:s;
}
function view(state,current) {
  const s=normalizeState(state),installed=format(current);
  const available=Boolean(installed&&s.latest&&compare(s.latest,installed)>0);
  return {
    current:installed,
    latest:s.latest,
    available,
    bannerPending:available&&s.bannerShownFor!==s.latest,
    badge:available,
    releaseUrl:s.releaseUrl||RELEASES_PAGE,
    checkedAt:s.checkedAt
  };
}
const OS_NAMES={win32:"Windows",darwin:"macOS"};
function agentPrompt({current,installPath,platform}={}) {
  const version=format(current);
  const where=installPath?` in the folder ${String(installPath).trim()}`:"";
  const os=OS_NAMES[platform]?` on ${OS_NAMES[platform]}`:"";
  return `Here is the repository: ${REPO} . Update the Footage Sync plugin for Adobe Premiere Pro to the latest version by following docs/INSTALL_AGENT.md from that repository. `+
    `Currently installed: version ${version||"unknown"}${where}${os}. Premiere Pro must be closed before installing.`;
}
module.exports={REPO,RELEASES_API,RELEASES_PAGE,DAY,parseVersion,compare,pickLatest,isDue,normalizeState,afterCheck,markBannerShown,view,agentPrompt,safeReleaseUrl};
