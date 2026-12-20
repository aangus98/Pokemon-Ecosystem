import type { DatabaseSync } from "node:sqlite";
import type { TimelineRef } from "./contracts.js";
import { validateTimelineRef } from "./identity.js";

/** One administrator request, allowed or refused. Details are bounded
 * identifiers and query shapes, never snapshot or record content. */
export interface AdminAuditEntry extends TimelineRef {
  readonly seq:number;
  /** Wall-clock time the service handled the request (UTC). */
  readonly at:string;
  readonly principalId:string;
  readonly operation:string;
  readonly outcome:string;
  readonly revision:number|null;
  readonly detail:string;
}
export type AdminAuditDraft=Omit<AdminAuditEntry,"seq">;
export interface AdminAuditPage{readonly entries:readonly AdminAuditEntry[];readonly nextAfter:number|null}

/** Append-only log of administrator activity (II.11.3), kept beside the
 * campaign in its own table. Triggers refuse any update or deletion. */
export class SqliteAdminAuditLog {
  constructor(private readonly db:DatabaseSync){
    db.exec(`CREATE TABLE IF NOT EXISTS admin_audit(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      campaign_id TEXT NOT NULL,
      timeline_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      outcome TEXT NOT NULL,
      revision INTEGER,
      detail TEXT NOT NULL CHECK (length(detail)<=2000)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS admin_audit_scope ON admin_audit(campaign_id,timeline_id,seq);
    CREATE TRIGGER IF NOT EXISTS admin_audit_no_update BEFORE UPDATE ON admin_audit BEGIN SELECT RAISE(ABORT,'admin audit is append-only'); END;
    CREATE TRIGGER IF NOT EXISTS admin_audit_no_delete BEFORE DELETE ON admin_audit BEGIN SELECT RAISE(ABORT,'admin audit is append-only'); END;`);
  }
  record(entry:AdminAuditDraft):number{
    validateTimelineRef(entry);
    const row=this.db.prepare("INSERT INTO admin_audit(at,principal_id,campaign_id,timeline_id,operation,outcome,revision,detail) VALUES (?,?,?,?,?,?,?,?) RETURNING seq")
      .get(entry.at,entry.principalId,entry.campaignId,entry.timelineId,entry.operation,entry.outcome,entry.revision,entry.detail.slice(0,2000));
    return Number(row!.seq);
  }
  /** Oldest first, for one timeline. */
  list(scope:TimelineRef,o:{after?:number;limit?:number}={}):AdminAuditPage{
    validateTimelineRef(scope);
    const limit=o.limit??50;
    if(!Number.isSafeInteger(limit)||limit<1||limit>200)throw new Error("Invalid audit page size.");
    const rows=this.db.prepare("SELECT seq,at,principal_id,campaign_id,timeline_id,operation,outcome,revision,detail FROM admin_audit WHERE campaign_id=? AND timeline_id=? AND seq>? ORDER BY seq LIMIT ?")
      .all(scope.campaignId,scope.timelineId,o.after??0,limit+1);
    const entries=rows.slice(0,limit).map(r=>({seq:Number(r.seq),at:String(r.at),principalId:String(r.principal_id),campaignId:String(r.campaign_id),timelineId:String(r.timeline_id),
      operation:String(r.operation),outcome:String(r.outcome),revision:r.revision===null?null:Number(r.revision),detail:String(r.detail)}));
    return {entries,nextAfter:rows.length>limit?entries.at(-1)!.seq:null};
  }
}
