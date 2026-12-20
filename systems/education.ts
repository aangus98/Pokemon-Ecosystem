/** Phase II.8.1 — education and credentials.
 *
 * - **Skills grow from what a person actually does.** Practice builds hands-on
 *   ability; study builds understanding; time with a qualified mentor builds
 *   both. Each has diminishing returns, set by the skill's difficulty, and
 *   proficiency weighs practice above theory: study alone tops out at 30, and
 *   practice alone at 70.
 * - **Time is real.** Nobody logs more than 16 hours of learning in a day.
 * - **Mentors must know the skill**, at proficiency 60 or more, and be with the
 *   learner.
 * - **Competency checks.** A qualified assessor, who is not the candidate,
 *   sets a task of some difficulty. The result follows the candidate's
 *   proficiency, with a little seeded variation. A failed check cannot be
 *   retaken for seven days.
 * - **Qualifications have clear requirements.** These are prerequisite
 *   qualifications, minimum proficiencies, passed checks at a set difficulty
 *   and supervised hours. A credential is issued only when every requirement
 *   is met, only by a registrar for that qualification or by a holder of it,
 *   and it carries the evidence that met each requirement. Credentials can be
 *   verified and revoked.
 * - **Authored background.** Expertise a scenario gives a character before play
 *   is recorded as such, never as achievements made in play.
 *
 * Skills and qualifications in `data/education.json` are original design. */
