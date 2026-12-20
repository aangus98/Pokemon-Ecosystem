/** Phase II.8.2 — careers and employment.
 *
 * - **Employers and positions.** An employer posts positions with a title, a
 *   level, requirements (credentials from II.8.1 and minimum skills), a weekly
 *   wage and hours, and the skills the work uses.
 * - **Applications** are screened against the requirements, with reasons. A
 *   shortlisted applicant can be made an offer, which they are free to accept
 *   or decline.
 * - **Contracts** record the terms. Weekly contracted hours across all of a
 *   person's jobs are limited to 60.
 * - **Work** is logged against a contract, at most 12 hours a day. It counts
 *   as practice in the skills the job uses, so working builds skill.
 * - **Wages** are paid weekly from the employer's own funds, never created
 *   from nothing. Pay is the full wage for at least 80% of contracted hours,
 *   and pro rata below that. If the employer cannot pay, the wage is owed as
 *   arrears and settled first on a later payday.
 * - **Advancement** needs the new position's requirements and a record of at
 *   least eight good weeks (80% or more of hours) in the current role.
 * - **Leaving.** Anyone may resign, with notice; a career change is always
 *   voluntary. An employer must give a reason to dismiss.
 * - `career(person)` is the history of every role, with dates, earnings and
 *   how each ended. */
import { TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

const TICK = "careers.day";
const MAX_WEEKLY = 60, MAX_DAILY = 12, GOOD = 0.8, GOOD_WEEKS = 8;

export interface Employer { readonly employerId: EntityId; readonly name: string; readonly payerId: EntityId; readonly managers: readonly EntityId[] }
export interface Position {
  readonly id: string;
  readonly employerId: EntityId;
  readonly title: string;
  readonly level: number;
  readonly requirements: { readonly credentials: readonly string[]; readonly skills: Readonly<Record<string, number>> };
  readonly wagePerWeek: number;
  readonly hoursPerWeek: number;
  readonly duties: readonly string[];
  readonly open: boolean;
}
export interface Application { readonly id: string; readonly positionId: string; readonly applicantId: EntityId; readonly at: SimulationTime; readonly status: "shortlisted" | "rejected" | "offered" | "accepted" | "declined"; readonly reasons: readonly string[]; readonly contractId: string | null }
export interface Week { readonly endedAt: SimulationTime; readonly worked: number; readonly due: number; readonly paid: number; readonly good: boolean }
export interface Contract {
  readonly id: string;
  readonly employeeId: EntityId;
  readonly employerId: EntityId;
  readonly positionId: string;
  readonly title: string;
  readonly wagePerWeek: number;
  readonly hoursPerWeek: number;
  readonly startedAt: SimulationTime;
  readonly weekStartedAt: SimulationTime;
  readonly workedThisWeek: number;
  readonly workLog: readonly { readonly at: SimulationTime; readonly hours: number }[];
  readonly weeks: readonly Week[];
  readonly arrears: number;
  readonly status: "active" | "ending" | "ended";
  readonly endsAt: SimulationTime | null;
  readonly endReason: string | null;
}
export interface CareersSnapshot { readonly employers: readonly Employer[]; readonly positions: readonly Position[]; readonly applications: readonly Application[]; readonly contracts: readonly Contract[] }

type CareersWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule">;
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const text = (x: unknown) => typeof x === "string" && x.trim().length > 0 && x.length <= 200;

export class CareersSystem {
  private employers = new Map<EntityId, Employer>();
  private positions = new Map<string, Position>();
  private applications: Application[] = [];
  private contracts: Contract[] = [];

  constructor(private readonly world: CareersWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  // ---------------------------------------------------------------- employers and positions

  registerEmployer(employerId: EntityId, o: { name: string; payerId: EntityId; managers: readonly EntityId[] }): Employer {
    const e = this.world.entities.get(employerId);
    if (!e || this.employers.has(employerId) || !text(o.name) || this.world.entities.get(o.payerId)?.type !== EntityType.HUMAN || !Array.isArray(o.managers) || !o.managers.length ||
      o.managers.some(m => this.world.entities.get(m)?.type !== EntityType.HUMAN)) throw new Error("An employer needs a name, someone who pays, and managers.");
    const x: Employer = { employerId, name: o.name, payerId: o.payerId, managers: [...o.managers] };
    this.employers.set(employerId, x);
    this.schedule();
    return structuredClone(x);
  }

  postPosition(p: Omit<Position, "open">): Position {
    const edu = this.world.optionalModule("education");
    if (!object(p) || !text(p.id) || this.positions.has(p.id) || !this.employers.has(p.employerId) || !text(p.title) || !Number.isInteger(p.level) || p.level < 1 ||
      !Number.isSafeInteger(p.wagePerWeek) || p.wagePerWeek <= 0 || !Number.isInteger(p.hoursPerWeek) || p.hoursPerWeek < 1 || p.hoursPerWeek > MAX_WEEKLY ||
      !object(p.requirements) || !Array.isArray(p.requirements.credentials) || p.requirements.credentials.some(c => !edu?.qualification(c)) ||
      !object(p.requirements.skills) || !Array.isArray(p.duties) || [...p.duties, ...Object.keys(p.requirements.skills)].some(s => !edu?.skills().some(k => k.id === s)))
      throw new Error("Invalid position.");
    const x: Position = { ...structuredClone(p), open: true };
    this.positions.set(p.id, x);
    return structuredClone(x);
  }

  closePosition(positionId: string): void {
    const p = this.require(positionId);
    this.positions.set(positionId, { ...p, open: false });
  }

  // ---------------------------------------------------------------- hiring

  /** Whether someone meets a position's requirements, and what is missing. */
  meets(personId: EntityId, positionId: string): string[] {
    const p = this.require(positionId), edu = this.world.optionalModule("education")!, out: string[] = [];
    const held = new Set(edu.credentialsOf(personId).filter(c => !c.revoked).map(c => c.qualificationId));
    for (const c of p.requirements.credentials) if (!held.has(c)) out.push(`Requires ${edu.qualification(c)!.name}.`);
    for (const [s, min] of Object.entries(p.requirements.skills)) { const have = edu.proficiency(personId, s); if (have < min) out.push(`Requires ${s} ${min} (has ${have}).`); }
    return out;
  }

  apply(positionId: string, applicantId: EntityId): Application {
    const p = this.require(positionId);
    if (this.world.entities.get(applicantId)?.type !== EntityType.HUMAN) throw new Error("Only a person can apply.");
    if (this.applications.some(a => a.positionId === positionId && a.applicantId === applicantId && ["shortlisted", "offered"].includes(a.status))) throw new Error("Already applied.");
    const reasons = p.open ? this.meets(applicantId, positionId) : ["The position is closed."];
    const a: Application = { id: `application-${String(this.applications.length + 1).padStart(5, "0")}`, positionId, applicantId, at: this.world.getTime(),
      status: reasons.length ? "rejected" : "shortlisted", reasons, contractId: null };
    this.applications.push(a);
    return structuredClone(a);
  }

  /** A manager offers the job on the position's terms. */
  offer(applicationId: string, managerId: EntityId): Application {
    const a = this.application(applicationId), p = this.require(a.positionId);
    if (a.status !== "shortlisted" || !this.employers.get(p.employerId)!.managers.includes(managerId)) throw new Error("Only a manager can offer a shortlisted applicant the job.");
    return this.setApplication(applicationId, { status: "offered" });
  }

  /** The applicant decides. Accepting starts the contract; nobody is made to take a job. */
  respond(applicationId: string, applicantId: EntityId, accept: boolean): { application: Application; contract: Contract | null } {
    const a = this.application(applicationId), p = this.require(a.positionId);
    if (a.status !== "offered" || a.applicantId !== applicantId) throw new Error("No offer to answer.");
    if (!accept) return { application: this.setApplication(applicationId, { status: "declined" }), contract: null };
    if (this.weeklyHours(applicantId) + p.hoursPerWeek > MAX_WEEKLY) throw new Error(`That would be more than ${MAX_WEEKLY} contracted hours a week.`);
    const c = this.startContract(applicantId, p);
    this.closePosition(p.id);
    return { application: this.setApplication(applicationId, { status: "accepted", contractId: c.id }), contract: c };
  }

  // ---------------------------------------------------------------- work and pay

  /** Hours worked today. Work practises the skills the job uses. */
  logWork(contractId: string, hours: number): Contract {
    const c = this.contract(contractId), now = this.world.getTime();
    if (c.status === "ended" || !(Number.isFinite(hours) && hours > 0)) throw new Error("Invalid work.");
    const today = c.workLog.filter(w => this.dayOf(w.at) === this.dayOf(now)).reduce((s, w) => s + w.hours, 0);
    if (today + hours > MAX_DAILY) throw new Error(`No more than ${MAX_DAILY} hours of work in a day.`);
    const edu = this.world.optionalModule("education"), duties = this.require(c.positionId).duties;
    if (edu) for (const skill of duties) {
      try { edu.practise(c.employeeId, skill, Math.min(12, hours / duties.length), `Work as ${c.title}`); } catch { /* the day's learning is full; the work still counts */ }
    }
    return this.setContract(contractId, { workedThisWeek: c.workedThisWeek + hours, workLog: [...c.workLog, { at: now, hours }].slice(-200) });
  }

  // ---------------------------------------------------------------- advancement and leaving

  /** Move to a higher position at the same employer, on merit. */
  promote(contractId: string, toPositionId: string, managerId: EntityId): Contract {
    const c = this.contract(contractId), to = this.require(toPositionId), from = this.require(c.positionId);
    if (c.status !== "active" || to.employerId !== c.employerId || to.level <= from.level || !to.open || !this.employers.get(c.employerId)!.managers.includes(managerId))
      throw new Error("A manager can promote to an open, higher position at the same employer.");
    const missing = this.meets(c.employeeId, toPositionId), good = this.goodWeeks(c);
    if (good < GOOD_WEEKS) missing.push(`Needs ${GOOD_WEEKS} good weeks in the current role (has ${good}).`);
    if (missing.length) throw new Error(`Not yet: ${missing.join(" ")}`);
    this.end(contractId, "promoted");
    this.closePosition(toPositionId);
    this.positions.set(from.id, { ...from, open: true });
    return this.startContract(c.employeeId, to);
  }

  /** The employee leaves, after notice. Always allowed. */
  resign(contractId: string, employeeId: EntityId, noticeDays = 7): Contract {
    const c = this.contract(contractId);
    if (c.employeeId !== employeeId || c.status !== "active" || !Number.isInteger(noticeDays) || noticeDays < 0 || noticeDays > 90) throw new Error("Invalid resignation.");
    if (noticeDays === 0) return this.end(contractId, "resigned");
    return this.setContract(contractId, { status: "ending", endsAt: this.world.getTime() + noticeDays * TIME.DAY, endReason: "resigned" });
  }

  dismiss(contractId: string, managerId: EntityId, reason: string): Contract {
    const c = this.contract(contractId);
    if (c.status === "ended" || !this.employers.get(c.employerId)!.managers.includes(managerId) || !text(reason)) throw new Error("A manager must give a reason to dismiss.");
    return this.end(contractId, `dismissed: ${reason}`);
  }

  // ---------------------------------------------------------------- reading

  career(personId: EntityId): { title: string; employer: string; startedAt: SimulationTime; endedAt: SimulationTime | null; earned: number; owed: number; status: Contract["status"]; endReason: string | null }[] {
    return this.contracts.filter(c => c.employeeId === personId).map(c => ({ title: c.title, employer: this.employers.get(c.employerId)!.name, startedAt: c.startedAt,
      endedAt: c.status === "ended" ? c.endsAt : null, earned: c.weeks.reduce((s, w) => s + w.paid, 0), owed: c.arrears, status: c.status, endReason: c.endReason }));
  }

  contractsOf(personId: EntityId): Contract[] { return structuredClone(this.contracts.filter(c => c.employeeId === personId)); }
  getContract(id: string): Contract | undefined { return structuredClone(this.contracts.find(c => c.id === id)); }
  getPosition(id: string): Position | undefined { return structuredClone(this.positions.get(id)); }

  // ---------------------------------------------------------------- persistence

  isEmpty(): boolean { return !this.employers.size; }

  exportSnapshot(): CareersSnapshot {
    return structuredClone({ employers: [...this.employers.values()], positions: [...this.positions.values()], applications: this.applications, contracts: this.contracts });
  }

  restore(s: unknown): void {
    if (!object(s) || ![s.employers, s.positions, s.applications, s.contracts].every(Array.isArray)) throw new Error("Invalid saved careers.");
    const employers = new Map((s.employers as Employer[]).map(e => [e.employerId, structuredClone(e)]));
    for (const c of s.contracts as Contract[]) if (!object(c) || !employers.has(c.employerId) || this.world.entities.get(c.employeeId)?.type !== EntityType.HUMAN || !Array.isArray(c.weeks)) throw new Error("Invalid saved contract.");
    this.employers = employers;
    this.positions = new Map((s.positions as Position[]).map(p => [p.id, structuredClone(p)]));
    this.applications = structuredClone(s.applications as Application[]);
    this.contracts = structuredClone(s.contracts as Contract[]);
  }

  // ---------------------------------------------------------------- the daily round

  private day(): JsonValue {
    const now = this.world.getTime();
    let paydays = 0;
    for (const c of [...this.contracts]) {
      if (c.status === "ended") continue;
      if (now - c.weekStartedAt >= 7 * TIME.DAY) { this.payday(c.id); paydays++; }
      const after = this.contract(c.id);
      if (after.status === "ending" && after.endsAt !== null && now >= after.endsAt) this.end(c.id, after.endReason ?? "ended");
    }
    return { status: "day", paydays };
  }

  /** Pay the week's wage (or the part of a week), and anything owed, from the employer's own funds. */
  private payday(contractId: string, part = 1): void {
    const c = this.contract(contractId), economy = this.world.optionalModule("economy"), payer = this.employers.get(c.employerId)!.payerId;
    const expected = c.hoursPerWeek * part, share = expected <= 0 ? 0 : c.workedThisWeek >= GOOD * expected ? 1 : c.workedThisWeek / expected;
    const due = Math.round(c.wagePerWeek * part * share), owed = c.arrears + due;
    const paid = Math.min(owed, economy?.getWallet(payer).balance ?? 0);
    if (paid > 0) economy!.transfer(payer, c.employeeId, paid, `Wages: ${c.title}`, `careers:${c.id}`);
    const week: Week = { endedAt: this.world.getTime(), worked: c.workedThisWeek, due, paid, good: share === 1 && part === 1 };
    this.setContract(contractId, { weeks: [...c.weeks, week], arrears: owed - paid, workedThisWeek: 0, weekStartedAt: c.weekStartedAt + 7 * TIME.DAY });
  }

  private startContract(employeeId: EntityId, p: Position): Contract {
    const now = this.world.getTime();
    const c: Contract = { id: `contract-${String(this.contracts.length + 1).padStart(5, "0")}`, employeeId, employerId: p.employerId, positionId: p.id, title: p.title,
      wagePerWeek: p.wagePerWeek, hoursPerWeek: p.hoursPerWeek, startedAt: now, weekStartedAt: now, workedThisWeek: 0, workLog: [], weeks: [], arrears: 0, status: "active", endsAt: null, endReason: null };
    this.contracts.push(c);
    this.schedule();
    return structuredClone(c);
  }

  /** Close a contract: the part week is paid on the same terms. */
  private end(contractId: string, reason: string): Contract {
    const c = this.contract(contractId), part = Math.min(1, Math.max(0, (this.world.getTime() - c.weekStartedAt) / (7 * TIME.DAY)));
    if (part > 0 || c.arrears > 0) this.payday(contractId, part);
    return this.setContract(contractId, { status: "ended", endsAt: this.world.getTime(), endReason: reason });
  }

  private goodWeeks(c: Contract): number {
    let n = 0;
    for (const w of [...c.weeks].reverse()) { if (!w.good) break; n++; }
    return n;
  }

  private weeklyHours(personId: EntityId): number {
    return this.contracts.filter(c => c.employeeId === personId && c.status !== "ended").reduce((s, c) => s + c.hoursPerWeek, 0);
  }

  private schedule(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const d = this.world.getCurrentDate(), into = d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.DAY - into, repeatEvery: TIME.DAY, entityIds: [] });
  }

  private dayOf(t: SimulationTime): number {
    return Math.floor((this.world.getCurrentDate().getTime() / 1000 - (this.world.getTime() - t)) / TIME.DAY);
  }

  private setApplication(id: string, change: Partial<Application>): Application {
    const i = this.applications.findIndex(a => a.id === id);
    this.applications[i] = { ...this.applications[i]!, ...change };
    return structuredClone(this.applications[i]!);
  }

  private setContract(id: string, change: Partial<Contract>): Contract {
    const i = this.contracts.findIndex(c => c.id === id);
    this.contracts[i] = { ...this.contracts[i]!, ...change };
    return structuredClone(this.contracts[i]!);
  }

  private application(id: string): Application {
    const a = this.applications.find(x => x.id === id);
    if (!a) throw new Error("No such application.");
    return a;
  }

  private contract(id: string): Contract {
    const c = this.contracts.find(x => x.id === id);
    if (!c) throw new Error("No such contract.");
    return c;
  }

  private require(positionId: string): Position {
    const p = this.positions.get(positionId);
    if (!p) throw new Error("No such position.");
    return p;
  }
}
