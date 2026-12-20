import { readFileSync,statSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqliteCampaignRepository } from "../../saves/persistence/sqlite-repository.js";
import { SqliteProposalStore } from "../../saves/persistence/sqlite-proposals.js";
import { CampaignHistoryReader } from "../../saves/persistence/retrieval.js";
import { AdminInspector } from "../gateway/admin-inspection.js";
import { AdminTools } from "../gateway/admin-tools.js";
import { SqliteAdminAuditLog } from "../../saves/persistence/sqlite-admin-audit.js";
import { TokenAuthenticator } from "./auth.js";
import { createGatewayServer } from "./http.js";

let db:DatabaseSync|undefined;
try{
  const dbPath=resolve(process.env.RPG_DB_PATH??"saves/runtime/gateway-demo/campaign.sqlite");
  const authPath=resolve(process.env.RPG_AUTH_FILE??"saves/runtime/gateway-demo/auth.json");
  const port=Number(process.env.RPG_PORT??"8787");
  if(!Number.isInteger(port)||port<0||port>65535)throw new Error("Invalid port.");
  const authStat=statSync(authPath),dbStat=statSync(dbPath);
  if(!authStat.isFile()||!dbStat.isFile()||authStat.size>1024*1024||
    (process.platform!=="win32"&&((authStat.mode&0o077)!==0||(dbStat.mode&0o077)!==0)))throw new Error("Unsafe local file permissions.");
  const auth=new TokenAuthenticator(JSON.parse(readFileSync(authPath,"utf8")));
  db=new DatabaseSync(dbPath);
  const repository=new SqliteCampaignRepository(db),proposals=new SqliteProposalStore(db);
  const inspector=new AdminInspector(repository,new CampaignHistoryReader(db));
  const server=createGatewayServer({repository,proposals,auth,inspector,admin:new AdminTools(repository),adminAudit:new SqliteAdminAuditLog(db),
    databaseBytes:()=>statSync(dbPath).size});
  server.maxConnections=64;
  server.maxRequestsPerSocket=100;
  server.once("error",()=>{
    console.error("Local gateway could not listen.");
    db?.close();process.exitCode=1;
  });
  server.listen(port,"127.0.0.1",()=>{
    const address=server.address();
    if(address&&typeof address!=="string")console.log(`Local gateway listening at http://127.0.0.1:${address.port}/v1/session`);
  });
  let stopping=false;
  function stop(){
    if(stopping)return;stopping=true;
    server.close(()=>db?.close());
    server.closeIdleConnections();
  }
  process.once("SIGINT",stop);
  process.once("SIGTERM",stop);
}catch{
  console.error("Gateway startup failed. Run gateway:setup or provide an existing private database and credential-digest file.");
  db?.close();process.exitCode=1;
}
