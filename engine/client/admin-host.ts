import { createHash } from "node:crypto";
import type { CorrectionApproval } from "../corrections.js";
import type { AdminGatewayClient } from "./gateway-client.js";
import { HostError,TYPES,createLoopbackHost,record,text } from "./loopback-host.js";
import type { LoopbackHost } from "./loopback-host.js";

const ASSETS={
  "/":{file:"admin.html",type:TYPES.html},
  "/admin.js":{file:"admin.js",type:TYPES.js},
  "/app.css":{file:"app.css",type:TYPES.css}
};
export interface AdminHostOptions{
  readonly admin:AdminGatewayClient;
  readonly key?:string;
  readonly assets?:URL;
}

/** Loopback admin console (II.11.3), on its own port, key and credential,
 * apart from the player client. The console shows a checkpoint's identity and
 * size, never its raw contents: the full snapshot stays behind the API for
 * deliberate inspection, so a shared screen does not spill hidden state. */
export function createAdminHost(options:AdminHostOptions):LoopbackHost{
  const {admin}=options;
  const optionalInt=(v:unknown,name:string)=>{
    if(v===undefined)return undefined;
    if(typeof v!=="number"||!Number.isSafeInteger(v)||v<0)throw new HostError(400,"malformed",`Expected ${name}.`);
    return v;
  };
  return createLoopbackHost({assets:ASSETS,directory:options.assets??new URL("./web/",import.meta.url),...(options.key&&{key:options.key}),
    session:()=>admin.session(),
    routes:{
      summary:()=>admin.summary(),
      metrics:async()=>({...await admin.metrics(),health:await admin.health()}),
      places:async body=>admin.places(body.match===undefined?undefined:text(body.match,80,"a name to match")),
      diagnostics:async body=>admin.diagnostics(optionalInt(body.maxRevisions,"a revision limit")),
      history:async body=>{
        if(!record(body.query))throw new HostError(400,"malformed","Expected a history query.");
        return admin.history(body.query);
      },
      checkpoint:async body=>{
        const r=await admin.checkpoint(optionalInt(body.revision,"a revision"));
        const c=record(r.checkpoint)?r.checkpoint:{};
        const snapshot=record(c.snapshot)?c.snapshot:{};
        const json=typeof snapshot.json==="string"?snapshot.json:"";
        return {revision:c.revision,worldId:snapshot.worldId,simulationTime:snapshot.simulationTime,schemaVersion:snapshot.snapshotSchemaVersion,
          bytes:Buffer.byteLength(json),sha256:createHash("sha256").update(json).digest("hex")};
      },
      audit:async body=>admin.audit(optionalInt(body.after,"an audit position"),optionalInt(body.limit,"a page size")),
      "correction/preview":async body=>{
        const summary=await admin.summary();
        if(typeof summary.revision!=="number")throw new HostError(502,"invalid_response","Unexpected summary.");
        return admin.previewCorrection(text(body.entityId,256,"a place ID"),text(body.newName,120,"a new name"),text(body.reason,1000,"a reason"),summary.revision);
      },
      "correction/apply":async body=>{
        if(!record(body.approval))throw new HostError(400,"malformed","Expected the reviewed correction.");
        return admin.applyCorrection(body.approval as unknown as CorrectionApproval);
      }
    }});
}
