import { createInterface } from "node:readline";
import { readPlayCredentials } from "./credentials.js";
import { ModelGatewayClient,PlayerApprovalClient } from "./gateway-client.js";
import { runConnectedPlay } from "./play.js";

try{
  const config=await readPlayCredentials();
  const base=process.env.RPG_GATEWAY_URL??"http://127.0.0.1:8787";
  const model=await ModelGatewayClient.connect(base,config.model);
  const player=await PlayerApprovalClient.connect(base,config.player);
  const rl=createInterface({input:process.stdin,output:process.stdout,terminal:!!process.stdin.isTTY});
  const lines=rl[Symbol.asyncIterator]();
  try{
    await runConnectedPlay(model,player,{
      write:line=>console.log(line),
      read:async prompt=>{process.stdout.write(prompt);const line=await lines.next();return line.done?undefined:line.value;}
    });
  }finally{rl.close();}
}catch{
  console.error("Unable to start or continue connected play. Check the local gateway and private credentials; reconnect and recover any recorded proposal.");
  process.exitCode=1;
}
