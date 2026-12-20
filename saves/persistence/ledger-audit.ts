import type { DatabaseSync } from "node:sqlite";

/** Decision 005 audit: every published change to a campaign is explained by
 * the ledger. Read-only; it reports problems and changes nothing.
 *  - each revision after a timeline's root was made by a recorded command;
 *  - each such revision has at least one ledger record;
 *  - every ledger record names a registered source and a correlation ID.
 * A root (revision 0) is a seed, a fork or a legacy import; only a legacy
 * import carries ledger records there, and those obey the same rules. */
export interface LedgerAuditProblem { readonly campaignId:string; readonly timelineId:string; readonly revision:number; readonly problem:string }
export interface LedgerAudit { readonly revisions:number; readonly records:number; readonly problems:readonly LedgerAuditProblem[] }

export function auditLedgerCompleteness(db:DatabaseSync):LedgerAudit{
  const problems:LedgerAuditProblem[]=[];
  const add=(r:Record<string,unknown>,problem:string)=>problems.push({campaignId:String(r.campaign_id),timelineId:String(r.timeline_id),revision:Number(r.revision),problem});
  const revisions=db.prepare(`SELECT c.campaign_id,c.timeline_id,c.revision,
      (SELECT COUNT(*) FROM commands d WHERE d.campaign_id=c.campaign_id AND d.timeline_id=c.timeline_id AND d.committed_revision=c.revision) AS commands,
      (SELECT COUNT(*) FROM history h WHERE h.campaign_id=c.campaign_id AND h.timeline_id=c.timeline_id AND h.revision=c.revision) AS records
    FROM checkpoints c ORDER BY c.campaign_id,c.timeline_id,c.revision`).all();
  for(const r of revisions){
    if(Number(r.revision)===0)continue;
    if(Number(r.commands)!==1)add(r,"revision has no command receipt");
    if(Number(r.records)===0)add(r,"revision has no ledger record");
  }
  const records=db.prepare(`SELECT h.campaign_id,h.timeline_id,h.revision,h.ordinal,h.source_id,h.correlation_id,
      EXISTS (SELECT 1 FROM sources s WHERE s.campaign_id=h.campaign_id AND s.source_id=h.source_id) AS registered
    FROM history h ORDER BY h.campaign_id,h.timeline_id,h.revision,h.ordinal`).all();
  for(const r of records){
    if(typeof r.source_id!=="string"||!r.source_id)add(r,`ledger record ${r.ordinal} has no source`);
    else if(Number(r.registered)!==1)add(r,`ledger record ${r.ordinal} cites an unregistered source`);
    if(typeof r.correlation_id!=="string"||!r.correlation_id)add(r,`ledger record ${r.ordinal} has no correlation ID`);
  }
  return {revisions:revisions.length,records:records.length,problems};
}
