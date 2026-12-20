// Administrator console. Renders what the admin API returns; all text is
// inserted with textContent. It never displays a raw checkpoint.
const $=id=>document.getElementById(id);
const KEY_SLOT="living-world-admin-key";
function takeKey(){
  const match=/^#key=([A-Za-z0-9_-]{43})$/.exec(location.hash);
  if(match){sessionStorage.setItem(KEY_SLOT,match[1]);window.history.replaceState(null,"",location.pathname);}
  return sessionStorage.getItem(KEY_SLOT);
}
const key=takeKey();
class ClientError extends Error{constructor(code,message){super(message);this.code=code;}}
async function api(route,body){
  if(!key)throw new ClientError("unauthenticated","Open the console with the link printed when it started.");
  let res;
  try{
    res=await fetch("/app/"+route,{method:body===undefined?"GET":"POST",credentials:"omit",cache:"no-store",
      headers:{"X-Client-Key":key,...(body!==undefined&&{"Content-Type":"application/json"})},...(body!==undefined&&{body:JSON.stringify(body)})});
  }catch{throw new ClientError("connection","The console host is not reachable.");}
  let data;try{data=await res.json();}catch{throw new ClientError("invalid_response","Unexpected response.");}
  if(!res.ok)throw new ClientError(data?.error?.code??"failure",data?.error?.message??"Request failed.");
  return data;
}
function el(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function notify(message,ok=false){const n=$("notice");n.textContent=message;n.className=ok?"notice ok":"notice";n.hidden=!message;}
function summary(target,entries){target.replaceChildren(...entries.map(([k,v,cls])=>{const d=el("div");const dd=el("dd",String(v));if(cls)dd.className=cls;d.append(el("dt",k),dd);return d;}));}
function table(title,columns,rows,append){
  const wrap=el("section",undefined,"table-wrap");wrap.append(el("h3",title));
  if(!rows.length){wrap.append(el("p","Nothing to show.","empty"));return wrap;}
  const t=el("table"),head=el("tr");for(const c of columns)head.append(el("th",c));
  const thead=el("thead");thead.append(head);t.append(thead);
  const body=el("tbody");
  for(const r of rows){const tr=el("tr");for(const c of r){const td=el("td");if(c instanceof Node)td.append(c);else td.textContent=c===null||c===undefined?"—":String(c);tr.append(td);}body.append(tr);}
  t.append(body);wrap.append(t);return wrap;
}
let busyNow=false;
async function busy(task){
  if(busyNow)return;busyNow=true;
  for(const b of document.querySelectorAll("button"))b.disabled=true;
  try{await task();}
  catch(e){notify(e instanceof ClientError?e.message:"Something went wrong; refresh and try again.");}
  finally{busyNow=false;for(const b of document.querySelectorAll("button"))b.disabled=false;}
}

async function overview(){
  const s=await api("summary",{}),c=await api("checkpoint",{});
  summary($("overview-summary"),[["World",s.worldName],["Revision",s.revision],["In-world date",s.date.slice(0,16).replace("T"," ")],["Player",s.playerId??"none"],
    ["Snapshot",`${Math.round(s.snapshotBytes/1024)} KB`],["Pending events",s.pendingEvents],["Next event",s.nextEventAt?.slice(0,16).replace("T"," ")??"none"],["Pending action",s.pendingAction??"none"]]);
  const entities=Object.entries(s.entities).map(([type,byStatus])=>[type,...["active","inactive","deceased"].map(k=>byStatus[k]??0),Object.values(byStatus).reduce((a,b)=>a+b,0)]);
  $("overview-tables").replaceChildren(
    table("Checkpoint",["Revision","World ID","Schema","Bytes","SHA-256"],[[c.revision,c.worldId,c.schemaVersion,c.bytes,c.sha256]]),
    table("Entities",["Type","Active","Inactive","Deceased","Total"],entities),
    table("Pending events by type",["Type","Count"],s.pendingByType.map(p=>[p.type,p.count])),
    table(`Modules (${s.modules.length})`,["Enabled"],[[s.modules.join(", ")]]),
    table("Canon corrections",["When","Place","Before","After","By","Role"],s.canonCorrections.map(x=>[x.at.slice(0,16).replace("T"," "),x.entityId,x.before,x.after,x.by,x.role])));
}
async function diagnostics(){
  const max=Number($("diag-max").value);
  const d=await api("diagnostics",max?{maxRevisions:max}:{});
  summary($("diag-summary"),[["Release ready",d.ready?"Yes":"No",d.ready?"ok-text":"bad-text"],["Revisions checked",d.timeline.checkedRevisions],["Head",d.timeline.headRevision??"none"],
    ["Timeline findings",d.timeline.findings.length],["World issues",d.world?d.world.issues.length:"audit failed"],["Fingerprint",d.timeline.fingerprint?.slice(0,16)??"—"]]);
  $("diag-tables").replaceChildren(
    table("Timeline findings",["Severity","Code","Revision","Where","Detail"],d.timeline.findings.map(f=>[f.severity,f.code,f.revision,f.location,f.detail])),
    table("World audit issues",["Issue"],(d.world?.issues??[]).map(i=>[i])),
    table("Records checked",["Kind","Count"],Object.entries(d.world?.checked??{}).map(([k,n])=>[k,n])));
}
let historyAfter;
async function loadHistory(more){
  const q={limit:50};
  for(const [field,id] of [["kind","history-kind"],["topic","history-topic"],["entityId","history-entity"]]){const v=$(id).value.trim();if(v)q[field]=v;}
  if(more&&historyAfter)q.after=historyAfter;
  const r=await api("history",{query:q}),page=r.history;
  const rows=page.records.map(h=>[h.revision,h.inWorldDate.slice(0,16).replace("T"," "),h.kind,h.topic??"",h.actorId??"",h.payloadJson.slice(0,160)]);
  const t=table("Entries",["Revision","In-world date","Kind","Topic","Actor","Payload (truncated)"],rows);
  if(more)$("history-tables").append(t);else $("history-tables").replaceChildren(t);
  historyAfter=page.next??undefined;$("history-more").hidden=!historyAfter;
}
let auditAfter=0;
async function audit(more){
  if(!more)auditAfter=0;
  const r=await api("audit",{after:auditAfter,limit:100});
  const t=table("Requests",["#","When (UTC)","Administrator","Operation","Outcome","Revision","Detail"],r.entries.map(e=>[e.seq,e.at.slice(0,19).replace("T"," "),e.principalId,e.operation,e.outcome,e.revision,e.detail]));
  if(more)$("audit-tables").append(t);else $("audit-tables").replaceChildren(t);
  auditAfter=r.nextAfter??auditAfter;$("audit-more").hidden=r.nextAfter===null;
}
let target;
async function places(){
  const m=$("places-match").value.trim();
  const r=await api("places",m?{match:m}:{});
  $("places").replaceChildren(table(`Places${r.more?" (first 200)":""}`,["Name","Kind","Within",""],r.places.map(p=>{
    const b=el("button","Correct…");b.type="button";
    b.addEventListener("click",()=>{target=p;$("correct-target").textContent=`Correct “${p.name}”`;$("correct-form").hidden=false;$("correct-name").value=p.name;$("correct-name").focus();});
    return [p.name,p.kind,p.parent,b];
  })));
}
let pending;
$("correct-form").addEventListener("submit",e=>{
  e.preventDefault();
  if(!target)return;
  busy(async()=>{
    pending=await api("correction/preview",{entityId:target.id,newName:$("correct-name").value.trim(),reason:$("correct-reason").value.trim()});
    $("correction-before").textContent=pending.before;$("correction-after").textContent=pending.after;
    $("correction-impact").replaceChildren(...pending.impact.map(i=>el("li",i)));
    $("correction").showModal();
  });
});
$("correction").addEventListener("close",()=>{
  const p=pending;pending=undefined;
  if($("correction").returnValue!=="confirm"||!p)return;
  busy(async()=>{const r=await api("correction/apply",{approval:p.approval});notify(`Corrected “${r.before}” to “${r.after}” at revision ${r.revision}.`,true);$("correct-form").hidden=true;await places();});
});

async function monitoring(){
  const m=await api("metrics",{}),t=m.totals,ok=m.health==="ok";
  summary($("monitor-summary"),[["Health",ok?"OK":"Unavailable",ok?"ok-text":"bad-text"],["Up for",`${Math.floor(m.uptimeSeconds/3600)}h ${Math.floor(m.uptimeSeconds%3600/60)}m`],
    ["Requests",t.requests],["Commits",t.commits],["Client errors",t.clientErrors],["Server errors",t.serverErrors,t.serverErrors?"bad-text":undefined],
    ["Refused credentials",t.unauthenticated],["Rate limited",t.rateLimited],["Last commit",m.lastCommitAt?.slice(0,19).replace("T"," ")??"none"],
    ["Database",m.databaseBytes===null?"unknown":`${Math.round(m.databaseBytes/1024)} KB`],["Campaign revision",m.campaign?.revision??"—"]]);
  $("monitor-tables").replaceChildren(table("Endpoints",["Endpoint","Requests","Statuses","p50 ms","p95 ms","Max ms"],
    m.endpoints.map(e=>[e.endpoint,e.count,Object.entries(e.statuses).map(([k,v])=>`${k}×${v}`).join(" "),e.p50Ms,e.p95Ms,e.maxMs])));
}
const loaders={overview,diagnostics:async()=>{},history:()=>loadHistory(false),corrections:places,audit:()=>audit(false),monitoring};
let current="overview";
function show(name){
  current=name;
  for(const b of document.querySelectorAll("[data-view]")){if(b.dataset.view===name)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");}
  for(const p of document.querySelectorAll("[data-pane]"))p.hidden=p.dataset.pane!==name;
}
for(const b of document.querySelectorAll("[data-view]"))b.addEventListener("click",()=>{show(b.dataset.view);notify("");busy(loaders[b.dataset.view]);});
$("diag-form").addEventListener("submit",e=>{e.preventDefault();busy(diagnostics);});
$("history-form").addEventListener("submit",e=>{e.preventDefault();busy(()=>loadHistory(false));});
$("history-more").addEventListener("click",()=>busy(()=>loadHistory(true)));
$("audit-more").addEventListener("click",()=>busy(()=>audit(true)));
$("places-form").addEventListener("submit",e=>{e.preventDefault();busy(places);});
$("refresh").addEventListener("click",()=>busy(loaders[current]));
busy(async()=>{
  const s=await api("session");
  $("scope").textContent=`Campaign ${s.campaignId} · timeline ${s.timelineId}`;
  $("perms").textContent=s.permissions.join(" · ");
  await overview();
});
