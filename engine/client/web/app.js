// Living World graphical client. It renders what the gateway returns and sends
// back only the player's choices; it holds no rules, credentials or hidden data.
// All text is inserted with textContent, never parsed as HTML.

const $=id=>document.getElementById(id);
const KEY_SLOT="living-world-key",PROPOSAL_SLOT="living-world-proposal";

function takeKey(){
  const match=/^#key=([A-Za-z0-9_-]{43})$/.exec(location.hash);
  if(match){sessionStorage.setItem(KEY_SLOT,match[1]);history.replaceState(null,"",location.pathname);}
  return sessionStorage.getItem(KEY_SLOT);
}
const key=takeKey();

class ClientError extends Error{constructor(code,message){super(message);this.code=code;}}
async function api(route,body){
  if(!key)throw new ClientError("unauthenticated","Open the client with the link printed when it started.");
  let res;
  try{
    res=await fetch("/app/"+route,{method:body===undefined?"GET":"POST",credentials:"omit",cache:"no-store",
      headers:{"X-Client-Key":key,...(body!==undefined&&{"Content-Type":"application/json"})},
      ...(body!==undefined&&{body:JSON.stringify(body)})});
  }catch{throw new ClientError("connection","The local client host is not reachable.");}
  let data;
  try{data=await res.json();}catch{throw new ClientError("invalid_response","Unexpected response from the client host.");}
  if(!res.ok)throw new ClientError(data?.error?.code??"failure",data?.error?.message??"Request failed.");
  return data;
}

