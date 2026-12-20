/** Versioned campaign module contract. A module is installed by trusted code,
 * never by executable configuration. Version numbers are compatibility pins,
 * not automatic upgrade or migration instructions. */
export interface ModuleDependency { readonly id:string;readonly version:number; }
export interface ModuleDefinition {
  readonly id:string;
  readonly version:number;
  readonly required:boolean;
  readonly dependencies:readonly ModuleDependency[];
  readonly eventPrefixes?:readonly string[];
}
export interface ModuleManifest {readonly version:1;readonly enabled:Readonly<Record<string,number>>;}
const object=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
const version=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0;
const validId=(v:unknown):v is string=>typeof v==="string"&&/^[a-z][a-z0-9_-]{0,63}$/.test(v);
const dependency=(id:string):ModuleDependency=>({id,version:1});
export const BUILTIN_MODULES:readonly ModuleDefinition[]=Object.freeze([
  {id:"core",version:1,required:true,dependencies:[]},
  {id:"routes",version:1,required:true,dependencies:[dependency("core")],eventPrefixes:["routes."]},
  {id:"knowledge",version:1,required:true,dependencies:[dependency("core")],eventPrefixes:["knowledge."]},
  {id:"human",version:1,required:false,dependencies:[dependency("core")],eventPrefixes:["human."]},
  {id:"relationships",version:1,required:false,dependencies:[dependency("core")],eventPrefixes:["relationships."]},
  {id:"ecology",version:1,required:false,dependencies:[dependency("core")],eventPrefixes:["ecology."]},
  {id:"wildlife",version:1,required:false,dependencies:[dependency("ecology")],eventPrefixes:["wildlife."]},
  {id:"economy",version:1,required:false,dependencies:[dependency("core")]},
  {id:"companions",version:1,required:false,dependencies:[dependency("economy")]},
  {id:"jobs",version:1,required:false,dependencies:[dependency("economy")],eventPrefixes:["jobs."]},
  {id:"research",version:1,required:false,dependencies:[dependency("wildlife")]},
  {id:"psychology",version:1,required:false,dependencies:[dependency("human")],eventPrefixes:["psychology."]},
  {id:"tiers",version:1,required:false,dependencies:[dependency("psychology")],eventPrefixes:["tiers."]},
  {id:"agency",version:1,required:false,dependencies:[dependency("psychology")],eventPrefixes:["agency."]},
  {id:"social",version:1,required:false,dependencies:[dependency("psychology")],eventPrefixes:["social."]},
  {id:"cognition",version:1,required:false,dependencies:[dependency("core")],eventPrefixes:["cognition."]},
  {id:"continuity",version:1,required:false,dependencies:[dependency("tiers")],eventPrefixes:["continuity."]},
  {id:"biology",version:1,required:false,dependencies:[dependency("core")],eventPrefixes:["biology."]},
  {id:"physiology",version:1,required:false,dependencies:[dependency("biology")],eventPrefixes:["physiology."]},
  {id:"evolution",version:1,required:false,dependencies:[dependency("physiology")],eventPrefixes:["evolution."]},
  {id:"populations",version:1,required:false,dependencies:[dependency("biology"),dependency("ecology")],eventPrefixes:["populations."]},
  {id:"welfare",version:1,required:false,dependencies:[dependency("physiology")],eventPrefixes:["welfare."]},
  {id:"tactics",version:1,required:false,dependencies:[dependency("physiology")],eventPrefixes:["tactics."]},
  {id:"medicine",version:1,required:false,dependencies:[dependency("physiology")],eventPrefixes:["medicine."]},
  {id:"competition",version:1,required:false,dependencies:[dependency("tactics"),dependency("medicine"),dependency("welfare")],eventPrefixes:["competition."]},
  {id:"education",version:1,required:false,dependencies:[dependency("core")],eventPrefixes:["education."]},
  {id:"careers",version:1,required:false,dependencies:[dependency("education"),dependency("economy")],eventPrefixes:["careers."]},
  {id:"science",version:1,required:false,dependencies:[dependency("education")],eventPrefixes:["science."]},
  {id:"institutions",version:1,required:false,dependencies:[dependency("science"),dependency("education"),dependency("economy")],eventPrefixes:["institutions."]},
  {id:"dissemination",version:1,required:false,dependencies:[dependency("science"),dependency("institutions")],eventPrefixes:["dissemination."]},
  {id:"organizations",version:1,required:false,dependencies:[dependency("economy")],eventPrefixes:["organizations."]},
  {id:"accounting",version:1,required:false,dependencies:[dependency("economy")],eventPrefixes:["accounting."]},
  {id:"markets",version:1,required:false,dependencies:[dependency("core")],eventPrefixes:["markets."]},
  {id:"finance",version:1,required:false,dependencies:[dependency("economy"),dependency("organizations")],eventPrefixes:["finance."]},
  {id:"governance",version:1,required:false,dependencies:[dependency("organizations")],eventPrefixes:["governance."]},
  {id:"regions",version:1,required:false,dependencies:[],eventPrefixes:["regions."]},
  {id:"families",version:1,required:false,dependencies:[],eventPrefixes:["families."]},
  {id:"inheritance",version:1,required:false,dependencies:[dependency("families")],eventPrefixes:["inheritance."]},
  {id:"development",version:1,required:false,dependencies:[],eventPrefixes:["development."]},
  {id:"timekeeping",version:1,required:false,dependencies:[],eventPrefixes:[]}
]);
export type OptionalModuleId="timekeeping"|"human"|"relationships"|"ecology"|"wildlife"|"economy"|"companions"|"jobs"|"research"|"psychology"|"tiers"|"agency"|"social"|"cognition"|"continuity"|"biology"|"physiology"|"evolution"|"populations"|"welfare"|"tactics"|"medicine"|"competition"|"education"|"careers"|"science"|"institutions"|"dissemination"|"organizations"|"accounting"|"markets"|"finance"|"governance"|"regions"|"families"|"inheritance"|"development";
export class ModuleConfigurationError extends Error{}

