/** Phase II.8.3 — scientific methods.
 *
 * - **Plans come first.** A study is planned before data are collected. The plan sets the
 *   question, a measure, a comparison between a control and a treatment group,
 *   competing hypotheses with the direction each predicts, a sampling method, a
 *   target sample per group, and the smallest difference that would matter (the margin).
 * - **Raw data are kept as recorded.** Each record notes who observed it, when,
 *   which group it belongs to, its value, and the conditions it was taken in.
 *   Records are never edited. A correction is a separate record with a
 *   reason, and the original value stays visible.
 * - **Controlled studies** assign units to groups by a seeded draw, and a record
 *   that puts a unit in a different group is refused.
 * - **Sampling the world.** `sampleCensus` counts animals in a site's population
 *   (II.7.4). How many the observer actually sees depends on their
 *   field-observation skill (II.8.1), so the count is evidence, not the truth.
 * - **Analysis** compares the two groups by mean difference, with a 95% interval
 *   (Welch). A hypothesis is supported only if the interval settles it:
 *   - a predicted difference needs the whole interval on the predicted side of
 *     zero, and not wholly inside the margin;
 *   - "no difference" needs the whole interval inside the margin.
 *   A prediction is contradicted when the interval rules out a difference
 *   of at least the margin in that direction (or, for "no difference", rules
 *   out anything smaller than the margin).
 *   Anything else is inconclusive.
 * - **Confounds.** Any recorded condition (the observer and time of day are
 *   always recorded) whose levels are unevenly split between the groups is a
 *   confound. A confounded difference cannot be attributed to the comparison,
 *   so no hypothesis is supported.
 * - **Evidence quality.** The grade comes from the design, the sampling, whether
 *   the planned sample was reached, confounds and post-hoc changes. Record
 *   count alone does not raise it: a large, confounded convenience survey is
 *   weak evidence.
 * - **Revision.** A plan can be revised, with a reason, as a new version.
 *   - Changing the measure or the groups starts afresh: earlier data are kept
 *     but not pooled with the new data.
 *   - A hypothesis added after data were seen is exploratory, so at most it is
 *     "suggested".
 *   - A margin changed after data were seen lowers the grade.
 * - **Ethics.** If the study is placed with an institution (II.8.4) and still
 *   needs ethics approval, no data can be recorded.
 * - **Conclusions are final.** `conclude` records the analysis as a finding.
 *   The study then takes no more data or revisions, and an inconclusive finding
 *   stays inconclusive. */

import { EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

export type Prediction = "higher" | "lower" | "none";
export type Design = "observational" | "controlled";
export type Sampling = "random" | "systematic" | "convenience";
export interface Hypothesis { readonly id: string; readonly statement: string; readonly predicts: Prediction; readonly addedInVersion: number; readonly postHoc: boolean }
export interface PlanVersion {
  readonly version: number; readonly at: SimulationTime; readonly by: EntityId; readonly reason: string;
  readonly question: string; readonly measure: string; readonly control: string; readonly treatment: string;
  readonly design: Design; readonly sampling: Sampling; readonly perGroup: number; readonly margin: number;
  /** The version whose data this one pools with (its own number when the measure or groups changed). */
  readonly dataFrom: number; readonly marginChangedAfterData: boolean;
}
export interface Study {
  readonly id: string; readonly investigatorId: EntityId; readonly team: readonly EntityId[];
  readonly versions: readonly PlanVersion[]; readonly hypotheses: readonly Hypothesis[];
  readonly status: "open" | "concluded"; readonly assignments: Readonly<Record<string, string>>;
}
export interface DataRecord {
  readonly id: string; readonly studyId: string; readonly version: number; readonly at: SimulationTime;
  readonly observerId: EntityId; readonly unitId: string; readonly group: string; readonly value: number;
  readonly conditions: Readonly<Record<string, string>>; readonly note: string;
}
export interface Correction { readonly recordId: string; readonly at: SimulationTime; readonly by: EntityId; readonly value: number; readonly reason: string }
export interface Confound { readonly factor: string; readonly detail: string }
export type HypothesisStatus = "supported" | "contradicted" | "not-distinguished" | "suggested";
export interface Analysis {
  readonly studyId: string; readonly version: number;
  readonly n: { readonly control: number; readonly treatment: number };
  readonly means: { readonly control: number | null; readonly treatment: number | null };
  readonly difference: number | null; readonly interval: readonly [number, number] | null;
  readonly verdict: "insufficient-data" | "difference" | "no-meaningful-difference" | "inconclusive";
  readonly confounds: readonly Confound[]; readonly attributable: boolean;
  readonly hypotheses: readonly { readonly id: string; readonly status: HypothesisStatus }[];
  readonly limitations: readonly string[]; readonly evidence: "strong" | "moderate" | "weak" | "none";
}
export interface Finding { readonly studyId: string; readonly concludedAt: SimulationTime; readonly by: EntityId; readonly analysis: Analysis }
export interface ScienceSnapshot { readonly studies: Study[]; readonly records: DataRecord[]; readonly corrections: Correction[]; readonly findings: Finding[] }

type ScienceWorld = Pick<WorldState, "entities" | "getTime" | "getCurrentDate" | "random" | "optionalModule">;

const MIN_PER_GROUP = 3, IMBALANCE = 0.5, Z = 1.959964;
const TIME_OF_DAY = (hour: number) => hour < 6 ? "night" : hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const unit = (text: string) => (hash(text) + 0.5) / 4294967296;
/** The 97.5% point of Student's t, by the Cornish–Fisher expansion. */
const tCritical = (df: number) => Z + (Z ** 3 + Z) / (4 * df) + (5 * Z ** 5 + 16 * Z ** 3 + 3 * Z) / (96 * df ** 2);
const round = (x: number) => Math.round(x * 1000) / 1000;

export class ScienceSystem {
  private studies = new Map<string, Study>();
  private records: DataRecord[] = [];
  private corrections: Correction[] = [];
  private findings = new Map<string, Finding>();

  constructor(private readonly world: ScienceWorld) {}

  plan(o: {
    id: string; investigatorId: EntityId; team?: readonly EntityId[]; question: string; measure: string;
    control: string; treatment: string; design: Design; sampling: Sampling; perGroup: number; margin: number;
    hypotheses: readonly { id: string; statement: string; predicts: Prediction }[];
  }): Study {
    if (this.studies.has(o.id)) throw new Error("That study ID is already in use.");
    this.human(o.investigatorId);
    for (const m of o.team ?? []) this.human(m);
    if (!o.question.trim() || !o.measure.trim()) throw new Error("A plan needs a question and a measure.");
    if (!o.control.trim() || !o.treatment.trim() || o.control === o.treatment) throw new Error("A plan compares two distinct groups.");
    if (!Number.isInteger(o.perGroup) || o.perGroup < MIN_PER_GROUP) throw new Error(`Plan at least ${MIN_PER_GROUP} units per group.`);
    if (!(o.margin > 0)) throw new Error("Set the smallest difference that would matter (a positive margin).");
    if (o.hypotheses.length < 2) throw new Error("State at least two competing hypotheses.");
    if (new Set(o.hypotheses.map(h => h.id)).size !== o.hypotheses.length) throw new Error("Hypothesis IDs must be unique.");
    const version: PlanVersion = {
      version: 1, at: this.world.getTime(), by: o.investigatorId, reason: "Initial plan.", question: o.question, measure: o.measure,
      control: o.control, treatment: o.treatment, design: o.design, sampling: o.sampling, perGroup: o.perGroup, margin: o.margin,
      dataFrom: 1, marginChangedAfterData: false
    };
    const study: Study = {
      id: o.id, investigatorId: o.investigatorId, team: [...new Set([o.investigatorId, ...(o.team ?? [])])], versions: [version],
      hypotheses: o.hypotheses.map(h => ({ ...h, addedInVersion: 1, postHoc: false })), status: "open", assignments: {}
    };
    this.studies.set(o.id, study);
    return structuredClone(study);
  }

  /** In a controlled study, the group a unit is randomly assigned to (fixed on first ask). */
  assign(studyId: string, unitId: string): string {
    const s = this.open(studyId), v = this.current(s);
    if (v.design !== "controlled") throw new Error("Only a controlled study assigns units.");
    const existing = s.assignments[unitId];
    if (existing) return existing;
    // Balanced: alternate within seeded pairs so groups stay even.
    const n = Object.keys(s.assignments).length, pair = Math.floor(n / 2);
    const first = unit(`${this.world.random.getSeed()}:assign:${studyId}:${pair}`) < 0.5 ? v.control : v.treatment;
    const group = n % 2 === 0 ? first : (first === v.control ? v.treatment : v.control);
    this.studies.set(studyId, { ...s, assignments: { ...s.assignments, [unitId]: group } });
    return group;
  }

  /** Record one raw observation. Observer and time of day are always recorded as conditions. */
  record(studyId: string, o: { observerId: EntityId; unitId: string; group: string; value: number; conditions?: Readonly<Record<string, string>>; note?: string }): DataRecord {
    const s = this.open(studyId), v = this.current(s);
    if (!s.team.includes(o.observerId)) throw new Error("Only a member of the study team can record data.");
    const blocked = this.world.optionalModule("institutions")?.mayCollect(studyId);
    if (blocked) throw new Error(blocked);
    if (o.group !== v.control && o.group !== v.treatment) throw new Error(`Unknown group; this study compares "${v.control}" and "${v.treatment}".`);
    if (!Number.isFinite(o.value)) throw new Error("A value must be a number.");
    if (v.design === "controlled" && s.assignments[o.unitId] !== o.group)
      throw new Error(s.assignments[o.unitId] ? `This unit was assigned to "${s.assignments[o.unitId]}".` : "Assign the unit before recording it.");
    if (this.records.some(r => r.studyId === studyId && r.version === v.version && r.unitId === o.unitId)) throw new Error("This unit is already recorded in this version.");
    const record: DataRecord = {
      id: `record-${String(this.records.length + 1).padStart(5, "0")}`, studyId, version: v.version, at: this.world.getTime(),
      observerId: o.observerId, unitId: o.unitId, group: o.group, value: o.value,
      conditions: { observer: o.observerId, timeOfDay: TIME_OF_DAY(this.world.getCurrentDate().getUTCHours()), ...(o.conditions ?? {}) },
      note: o.note ?? ""
    };
    this.records.push(record);
    return structuredClone(record);
  }

  /** Count a population (II.7.4). Animals are missed more often by less skilled observers. */
  sampleCensus(studyId: string, o: { observerId: EntityId; siteId: EntityId; speciesId: string; unitId: string; group: string; conditions?: Readonly<Record<string, string>> }): DataRecord {
    const populations = this.world.optionalModule("populations");
    if (!populations) throw new Error("Population counts need the populations module.");
    const unpermitted = this.world.optionalModule("governance")?.requiresPermit(`person:${o.observerId}`, "research", o.siteId);
    if (unpermitted) throw new Error(unpermitted);
    const pop = populations.population(o.siteId, o.speciesId), total = pop ? pop.adults + pop.young : 0;
    const skill = this.world.optionalModule("education")?.proficiency(o.observerId, "field-observation") ?? 0;
    const p = 0.5 + 0.45 * skill / 100, seed = `${this.world.random.getSeed()}:census:${studyId}:${this.records.length}`;
    const normal = Math.sqrt(-2 * Math.log(unit(`${seed}:a`))) * Math.cos(2 * Math.PI * unit(`${seed}:b`));
    const seen = Math.max(0, Math.min(total, Math.round(total * p + normal * Math.sqrt(total * p * (1 - p)))));
    const weather = populations.weather(o.siteId);
    return this.record(studyId, {
      observerId: o.observerId, unitId: o.unitId, group: o.group, value: seen,
      conditions: { season: weather.season, storm: weather.storm ? "yes" : "no", ...(o.conditions ?? {}) },
      note: `Count of ${o.speciesId} at the site.`
    });
  }

  /** Correct a value. The original record is unchanged; the correction is kept beside it. */
  correct(recordId: string, by: EntityId, value: number, reason: string): Correction {
    const r = this.records.find(x => x.id === recordId);
    if (!r) throw new Error("Unknown record.");
    const s = this.open(r.studyId);
    if (!s.team.includes(by)) throw new Error("Only a member of the study team can correct data.");
    if (!reason.trim()) throw new Error("A correction needs a reason.");
    if (!Number.isFinite(value)) throw new Error("A value must be a number.");
    const c: Correction = { recordId, at: this.world.getTime(), by, value, reason };
    this.corrections.push(c);
    return { ...c };
  }

  /** Revise the plan as a new version, with a reason. */
  revise(studyId: string, by: EntityId, reason: string, changes: Partial<Pick<PlanVersion, "question" | "measure" | "control" | "treatment" | "sampling" | "perGroup" | "margin">> & {
    addHypotheses?: readonly { id: string; statement: string; predicts: Prediction }[];
  }): Study {
    const s = this.open(studyId), v = this.current(s);
    if (by !== s.investigatorId) throw new Error("Only the investigator can revise the plan.");
    if (!reason.trim()) throw new Error("A revision needs a reason.");
    const hasData = this.records.some(r => r.studyId === studyId && r.version >= v.dataFrom);
    const restart = (["measure", "control", "treatment"] as const).some(k => changes[k] !== undefined && changes[k] !== v[k]);
    const next: PlanVersion = {
      ...v, ...Object.fromEntries(Object.entries(changes).filter(([k, x]) => k !== "addHypotheses" && x !== undefined)),
      version: v.version + 1, at: this.world.getTime(), by, reason,
      dataFrom: restart ? v.version + 1 : v.dataFrom,
      marginChangedAfterData: !restart && (v.marginChangedAfterData || (hasData && changes.margin !== undefined && changes.margin !== v.margin))
    };
    if (next.control === next.treatment) throw new Error("A plan compares two distinct groups.");
    if (!Number.isInteger(next.perGroup) || next.perGroup < MIN_PER_GROUP) throw new Error(`Plan at least ${MIN_PER_GROUP} units per group.`);
    if (!(next.margin > 0)) throw new Error("The margin must be positive.");
    const added = (changes.addHypotheses ?? []).map(h => ({ ...h, addedInVersion: next.version, postHoc: hasData && !restart }));
    for (const h of added) if (s.hypotheses.some(x => x.id === h.id)) throw new Error("Hypothesis IDs must be unique.");
    const hypotheses = [...s.hypotheses.map(h => restart ? { ...h, postHoc: false } : h), ...added];
    const updated: Study = { ...s, versions: [...s.versions, next], hypotheses, assignments: restart ? {} : s.assignments };
    this.studies.set(studyId, updated);
    return structuredClone(updated);
  }

  analyse(studyId: string): Analysis {
    const s = this.studyOf(studyId), done = this.findings.get(studyId);
    if (done) return structuredClone(done.analysis);
    const v = this.current(s), data = this.dataFor(s, v);
    const control = data.filter(r => r.group === v.control), treatment = data.filter(r => r.group === v.treatment);
    const stats = (xs: readonly { value: number }[]) => {
      const n = xs.length, mean = xs.reduce((a, x) => a + x.value, 0) / (n || 1);
      return { n, mean, variance: n > 1 ? xs.reduce((a, x) => a + (x.value - mean) ** 2, 0) / (n - 1) : 0 };
    };
    const a = stats(control), b = stats(treatment), limitations: string[] = [];
    const confounds = this.confounds([...control, ...treatment], v);
    if (v.sampling === "convenience") limitations.push("Convenience sampling: the units may not represent the population.");
    if (v.design === "observational") limitations.push("Observational: groups were not assigned, so unrecorded differences may remain.");
    if (a.n < v.perGroup || b.n < v.perGroup) limitations.push(`Planned ${v.perGroup} per group; have ${a.n} and ${b.n}.`);
    if (v.marginChangedAfterData) limitations.push("The margin was changed after data were seen.");
    for (const c of confounds) limitations.push(`Confounded by ${c.factor}: ${c.detail}`);
    const post = s.hypotheses.filter(h => h.postHoc);
    if (post.length) limitations.push(`Added after data were seen (exploratory): ${post.map(h => h.id).join(", ")}.`);

    if (a.n < MIN_PER_GROUP || b.n < MIN_PER_GROUP) {
      return {
        studyId, version: v.version, n: { control: a.n, treatment: b.n },
        means: { control: a.n ? round(a.mean) : null, treatment: b.n ? round(b.mean) : null }, difference: null, interval: null,
        verdict: "insufficient-data", confounds, attributable: false,
        hypotheses: s.hypotheses.map(h => ({ id: h.id, status: "not-distinguished" as const })), limitations, evidence: "none"
      };
    }
    const va = a.variance / a.n, vb = b.variance / b.n, se = Math.sqrt(va + vb), diff = b.mean - a.mean;
    const df = se === 0 ? Infinity : (va + vb) ** 2 / ((va ** 2) / (a.n - 1) + (vb ** 2) / (b.n - 1) || 1e-12);
    const half = (Number.isFinite(df) ? tCritical(df) : Z) * se, lo = diff - half, hi = diff + half;
    const within = lo > -v.margin && hi < v.margin;
    const verdict = within ? "no-meaningful-difference" : lo > 0 || hi < 0 ? "difference" : "inconclusive";
    const attributable = confounds.length === 0;
    // Hypotheses are about differences that matter (at least the margin).
    const settles = (p: Prediction) => p === "higher" ? lo > 0 && !within : p === "lower" ? hi < 0 && !within : within;
    const rules = (p: Prediction) => p === "higher" ? hi < v.margin : p === "lower" ? lo > -v.margin : lo >= v.margin || hi <= -v.margin;
    const hypotheses = s.hypotheses.map(h => {
      const status: HypothesisStatus = !attributable ? "not-distinguished" : settles(h.predicts) ? (h.postHoc ? "suggested" : "supported")
        : rules(h.predicts) && !h.postHoc ? "contradicted" : "not-distinguished";
      return { id: h.id, status };
    });
    let score = (v.design === "controlled" ? 2 : 1) + (v.sampling === "convenience" ? 0 : 1) + (a.n >= v.perGroup && b.n >= v.perGroup ? 1 : 0)
      - (v.marginChangedAfterData ? 1 : 0);
    if (!attributable) score = Math.min(score, 1);
    const evidence = score >= 4 ? "strong" : score === 3 ? "moderate" : "weak";
    return {
      studyId, version: v.version, n: { control: a.n, treatment: b.n }, means: { control: round(a.mean), treatment: round(b.mean) },
      difference: round(diff), interval: [round(lo), round(hi)], verdict, confounds, attributable, hypotheses, limitations, evidence
    };
  }

  /** Record the analysis as the study's finding. After this the study is closed. */
  conclude(studyId: string, by: EntityId): Finding {
    const s = this.open(studyId);
    if (by !== s.investigatorId) throw new Error("Only the investigator can conclude the study.");
    const finding: Finding = { studyId, concludedAt: this.world.getTime(), by, analysis: this.analyse(studyId) };
    this.findings.set(studyId, finding);
    this.studies.set(studyId, { ...s, status: "concluded" });
    this.world.optionalModule("dissemination")?.notice(`finding:${studyId}`);
    return structuredClone(finding);
  }

  study(id: string): Study | undefined { const s = this.studies.get(id); return s && structuredClone(s); }
  finding(id: string): Finding | undefined { const f = this.findings.get(id); return f && structuredClone(f); }
  findingsList(): Finding[] { return structuredClone([...this.findings.values()]); }
  /** Every record of the study as first recorded, with any corrections beside it. */
  rawData(studyId: string): { record: DataRecord; corrections: Correction[] }[] {
    this.studyOf(studyId);
    return structuredClone(this.records.filter(r => r.studyId === studyId).map(record => ({ record, corrections: this.corrections.filter(c => c.recordId === record.id) })));
  }

  isEmpty(): boolean { return this.studies.size === 0; }
  exportSnapshot(): ScienceSnapshot {
    return structuredClone({ studies: [...this.studies.values()], records: this.records, corrections: this.corrections, findings: [...this.findings.values()] });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as ScienceSnapshot;
    if (!s || !Array.isArray(s.studies) || !Array.isArray(s.records) || !Array.isArray(s.corrections) || !Array.isArray(s.findings)) throw new Error("Invalid science snapshot.");
    this.studies = new Map(s.studies.map(x => [x.id, structuredClone(x)]));
    this.records = structuredClone(s.records);
    this.corrections = structuredClone(s.corrections);
    this.findings = new Map(s.findings.map(x => [x.studyId, structuredClone(x)]));
  }

  private dataFor(s: Study, v: PlanVersion): { group: string; value: number; conditions: Readonly<Record<string, string>> }[] {
    return this.records.filter(r => r.studyId === s.id && r.version >= v.dataFrom).map(r => {
      const fixes = this.corrections.filter(c => c.recordId === r.id);
      return { group: r.group, value: fixes.length ? fixes[fixes.length - 1]!.value : r.value, conditions: r.conditions };
    });
  }
  private confounds(data: readonly { group: string; conditions: Readonly<Record<string, string>> }[], v: PlanVersion): Confound[] {
    const out: Confound[] = [], keys = [...new Set(data.flatMap(r => Object.keys(r.conditions)))].sort();
    const ctrl = data.filter(r => r.group === v.control), trt = data.filter(r => r.group === v.treatment);
    if (!ctrl.length || !trt.length) return out;
    for (const key of keys) {
      const levels = [...new Set(data.map(r => r.conditions[key] ?? "unrecorded"))].sort();
      if (levels.length < 2) continue;
      const share = (xs: typeof data, l: string) => xs.filter(r => (r.conditions[key] ?? "unrecorded") === l).length / xs.length;
      const worst = levels.map(l => ({ l, gap: share(trt, l) - share(ctrl, l) })).sort((x, y) => Math.abs(y.gap) - Math.abs(x.gap))[0]!;
      if (Math.abs(worst.gap) > IMBALANCE) {
        const label = key === "observer" ? this.world.entities.get(worst.l)?.name ?? worst.l : worst.l;
        out.push({ factor: key, detail: `"${label}" is ${Math.round(share(trt, worst.l) * 100)}% of ${v.treatment} but ${Math.round(share(ctrl, worst.l) * 100)}% of ${v.control}.` });
      }
    }
    return out;
  }
  private human(id: EntityId): void {
    const e = this.world.entities.get(id);
    if (e?.type !== EntityType.HUMAN) throw new Error("Studies are run by people.");
  }
  private studyOf(id: string): Study {
    const s = this.studies.get(id);
    if (!s) throw new Error("Unknown study.");
    return s;
  }
  private open(id: string): Study {
    const s = this.studyOf(id);
    if (s.status === "concluded") throw new Error("The study is concluded; start a new study to collect more data.");
    return s;
  }
  private current(s: Study): PlanVersion { return s.versions[s.versions.length - 1]!; }
}
