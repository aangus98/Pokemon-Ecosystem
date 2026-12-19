/** Phase II.7.7 — veterinary medicine and rehabilitation.
 *
 * - **Clinics** are places with named veterinarians.
 * - **Examination** reads the body (II.7.2) and welfare (II.7.5), lists what is
 *   wrong, recommends a plan, and certifies whether the Pokémon is fit for
 *   competition or release.
 * - **Treatment** of a condition doubles its healing; fluids and nutrition
 *   support restore hydration and nutrition. Gentle handling leaves the
 *   Pokémon a little calmer about the vet.
 * - **Consent.** A held Pokémon is seen with its custodian present, or by a vet
 *   who is its custodian. A wild Pokémon may be given emergency care, which is
 *   recorded as such.
 * - **Rehabilitation** moves through stages read from the body: rest while
 *   conditions are serious, conditioning sessions once they ease, and ready
 *   when healed and conditioned; an examination then clears it.
 * - **Records are private** to the custodian and the vets of the clinic that
 *   made them.
 *
 * Nothing here runs on a timer; stages and fitness are read from the body when
 * asked. */
import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

export interface Clinic { readonly locationId: EntityId; readonly name: string; readonly vetIds: readonly EntityId[] }
export interface Exam {
  readonly at: SimulationTime;
  readonly clinicId: EntityId;
  readonly vetId: EntityId;
  readonly consent: "custodian" | "emergency";
  readonly findings: readonly { readonly conditionId: string; readonly name: string; readonly kind: string; readonly severity: number }[];
  readonly vitals: { readonly health: number; readonly nutrition: number; readonly hydration: number; readonly fatigue: number; readonly welfare: number };
  readonly plan: readonly string[];
  readonly fit: boolean;
  readonly unfitBecause: readonly string[];
}
export interface Treatment { readonly at: SimulationTime; readonly clinicId: EntityId; readonly vetId: EntityId; readonly consent: "custodian" | "emergency"; readonly kind: "condition" | "fluids" | "nutrition" | "conditioning"; readonly detail: string }
export interface Rehabilitation { readonly startedAt: SimulationTime; readonly goal: "return" | "release"; readonly sessions: number; readonly clearedAt: SimulationTime | null }
interface Chart { readonly pokemonId: EntityId; readonly exams: readonly Exam[]; readonly treatments: readonly Treatment[]; readonly rehabilitation: Rehabilitation | null }
export interface MedicineSnapshot { readonly clinics: readonly Clinic[]; readonly charts: readonly Chart[] }

type MedicineWorld = Pick<WorldState, "entities" | "getTime" | "optionalModule">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const SESSIONS = 3;

export class MedicineSystem {
  private clinics = new Map<EntityId, Clinic>();
  private charts = new Map<EntityId, Chart>();

  constructor(private readonly world: MedicineWorld) {}

  registerClinic(locationId: EntityId, o: { name: string; vetIds: readonly EntityId[] }): Clinic {
    const place = this.world.entities.get(locationId);
    if (place?.type !== EntityType.LOCATION || this.clinics.has(locationId) || typeof o.name !== "string" || !o.name.trim() || !Array.isArray(o.vetIds) || !o.vetIds.length ||
      o.vetIds.some(v => this.world.entities.get(v)?.type !== EntityType.HUMAN) || new Set(o.vetIds).size !== o.vetIds.length)
      throw new Error("A clinic is a place with at least one veterinarian.");
    const c: Clinic = { locationId, name: o.name, vetIds: [...o.vetIds] };
    this.clinics.set(locationId, c);
    return structuredClone(c);
  }

  // ---------------------------------------------------------------- care

  examine(pokemonId: EntityId, o: { vetId: EntityId }): Exam {
    const { clinic, consent } = this.visit(pokemonId, o.vetId);
    const s = this.physiology().state(pokemonId), welfare = this.world.optionalModule("welfare")?.assess(pokemonId);
    const findings = s.conditions.map(c => ({ conditionId: c.id, name: c.name, kind: c.kind, severity: Math.round(c.severity) }));
    const plan = [
      ...findings.filter(f => f.severity >= 10).map(f => `Treat ${f.name.toLowerCase()} (${f.conditionId}).`),
      ...(s.hydration < 40 ? ["Give fluids."] : []), ...(s.nutrition < 40 ? ["Nutrition support."] : []),
      ...(findings.some(f => f.severity >= 30) || s.health < 60 ? ["Rest; begin rehabilitation."] : []),
      ...(s.fatigue >= 50 ? ["Rest before any exertion."] : [])
    ];
    const unfitBecause = this.unfit(pokemonId);
    const exam: Exam = { at: this.world.getTime(), clinicId: clinic.locationId, vetId: o.vetId, consent, findings,
      vitals: { health: s.health, nutrition: Math.round(s.nutrition), hydration: Math.round(s.hydration), fatigue: Math.round(s.fatigue), welfare: welfare?.score ?? 100 },
      plan, fit: !unfitBecause.length, unfitBecause };
    const chart = this.chart(pokemonId), rehab = chart.rehabilitation;
    this.charts.set(pokemonId, { ...chart, exams: [...chart.exams, exam],
      rehabilitation: rehab && exam.fit && rehab.clearedAt === null && this.stage(pokemonId) === "ready" ? { ...rehab, clearedAt: exam.at } : rehab });
    this.handled(pokemonId, o.vetId);
    return structuredClone(exam);
  }

