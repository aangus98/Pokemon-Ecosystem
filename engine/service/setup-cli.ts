import { resolve } from "node:path";
import { setupLocalDemo } from "./local-setup.js";
try{
  const result=await setupLocalDemo(resolve("saves/runtime/gateway-demo"));
  console.log("Created a new isolated local demonstration campaign.");
  console.log("Database:",result.dbPath);
  console.log("Credential digests:",result.authPath);
  console.log("Private client credentials:",result.tokensPath);
  console.log("Run npm run gateway:start. Do not share the player or admin credential with an AI.");
}catch{
  console.error("Demo setup failed. Existing directories are never overwritten. Check the local path and permissions.");
  process.exitCode=1;
}
