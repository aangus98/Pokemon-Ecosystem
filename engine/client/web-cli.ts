import { readPlayCredentials } from "./credentials.js";
import { ModelGatewayClient,PlayerApprovalClient } from "./gateway-client.js";
import { createWebClientHost } from "./web-host.js";

try{
  const config=await readPlayCredentials();
  const base=process.env.RPG_GATEWAY_URL??"http://127.0.0.1:8787";
  const port=Number(process.env.RPG_CLIENT_PORT??"8788");
  if(!Number.isInteger(port)||port<0||port>65535)throw new Error("Invalid port.");
  const model=await ModelGatewayClient.connect(base,config.model);
  const player=await PlayerApprovalClient.connect(base,config.player);
  const host=createWebClientHost({model,player});
  host.server.once("error",()=>{console.error("The graphical client could not listen on its port.");process.exitCode=1;});
  // Loopback only: the host holds the gateway credentials on the player's behalf.
  host.server.listen(port,"127.0.0.1",()=>{
    const address=host.server.address();
    if(address&&typeof address!=="string"){
      console.log("Open the Living World client in a browser on this computer:");
      console.log(host.launchUrl(address.port));
      console.log("The link carries a private launch key; do not share it. Press Ctrl+C to stop.");
    }
  });
  const stop=()=>{host.server.close();host.server.closeIdleConnections();};
  process.once("SIGINT",stop);process.once("SIGTERM",stop);
}catch{
  console.error("Unable to start the graphical client. Start the local gateway first and check the private credentials file.");
  process.exitCode=1;
}
