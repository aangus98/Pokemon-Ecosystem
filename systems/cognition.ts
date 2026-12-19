/** Phase II.6.5 — species cognition.
 *
 * Pokémon think like their species and like themselves:
 *
 * - **Species capacities.** Each species has a memory span, learning rate,
 *   grasp of human cues, sociality and capacity to plan, plus a baseline
 *   temperament and social structure (solitary, group or colony). The bundled
 *   profiles are game-design defaults; scenarios can define others.
 * - **Individuals.** Each Pokémon's temperament (boldness, curiosity,
 *   sociability, aggression) varies around its species baseline. Unless
 *   authored, it is derived from the world seed and the Pokémon's identity, so
 *   it is the same on every load and draws nothing from the world's random stream.
 * - **Memory of individuals.** Pokémon remember who fed, calmed, threatened or
 *   disturbed them, for as long as their species remembers. Trust and fear of a
 *   particular person come from those impressions; neutral encounters habituate
 *   them at their species' learning rate. A companion starts by trusting its handler.
 * - **Reactions.** Approaches, offered food, commands, calls and threats get a
 *   response from capacity, temperament and memory: approach, ignore, wariness,
 *   flight, defense, acceptance, obedience, refusal or confusion.
 * - **Social cognition.** In social species, a groupmate fleeing or defending
 *   raises an alarm: others nearby turn wary and learn to fear that person too,
 *   as far as their sociality allows.
 * - **Selective reasoning.** Ordinary choices are made by rules. Only a novel
 *   situation for a species able to plan is offered to an optional reasoner
 *   (such as a language model), with a bounded context, a daily budget and the
 *   answer checked against the offered options. Without one, the rules decide
 *   and the deferral is recorded. */
import cognitionData from "../data/cognition.json" with { type: "json" };
import { TIME } from "../engine/clock.js";
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

export const CAPACITIES = ["memory", "learning", "communication", "social", "planning"] as const;
export const TRAITS = ["boldness", "curiosity", "sociability", "aggression"] as const;
export type Capacity = typeof CAPACITIES[number];
export type Trait = typeof TRAITS[number];
export type SocialStructure = "solitary" | "group" | "colony";

export interface SpeciesCognition {
  readonly speciesId: string;
  readonly socialStructure: SocialStructure;
  readonly capacities: Readonly<Record<Capacity, number>>;
  readonly temperament: Readonly<Record<Trait, number>>;
  readonly territorial: boolean;
  readonly alarmCall: boolean;
  readonly diet: readonly string[];
}
export type ImpressionKind = "approached" | "fed" | "calmed" | "commanded" | "threatened" | "disturbed" | "alarm";
export interface Impression {
  readonly aboutId: EntityId;
  readonly at: SimulationTime;
  readonly kind: ImpressionKind;
  /** −100..100: how it felt toward that individual. */
  readonly valence: number;
  readonly sourceRef: string;
}
export type Stimulus =
  | { readonly kind: "approach" | "threaten" | "call"; readonly actorId: EntityId }
  | { readonly kind: "offer-food"; readonly actorId: EntityId; readonly food: string }
  | { readonly kind: "command"; readonly actorId: EntityId; readonly command: string };
export type Response = "approach" | "ignore" | "wary" | "flee" | "defend" | "accept" | "obey" | "refuse" | "confused" | "come";
export interface ReactionReason { readonly ref: string; readonly weight: number; readonly note: string }
export interface Reaction {
  readonly pokemonId: EntityId;
  readonly stimulus: Stimulus;
  readonly response: Response;
  readonly comfort: number;
  readonly reasons: readonly ReactionReason[];
  /** Groupmates who turned wary at the alarm. */
  readonly alarmed: readonly EntityId[];
  readonly at: SimulationTime;
}
export interface Option {
  readonly id: string;
  readonly description: string;
  /** How much the option offers each drive, 0–100. Trusted scenario data. */
  readonly appeal: Partial<Readonly<Record<"food" | "safety" | "company" | "novelty", number>>>;
}
export interface Situation {
  readonly id: string;
  readonly description: string;
  /** How unlike anything routine this is, 0–100. */
  readonly novelty: number;
  readonly options: readonly Option[];
}
export interface ReasonerContext {
  readonly species: SpeciesCognition;
  readonly traits: Readonly<Record<Trait, number>>;
  readonly situation: Situation;
  readonly impressions: readonly Impression[];
  readonly ruleChoice: string;
}
export type Reasoner = (context: ReasonerContext) => { optionId: string; rationale: string } | null;
export interface Deliberation {
  readonly situationId: string;
  readonly at: SimulationTime;
  readonly optionId: string;
  readonly by: "rules" | "reasoner";
  /** Novel enough, and the species able enough, for reasoning that was not available. */
  readonly deferred: boolean;
  readonly rationale: string;
}
export interface PokemonMind {
  readonly pokemonId: EntityId;
  readonly speciesId: string;
  readonly traits: Readonly<Record<Trait, number>>;
  readonly authored: boolean;
  readonly impressions: readonly Impression[];
  readonly deliberations: readonly Deliberation[];
}
export interface CognitionSnapshot {
  readonly nextRef: number;
  readonly species: readonly SpeciesCognition[];
  readonly minds: readonly PokemonMind[];
}