import educationData from "../data/education.json" with { type: "json" };
import { TIME } from "../engine/clock.js";
import { EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

export interface SkillSpec { readonly id: string; readonly name: string; readonly difficulty: number }
export interface Qualification {
  readonly id: string;
  readonly name: string;
  readonly prerequisites: readonly string[];
  readonly skills: Readonly<Record<string, number>>;
  readonly assessments: readonly { readonly skillId: string; readonly difficulty: number }[];
  readonly supervisedHours: Readonly<Record<string, number>>;
}
export type LearningKind = "practice" | "study" | "mentored" | "background";
export interface LearningEntry { readonly at: SimulationTime; readonly personId: EntityId; readonly skillId: string; readonly kind: LearningKind; readonly hours: number; readonly mentorId?: EntityId; readonly note?: string }
export interface Assessment {
  readonly id: string;
  readonly at: SimulationTime;
  readonly candidateId: EntityId;
  readonly assessorId: EntityId;
  readonly skillId: string;
  readonly difficulty: number;
  readonly proficiency: number;
  readonly score: number;
  readonly passed: boolean;
}
export interface Credential {
  readonly id: string;
  readonly qualificationId: string;
  readonly holderId: EntityId;
  readonly issuerId: EntityId;
  readonly issuedAt: SimulationTime;
  readonly evidence: readonly string[];
  readonly revoked: { readonly at: SimulationTime; readonly reason: string } | null;
}
export interface Progress { readonly qualificationId: string; readonly met: boolean; readonly requirements: readonly { readonly requirement: string; readonly met: boolean; readonly evidence: string }[] }
export interface EducationSnapshot { readonly log: readonly LearningEntry[]; readonly assessments: readonly Assessment[]; readonly credentials: readonly Credential[]; readonly registrars: readonly { personId: EntityId; qualificationId: string }[] }

const DATA = educationData as unknown as { skills: SkillSpec[]; qualifications: Qualification[] };
const SKILLS = new Map(DATA.skills.map(s => [s.id, s]));
const QUALIFICATIONS = new Map(DATA.qualifications.map(q => [q.id, q]));
const DAILY_HOURS = 16, MENTOR = 60, RETAKE = 7 * TIME.DAY;
type EducationWorld = Pick<WorldState, "entities" | "getTime" | "getCurrentDate" | "random">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export class EducationSystem {
  private log: LearningEntry[] = [];
  private assessments: Assessment[] = [];
  private credentials: Credential[] = [];
  private registrars: { personId: EntityId; qualificationId: string }[] = [];

  constructor(private readonly world: EducationWorld) {}

  skills(): SkillSpec[] { return structuredClone(DATA.skills); }
  qualification(id: string): Qualification | undefined { return structuredClone(QUALIFICATIONS.get(id)); }

  // ---------------------------------------------------------------- learning

  practise(personId: EntityId, skillId: string, hours: number, note?: string): number {
    return this.learn({ personId, skillId, kind: "practice", hours, ...(note && { note }) });
  }

  study(personId: EntityId, skillId: string, hours: number, note?: string): number {
    return this.learn({ personId, skillId, kind: "study", hours, ...(note && { note }) });
  }

  /** Supervised learning. The mentor must know the skill well and be with the learner. */
  mentor(o: { mentorId: EntityId; learnerId: EntityId; skillId: string; hours: number }): number {
    const m = this.world.entities.get(o.mentorId), l = this.world.entities.get(o.learnerId);
    if (o.mentorId === o.learnerId || m?.type !== EntityType.HUMAN || !m.locationId || m.locationId !== l?.locationId) throw new Error("A mentor must be another person, there with the learner.");
    if (this.proficiency(o.mentorId, o.skillId) < MENTOR) throw new Error(`A mentor needs proficiency ${MENTOR} in the skill.`);
    return this.learn({ personId: o.learnerId, skillId: o.skillId, kind: "mentored", hours: o.hours, mentorId: o.mentorId });
  }

  /** Expertise an authored character already has when play begins. Recorded as background, not achievement. */
  background(personId: EntityId, skillId: string, o: { practiceHours: number; studyHours: number; note: string }): number {
    if (this.log.some(e => e.personId === personId && e.kind !== "background") || typeof o.note !== "string" || !o.note.trim()) throw new Error("Background is set before play, with a note of where it comes from.");
    this.require(personId, skillId);
    for (const [kind, hours] of [["practice", o.practiceHours], ["study", o.studyHours]] as const) {
      if (!(Number.isFinite(hours) && hours >= 0 && hours <= 20_000)) throw new Error("Invalid background hours.");
      if (hours) this.log.push({ at: this.world.getTime(), personId, skillId, kind: "background", hours, note: `${kind}: ${o.note}` });
    }
    return this.proficiency(personId, skillId);
  }

  // ---------------------------------------------------------------- what someone knows

  /** 0–100, from everything they have done, studied and been taught. */
  proficiency(personId: EntityId, skillId: string): number {
    const { theory, practical } = this.levels(personId, skillId);
    return Math.round(0.3 * theory + 0.7 * practical);
  }

  hours(personId: EntityId, skillId: string): Record<LearningKind, number> {
    const out: Record<LearningKind, number> = { practice: 0, study: 0, mentored: 0, background: 0 };
    for (const e of this.log) if (e.personId === personId && e.skillId === skillId) out[e.kind] += e.hours;
    return out;
  }

  history(personId: EntityId): LearningEntry[] {
    return structuredClone(this.log.filter(e => e.personId === personId));
  }

  // ---------------------------------------------------------------- competency checks

  assess(o: { candidateId: EntityId; assessorId: EntityId; skillId: string; difficulty: number }): Assessment {
    this.require(o.candidateId, o.skillId);
    if (!Number.isInteger(o.difficulty) || o.difficulty < 10 || o.difficulty > 100) throw new Error("Difficulty is 10 to 100.");
    if (o.assessorId === o.candidateId || this.world.entities.get(o.assessorId)?.type !== EntityType.HUMAN || this.proficiency(o.assessorId, o.skillId) < Math.max(MENTOR, o.difficulty))
      throw new Error("The assessor must be someone else who has mastered the skill to that level.");
    const now = this.world.getTime(), lastFail = [...this.assessments].reverse().find(a => a.candidateId === o.candidateId && a.skillId === o.skillId && !a.passed);
    if (lastFail && now - lastFail.at < RETAKE && !this.assessments.some(a => a.candidateId === o.candidateId && a.skillId === o.skillId && a.passed && a.at > lastFail.at))
      throw new Error("A failed check can be retaken after seven days.");
    const n = this.assessments.length + 1, proficiency = this.proficiency(o.candidateId, o.skillId);
    const score = proficiency + (hash(`${this.world.random.getSeed()}:assessment:${n}:${o.skillId}`) % 21) - 10;
    const a: Assessment = { id: `assessment-${String(n).padStart(5, "0")}`, at: now, candidateId: o.candidateId, assessorId: o.assessorId, skillId: o.skillId, difficulty: o.difficulty, proficiency, score, passed: score >= o.difficulty };
    this.assessments.push(a);
    return structuredClone(a);
  }

  assessmentsOf(personId: EntityId): Assessment[] {
    return structuredClone(this.assessments.filter(a => a.candidateId === personId));
  }

  // ---------------------------------------------------------------- qualifications

  /** How far someone is from a qualification, requirement by requirement, with the evidence. */
  progress(personId: EntityId, qualificationId: string): Progress {
    const q = QUALIFICATIONS.get(qualificationId);
    if (!q) throw new Error("No such qualification.");
    const reqs: { requirement: string; met: boolean; evidence: string }[] = [];
    for (const pre of q.prerequisites) {
      const c = this.held(personId, pre);
      reqs.push({ requirement: `Holds ${QUALIFICATIONS.get(pre)!.name}`, met: !!c, evidence: c ? `credential:${c.id}` : "none" });
    }
    for (const [skillId, min] of Object.entries(q.skills)) {
      const p = this.proficiency(personId, skillId);
      reqs.push({ requirement: `${SKILLS.get(skillId)!.name} ${min}`, met: p >= min, evidence: `proficiency:${skillId}:${p}` });
    }
    for (const need of q.assessments) {
      const a = [...this.assessments].reverse().find(x => x.candidateId === personId && x.skillId === need.skillId && x.passed && x.difficulty >= need.difficulty);
      reqs.push({ requirement: `Passed ${SKILLS.get(need.skillId)!.name} check at ${need.difficulty}`, met: !!a, evidence: a ? `assessment:${a.id}` : "none" });
    }
    for (const [skillId, min] of Object.entries(q.supervisedHours)) {
      const h = this.hours(personId, skillId).mentored;
      reqs.push({ requirement: `${min} supervised hours of ${SKILLS.get(skillId)!.name}`, met: h >= min, evidence: `supervised:${skillId}:${h}` });
    }
    return { qualificationId, met: reqs.every(r => r.met), requirements: reqs };
  }

  /** Let someone issue a qualification on behalf of the body that grants it. */
  appointRegistrar(personId: EntityId, qualificationId: string): void {
    if (this.world.entities.get(personId)?.type !== EntityType.HUMAN || !QUALIFICATIONS.has(qualificationId)) throw new Error("Invalid registrar.");
    if (!this.registrars.some(r => r.personId === personId && r.qualificationId === qualificationId)) this.registrars.push({ personId, qualificationId });
  }

  /** Issue a credential only when every requirement is met, citing the evidence for each. */
  award(personId: EntityId, qualificationId: string, issuerId: EntityId): Credential {
    if (this.world.entities.get(personId)?.type !== EntityType.HUMAN) throw new Error("Only a person can hold a credential.");
    if (this.held(personId, qualificationId)) throw new Error("Already holds it.");
    if (issuerId === personId || (!this.registrars.some(r => r.personId === issuerId && r.qualificationId === qualificationId) && !this.held(issuerId, qualificationId)))
      throw new Error("Only a registrar or another holder can issue it.");
    const p = this.progress(personId, qualificationId);
    if (!p.met) throw new Error(`Requirements not met: ${p.requirements.filter(r => !r.met).map(r => r.requirement).join("; ")}.`);
    const c: Credential = { id: `credential-${String(this.credentials.length + 1).padStart(5, "0")}`, qualificationId, holderId: personId, issuerId, issuedAt: this.world.getTime(),
      evidence: p.requirements.map(r => r.evidence), revoked: null };
    this.credentials.push(c);
    return structuredClone(c);
  }

  revoke(credentialId: string, reason: string): Credential {
    const i = this.credentials.findIndex(c => c.id === credentialId);
    if (i < 0 || this.credentials[i]!.revoked || typeof reason !== "string" || !reason.trim()) throw new Error("Invalid revocation.");
    this.credentials[i] = { ...this.credentials[i]!, revoked: { at: this.world.getTime(), reason } };
    return structuredClone(this.credentials[i]!);
  }

  /** Is it genuine and current, and what does it rest on? */
  verify(credentialId: string): { valid: boolean; credential: Credential | null; assessments: Assessment[] } {
    const c = this.credentials.find(x => x.id === credentialId);
    if (!c) return { valid: false, credential: null, assessments: [] };
    const ids = new Set(c.evidence.filter(e => e.startsWith("assessment:")).map(e => e.slice("assessment:".length)));
    return structuredClone({ valid: !c.revoked, credential: c, assessments: this.assessments.filter(a => ids.has(a.id)) });
  }

  credentialsOf(personId: EntityId): Credential[] {
    return structuredClone(this.credentials.filter(c => c.holderId === personId));
  }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean { return !this.log.length && !this.assessments.length && !this.credentials.length && !this.registrars.length; }

  exportSnapshot(): EducationSnapshot {
    return structuredClone({ log: this.log, assessments: this.assessments, credentials: this.credentials, registrars: this.registrars });
  }

  restore(s: unknown): void {
    if (!object(s) || ![s.log, s.assessments, s.credentials, s.registrars].every(Array.isArray)) throw new Error("Invalid saved education.");
    for (const e of s.log as LearningEntry[]) if (!object(e) || !SKILLS.has(e.skillId) || !(e.hours > 0) || !["practice", "study", "mentored", "background"].includes(e.kind)) throw new Error("Invalid saved learning.");
    for (const c of s.credentials as Credential[]) if (!object(c) || !QUALIFICATIONS.has(c.qualificationId) || !Array.isArray(c.evidence)) throw new Error("Invalid saved credential.");
    this.log = structuredClone(s.log as LearningEntry[]);
    this.assessments = structuredClone(s.assessments as Assessment[]);
    this.credentials = structuredClone(s.credentials as Credential[]);
    this.registrars = structuredClone(s.registrars as { personId: EntityId; qualificationId: string }[]);
  }

  // ---------------------------------------------------------------- helpers

  /** Why a session of study or practice could not be recorded now, or null if it could (III.2.1). */
  learningBlocker(personId: EntityId, skillId: string, hours: number): string | null {
    if (this.world.entities.get(personId)?.type !== EntityType.HUMAN) return "Only people learn here.";
    if (!SKILLS.has(skillId)) return "No such skill.";
    if (!(Number.isFinite(hours) && hours > 0 && hours <= 12)) return "A session is up to 12 hours.";
    const day = Math.floor(this.world.getCurrentDate().getTime() / 1000 / TIME.DAY), now = this.world.getTime();
    const today = this.log.filter(x => x.personId === personId && x.kind !== "background" &&
      Math.floor((this.world.getCurrentDate().getTime() / 1000 - (now - x.at)) / TIME.DAY) === day).reduce((a, x) => a + x.hours, 0);
    return today + hours > DAILY_HOURS ? `No more than ${DAILY_HOURS} hours of learning in a day.` : null;
  }

  private learn(e: Omit<LearningEntry, "at">): number {
    const blocker = this.learningBlocker(e.personId, e.skillId, e.hours);
    if (blocker) throw new Error(blocker);
    this.log.push({ at: this.world.getTime(), ...e });
    return this.proficiency(e.personId, e.skillId);
  }

  private levels(personId: EntityId, skillId: string): { theory: number; practical: number } {
    const k = SKILLS.get(skillId)?.difficulty;
    if (!k) throw new Error("No such skill.");
    let T = 0, P = 0;
    for (const e of this.log) {
      if (e.personId !== personId || e.skillId !== skillId) continue;
      if (e.kind === "study") T += e.hours;
      else if (e.kind === "practice") P += e.hours;
      else if (e.kind === "mentored") { T += e.hours / 2; P += e.hours; }
      else if (e.note?.startsWith("study")) T += e.hours;
      else P += e.hours;
    }
    const level = (x: number) => 100 * (1 - Math.exp(-x / k));
    return { theory: level(T), practical: level(P) };
  }

  private held(personId: EntityId, qualificationId: string): Credential | undefined {
    return this.credentials.find(c => c.holderId === personId && c.qualificationId === qualificationId && !c.revoked);
  }

  private require(personId: EntityId, skillId: string): void {
    if (this.world.entities.get(personId)?.type !== EntityType.HUMAN) throw new Error("Only people learn here.");
    if (!SKILLS.has(skillId)) throw new Error("No such skill.");
  }
}
