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
$("refresh").addEventListener("click",()=>busy(refresh));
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
