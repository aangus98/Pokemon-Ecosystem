import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { ModelGatewayClient,PlayerApprovalClient } from "./gateway-client.js";
import { runConnectedPlay } from "./play.js";

try{
  const file=await open(resolve(process.env.RPG_TOKENS_FILE??"saves/runtime/gateway-demo/tokens.json"),"r");
  let config:unknown;
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>65536||(process.platform!=="win32"&&(stat.mode&0o077)!==0))throw new Error("Unsafe credential file");
    config=JSON.parse(await file.readFile("utf8"));
  }finally{await file.close();}
  if(typeof config!=="object"||config===null||!("model" in config)||!("player" in config)||typeof config.model!=="string"||typeof config.player!=="string")throw new Error("Invalid credentials");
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
