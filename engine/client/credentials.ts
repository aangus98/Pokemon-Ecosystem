import { open } from "node:fs/promises";
import { resolve } from "node:path";

/** Read the operator's private model and player tokens (never the admin one). */
export async function readPlayCredentials(path=process.env.RPG_TOKENS_FILE??"saves/runtime/gateway-demo/tokens.json"):Promise<{model:string;player:string}>{
  const file=await open(resolve(path),"r");
  let config:unknown;
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>65536||(process.platform!=="win32"&&(stat.mode&0o077)!==0))throw new Error("Unsafe credential file");
    config=JSON.parse(await file.readFile("utf8"));
  }finally{await file.close();}
  if(typeof config!=="object"||config===null||!("model" in config)||!("player" in config)||typeof config.model!=="string"||typeof config.player!=="string")throw new Error("Invalid credentials");
  return {model:config.model,player:config.player};
}

/** Read only the administrator token from the operator's private file. */
export async function readAdminCredential(path=process.env.RPG_TOKENS_FILE??"saves/runtime/gateway-demo/tokens.json"):Promise<string>{
  const file=await open(resolve(path),"r");
  try{
    const stat=await file.stat();
    if(!stat.isFile()||stat.size>65536||(process.platform!=="win32"&&(stat.mode&0o077)!==0))throw new Error("Unsafe credential file");
    const config:unknown=JSON.parse(await file.readFile("utf8"));
    if(typeof config!=="object"||config===null||!("admin" in config)||typeof config.admin!=="string")throw new Error("No administrator credential");
    return config.admin;
  }finally{await file.close();}
}
