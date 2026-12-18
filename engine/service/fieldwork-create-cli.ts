/** Explicit test-world creator. Never overwrite an existing campaign database.
 * Authentication and the HTTP player's session must be provisioned separately. */
import {closeSync,openSync,unlinkSync} from "node:fs";
import {resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {SqliteCampaignRepository} from "../../saves/persistence/sqlite-repository.js";
import {inspectSnapshot} from "../../saves/persistence/contracts.js";
import {createRegionalFieldworkScenario} from "../../scenarios/regional-fieldwork.js";
import {diagnoseTimeline} from "../diagnostics.js";

let db:DatabaseSync|undefined,filename:string|undefined,created=false,success=false;
try{
  const [dbPath,campaignId,timelineId,...extra]=process.argv.slice(2);
  if(!dbPath||!campaignId||!timelineId||extra.length||
     !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(campaignId)||
     !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(timelineId))
     throw new Error("Invalid demonstration campaign options.");
  const scenario=createRegionalFieldworkScenario();
  filename=resolve(dbPath);
  closeSync(openSync(filename,"wx",0o600));created=true;
  db=new DatabaseSync(filename);
  const repository=new SqliteCampaignRepository(db);
  const scope={campaignId,timelineId};
  await repository.initialize({...scope,name:"Sinnoh Regional Fieldwork",
    snapshot:inspectSnapshot(JSON.stringify(scenario.simulation.checkpoint()))});
  const audit=await diagnoseTimeline(repository,scope);
  if(!audit.ready)throw new Error("Starter campaign failed integrity verification.");
  console.log(JSON.stringify({status:"created",campaignId,timelineId,
    playerId:scenario.profile.entityId,startingLocationId:scenario.profile.startingLocationId,
    startingCoins:scenario.review.approvedCoins,verifiedRevisions:audit.checkedRevisions}));
  success=true;
}catch{
  console.error("Unable to initialize the private fieldwork playtest campaign.");
  process.exitCode=1;
}finally{
  db?.close();
  if(!success&&created&&filename){try{unlinkSync(filename);}catch{/* private */}}
}
