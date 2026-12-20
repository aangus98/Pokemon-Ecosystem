import { canonBaseline } from "../canon.js";
import { chmodSync,mkdirSync,writeFileSync } from "node:fs";
import { dirname,join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Expedition } from "../../scenarios/expedition.js";
import { newCampaignRef } from "../../saves/persistence/identity.js";
import { inspectSnapshot } from "../../saves/persistence/contracts.js";
import type { TimelineRef } from "../../saves/persistence/contracts.js";
import { SqliteCampaignRepository } from "../../saves/persistence/sqlite-repository.js";
import { ADMIN_PERMISSIONS,generateCredential } from "./auth.js";

/** Create an isolated *new* demo; never overwrite a directory or existing save.
 * Secrets remain in local private files, separate from server-side digests. */
export async function setupLocalDemo(directory:string):Promise<{dbPath:string;authPath:string;tokensPath:string}>{
  mkdirSync(dirname(directory),{recursive:true,mode:0o700});
  mkdirSync(directory,{mode:0o700});
  const dbPath=join(directory,"campaign.sqlite"),authPath=join(directory,"auth.json"),tokensPath=join(directory,"tokens.json");
  const e=Expedition.start(),scope=newCampaignRef();
  const db=new DatabaseSync(dbPath);
  try{
    chmodSync(dbPath,0o600);
    const repository=new SqliteCampaignRepository(db);
    const snapshot=e.checkpoint();
    snapshot.canonRegistry=canonBaseline(snapshot.entities,snapshot.clock.currentTime,new Map(Object.values(e.stops).map(id=>[id,"scenario:expedition-v1"])));
    await repository.initialize({...scope,name:"Saltmarsh local gateway demo",snapshot:inspectSnapshot(JSON.stringify(snapshot))});
  }finally{db.close();}
  writeLocalCredentials(authPath,tokensPath,scope,e.playerId,"demo");
  return {dbPath,authPath,tokensPath};
}

/** Model, player and admin credentials for one campaign timeline. The server
 * keeps only digests; the tokens file is the operator's private copy. */
export function writeLocalCredentials(authPath:string,tokensPath:string,scope:TimelineRef,playerId:string,label:string):void{
  const credentials=(["model","player","admin"] as const).map(role=>{
    const {token,tokenDigest}=generateCredential();
    // The local operator's administrator holds every permission; a shared deployment would grant fewer.
    const principal={...scope,principalId:`${role}-${label}`,role,...(role!=="admin"?{playerId}:{permissions:[...ADMIN_PERMISSIONS]})};
    return {principal,tokenDigest,token};
  });
  writeFileSync(authPath,JSON.stringify(credentials.map(({principal,tokenDigest})=>({principal,tokenDigest})),null,2)+"\n",{mode:0o600,flag:"wx"});
  writeFileSync(tokensPath,JSON.stringify(Object.fromEntries(credentials.map(({principal,token})=>[principal.role,token])),null,2)+"\n",{mode:0o600,flag:"wx"});
}