  treat(pokemonId: EntityId, o: { vetId: EntityId; conditionId: string }): Treatment {
    const v = this.visit(pokemonId, o.vetId), c = this.physiology().state(pokemonId).conditions.find(x => x.id === o.conditionId);
    if (!c) throw new Error("No such condition to treat.");
    this.physiology().treat(pokemonId, o.conditionId);
    return this.log(pokemonId, v, o.vetId, "condition", `Treated ${c.name.toLowerCase()} (${c.id}).`);
  }

  giveFluids(pokemonId: EntityId, o: { vetId: EntityId }): Treatment {
    const v = this.visit(pokemonId, o.vetId);
    this.physiology().water(pokemonId);
    return this.log(pokemonId, v, o.vetId, "fluids", "Fluids given.");
  }

  /** Feed a ration of its own diet. */
  nutritionSupport(pokemonId: EntityId, o: { vetId: EntityId }): Treatment {
    const v = this.visit(pokemonId, o.vetId), species = this.physiology().state(pokemonId).speciesId;
    const food = this.world.optionalModule("ecology")?.getSpeciesProfile(species)?.diet[0] ?? this.world.optionalModule("cognition")?.getSpecies(species)?.diet[0];
    if (!food || !this.physiology().feed(pokemonId, food, 2).accepted) throw new Error("No suitable ration.");
    return this.log(pokemonId, v, o.vetId, "nutrition", `Two portions of ${food}.`);
  }

  // ---------------------------------------------------------------- rehabilitation

  startRehabilitation(pokemonId: EntityId, o: { vetId: EntityId; goal: "return" | "release" }): Rehabilitation {
    this.visit(pokemonId, o.vetId);
    if (!["return", "release"].includes(o.goal)) throw new Error("Invalid goal.");
    const chart = this.chart(pokemonId);
    if (chart.rehabilitation && chart.rehabilitation.clearedAt === null) throw new Error("Already in rehabilitation.");
    const r: Rehabilitation = { startedAt: this.world.getTime(), goal: o.goal, sessions: 0, clearedAt: null };
    this.charts.set(pokemonId, { ...chart, rehabilitation: r });
    this.physiology().setActivity(pokemonId, "resting");
    return structuredClone(r);
  }

  /** Where rehabilitation stands, read from the body. */
  stage(pokemonId: EntityId): "none" | "rest" | "conditioning" | "ready" | "cleared" {
    const r = this.charts.get(pokemonId)?.rehabilitation;
    if (!r) return "none";
    if (r.clearedAt !== null) return "cleared";
    const s = this.physiology().state(pokemonId);
    if (s.health < 60 || s.conditions.some(c => c.severity >= 30)) return "rest";
    return s.conditions.length || r.sessions < SESSIONS ? "conditioning" : "ready";
  }

  /** A graded exercise session, only once rest has done its work. The body may refuse it. */
  conditioning(pokemonId: EntityId, o: { vetId: EntityId }): { done: boolean; reasons: string[] } {
    const v = this.visit(pokemonId, o.vetId), stage = this.stage(pokemonId);
    if (stage !== "conditioning") return { done: false, reasons: [stage === "rest" ? "Still needs rest." : "Not in conditioning."] };
    const effort = this.physiology().exert(pokemonId, { intensity: 1, durationMinutes: 30 });
    if (effort.status === "refused") return { done: false, reasons: [...effort.reasons] };
    this.physiology().setActivity(pokemonId, "resting");
    const chart = this.chart(pokemonId);
    this.charts.set(pokemonId, { ...chart, rehabilitation: { ...chart.rehabilitation!, sessions: chart.rehabilitation!.sessions + 1 } });
    this.log(pokemonId, v, o.vetId, "conditioning", `Session ${chart.rehabilitation!.sessions + 1}.`);
    return { done: true, reasons: [] };
  }

  // ---------------------------------------------------------------- reading

  /** Why it would not be fit for competition or release now; empty if fit. */
  unfit(pokemonId: EntityId): string[] {
    const s = this.physiology().state(pokemonId), out: string[] = [];
    if (s.conditions.some(c => c.severity >= 20)) out.push("An unhealed condition.");
    if (s.health < 80) out.push("Health below 80.");
    if (s.nutrition < 40 || s.hydration < 40) out.push("Underfed or dehydrated.");
    if (this.world.optionalModule("welfare")?.assess(pokemonId).status === "critical") out.push("Welfare is critical.");
    if (this.world.optionalModule("evolution")?.isTransforming(pokemonId)) out.push("Transforming.");
    return out;
  }

