/** Private new-campaign initializer. Does not expose admin authority or create
 * service credentials. Configure authenticated gateway access separately. */
import {closeSync,openSync,readFileSync,unlinkSync} from "node:fs";
import {resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {WorldState} from "../../saves/worldstate.js";
import {createPlayerCharacter} from "../character-creation.js";
import {createReviewedCharacter} from "../character-validation.js";
import {seedAtlas} from "../geography.js";
import type {AtlasDefinition} from "../geography.js";
import {SqliteCampaignRepository} from "../../saves/persistence/sqlite-repository.js";
import {inspectSnapshot} from "../../saves/persistence/contracts.js";

let db:DatabaseSync|undefined,path:string|undefined,created=false;
try{
  const [inputPath,dbPath,campaignId,timelineId,...extra]=process.argv.slice(2);
  if(!inputPath||!dbPath||!campaignId||!timelineId||extra.length||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(campaignId)||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(timelineId))
    throw new Error("Invalid campaign creation arguments.");
  const request=JSON.parse(readFileSync(resolve(inputPath),"utf8")) as Record<string,unknown>;
  if(!request||typeof request!=="object"||Array.isArray(request)||
    Object.keys(request).some(k=>!["worldName","startDate","seed","character","startingRequest","startingPolicy"].includes(k))||
    typeof request.worldName!=="string"||typeof request.startDate!=="string"||
    (request.seed!==undefined&&typeof request.seed!=="string"&&typeof request.seed!=="number"))
    throw new Error("Invalid campaign initialization document.");
  const world=new WorldState({name:request.worldName,startDate:request.startDate,seed:request.seed as string|number|undefined});
  const atlas=JSON.parse(readFileSync(new URL("../../data/region-atlas.json",import.meta.url),"utf8")) as AtlasDefinition;
  seedAtlas(world,atlas);
  if((request.startingRequest===undefined)!==(request.startingPolicy===undefined))
    throw new Error("Starting request and campaign policy must both be supplied.");
  const profile=request.startingRequest===undefined
    ?createPlayerCharacter(world,request.character)
    :createReviewedCharacter(world,request.character,request.startingRequest,request.startingPolicy).profile;
  path=resolve(dbPath);
  closeSync(openSync(path,"wx",0o600));created=true;
  db=new DatabaseSync(path);
  const repository=new SqliteCampaignRepository(db);
  await repository.initialize({campaignId,timelineId,name:request.worldName,
    snapshot:inspectSnapshot(JSON.stringify(world.exportSnapshot()))});
  console.log(JSON.stringify({status:"created",campaignId,timelineId,playerId:profile.entityId,
    name:profile.name,startingLocationId:profile.startingLocationId,databasePath:path}));
}catch{
  console.error("Campaign creation rejected. Check input, unique database path, names and chosen atlas location.");
  process.exitCode=1;
}finally{
  db?.close();
  if(process.exitCode&&created&&path){try{unlinkSync(path);}catch{/* keep failure private */}}
}
