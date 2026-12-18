// Private operator-only diagnostic. Do not expose this command as a model or player tool.
import { DatabaseSync } from "node:sqlite";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { SqliteCampaignRepository } from "../../saves/persistence/sqlite-repository.js";
import { diagnoseTimeline } from "../diagnostics.js";

let db:DatabaseSync|undefined;
try{
  const [campaignId,timelineId,...extra]=process.argv.slice(2);
  if(!campaignId||!timelineId||extra.length||!process.env.RPG_DB_PATH)throw new Error("Invalid arguments.");
  const path=resolve(process.env.RPG_DB_PATH),stat=statSync(path);
  if(!stat.isFile()||(process.platform!=="win32"&&(stat.mode&0o077)!==0))throw new Error("Unsafe database permissions.");
  db=new DatabaseSync(path,{readOnly:true});
  const report=await diagnoseTimeline(new SqliteCampaignRepository(db),{campaignId,timelineId});
  console.log(JSON.stringify(report,null,2));
  if(!report.ready)process.exitCode=1;
}catch{
  console.error("Private audit unavailable. Provide an existing, restricted RPG_DB_PATH and campaign/timeline IDs.");
  process.exitCode=1;
}finally{db?.close();}