  /** The most recent examination that found it fit. */
  lastClearance(pokemonId: EntityId): SimulationTime | null {
    return [...(this.charts.get(pokemonId)?.exams ?? [])].reverse().find(e => e.fit)?.at ?? null;
  }

  /** The chart, for its custodian or a vet of a clinic that saw it. */
  records(pokemonId: EntityId, requesterId: EntityId): { exams: Exam[]; treatments: Treatment[]; rehabilitation: Rehabilitation | null } {
    const chart = this.charts.get(pokemonId), custodian = this.world.optionalModule("welfare")?.custody(pokemonId).custodianId;
    const seenBy = new Set([...(chart?.exams ?? []), ...(chart?.treatments ?? [])].flatMap(x => this.clinics.get(x.clinicId)?.vetIds ?? []));
    if (requesterId !== custodian && !seenBy.has(requesterId)) throw new Error("Medical records are private.");
    return structuredClone({ exams: [...(chart?.exams ?? [])], treatments: [...(chart?.treatments ?? [])], rehabilitation: chart?.rehabilitation ?? null });
  }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean {
    return !this.clinics.size && !this.charts.size;
  }

  exportSnapshot(): MedicineSnapshot {
    return structuredClone({ clinics: [...this.clinics.values()], charts: [...this.charts.values()] });
  }

  restore(s: unknown): void {
    if (!object(s) || !Array.isArray(s.clinics) || !Array.isArray(s.charts)) throw new Error("Invalid saved medicine.");
    const clinics = new Map<EntityId, Clinic>(), charts = new Map<EntityId, Chart>();
    for (const c of s.clinics as Clinic[]) {
      if (!object(c) || clinics.has(c.locationId) || this.world.entities.get(c.locationId)?.type !== EntityType.LOCATION || !Array.isArray(c.vetIds)) throw new Error("Invalid saved clinic.");
      clinics.set(c.locationId, structuredClone(c));
    }
    for (const c of s.charts as Chart[]) {
      if (!object(c) || charts.has(c.pokemonId) || this.world.entities.get(c.pokemonId)?.type !== EntityType.POKEMON || !Array.isArray(c.exams) || !Array.isArray(c.treatments)) throw new Error("Invalid saved chart.");
      charts.set(c.pokemonId, structuredClone(c));
    }
    this.clinics = clinics; this.charts = charts;
  }

  // ---------------------------------------------------------------- helpers

  /** The vet, the Pokémon and, for a held Pokémon, its custodian must be at the clinic. */
  private visit(pokemonId: EntityId, vetId: EntityId): { clinic: Clinic; consent: "custodian" | "emergency" } {
    const me = this.world.entities.get(pokemonId), vet = this.world.entities.get(vetId), clinic = me?.locationId ? this.clinics.get(me.locationId) : undefined;
    if (me?.status !== EntityStatus.ACTIVE || !this.physiology().hasBody(pokemonId) || !clinic || !clinic.vetIds.includes(vetId) || vet?.locationId !== clinic.locationId || vet.status !== EntityStatus.ACTIVE)
      throw new Error("The Pokémon must be at a clinic with one of its vets.");
    const custody = this.world.optionalModule("welfare")?.custody(pokemonId);
    if (custody?.status === "held") {
      const custodian = this.world.entities.get(custody.custodianId!);
      if (custody.custodianId !== vetId && custodian?.locationId !== clinic.locationId) throw new Error("Its custodian must be present to consent.");
      return { clinic, consent: "custodian" };
    }
    return { clinic, consent: "emergency" };
  }

  private log(pokemonId: EntityId, v: { clinic: Clinic; consent: "custodian" | "emergency" }, vetId: EntityId, kind: Treatment["kind"], detail: string): Treatment {
    const t: Treatment = { at: this.world.getTime(), clinicId: v.clinic.locationId, vetId, consent: v.consent, kind, detail };
    const chart = this.chart(pokemonId);
    this.charts.set(pokemonId, { ...chart, treatments: [...chart.treatments, t] });
    this.handled(pokemonId, vetId);
    return structuredClone(t);
  }

  /** Gentle handling: it remembers the vet a little more kindly. */
  private handled(pokemonId: EntityId, vetId: EntityId): void {
    const mind = this.world.optionalModule("cognition");
    if (mind?.getMind(pokemonId)) mind.impress(pokemonId, { aboutId: vetId, at: this.world.getTime(), kind: "calmed", valence: 3, sourceRef: `clinic:${this.world.getTime()}` });
  }

  private chart(pokemonId: EntityId): Chart {
    return this.charts.get(pokemonId) ?? { pokemonId, exams: [], treatments: [], rehabilitation: null };
  }

  private physiology() {
    const p = this.world.optionalModule("physiology");
    if (!p) throw new Error("Medicine needs the physiology module.");
    return p;
  }
}