/** Resolves required modules, exact dependency versions and topological order.
 * A catalog itself is validated, so dormant definitions cannot hide cycles. */
export class ModuleCatalog {
  #definitions=new Map<string,ModuleDefinition>();
  #ordered:string[]=[];
  constructor(definitions:readonly ModuleDefinition[]){
    const namespaces=new Set<string>();
    for(const d of definitions){
      if(!validId(d.id)||!version(d.version)||typeof d.required!=="boolean"||!Array.isArray(d.dependencies)||this.#definitions.has(d.id))
        throw new ModuleConfigurationError("Invalid or duplicate module definition.");
      const seen=new Set<string>();
      for(const dep of d.dependencies){
        if(!dep||!validId(dep.id)||!version(dep.version)||seen.has(dep.id))throw new ModuleConfigurationError("Invalid or duplicate module dependency.");
        seen.add(dep.id);
      }
      for(const prefix of d.eventPrefixes??[]){
        if(typeof prefix!=="string"||!prefix.endsWith(".")||prefix.length<2||[...namespaces].some(n=>n.startsWith(prefix)||prefix.startsWith(n)))
          throw new ModuleConfigurationError("Invalid or overlapping module event namespace.");
        namespaces.add(prefix);
      }
      this.#definitions.set(d.id,structuredClone(d));
    }
    const visiting=new Set<string>(),done=new Set<string>();
    const visit=(id:string)=>{
      if(visiting.has(id))throw new ModuleConfigurationError("Module dependency cycle: "+id+".");
      if(done.has(id))return;
      const d=this.#definitions.get(id);
      if(!d)throw new ModuleConfigurationError("Unknown module dependency: "+id+".");
      visiting.add(id);
      for(const dep of d.dependencies){
        const target=this.#definitions.get(dep.id);
        if(!target||target.version!==dep.version)throw new ModuleConfigurationError("Incompatible module dependency: "+id+" requires "+dep.id+"@"+dep.version+".");
        visit(dep.id);
      }
      visiting.delete(id);done.add(id);this.#ordered.push(id);
    };
    for(const id of this.#definitions.keys())visit(id);
    // An optional dependency of a required module would in practice be required.
    // Validate even the minimal profile now, not only when a campaign starts.
    this.resolve({version:1,enabled:Object.fromEntries([...this.#definitions.values()].filter(d=>d.required).map(d=>[d.id,d.version]))});
  }
  definitions():readonly ModuleDefinition[]{return structuredClone([...this.#definitions.values()]);}
  /** Explicit optional allow-list. Missing optional modules are disabled. */
  create(optional:readonly string[]=this.definitions().filter(d=>!d.required).map(d=>d.id)):ModuleManifest{
    if(!Array.isArray(optional)||new Set(optional).size!==optional.length)throw new ModuleConfigurationError("Invalid optional module list.");
    const enabled:Record<string,number>=Object.create(null);
    for(const d of this.#definitions.values())if(d.required)enabled[d.id]=d.version;
    for(const id of optional){
      const d=this.#definitions.get(id);
      if(!d||d.required)throw new ModuleConfigurationError("Unknown or non-optional module: "+id+".");
      enabled[id]=d.version;
    }
    return this.resolve({version:1,enabled}).manifest();
  }
  resolve(input:unknown):ModulePlan{
    if(!object(input)||Object.keys(input).length!==2||input.version!==1||!object(input.enabled))
      throw new ModuleConfigurationError("Invalid module manifest.");
    const enabled=input.enabled;
    for(const [id,pin] of Object.entries(enabled)){
      const d=this.#definitions.get(id);
      if(!d||pin!==d.version)throw new ModuleConfigurationError("Unsupported module or version: "+id+".");
    }
    for(const d of this.#definitions.values()){
      if(!Object.hasOwn(enabled,d.id)){
        if(d.required)throw new ModuleConfigurationError("Required module is disabled: "+d.id+".");
        continue;
      }
      for(const dep of d.dependencies)if(!Object.hasOwn(enabled,dep.id)||enabled[dep.id]!==dep.version)
        throw new ModuleConfigurationError("Module "+d.id+" requires enabled "+dep.id+"@"+dep.version+".");
    }
    const installed=this.#ordered.filter(id=>Object.hasOwn(enabled,id));
    return new ModulePlan({version:1,enabled:Object.fromEntries(installed.map(id=>[id,enabled[id] as number]))},installed,this.definitions());
  }
}
export class ModulePlan{
  #manifest:ModuleManifest;
  #order:readonly string[];
  #definitions:readonly ModuleDefinition[];
  constructor(manifest:ModuleManifest,order:readonly string[],definitions:readonly ModuleDefinition[]){
    this.#manifest=structuredClone(manifest);this.#order=[...order];this.#definitions=structuredClone(definitions);
  }
  manifest():ModuleManifest{return structuredClone(this.#manifest);}
  order():readonly string[]{return [...this.#order];}
  enabled(id:string):boolean{return Object.hasOwn(this.#manifest.enabled,id);}
  require(id:string):void{if(!this.enabled(id))throw new ModuleConfigurationError("Module is disabled: "+id+".");}
  assertEvent(type:string):void{
    const owner=this.#definitions.find(d=>d.eventPrefixes?.some(prefix=>type.startsWith(prefix)));
    if(owner)this.require(owner.id);
  }
}

export const moduleCatalog=new ModuleCatalog(BUILTIN_MODULES);
export function createModuleManifest(optional?:readonly OptionalModuleId[]):ModuleManifest{return moduleCatalog.create(optional);}
const legacyModules:readonly OptionalModuleId[]=["human","relationships","ecology","wildlife","economy","companions","jobs","research"];
export function resolveModules(input:unknown=undefined):ModulePlan{
  // Historical snapshots predate the manifest; all built-in historical systems
  // stay enabled and the absent field is not silently written into old saves.
  return moduleCatalog.resolve(input===undefined?moduleCatalog.create(legacyModules):input);
}
/** The selected module versions are immutable inside a campaign timeline.
 * Upgrades or enabling/disabling after creation require a future migration. */
export function assertModuleContinuity(before:unknown,after:unknown):void{
  if((before!==undefined&&after===undefined)||JSON.stringify(resolveModules(before).manifest())!==JSON.stringify(resolveModules(after).manifest()))
    throw new ModuleConfigurationError("Campaign module configuration cannot change in an ordinary commit.");
}
