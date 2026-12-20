/** Phase II.8.4 — scientific institutions.
 *
 * - **Institutions** have a director, a payer (the wallet their money comes
 *   from), members, an ethics board and editors. A study joins an institution
 *   through its investigator, who must be a member.
 * - **Ethics review.** A study that involves Pokémon needs approval before any
 *   data are collected; the science module refuses records until then. A
 *   reviewer must sit on the board and must not be on the study team.
 *   - Invasive work without welfare measures is rejected.
 *   - High disturbance is approved with conditions.
 *   A rejected study may amend and resubmit.
 * - **Funding.** An institution opens a call with a budget. Proposals are ranked
 *   by the strength of the plan, the applicant's credentials and their standing,
 *   and are funded in that order while the budget and the payer's real funds
 *   last. A study that still needs ethics approval is ineligible.
 * - **Publishing.** Only a concluded study can be submitted. The manuscript
 *   states its claims for each hypothesis and the limitations it acknowledges.
 * - **Peer review.** An editor assigns independent, qualified reviewers. They
 *   compare the claims with the recorded finding and its limitations. A
 *   reviewer may miss a problem: the chance of catching each one depends on
 *   their research-design skill. The editor accepts the manuscript or asks for
 *   revision. An overclaim that slips past review can still be published.
 * - **Replication.** A later study with the same measure and groups can be
 *   registered as a replication. Concluded replications change the confidence
 *   in the original finding: consistent results raise it, contrary ones lower
 *   it, and studies that are not independent count for half. The original
 *   observations and finding are never changed. An inconclusive original stays
 *   inconclusive.
 * - **Disputes.** Anyone may dispute a publication: an overclaim, a confound, or
 *   a failed replication. The editor resolves it against the record. An
 *   upheld overclaim or confound corrects the publication; the original claims
 *   stay in its history. An upheld replication dispute marks it contested.
 * - **Standing.** A person's standing rises with publications, reviews,
 *   replications, grants and upheld disputes they raised. It falls for
 *   corrected publications. It counts in later funding decisions. */

import { EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";
import type { Finding, HypothesisStatus } from "./science.js";

export interface Institution {
  readonly id: string; readonly name: string; readonly directorId: EntityId; readonly payerId: EntityId;
  readonly members: readonly EntityId[]; readonly ethicsBoard: readonly EntityId[]; readonly editors: readonly EntityId[];
  /** Every director in turn (II.10.2); absent in saves made before. */
  readonly directors?: readonly Directorship[];
}
export interface Directorship { readonly personId: EntityId; readonly from: SimulationTime; readonly until: SimulationTime | null; readonly how: string }
export interface EthicsCase {
  readonly studyId: string; readonly institutionId: string; readonly involvesPokemon: boolean; readonly invasive: boolean;
  readonly disturbance: "none" | "low" | "high"; readonly welfareMeasures: string;
  readonly status: "not-required" | "pending" | "approved" | "approved-with-conditions" | "rejected";
  readonly reviewerId: EntityId | null; readonly reason: string; readonly conditions: readonly string[];
}
export interface Call { readonly id: string; readonly institutionId: string; readonly budget: number; readonly closesAt: SimulationTime; readonly decided: boolean }
export interface Proposal {
  readonly callId: string; readonly studyId: string; readonly applicantId: EntityId; readonly amount: number;
  readonly outcome: "pending" | "funded" | "declined" | "ineligible"; readonly score: number; readonly reasons: readonly string[];
}
export type Claims = Readonly<Record<string, HypothesisStatus>>;
export interface Review {
  readonly reviewerId: EntityId; readonly round: number; readonly recommendation: "accept" | "minor-revision" | "major-revision";
  readonly issues: readonly string[];
}
export interface Manuscript {
  readonly id: string; readonly studyId: string; readonly venueId: string; readonly authors: readonly EntityId[];
  readonly claims: Claims; readonly limitations: readonly string[]; readonly round: number;
  readonly reviewers: readonly EntityId[]; readonly reviews: readonly Review[];
  readonly status: "submitted" | "under-review" | "revise" | "accepted";
}
export interface Publication {
  readonly id: string; readonly manuscriptId: string; readonly studyId: string; readonly venueId: string; readonly authors: readonly EntityId[];
  readonly publishedAt: SimulationTime; readonly claims: Claims; readonly limitations: readonly string[];
  readonly status: "published" | "corrected" | "contested";
  readonly history: readonly { readonly at: SimulationTime; readonly change: string; readonly previousClaims?: Claims }[];
}
export interface Replication { readonly originalId: string; readonly replicationId: string; readonly independent: boolean }
export interface Confidence {
  readonly studyId: string;
  readonly level: "inconclusive" | "single study" | "replicated" | "well replicated" | "contested" | "failed to replicate";
  readonly basis: readonly { readonly studyId: string; readonly outcome: "consistent" | "inconsistent" | "inconclusive" | "pending"; readonly independent: boolean }[];
}
export interface Dispute {
  readonly id: string; readonly publicationId: string; readonly raisedBy: EntityId; readonly kind: "overclaim" | "confound" | "replication";
  readonly grounds: string; readonly status: "open" | "upheld" | "dismissed"; readonly resolution: string;
}
export interface InstitutionsSnapshot {
  readonly institutions: Institution[]; readonly ethics: EthicsCase[]; readonly calls: Call[]; readonly proposals: Proposal[];
  readonly manuscripts: Manuscript[]; readonly publications: Publication[]; readonly replications: Replication[]; readonly disputes: Dispute[];
}

type InstitutionsWorld = Pick<WorldState, "entities" | "getTime" | "random" | "optionalModule"> & Pick<WorldState, "science">;

const STRENGTH: Record<HypothesisStatus, number> = { "not-distinguished": 0, suggested: 1, contradicted: 2, supported: 2 };
const QUALIFIED = "qualified-researcher", REVIEWER_SKILL = 60;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
const pad = (n: number, w = 4) => String(n).padStart(w, "0");

export class InstitutionsSystem {
  private institutions = new Map<string, Institution>();
  private ethics = new Map<string, EthicsCase>();
  private calls = new Map<string, Call>();
  private proposals: Proposal[] = [];
  private manuscripts = new Map<string, Manuscript>();
  private publications = new Map<string, Publication>();
  private replications: Replication[] = [];
  private disputes = new Map<string, Dispute>();

  constructor(private readonly world: InstitutionsWorld) {}

  // ------------------------------------------------------------ institutions
  register(o: { id: string; name: string; directorId: EntityId; payerId: EntityId; members?: readonly EntityId[]; ethicsBoard?: readonly EntityId[]; editors?: readonly EntityId[] }): Institution {
    if (this.institutions.has(o.id)) throw new Error("That institution is already registered.");
    for (const p of [o.directorId, o.payerId, ...(o.members ?? []), ...(o.ethicsBoard ?? []), ...(o.editors ?? [])]) this.human(p);
    const i: Institution = {
      id: o.id, name: o.name, directorId: o.directorId, payerId: o.payerId,
      members: [...new Set([o.directorId, ...(o.members ?? [])])], ethicsBoard: [...(o.ethicsBoard ?? [])], editors: [...(o.editors ?? [])],
      directors: [{ personId: o.directorId, from: this.world.getTime(), until: null, how: "Founding director" }]
    };
    this.institutions.set(o.id, i);
    return structuredClone(i);
  }

  /** The directorship passes on (II.10.2): by the director, or by a stated authority such as an estate or a retirement. */
  handOver(institutionId: string, toId: EntityId, o: { by?: EntityId; authority?: string; reason: string }): Institution {
    const i = this.institution(institutionId);
    if (!o.authority && o.by !== i.directorId) throw new Error("Only the director hands over the institution.");
    if (toId === i.directorId) throw new Error("They already direct it.");
    this.human(toId);
    if (!o.reason?.trim()) throw new Error("Give a reason.");
    const now = this.world.getTime(), past = i.directors ?? [{ personId: i.directorId, from: 0, until: null, how: "Director" }];
    const how = `${o.reason}${o.authority ? ` (${o.authority})` : ""}`;
    const next: Institution = { ...i, directorId: toId, members: [...new Set([...i.members, toId])], directors: [...past.map(d => d.until === null ? { ...d, until: now } : d), { personId: toId, from: now, until: null, how }] };
    this.institutions.set(institutionId, next);
    return structuredClone(next);
  }
  /** An institution's record: its directors in turn, the studies placed with it and what they published. */
  recordOf(institutionId: string): { institution: Institution; directors: Directorship[]; studies: string[]; publications: Publication[] } {
    const i = this.institution(institutionId), studies = [...this.ethics.values()].filter(c => c.institutionId === institutionId).map(c => c.studyId).sort();
    return structuredClone({ institution: i, directors: [...(i.directors ?? [{ personId: i.directorId, from: 0, until: null, how: "Director" }])], studies,
      publications: [...this.publications.values()].filter(p => studies.includes(p.studyId) || p.venueId === institutionId) });
  }

  join(institutionId: string, personId: EntityId, by: EntityId): Institution {
    const i = this.institution(institutionId);
    if (by !== i.directorId) throw new Error("Only the director admits members.");
    this.human(personId);
    const next = { ...i, members: [...new Set([...i.members, personId])] };
    this.institutions.set(institutionId, next);
    return structuredClone(next);
  }

  /** Place a study with an institution and declare what it involves. */
  affiliate(studyId: string, institutionId: string, by: EntityId, o: { involvesPokemon: boolean; invasive?: boolean; disturbance?: "none" | "low" | "high"; welfareMeasures?: string }): EthicsCase {
    const study = this.study(studyId), i = this.institution(institutionId);
    if (by !== study.investigatorId) throw new Error("Only the investigator can place the study.");
    if (!i.members.includes(by)) throw new Error("The investigator must be a member of the institution.");
    if (this.ethics.has(studyId)) throw new Error("The study is already placed with an institution.");
    const c: EthicsCase = {
      studyId, institutionId, involvesPokemon: o.involvesPokemon, invasive: o.invasive ?? false, disturbance: o.disturbance ?? "none",
      welfareMeasures: o.welfareMeasures ?? "", status: o.involvesPokemon ? "pending" : "not-required", reviewerId: null, reason: "", conditions: []
    };
    this.ethics.set(studyId, c);
    return { ...c };
  }

  reviewEthics(studyId: string, reviewerId: EntityId): EthicsCase {
    const c = this.ethicsCase(studyId), i = this.institution(c.institutionId);
    if (c.status !== "pending") throw new Error("There is nothing awaiting ethics review.");
    if (!i.ethicsBoard.includes(reviewerId)) throw new Error("Only a member of the ethics board can review.");
    if (this.study(studyId).team.includes(reviewerId)) throw new Error("A reviewer cannot be on the study team.");
    let next: EthicsCase;
    if (c.invasive && !c.welfareMeasures.trim()) next = { ...c, status: "rejected", reviewerId, reason: "Invasive work needs welfare measures.", conditions: [] };
    else if (c.disturbance === "high") next = { ...c, status: "approved-with-conditions", reviewerId, reason: "Approved with conditions.", conditions: ["Limit disturbance to the planned sessions.", "Stop and report if any Pokémon is harmed."] };
    else next = { ...c, status: "approved", reviewerId, reason: "Approved.", conditions: [] };
    this.ethics.set(studyId, next);
    return { ...next };
  }

  amendEthics(studyId: string, by: EntityId, changes: { invasive?: boolean; disturbance?: "none" | "low" | "high"; welfareMeasures?: string }): EthicsCase {
    const c = this.ethicsCase(studyId);
    if (by !== this.study(studyId).investigatorId) throw new Error("Only the investigator can amend.");
    if (c.status !== "rejected") throw new Error("Only a rejected application is amended.");
    const next: EthicsCase = { ...c, ...changes, status: "pending", reviewerId: null, reason: "", conditions: [] };
    this.ethics.set(studyId, next);
    return { ...next };
  }

  /** Why data may not be collected yet, or null. The science module asks this before recording. */
  mayCollect(studyId: string): string | null {
    const c = this.ethics.get(studyId);
    if (!c || c.status === "not-required" || c.status === "approved" || c.status === "approved-with-conditions") return null;
    return c.status === "rejected" ? `Ethics approval was refused: ${c.reason}` : "Ethics approval is needed before collecting data.";
  }

  // ----------------------------------------------------------------- funding
  openCall(o: { id: string; institutionId: string; budget: number; closesAt: SimulationTime }, by: EntityId): Call {
    const i = this.institution(o.institutionId);
    if (by !== i.directorId) throw new Error("Only the director opens a funding call.");
    if (this.calls.has(o.id)) throw new Error("That call already exists.");
    if (!Number.isSafeInteger(o.budget) || o.budget <= 0) throw new Error("A call needs a positive budget.");
    const call: Call = { ...o, decided: false };
    this.calls.set(o.id, call);
    return { ...call };
  }

  propose(o: { callId: string; studyId: string; applicantId: EntityId; amount: number }): Proposal {
    const call = this.call(o.callId), study = this.study(o.studyId);
    if (call.decided || this.world.getTime() > call.closesAt) throw new Error("The call is closed.");
    if (o.applicantId !== study.investigatorId) throw new Error("Only the investigator can propose the study.");
    if (study.status !== "open") throw new Error("A concluded study cannot be funded.");
    if (!Number.isSafeInteger(o.amount) || o.amount <= 0) throw new Error("Ask for a positive amount.");
    if (this.proposals.some(p => p.callId === o.callId && p.studyId === o.studyId)) throw new Error("This study is already proposed.");
    const p: Proposal = { ...o, outcome: "pending", score: 0, reasons: [] };
    this.proposals.push(p);
    return { ...p };
  }

  decideCall(callId: string, by: EntityId): Proposal[] {
    const call = this.call(callId), i = this.institution(call.institutionId);
    if (by !== i.directorId) throw new Error("Only the director decides a call.");
    if (call.decided) throw new Error("The call is already decided.");
    if (this.world.getTime() < call.closesAt) throw new Error("The call is still open.");
    const economy = this.world.optionalModule("economy");
    const scored = this.proposals.filter(p => p.callId === callId).map(p => {
      const study = this.study(p.studyId), v = study.versions[study.versions.length - 1]!, reasons: string[] = [];
      const block = this.mayCollect(p.studyId);
      let score = (v.design === "controlled" ? 2 : 1) + (v.sampling === "convenience" ? 0 : 1);
      if (v.design === "controlled") reasons.push("Controlled design."); else reasons.push("Observational design.");
      if (v.sampling === "convenience") reasons.push("Convenience sampling.");
      if (this.qualified(p.applicantId)) { score += 1; reasons.push("Applicant holds Qualified Researcher."); }
      const standing = this.standing(p.applicantId), bonus = Math.min(3, Math.floor(standing / 2));
      if (bonus) { score += bonus; reasons.push(`Standing ${standing}.`); }
      return { p, score, reasons, block };
    }).sort((a, b) => b.score - a.score || a.p.amount - b.p.amount || a.p.studyId.localeCompare(b.p.studyId));
    let left = Math.min(call.budget, economy?.getWallet(i.payerId).balance ?? 0);
    const decided = scored.map(({ p, score, reasons, block }) => {
      if (block) return { ...p, score, outcome: "ineligible" as const, reasons: [...reasons, block] };
      if (p.amount > left) return { ...p, score, outcome: "declined" as const, reasons: [...reasons, "The budget is spent."] };
      left -= p.amount;
      economy!.transfer(i.payerId, p.applicantId, p.amount, `Grant from ${i.name} for study ${p.studyId}`, `grant:${callId}`);
      return { ...p, score, outcome: "funded" as const, reasons };
    });
    this.proposals = [...this.proposals.filter(p => p.callId !== callId), ...decided];
    this.calls.set(callId, { ...call, decided: true });
    return structuredClone(decided);
  }

  // -------------------------------------------------------------- publishing
  submit(o: { studyId: string; venueId: string; authors: readonly EntityId[]; claims: Claims; limitations?: readonly string[] }): Manuscript {
    const study = this.study(o.studyId), venue = this.institution(o.venueId);
    if (!this.world.science.finding(o.studyId)) throw new Error("Only a concluded study can be submitted.");
    if (!o.authors.includes(study.investigatorId) || o.authors.some(a => !study.team.includes(a))) throw new Error("Authors must be the study team, including the investigator.");
    if (!venue.editors.length) throw new Error("This institution does not publish.");
    if ([...this.manuscripts.values()].some(m => m.studyId === o.studyId)) throw new Error("This study is already submitted.");
    for (const h of Object.keys(o.claims)) if (!study.hypotheses.some(x => x.id === h)) throw new Error(`Unknown hypothesis "${h}".`);
    const m: Manuscript = {
      id: `manuscript-${pad(this.manuscripts.size + 1)}`, studyId: o.studyId, venueId: o.venueId, authors: [...o.authors],
      claims: { ...o.claims }, limitations: [...(o.limitations ?? [])], round: 1, reviewers: [], reviews: [], status: "submitted"
    };
    this.manuscripts.set(m.id, m);
    return structuredClone(m);
  }

  assignReviewers(manuscriptId: string, editorId: EntityId, reviewers: readonly EntityId[]): Manuscript {
    const m = this.manuscript(manuscriptId), venue = this.institution(m.venueId), team = this.study(m.studyId).team;
    if (!venue.editors.includes(editorId)) throw new Error("Only an editor of the venue assigns reviewers.");
    if (m.status !== "submitted") throw new Error("Reviewers are already assigned.");
    if (reviewers.length < 2 || new Set(reviewers).size !== reviewers.length) throw new Error("Assign at least two different reviewers.");
    for (const r of reviewers) {
      if (team.includes(r) || r === editorId) throw new Error("Reviewers must be independent of the study and the editor.");
      if (!this.qualified(r) && (this.world.optionalModule("education")?.proficiency(r, "research-design") ?? 0) < REVIEWER_SKILL)
        throw new Error(`${this.world.entities.get(r)?.name ?? r} is not qualified to review.`);
    }
    const next: Manuscript = { ...m, reviewers: [...reviewers], status: "under-review" };
    this.manuscripts.set(manuscriptId, next);
    return structuredClone(next);
  }

  review(manuscriptId: string, reviewerId: EntityId): Review {
    const m = this.manuscript(manuscriptId);
    if (m.status !== "under-review" || !m.reviewers.includes(reviewerId)) throw new Error("This person is not reviewing this manuscript now.");
    const done = m.reviews.find(r => r.reviewerId === reviewerId && r.round === m.round);
    if (done) return structuredClone(done);
    const finding = this.world.science.finding(m.studyId)!, skill = this.world.optionalModule("education")?.proficiency(reviewerId, "research-design") ?? 0;
    const p = 0.5 + 0.5 * Math.min(100, skill) / 100;
    const catches = (issue: string) => (hash(`${this.world.random.getSeed()}:review:${m.id}:${m.round}:${reviewerId}:${issue}`) % 10000) / 10000 < p;
    const over = this.overclaims(m.claims, finding).filter(catches);
    const missing = finding.analysis.limitations.filter(l => !m.limitations.includes(l)).filter(catches);
    const r: Review = {
      reviewerId, round: m.round, recommendation: over.length ? "major-revision" : missing.length ? "minor-revision" : "accept",
      issues: [...over, ...missing.map(l => `Unacknowledged limitation: ${l}`)]
    };
    this.manuscripts.set(manuscriptId, { ...m, reviews: [...m.reviews, r] });
    return structuredClone(r);
  }

  decideManuscript(manuscriptId: string, editorId: EntityId): Manuscript | Publication {
    const m = this.manuscript(manuscriptId);
    if (!this.institution(m.venueId).editors.includes(editorId)) throw new Error("Only an editor of the venue decides.");
    if (m.status !== "under-review") throw new Error("The manuscript is not under review.");
    const reviews = m.reviews.filter(r => r.round === m.round);
    if (reviews.length < m.reviewers.length) throw new Error("Not every reviewer has reported.");
    if (reviews.some(r => r.recommendation !== "accept")) {
      const next: Manuscript = { ...m, status: "revise" };
      this.manuscripts.set(manuscriptId, next);
      return structuredClone(next);
    }
    this.manuscripts.set(manuscriptId, { ...m, status: "accepted" });
    const pub: Publication = {
      id: `publication-${pad(this.publications.size + 1)}`, manuscriptId, studyId: m.studyId, venueId: m.venueId, authors: m.authors,
      publishedAt: this.world.getTime(), claims: m.claims, limitations: m.limitations, status: "published",
      history: [{ at: this.world.getTime(), change: "Published." }]
    };
    this.publications.set(pub.id, pub);
    this.world.optionalModule("dissemination")?.notice(`publication:${pub.id}`);
    return structuredClone(pub);
  }

  resubmit(manuscriptId: string, authorId: EntityId, o: { claims: Claims; limitations: readonly string[] }): Manuscript {
    const m = this.manuscript(manuscriptId);
    if (!m.authors.includes(authorId)) throw new Error("Only an author can resubmit.");
    if (m.status !== "revise") throw new Error("No revision was requested.");
    const next: Manuscript = { ...m, claims: { ...o.claims }, limitations: [...o.limitations], round: m.round + 1, status: "under-review" };
    this.manuscripts.set(manuscriptId, next);
    return structuredClone(next);
  }

  // ------------------------------------------------------------- replication
  registerReplication(originalId: string, replicationId: string): Replication {
    const a = this.study(originalId), b = this.study(replicationId);
    if (!this.world.science.finding(originalId)) throw new Error("Only a concluded study can be replicated.");
    if (originalId === replicationId || this.replications.some(r => r.replicationId === replicationId)) throw new Error("That study is already a replication.");
    const va = a.versions[a.versions.length - 1]!, vb = b.versions[b.versions.length - 1]!;
    if (va.measure !== vb.measure || va.control !== vb.control || va.treatment !== vb.treatment) throw new Error("A replication uses the same measure and groups.");
    const r: Replication = { originalId, replicationId, independent: !b.team.some(p => a.team.includes(p)) };
    this.replications.push(r);
    return { ...r };
  }

  confidence(studyId: string): Confidence {
    const original = this.world.science.finding(studyId);
    if (!original) throw new Error("Only a concluded study has a confidence level.");
    const o = original.analysis, sign = (d: number | null) => Math.sign(d ?? 0);
    let score = 0, against = false, support = false;
    const basis = this.replications.filter(r => r.originalId === studyId).map(r => {
      const f = this.world.science.finding(r.replicationId);
      const outcome: Confidence["basis"][number]["outcome"] = !f ? "pending"
        : f.analysis.verdict === "inconclusive" || f.analysis.verdict === "insufficient-data" ? "inconclusive"
          : f.analysis.verdict === o.verdict && (o.verdict !== "difference" || sign(f.analysis.difference) === sign(o.difference)) ? "consistent" : "inconsistent";
      const weight = r.independent ? 1 : 0.5;
      if (outcome === "consistent") { score += weight; support = true; }
      if (outcome === "inconsistent") { score -= weight; against = true; }
      return { studyId: r.replicationId, outcome, independent: r.independent };
    });
    const level: Confidence["level"] = o.verdict === "inconclusive" || o.verdict === "insufficient-data" ? "inconclusive"
      : score < 0 ? "failed to replicate" : support && against ? "contested" : score >= 2 ? "well replicated" : score >= 1 ? "replicated" : "single study";
    return structuredClone({ studyId, level, basis });
  }

  // ---------------------------------------------------------------- disputes
  dispute(o: { publicationId: string; raisedBy: EntityId; kind: Dispute["kind"]; grounds: string }): Dispute {
    this.publication(o.publicationId);
    this.human(o.raisedBy);
    if (!o.grounds.trim()) throw new Error("A dispute needs grounds.");
    const d: Dispute = { id: `dispute-${pad(this.disputes.size + 1)}`, ...o, status: "open", resolution: "" };
    this.disputes.set(d.id, d);
    return { ...d };
  }

  resolveDispute(disputeId: string, editorId: EntityId): Dispute {
    const d = this.disputes.get(disputeId);
    if (!d) throw new Error("Unknown dispute.");
    if (d.status !== "open") return { ...d };
    const pub = this.publication(d.publicationId);
    if (!this.institution(pub.venueId).editors.includes(editorId)) throw new Error("Only an editor of the venue resolves disputes.");
    if (pub.authors.includes(editorId)) throw new Error("An author cannot resolve a dispute about their own work.");
    const finding = this.world.science.finding(pub.studyId)!, now = this.world.getTime();
    let upheld = false, resolution = "", next: Publication = pub;
    if (d.kind === "overclaim" || d.kind === "confound") {
      const over = this.overclaims(pub.claims, finding), confounded = !finding.analysis.attributable;
      upheld = d.kind === "overclaim" ? over.length > 0 : confounded && over.length > 0;
      if (upheld) {
        const corrected = Object.fromEntries(finding.analysis.hypotheses.filter(h => h.id in pub.claims).map(h => [h.id, h.status]));
        resolution = `Upheld: ${over.join(" ")} Claims corrected to the recorded finding.`;
        next = { ...pub, status: "corrected", claims: corrected, history: [...pub.history, { at: now, change: `Corrected (${d.id}).`, previousClaims: pub.claims }] };
      } else resolution = "Dismissed: the claims match the recorded finding.";
    } else {
      const level = this.confidence(pub.studyId).level;
      upheld = level === "failed to replicate" || level === "contested";
      resolution = upheld ? `Upheld: the finding is ${level}.` : `Dismissed: the finding is ${level}.`;
      if (upheld) next = { ...pub, status: "contested", history: [...pub.history, { at: now, change: `Marked ${level} (${d.id}).` }] };
    }
    this.publications.set(pub.id, next);
    if (next !== pub) this.world.optionalModule("dissemination")?.notice(`publication:${pub.id}`);
    const resolved: Dispute = { ...d, status: upheld ? "upheld" : "dismissed", resolution };
    this.disputes.set(disputeId, resolved);
    return { ...resolved };
  }

  // ---------------------------------------------------------------- standing
  standing(personId: EntityId): number {
    let s = 0;
    for (const p of this.publications.values()) if (p.authors.includes(personId)) s += p.status === "corrected" ? -1 : 2;
    for (const m of this.manuscripts.values()) s += 0.5 * m.reviews.filter(r => r.reviewerId === personId).length;
    for (const r of this.replications) if (this.world.science.finding(r.replicationId) && this.study(r.replicationId).investigatorId === personId) s += 1;
    s += this.proposals.filter(p => p.applicantId === personId && p.outcome === "funded").length;
    for (const d of this.disputes.values()) if (d.raisedBy === personId && d.status === "upheld") s += 1;
    return s;
  }
  institutionStanding(institutionId: string): number {
    return this.institution(institutionId).members.reduce((a, m) => a + this.standing(m), 0);
  }

  // ------------------------------------------------------------------- reads
  /** Every publication, oldest first (II.10.3). */
  allPublications(): Publication[] { return structuredClone([...this.publications.values()].sort((a, b) => a.publishedAt - b.publishedAt || a.id.localeCompare(b.id))); }
  /** The institution a study is placed with, if any. */
  institutionOfStudy(studyId: string): string | null { return this.ethics.get(studyId)?.institutionId ?? null; }
  institutionIds(): string[] { return [...this.institutions.keys()].sort(); }
  getInstitution(id: string): Institution | undefined { const i = this.institutions.get(id); return i && structuredClone(i); }
  ethicsOf(studyId: string): EthicsCase | undefined { const c = this.ethics.get(studyId); return c && { ...c }; }
  proposalsFor(callId: string): Proposal[] { return structuredClone(this.proposals.filter(p => p.callId === callId)); }
  getManuscript(id: string): Manuscript | undefined { const m = this.manuscripts.get(id); return m && structuredClone(m); }
  getPublication(id: string): Publication | undefined { const p = this.publications.get(id); return p && structuredClone(p); }
  publicationsOf(personId: EntityId): Publication[] { return structuredClone([...this.publications.values()].filter(p => p.authors.includes(personId))); }
  getDispute(id: string): Dispute | undefined { const d = this.disputes.get(id); return d && { ...d }; }

  isEmpty(): boolean { return this.institutions.size === 0; }
  exportSnapshot(): InstitutionsSnapshot {
    return structuredClone({
      institutions: [...this.institutions.values()], ethics: [...this.ethics.values()], calls: [...this.calls.values()], proposals: this.proposals,
      manuscripts: [...this.manuscripts.values()], publications: [...this.publications.values()], replications: this.replications, disputes: [...this.disputes.values()]
    });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as InstitutionsSnapshot;
    const keys = ["institutions", "ethics", "calls", "proposals", "manuscripts", "publications", "replications", "disputes"] as const;
    if (!s || keys.some(k => !Array.isArray(s[k]))) throw new Error("Invalid institutions snapshot.");
    const c = structuredClone(s);
    this.institutions = new Map(c.institutions.map(x => [x.id, x]));
    this.ethics = new Map(c.ethics.map(x => [x.studyId, x]));
    this.calls = new Map(c.calls.map(x => [x.id, x]));
    this.proposals = c.proposals;
    this.manuscripts = new Map(c.manuscripts.map(x => [x.id, x]));
    this.publications = new Map(c.publications.map(x => [x.id, x]));
    this.replications = c.replications;
    this.disputes = new Map(c.disputes.map(x => [x.id, x]));
  }

  // ---------------------------------------------------------------- internals
  private overclaims(claims: Claims, finding: Finding): string[] {
    const out: string[] = [];
    for (const [id, claimed] of Object.entries(claims)) {
      const actual = finding.analysis.hypotheses.find(h => h.id === id)?.status ?? "not-distinguished";
      if (claimed !== actual && STRENGTH[claimed] >= STRENGTH[actual]) out.push(`Claims "${id}" is ${claimed}, but the finding is ${actual}.`);
    }
    return out;
  }
  private qualified(personId: EntityId): boolean {
    return (this.world.optionalModule("education")?.credentialsOf(personId) ?? []).some(c => c.qualificationId === QUALIFIED && !c.revoked);
  }
  private human(id: EntityId): void { if (this.world.entities.get(id)?.type !== EntityType.HUMAN) throw new Error("Institutions are made of people."); }
  private institution(id: string): Institution { const i = this.institutions.get(id); if (!i) throw new Error("Unknown institution."); return i; }
  private ethicsCase(id: string): EthicsCase { const c = this.ethics.get(id); if (!c) throw new Error("The study is not placed with an institution."); return c; }
  private call(id: string): Call { const c = this.calls.get(id); if (!c) throw new Error("Unknown funding call."); return c; }
  private manuscript(id: string): Manuscript { const m = this.manuscripts.get(id); if (!m) throw new Error("Unknown manuscript."); return m; }
  private publication(id: string): Publication { const p = this.publications.get(id); if (!p) throw new Error("Unknown publication."); return p; }
  private study(id: string) { const s = this.world.science.study(id); if (!s) throw new Error("Unknown study."); return s; }
}