const BUNDLED: readonly SpeciesCognition[] = (cognitionData as { species: SpeciesCognition[] }).species;
const VARIATION = 20;
/** Reasoning calls each Pokémon may make in a day. */
const DAILY_REASONING = 3;
const NOVEL = 50, PLANNER = 50;
const MAX_IMPRESSIONS = 2000;
type CognitionWorld = Pick<WorldState, "entities" | "random" | "getTime" | "optionalModule">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const score = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 100;
const words = (x: unknown, max = 400): x is string => typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !x.includes("\0");
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export class CognitionSystem {
  private species = new Map<string, SpeciesCognition>();
  private minds = new Map<EntityId, PokemonMind>();
  private nextRef = 1;
  private reasoner: Reasoner | null = null;

  constructor(private readonly world: CognitionWorld) {
    for (const s of BUNDLED) this.species.set(s.speciesId, structuredClone(s));
  }

  // ---------------------------------------------------------------- species and individuals

  /** Add a species profile for a scenario. Bundled ones cannot be redefined. */
  defineSpecies(profile: SpeciesCognition): SpeciesCognition {
    if (this.species.has(profile.speciesId) || !this.validSpecies(profile)) throw new Error("Invalid or existing species cognition.");
    this.species.set(profile.speciesId, structuredClone(profile));
    return structuredClone(profile);
  }

  getSpecies(speciesId: string): SpeciesCognition | undefined {
    return structuredClone(this.species.get(speciesId));
  }

  /** Give a Pokémon its species mind. Traits not given vary around the species baseline. */
  establish(pokemonId: EntityId, speciesId: string, traits: Partial<Record<Trait, number>> = {}): PokemonMind {
    const e = this.world.entities.get(pokemonId), s = this.species.get(speciesId);
    if (e?.type !== EntityType.POKEMON || !s || this.minds.has(pokemonId) || Object.entries(traits).some(([k, v]) => !(TRAITS as readonly string[]).includes(k) || !score(v)))
      throw new Error("Invalid Pokémon mind.");
    const seed = this.world.random.getSeed();
    const derived = Object.fromEntries(TRAITS.map(t => [t, traits[t] ?? clamp(s.temperament[t] + (hash(`${seed}:${pokemonId}:${t}`) % (2 * VARIATION + 1)) - VARIATION, 0, 100)])) as Record<Trait, number>;
    const mind: PokemonMind = { pokemonId, speciesId, traits: derived, authored: Object.keys(traits).length > 0, impressions: [], deliberations: [] };
    this.minds.set(pokemonId, mind);
    return structuredClone(mind);
  }

  getMind(pokemonId: EntityId): PokemonMind | undefined {
    return structuredClone(this.minds.get(pokemonId));
  }

  /** How the Pokémon feels about an individual, from impressions it still remembers. */
  /** Its species changed (II.7.3 evolution): it keeps its traits and everything it has learned, and thinks with the new species' capacities. */
  reassignSpecies(pokemonId: EntityId, speciesId: string): PokemonMind {
    const mind = this.require(pokemonId);
    if (!this.species.has(speciesId)) throw new Error("No cognition for that species.");
    this.minds.set(pokemonId, { ...mind, speciesId });
    return structuredClone(this.minds.get(pokemonId)!);
  }

  regard(pokemonId: EntityId, otherId: EntityId): { trust: number; familiarity: number; bond: boolean } {
    const mind = this.require(pokemonId), s = this.species.get(mind.speciesId)!, now = this.world.getTime();
    const span = this.span(s);
    let trust = 0, familiarity = 0;
    for (const i of mind.impressions) {
      if (i.aboutId !== otherId || now - i.at >= span) continue;
      familiarity++;
      // Fresher impressions weigh more; forgotten ones not at all.
      trust += Math.trunc(i.valence * (span - (now - i.at)) / span);
    }
    const bond = this.world.optionalModule("companions")?.getCondition(pokemonId)?.handlerId === otherId;
    return { trust: clamp(trust + (bond ? 40 : 0), -100, 100), familiarity, bond };
  }

  // ---------------------------------------------------------------- reactions

  react(pokemonId: EntityId, stimulus: Stimulus): Reaction {
    const mind = this.require(pokemonId), s = this.species.get(mind.speciesId)!, t = mind.traits;
    const me = this.world.entities.get(pokemonId)!, actor = this.world.entities.get(stimulus.actorId);
    if (me.status !== EntityStatus.ACTIVE || !actor || actor.status !== EntityStatus.ACTIVE || !me.locationId || actor.locationId !== me.locationId || stimulus.actorId === pokemonId)
      throw new Error("A reaction needs the actor and the Pokémon together.");
    const r = this.regard(pokemonId, stimulus.actorId), reasons: ReactionReason[] = [];
    const push = (ref: string, weight: number, note: string) => { if (weight) reasons.push({ ref, weight, note }); };
    push("boldness", t.boldness - 50, "Temperament.");
    push("trust", r.trust, r.bond ? "Its handler." : r.familiarity ? "Remembers this individual." : "A stranger.");
    if (!r.familiarity && !r.bond) push("curiosity", Math.trunc((t.curiosity - 50) / 2), "Curious about strangers, or not.");
    let comfort = reasons.reduce((a, x) => a + x.weight, 0);
    let response: Response, impression: { kind: ImpressionKind; valence: number } | null = null;
    const habituation = Math.max(1, Math.trunc(s.capacities.learning / 10));
    const threatened = () => t.aggression + t.boldness >= 120 || (s.territorial && t.aggression >= 60 && comfort > -40) ? "defend" : "flee";
    switch (stimulus.kind) {
      case "approach":
        response = comfort >= 30 ? "approach" : comfort >= 0 ? "ignore" : comfort >= -25 ? (s.territorial && t.aggression >= 60 ? "defend" : "wary") : "flee";
        // Being approached and left unharmed teaches calm, at the species' pace.
        impression = { kind: "approached", valence: response === "flee" || response === "defend" ? -2 : habituation };
        break;
      case "offer-food": {
        const liked = s.diet.includes(stimulus.food);
        push("food", liked ? 25 : -10, liked ? `Eats ${stimulus.food}.` : `Does not eat ${stimulus.food}.`);
        comfort += liked ? 25 : -10;
        response = liked && comfort >= 0 ? "accept" : comfort >= -25 ? "wary" : "flee";
        impression = response === "accept" ? { kind: "fed", valence: 15 } : { kind: "approached", valence: response === "flee" ? -2 : 0 };
        break;
      }
      case "command": {
        // Grasping a command takes capacity; following it takes trust.
        const understood = s.capacities.communication >= 30 || (r.bond && s.capacities.communication >= 20);
        if (!understood) reasons.push({ ref: "communication", weight: -50, note: "Does not follow human cues." });
        // However willing, a body that is spent will not do it.
        const tired = understood && (this.world.optionalModule("physiology")?.hasBody(pokemonId) ?? false) && this.world.optionalModule("physiology")!.state(pokemonId).fatigue >= 80;
        if (tired) reasons.push({ ref: "fatigue", weight: -50, note: "Too tired." });
        response = !understood ? "confused" : tired ? "refuse" : r.trust + Math.trunc(s.capacities.communication / 2) >= 60 ? "obey" : "refuse";
        impression = { kind: "commanded", valence: 0 };
        break;
      }
      case "call":
        response = r.trust + Math.trunc(t.sociability / 4) >= 30 ? "come" : comfort >= 0 ? "ignore" : "wary";
        break;
      case "threaten":
        response = threatened();
        impression = { kind: "threatened", valence: -40 };
        break;
    }
    const now = this.world.getTime(), ref = `stimulus:${this.nextRef++}`;
    if (impression) this.impress(pokemonId, { aboutId: stimulus.actorId, at: now, kind: impression.kind, valence: impression.valence, sourceRef: ref });
    const alarmed = response === "flee" || response === "defend" ? this.alarm(pokemonId, stimulus.actorId, ref) : [];
    return structuredClone({ pokemonId, stimulus, response, comfort, reasons: reasons.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.ref.localeCompare(b.ref)), alarmed, at: now });
  }

  /** Record something done to the Pokémon outside a reaction, such as being calmed or disturbed. */
  impress(pokemonId: EntityId, i: Impression): void {
    const mind = this.require(pokemonId);
    if (!this.world.entities.has(i.aboutId) || !["approached", "fed", "calmed", "commanded", "threatened", "disturbed", "alarm"].includes(i.kind) ||
      !Number.isInteger(i.valence) || i.valence < -100 || i.valence > 100 || !words(i.sourceRef, 200) || !Number.isSafeInteger(i.at))
      throw new Error("Invalid impression.");
    // A small brain keeps the most recent things only.
    const kept = [...mind.impressions, structuredClone(i)].slice(-MAX_IMPRESSIONS);
    this.minds.set(pokemonId, { ...mind, impressions: kept });
  }

  /** Groupmates of the same species, together, that live socially. */
  groupmates(pokemonId: EntityId): EntityId[] {
    const mind = this.require(pokemonId), s = this.species.get(mind.speciesId)!, here = this.world.entities.get(pokemonId)!.locationId;
    if (s.socialStructure === "solitary" || !here) return [];
    return [...this.minds.values()].filter(m => m.pokemonId !== pokemonId && m.speciesId === mind.speciesId &&
      this.world.entities.get(m.pokemonId)?.status === EntityStatus.ACTIVE && this.world.entities.get(m.pokemonId)!.locationId === here).map(m => m.pokemonId);
  }

  // ---------------------------------------------------------------- deliberation

  /** Install or remove the reasoner offered novel situations. Not saved: the host supplies it. */
  setReasoner(reasoner: Reasoner | null): void {
    this.reasoner = reasoner;
  }

  /** Choose among options. Rules decide unless the situation is novel and the species able to plan. */
  deliberate(pokemonId: EntityId, situation: Situation): Deliberation {
    const mind = this.require(pokemonId), s = this.species.get(mind.speciesId)!;
    if (!object(situation) || !words(situation.id, 128) || !words(situation.description, 1000) || !score(situation.novelty) || !Array.isArray(situation.options) ||
      !situation.options.length || situation.options.length > 12 || new Set(situation.options.map(o => o.id)).size !== situation.options.length ||
      situation.options.some(o => !object(o) || !words(o.id, 128) || !words(o.description) || !object(o.appeal) ||
        Object.entries(o.appeal).some(([k, v]) => !["food", "safety", "company", "novelty"].includes(k) || !score(v))))
      throw new Error("Invalid situation.");
    const rule = this.byRules(mind, situation);
    const needs = situation.novelty >= NOVEL && s.capacities.planning >= PLANNER;
    const now = this.world.getTime();
    const usedToday = mind.deliberations.filter(d => d.by === "reasoner" && now - d.at < TIME.DAY).length;
    let d: Deliberation = { situationId: situation.id, at: now, optionId: rule.id, by: "rules", deferred: needs, rationale: rule.why };
    if (needs && this.reasoner && usedToday < DAILY_REASONING) {
      const context: ReasonerContext = structuredClone({ species: s, traits: mind.traits, situation,
        impressions: mind.impressions.slice(-8), ruleChoice: rule.id });
      let answer: ReturnType<Reasoner> = null;
      try { answer = this.reasoner(context); } catch { answer = null; }
      // The reasoner may only pick an offered option; anything else falls back to the rules.
      if (answer && situation.options.some(o => o.id === answer!.optionId) && words(answer.rationale, 1000))
        d = { ...d, optionId: answer.optionId, by: "reasoner", deferred: false, rationale: answer.rationale };
    }
    this.minds.set(pokemonId, { ...this.minds.get(pokemonId)!, deliberations: [...mind.deliberations, d] });
    return structuredClone(d);
  }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean {
    return !this.minds.size && this.species.size === BUNDLED.length;
  }

  exportSnapshot(): CognitionSnapshot {
    return structuredClone({ nextRef: this.nextRef, species: [...this.species.values()].filter(s => !BUNDLED.some(b => b.speciesId === s.speciesId)), minds: [...this.minds.values()] });
  }

  restore(s: unknown): void {
    if (!object(s) || !Number.isSafeInteger(s.nextRef) || (s.nextRef as number) < 1 || !Array.isArray(s.species) || !Array.isArray(s.minds)) throw new Error("Invalid saved cognition.");
    const species = new Map(BUNDLED.map(b => [b.speciesId, structuredClone(b)]));
    for (const p of s.species as SpeciesCognition[]) {
      if (!this.validSpecies(p) || species.has(p.speciesId)) throw new Error("Invalid saved species cognition.");
      species.set(p.speciesId, structuredClone(p));
    }
    const minds = new Map<EntityId, PokemonMind>(), now = this.world.getTime();
    for (const m of s.minds as PokemonMind[]) {
      if (!object(m) || minds.has(m.pokemonId) || this.world.entities.get(m.pokemonId)?.type !== EntityType.POKEMON || !species.has(m.speciesId) ||
        !object(m.traits) || !TRAITS.every(t => score(m.traits[t])) || typeof m.authored !== "boolean" || !Array.isArray(m.impressions) || !Array.isArray(m.deliberations) ||
        m.impressions.some((i: Impression) => !object(i) || typeof i.aboutId !== "string" || !Number.isSafeInteger(i.at) || i.at > now || !Number.isInteger(i.valence) || typeof i.sourceRef !== "string") ||
        m.deliberations.some((d: Deliberation) => !object(d) || typeof d.optionId !== "string" || !["rules", "reasoner"].includes(d.by) || !Number.isSafeInteger(d.at) || d.at > now))
        throw new Error("Invalid saved Pokémon mind.");
      minds.set(m.pokemonId, structuredClone(m));
    }
    this.species = species; this.minds = minds; this.nextRef = s.nextRef as number;
  }

  // ---------------------------------------------------------------- internals

  private alarm(pokemonId: EntityId, actorId: EntityId, ref: string): EntityId[] {
    const s = this.species.get(this.minds.get(pokemonId)!.speciesId)!;
    if (!s.alarmCall) return [];
    const out: EntityId[] = [];
    for (const other of this.groupmates(pokemonId)) {
      // Social species learn whom to fear from each other, in proportion to their sociality.
      const valence = -Math.trunc(15 * s.capacities.social / 100);
      if (valence) this.impress(other, { aboutId: actorId, at: this.world.getTime(), kind: "alarm", valence, sourceRef: `${ref}:alarm:${other}` });
      out.push(other);
    }
    return out;
  }

  private byRules(mind: PokemonMind, situation: Situation): { id: string; why: string } {
    const s = this.species.get(mind.speciesId)!, t = mind.traits;
    const weight = { food: 50, safety: 100 - t.boldness, company: Math.trunc((t.sociability + s.capacities.social) / 2), novelty: t.curiosity };
    const scored = situation.options.map(o => ({ o, v: (Object.entries(o.appeal) as [keyof typeof weight, number][]).reduce((a, [k, x]) => a + x * weight[k], 0) }));
    scored.sort((a, b) => b.v - a.v || a.o.id.localeCompare(b.o.id));
    const top = scored[0]!.o;
    const drive = (Object.entries(top.appeal) as [keyof typeof weight, number][]).sort((a, b) => b[1] * weight[b[0]] - a[1] * weight[a[0]])[0]?.[0] ?? "habit";
    return { id: top.id, why: `Rules: strongest pull was ${drive}.` };
  }

  private span(s: SpeciesCognition): number {
    return TIME.DAY * (1 + Math.trunc(s.capacities.memory * 59 / 100));
  }

  private require(pokemonId: EntityId): PokemonMind {
    const m = this.minds.get(pokemonId);
    if (!m) throw new Error("That Pokémon has no established mind.");
    return m;
  }

  private validSpecies(p: unknown): p is SpeciesCognition {
    return object(p) && words(p.speciesId, 64) && ["solitary", "group", "colony"].includes(p.socialStructure as string) &&
      object(p.capacities) && CAPACITIES.every(c => score((p.capacities as Record<string, unknown>)[c])) &&
      object(p.temperament) && TRAITS.every(t => score((p.temperament as Record<string, unknown>)[t])) &&
      typeof p.territorial === "boolean" && typeof p.alarmCall === "boolean" && Array.isArray(p.diet) && p.diet.every(d => words(d, 100));
  }
}