function el(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function notify(message,ok=false){const n=$("notice");n.textContent=message;n.className=ok?"notice ok":"notice";n.hidden=!message;}
// Elapsed simulation time only; the in-world date itself comes from the status facts.
function clockText(seconds){
  const d=Math.floor(seconds/86400),h=Math.floor(seconds%86400/3600),m=Math.floor(seconds%3600/60);
  const y=Math.floor(d/365);
  if(y)return `Elapsed ${y}y ${d%365}d`;
  return `Elapsed ${d?d+"d ":""}${h}h ${String(m).padStart(2,"0")}m`;
}
const short=id=>id.length>14?id.slice(0,8)+"…":id;
function setRevision(revision,time){
  state.revision=revision;$("revision").textContent="rev "+revision;
  if(time!==undefined){$("clock").textContent=clockText(time);$("clock").title="Simulation time elapsed: "+time+" seconds";}
}
function renderFacts(list,facts,append=false){
  if(!append)list.replaceChildren();
  if(!facts.length&&!append){list.append(el("li","Nothing known.","muted"));return;}
  for(const f of facts){
    const li=el("li",f.text);
    const meta=[f.provenance,f.topic].filter(Boolean).join(" · ");
    if(meta||f.subjectId){
      const m=el("span",meta,"meta");
      if(f.subjectId){
        if(meta)m.append(" · ");
        const b=el("button","details","link");b.type="button";b.title=f.subjectId;
        b.addEventListener("click",()=>{$("entity-id").value=f.subjectId;selectTab("entity");lookup(f.subjectId);});
        m.append(b);
      }
      li.append(m);
    }
    list.append(li);
  }
}

const state={revision:undefined,choicesRevision:undefined,pages:{history:undefined,knowledge:undefined},review:undefined,busy:false};
async function busy(task){
  if(state.busy)return;state.busy=true;
  for(const b of document.querySelectorAll("button"))b.disabled=true;
  try{await task();}
  catch(error){
    notify(error instanceof ClientError?error.message:"Something went wrong; refresh and try again.");
    if(error instanceof ClientError&&(error.code==="stale"||error.code==="revision_conflict"))await refresh().catch(()=>{});
  }finally{
    state.busy=false;
    for(const b of document.querySelectorAll("button"))b.disabled=false;
  }
}

async function view(query){const r=await api("view",{query});setRevision(r.revision,r.view.inWorldTime);return r;}
async function refresh(){
  const s=await api("session");
  const c=$("campaign");
  c.textContent=`Campaign ${short(s.campaignId)} · timeline ${short(s.timelineId)}`;
  c.title=`Campaign ${s.campaignId}\nTimeline ${s.timelineId}\nCharacter ${s.playerId}`;
  const [status,choices]=[await view({kind:"status"}),await view({kind:"choices"})];
  renderFacts($("status"),status.view.facts);
  renderChoices(choices.revision,choices.view.choices??[]);
}
function renderChoices(revision,choices){
  state.choicesRevision=revision;
  const box=$("choices");box.replaceChildren();
  if(!choices.length){box.append(el("p","No suggested choices right now. Check your status or history.","muted"));return;}
  for(const c of choices){
    const b=el("button",c.label);b.type="button";
    b.addEventListener("click",()=>busy(async()=>openReview(c.label,await api("propose",{intent:c.intent,expectedRevision:revision}))));
    box.append(b);
  }
}

function openReview(label,review){
  state.review={label,...review};
  sessionStorage.setItem(PROPOSAL_SLOT,JSON.stringify({id:review.proposalId,label}));
  $("review-label").textContent=label;
  $("review-rev").textContent=String(review.expectedRevision);
  $("review-intent").textContent=JSON.stringify(review.intent,null,2);
  $("review-id").textContent=review.proposalId;
  const confirm=$("review-confirm"),note=$("review-note");
  confirm.hidden=false;
  if(review.approved){confirm.textContent="Complete approved action";note.textContent="You already approved this. Completing it returns the original result; it cannot run twice.";}
  else if(review.stale){confirm.hidden=true;note.textContent="The world has moved on since this was proposed. Close this and choose again.";sessionStorage.removeItem(PROPOSAL_SLOT);}
  else{confirm.textContent="Approve and act";note.textContent="";}
  $("review").showModal();
}
$("review").addEventListener("close",()=>{
  const r=state.review;state.review=undefined;
  if($("review").returnValue!=="confirm"||!r)return;
  busy(async()=>{
    const result=await api("decide",{proposalId:r.proposalId,digest:r.digest});
    sessionStorage.removeItem(PROPOSAL_SLOT);
    journal(r.label,result);
    notify("");
    await refresh();
  });
});
function journal(label,result){
  const o=result.outcome,li=el("li");
  li.append(el("strong",label));
  const elapsed=o.elapsedSeconds>=3600?(o.elapsedSeconds/3600).toFixed(1)+" h":Math.round(o.elapsedSeconds/60)+" min";
  li.append(el("div",`${o.status} · ${elapsed} · revision ${result.revision}${result.status==="already_committed"?" (recovered)":""}`,"muted small"));
  const facts=el("ul",undefined,"facts");renderFacts(facts,o.facts);li.append(facts);
  $("journal").prepend(li);
  const p=$("pending");
  p.hidden=!o.pendingDecision;
  p.textContent=o.pendingDecision?"Decision waiting: "+o.pendingDecision.description+" — see the choices.":"";
}

async function records(kind,append){
  const list=$(kind),topic=$(kind+"-topic").value.trim(),after=append?state.pages[kind]:undefined;
  const r=await view({kind:kind==="history"?"known_history":"knowledge",...(topic&&{topic}),...(after&&{after})});
  renderFacts(list,r.view.facts,append);
  state.pages[kind]=r.view.continuation;
  $(kind+"-more").hidden=!r.view.continuation;
}
async function lookup(entityId){renderFacts($("entity"),(await view({kind:"known_entity",entityId})).view.facts);}
function selectTab(name){
  for(const t of document.querySelectorAll("[role=tab]"))t.setAttribute("aria-selected",String(t.dataset.tab===name));
  for(const p of document.querySelectorAll("[data-pane]"))p.hidden=p.dataset.pane!==name;
}

for(const t of document.querySelectorAll("[role=tab]"))t.addEventListener("click",()=>{
  selectTab(t.dataset.tab);
  if(t.dataset.tab==="history"||t.dataset.tab==="knowledge")busy(()=>records(t.dataset.tab,false));
});
for(const kind of ["history","knowledge"]){
  $(kind+"-form").addEventListener("submit",e=>{e.preventDefault();busy(()=>records(kind,false));});
  $(kind+"-more").addEventListener("click",()=>busy(()=>records(kind,true)));
}
$("entity-form").addEventListener("submit",e=>{e.preventDefault();busy(()=>lookup($("entity-id").value.trim()));});
$("refresh").addEventListener("click",()=>busy(async()=>{await refresh();if(currentView!=="play")await dashboard(currentView);}));
$("intent-form").addEventListener("submit",e=>{
  e.preventDefault();
  let intent;
  try{intent=JSON.parse($("intent-json").value);}catch{notify("The intent is not valid JSON.");return;}
  busy(async()=>{const s=await api("session");openReview("Declared action",await api("propose",{intent,expectedRevision:s.revision}));});
});
$("recover-form").addEventListener("submit",e=>{e.preventDefault();busy(async()=>openReview("Recovered proposal",await api("review",{proposalId:$("recover-id").value.trim()})));});

let correction;
$("correct-form").addEventListener("submit",e=>{
  e.preventDefault();
  busy(async()=>{
    correction=await api("correction/preview",{entityId:$("correct-id").value.trim(),newName:$("correct-name").value.trim(),reason:$("correct-reason").value.trim()});
    $("correction-before").textContent=correction.before;$("correction-after").textContent=correction.after;
    const list=$("correction-impact");list.replaceChildren(...correction.impact.map(i=>el("li",i)));
    $("correction").showModal();
  });
});
$("correction").addEventListener("close",()=>{
  const c=correction;correction=undefined;
  if($("correction").returnValue!=="confirm"||!c)return;
  busy(async()=>{
    const r=await api("correction/apply",{approval:c.approval});
    notify(`Corrected “${r.before}” to “${r.after}” at revision ${r.revision}.`,true);
    await refresh();
  });
});


// ---------------------------------------------------------------- dashboards
// Each dashboard is one gateway query; the page only lays out what it returns.
const SVG="http://www.w3.org/2000/svg";
function svg(tag,attrs={},text){const n=document.createElementNS(SVG,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));if(text!==undefined)n.textContent=text;return n;}
function openEntity(id){showView("play");$("entity-id").value=id;selectTab("entity");busy(()=>lookup(id));}
function detailsButton(id){const b=el("button","details","link");b.type="button";b.title=id;b.addEventListener("click",()=>openEntity(id));return b;}

