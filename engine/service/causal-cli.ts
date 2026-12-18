// Trusted local world operator only. Never expose this process or database path
// as a player/model tool, or give the model filesystem access to the campaign DB.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CausalProposalCoordinator } from "../gateway/causal-coordinator.js";
import { SqliteCampaignRepository } from "../../saves/persistence/sqlite-repository.js";

let db:DatabaseSync|undefined;
try{
  const [campaignId,timelineId,raw,...extra]=process.argv.slice(2);
  if(!campaignId||!timelineId||!raw||extra.length||raw.length>65536||!process.env.RPG_DB_PATH)throw new Error("Invalid arguments.");
  const path=resolve(process.env.RPG_DB_PATH),stat=statSync(path);
  if(!stat.isFile()||(process.platform!=="win32"&&(stat.mode&0o077)!==0))throw new Error("Unsafe database permissions.");
  db=new DatabaseSync(path);
  const service=new CausalProposalCoordinator(new SqliteCampaignRepository(db),{campaignId,timelineId});
  const result=await service.commit(JSON.parse(raw));
  console.log(JSON.stringify(result));
  if(result.status==="rejected")process.exitCode=1;
}catch{
  console.error("Causal proposal failed. Supply an existing private RPG_DB_PATH, campaign ID, timeline ID and the proposal JSON.");
  process.exitCode=1;
}finally{db?.close();}
