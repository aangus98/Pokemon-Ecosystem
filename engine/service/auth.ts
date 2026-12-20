import { createHash,randomBytes,timingSafeEqual } from "node:crypto";
import type { TimelineRef } from "../../saves/persistence/contracts.js";

/** What an administrator may do (II.11.3). Each is granted explicitly. */
export const ADMIN_PERMISSIONS=["inspect","diagnose","correct","audit"] as const;
export type AdminPermission=typeof ADMIN_PERMISSIONS[number];
export type Principal=TimelineRef & ({readonly role:"model"|"player";readonly principalId:string;readonly playerId:string}|
  {readonly role:"admin";readonly principalId:string;readonly permissions:readonly AdminPermission[]});
const record=(x:unknown):x is Record<string,unknown>=>typeof x==="object"&&x!==null&&!Array.isArray(x);
const id=(x:unknown):x is string=>typeof x==="string"&&x.trim().length>0&&x.length<=256&&!x.includes("\0");
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const hash=(token:string)=>createHash("sha256").update(token).digest();
export function generateCredential():{token:string;tokenDigest:string}{
  const token=randomBytes(32).toString("base64url");
  return {token,tokenDigest:hash(token).toString("hex")};
}
/** Config is provisioned by the local operator, not by a request. Store
 * digests of random 256-bit credentials, never passwords or raw tokens. */
export class TokenAuthenticator {
  private readonly entries:readonly {principal:Principal;digest:Buffer}[];
  constructor(input:unknown){
    if(!Array.isArray(input)||input.length<1||input.length>1000)throw new Error("Invalid credential configuration.");
    const seen=new Set<string>();
    this.entries=input.map((entry:unknown)=>{
      if(!record(entry)||Object.keys(entry).length!==2||!record(entry.principal)||
        typeof entry.tokenDigest!=="string"||!/^[0-9a-f]{64}$/.test(entry.tokenDigest)||seen.has(entry.tokenDigest))throw new Error("Invalid credential configuration.");
      const p=entry.principal;
      if(!id(p.principalId)||!id(p.campaignId)||!id(p.timelineId)||
        (p.role!=="model"&&p.role!=="player"&&p.role!=="admin"))throw new Error("Invalid principal.");
      const common={principalId:p.principalId,campaignId:p.campaignId,timelineId:p.timelineId};
      let principal:Principal;
      if(p.role==="admin"){
        // Entries from before II.11.3 carry no permissions and keep their original reach: inspection only.
        const granted=Object.hasOwn(p,"permissions")?p.permissions:["inspect"];
        if(Object.keys(p).length!==(Object.hasOwn(p,"permissions")?5:4)||!Array.isArray(granted)||!granted.length||
          new Set(granted).size!==granted.length||!granted.every(x=>(ADMIN_PERMISSIONS as readonly unknown[]).includes(x)))throw new Error("Invalid admin principal.");
        principal={...common,role:"admin",permissions:Object.freeze([...granted as AdminPermission[]].sort())};
      }else{
        if(Object.keys(p).length!==5||!id(p.playerId))throw new Error("Invalid player principal.");
        principal={...common,role:p.role,playerId:p.playerId};
      }
      seen.add(entry.tokenDigest);
      return {principal:Object.freeze(principal),digest:Buffer.from(entry.tokenDigest,"hex")};
    });
  }
  authenticate(header:string|undefined):Principal|null {
    const match=header?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i);
    if(!match||!tokenPattern.test(match[1]!))return null;
    const digest=hash(match[1]!);
    let selected:Principal|null=null;
    for(const entry of this.entries)if(timingSafeEqual(digest,entry.digest))selected=entry.principal;
    return selected;
  }
}
