import type { CorrectionApproval } from "../corrections.js";
import { GatewayClientError,ModelGatewayClient,PlayerApprovalClient } from "./gateway-client.js";
import type { ContextQuery,GatewayProposal,PlayerChoice,PlayerIntent,VisibleFact } from "../gateway/contracts.js";

export interface PlayIO {
  read(prompt:string):Promise<string|undefined>;
  write(line:string):void;
}
const clean=(s:string)=>s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,c=>JSON.stringify(c).slice(1,-1).replace(c,"?"));
const help="Commands: status, choices, choose N (or N), history [topic], knowledge [topic], next, context, propose <intent JSON>, recover <proposal ID>, correct <JSON>, retry-correction <approval JSON>, quit";

/** Human interface. The human explicitly approves the canonical server proposal;
 * no reasoner or menu choice alone is permitted to commit. */
export async function runConnectedPlay(model:ModelGatewayClient,player:PlayerApprovalClient,io:PlayIO):Promise<void>{
  const [m,p]=await Promise.all([model.session(),player.session()]);
  if(m.campaignId!==p.campaignId||m.timelineId!==p.timelineId||m.playerId!==p.playerId)
    throw new GatewayClientError("configuration","The model and player credentials do not match.");
  const say=(line:string)=>io.write(clean(line));
  const facts=(list:readonly VisibleFact[])=>{
    if(!list.length)say("(No visible facts.)");
    for(const f of list)say(f.text+(f.provenance?" ["+f.provenance+"]":"")+(f.subjectId?" entity="+f.subjectId:"")+(f.factId?" record="+f.factId:""));
  };
  let menu:{revision:number;choices:readonly PlayerChoice[]}|undefined;
  let next:ContextQuery|undefined;
  async function view(query:ContextQuery){
    const result=await model.query(query);
    say("Campaign revision "+result.revision+"; simulation second "+result.view.inWorldTime);
    if(query.kind==="choices"){
      menu={revision:result.revision,choices:result.view.choices??[]};
      menu.choices.forEach((c,i)=>say((i+1)+". "+c.label));
      if(!menu.choices.length)say("No suggested choices; inspect status or history.");
    }else {
      facts(result.view.facts);
      next=undefined;
      if((query.kind==="knowledge"||query.kind==="known_history")&&result.view.continuation){
        next={...query,after:result.view.continuation};say("Type next for more.");
      }
    }
  }
  async function reviewAndExecute(id:string,original?:GatewayProposal){
    say("Proposal ID: "+id+" (use recover "+id+" after reconnecting)");
    const review=await player.review(id);
    const proposal=review.proposal;
    if(original&&(original.expectedRevision!==proposal.expectedRevision||JSON.stringify(original.intent)!==JSON.stringify(proposal.intent)))
      throw new GatewayClientError("proposal_mismatch","The reviewed intent differs from the registered proposal.");
    say("Exact intent at revision "+proposal.expectedRevision+": "+JSON.stringify(proposal.intent));
    if(review.approved){
      if((await io.read("Already approved. Type EXECUTE to run or recover its original receipt: "))!=="EXECUTE"){say("No execution requested.");return;}
    }else{
      if(review.currentRevision!==proposal.expectedRevision){say("Proposal is stale; refresh and make a new choice.");return;}
      if((await io.read("Type APPROVE to authorize exactly this intent: "))!=="APPROVE"){say("Not approved; no action executed.");return;}
      await player.approve(proposal);
    }
    const result=await model.execute(proposal.proposalId,proposal.expectedRevision);
    menu=undefined;next=undefined;
    say(result.status+"; revision "+result.revision+"; "+result.outcome.status+"; elapsed "+result.outcome.elapsedSeconds+" seconds.");
    facts(result.outcome.facts);
    if(result.outcome.pendingDecision)say("Pending decision: "+result.outcome.pendingDecision.description+" (type choices)");
  }
  say("Connected campaign: "+m.campaignId+" / "+m.timelineId);say(help);
  await view({kind:"status"});
  while(true){
    const input=(await io.read("> "))?.trim();
    if(input===undefined||input==="quit"||input==="exit")return;
    try{
      if(input==="status")await view({kind:"status"});
      else if(input==="choices")await view({kind:"choices"});
      else if(input==="help"||!input)say(help);
      else if(/^(?:choose )?\d+$/.test(input)){
        const index=Number(input.replace(/^choose /,""))-1;
        const choice=menu?.choices[index];
        if(!choice||!menu){say("Run choices and select a listed number.");continue;}
        const proposal=await model.register(choice.intent,menu.revision);
        await reviewAndExecute(proposal.proposalId,proposal);
      }else if(input==="context"){
        const session=await model.session();
        const packet=await model.assemble(session.revision);
        say("Context mode: "+packet.plan.mode+"; omitted visible records: "+packet.omitted);
        facts(packet.facts);
      }else if(input==="next"){
        if(next)await view(next);else say("No further page; query history or knowledge.");
      }else if(/^(history|knowledge)( |$)/.test(input)){
        const [command,...words]=input.split(" "),topic=words.join(" ").trim();
        await view({kind:command==="history"?"known_history":"knowledge",...(topic&&{topic})});
      }else if(input.startsWith("correct ")){
        const request=JSON.parse(input.slice(8)) as {entityId:string;newName:string;reason:string};
        if(!request||Object.keys(request).length!==3)throw Error("Invalid correction input");
        const preview=await player.previewCorrection(request.entityId,request.newName,request.reason,(await player.session()).revision);
        say("Administrative correction at revision "+preview.proposal.expectedRevision+": "+JSON.stringify({before:preview.before,after:preview.after,reason:preview.proposal.reason}));
        for(const line of preview.impact)say(line);
        if(await io.read("Type CORRECT to authorize this exact historical correction: ")!=="CORRECT"){say("Correction not authorized.");continue;}
        const approval={...preview.proposal,approvalDigest:preview.approvalDigest};
        say("Retain for retry-correction: "+JSON.stringify(approval));
        const receipt=await player.applyCorrection(approval);
        menu=undefined;next=undefined;
        say(receipt.status+"; revision "+receipt.revision+"; corrected "+receipt.before+" → "+receipt.after);
      }else if(input.startsWith("retry-correction ")){
        const approval=JSON.parse(input.slice(17)) as CorrectionApproval;
        say("Retry exact previously reviewed correction: "+JSON.stringify(approval));
        if(await io.read("Type CORRECT to explicitly authorize retry: ")!=="CORRECT"){say("Correction not authorized.");continue;}
        const receipt=await player.applyCorrection(approval);
        menu=undefined;next=undefined;
        say(receipt.status+"; revision "+receipt.revision+"; corrected "+receipt.before+" → "+receipt.after);
      }else if(input.startsWith("recover ")){
        await reviewAndExecute(input.slice(8).trim());
      }else if(input.startsWith("propose ")){
        const intent=JSON.parse(input.slice(8)) as PlayerIntent;
        const proposal=await model.register(intent,(await model.session()).revision);
        await reviewAndExecute(proposal.proposalId,proposal);
      }else say(help);
    }catch(error){
      say(error instanceof GatewayClientError?error.code+": "+error.message:"Invalid command or intent; no new approval inferred.");
    }
  }
}
