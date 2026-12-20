import { readAdminCredential } from "./credentials.js";
import { AdminGatewayClient } from "./gateway-client.js";
import { createAdminHost } from "./admin-host.js";

try{
  const token=await readAdminCredential();
  const base=process.env.RPG_GATEWAY_URL??"http://127.0.0.1:8787";
  const port=Number(process.env.RPG_ADMIN_PORT??"8789");
  if(!Number.isInteger(port)||port<0||port>65535)throw new Error("Invalid port.");
  const host=createAdminHost({admin:await AdminGatewayClient.connect(base,token)});
  host.server.once("error",()=>{console.error("The admin console could not listen on its port.");process.exitCode=1;});
  host.server.listen(port,"127.0.0.1",()=>{
    const address=host.server.address();
    if(address&&typeof address!=="string"){
      console.log("Open the administrator console in a browser on this computer:");
      console.log(host.launchUrl(address.port));
      console.log("It shows private campaign data and carries a launch key; do not share it. Press Ctrl+C to stop.");
    }
  });
  const stop=()=>{host.server.close();host.server.closeIdleConnections();};
  process.once("SIGINT",stop);process.once("SIGTERM",stop);
}catch{
  console.error("Unable to start the admin console. Start the local gateway first and check the private credentials file has an administrator token.");
  process.exitCode=1;
}