function renderTable(t){
  const wrap=el("section",undefined,"table-wrap");wrap.append(el("h3",t.title));
  if(!t.rows.length){wrap.append(el("p","Nothing recorded yet.","empty"));return wrap;}
  const table=el("table"),head=el("tr");
  for(const c of t.columns)head.append(el("th",c));
  if(t.rows.some(r=>r.subjectId))head.append(el("th",""));
  const thead=el("thead");thead.append(head);table.append(thead);
  const body=el("tbody");
  for(const r of t.rows){
    const tr=el("tr");for(const c of r.cells)tr.append(el("td",c));
    if(t.rows.some(x=>x.subjectId)){const td=el("td");if(r.subjectId)td.append(detailsButton(r.subjectId));tr.append(td);}
    body.append(tr);
  }
  table.append(body);wrap.append(table);return wrap;
}
/** Layered drawing: places by number of known routes from where you are. */
function renderMap(map){
  const box=el("div");
  if(!map.places.length){box.append(el("p","No places known yet.","empty"));return box;}
  const here=map.places.find(p=>p.here)?.id,adj=new Map(map.places.map(p=>[p.id,new Set()]));
  for(const l of map.links){adj.get(l.from)?.add(l.to);adj.get(l.to)?.add(l.from);}
  const depth=new Map();
  if(here){depth.set(here,0);const queue=[here];while(queue.length){const id=queue.shift();for(const n of adj.get(id)??[])if(!depth.has(n)){depth.set(n,depth.get(id)+1);queue.push(n);}}}
  const max=Math.max(0,...depth.values());
  for(const p of map.places)if(!depth.has(p.id))depth.set(p.id,max+1);
  const layers=[];for(const p of map.places){const d=depth.get(p.id);(layers[d]??=[]).push(p);}
  const W=220,H=70,width=Math.max(1,layers.length)*W+40,height=Math.max(...layers.map(l=>l?.length??0))*H+40,pos=new Map();
  layers.forEach((layer,i)=>layer?.sort((a,b)=>a.name.localeCompare(b.name)).forEach((p,j)=>pos.set(p.id,{x:40+i*W,y:20+(j+.5)*(height-40)/layer.length})));
  const root=svg("svg",{viewBox:`0 0 ${width} ${height}`,width,height,class:"map",role:"img","aria-label":"Map of known places"});
  const drawn=new Set();
  for(const l of map.links){
    const a=pos.get(l.from),b=pos.get(l.to),pair=[l.from,l.to].sort().join(" ");
    if(!a||!b||drawn.has(pair))continue;
    drawn.add(pair);
    root.append(svg("line",{x1:a.x,y1:a.y,x2:b.x,y2:b.y}));
    root.append(svg("text",{x:(a.x+b.x)/2,y:(a.y+b.y)/2-4,class:"edge-label","text-anchor":"middle"},`${l.minutes} min${l.mode?" · "+l.mode:""}${l.closed?" · closed":""}`));
  }
  for(const p of map.places){
    const {x,y}=pos.get(p.id),g=svg("g",{class:p.here?"here":p.visited?"visited":""});
    g.append(svg("title",{},p.name+(p.here?" (you are here)":p.visited?" (visited)":"")));
    g.append(svg("circle",{cx:x,cy:y,r:9}));
    g.append(svg("text",{x:x+14,y:y+4,class:"label"},p.name));
    root.append(g);
  }
  box.append(root);
  const legend=el("p",undefined,"legend");legend.append(el("span","You are here","l-here"),el("span","Visited","l-visited"),el("span","Known"));
  box.append(legend);return box;
}
const GENERATIONS={"-2":"Grandparents","-1":"Parents","0":"Your generation","1":"Children","2":"Grandchildren"};
function renderFamily(members){
  const box=el("div",undefined,"tree");
  if(members.length<=1){box.append(el("p","No relatives recorded.","empty"));return box;}
  const names=new Map(members.map(m=>[m.id,m.name]));
  for(const g of [...new Set(members.map(m=>m.generation))].sort((a,b)=>a-b)){
    const row=el("div",undefined,"generation");row.append(el("h3",GENERATIONS[g]??`Generation ${g}`));
    for(const m of members.filter(x=>x.generation===g)){
      const card=el("div",undefined,"person"+(m.relation==="you"?" you":"")+(m.died?" deceased":""));
      card.append(el("strong",m.name),el("span",m.relation==="you"?"You":m.relation));
      card.append(el("span",`${m.born??"?"}${m.died?" – "+m.died:""}`));
      if(m.parentIds.length)card.append(el("span","Child of "+m.parentIds.map(p=>names.get(p)).join(" & ")));
      row.append(card);
    }
    box.append(row);
  }
  return box;
}
function renderTimeline(items){
  if(!items.length)return el("p","Nothing dated yet.","empty");
  const list=el("ol",undefined,"timeline");
  for(const t of items){
    const li=el("li"),time=el("time",t.date.slice(0,16).replace("T"," "));time.setAttribute("datetime",t.date);
    li.append(time,el("span",t.kind,"badge"),el("div",t.text));
    if(t.subjectId)li.append(detailsButton(t.subjectId));
    list.append(li);
  }
  return list;
}
async function dashboard(section){
  const r=await view({kind:"dashboard",section}),d=r.view.dashboard;
  $("dash-title").textContent=d.title;
  $("dash-summary").replaceChildren(...d.summary.map(e=>{const div=el("div");div.append(el("dt",e.label),el("dd",e.value));return div;}));
  const special=[];
  if(d.map)special.push(renderMap(d.map));
  if(d.family)special.push(renderFamily(d.family));
  if(d.timeline)special.push(renderTimeline(d.timeline));
  $("dash-special").replaceChildren(...special);
  $("dash-tables").replaceChildren(...d.tables.map(renderTable));
}
let currentView="play";
function showView(name){
  currentView=name;
  for(const b of document.querySelectorAll("[data-view]")){if(b.dataset.view===name)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");}
  $("play").hidden=name!=="play";$("dashboard").hidden=name==="play";
}
for(const b of document.querySelectorAll("[data-view]"))b.addEventListener("click",()=>{
  showView(b.dataset.view);
  if(b.dataset.view!=="play")busy(()=>dashboard(b.dataset.view));
});

busy(async()=>{
  if(!key){notify("Open the client with the link printed when it started.");return;}
  await refresh();
  await records("history",false);
  const pending=sessionStorage.getItem(PROPOSAL_SLOT);
  if(pending){
    try{const {id,label}=JSON.parse(pending);openReview(String(label),await api("review",{proposalId:String(id)}));}
    catch{sessionStorage.removeItem(PROPOSAL_SLOT);}
  }
});
