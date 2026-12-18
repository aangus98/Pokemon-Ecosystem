/** Phase II.5.4 — mechanics conversion for the legacy campaign.
 *
 * The legacy campaign used its own rules (levels, XP, stats, talents). The
 * living-world engine does not share them, so nothing is converted
 * automatically. Instead:
 *   1. every recorded mechanic is kept verbatim as an archival entry;
 *   2. a reviewer proposes, with a stated method, how each one maps to a
 *      target the engine defines, or that it is kept as archive only;
 *   3. each proposal needs explicit approval, pinned to its exact content.
 * Approved conversions to systems that do not exist yet (II.7, II.8) are held
 * as deferred, not forced into today's rules. Nothing here edits the world. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extractionDigest, loadLegacyReconciliation } from "./legacy-reconciliation.js";
import type { LegacyReconciliationResult } from "./legacy-reconciliation.js";

export type MechanicsSubjectKind = "character" | "pokemon";
export interface MechanicsTarget {
  readonly id: string;
  readonly subject: MechanicsSubjectKind;
  /** supported: the engine stores this today. planned: reserved for a later phase. */
  readonly status: "supported" | "planned";
  readonly phase?: string;
  readonly min: number;
  readonly max: number;
  readonly description: string;
}
interface TargetFamily extends Omit<MechanicsTarget, "id"> {
  readonly prefix: string;
  /** Allowed suffixes after the prefix; "open" means any identifier, e.g. a skill ID. */
  readonly keys: readonly string[] | "open";
}
const PERSONALITY = ["openness", "conscientiousness", "extraversion", "agreeableness", "emotionalStability",
  "ambition", "courage", "compassion", "integrity", "patience"];
const ATTRIBUTES = ["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"];
/** What a legacy mechanic may convert into. Supported targets mirror state the
 * engine persists today; planned bounds are provisional and are re-checked when
 * the owning phase implements the system. */
const TARGET_FAMILIES: readonly TargetFamily[] = [
  { prefix: "pokemon.condition.", keys: ["energy", "nutrition"], subject: "pokemon", status: "supported", min: 0, max: 100,
    description: "Companion condition (systems/companions.ts)." },
  { prefix: "character.personality.", keys: PERSONALITY, subject: "character", status: "supported", min: 0, max: 100,
    description: "NPC personality trait (systems/behavior.ts)." },
  { prefix: "pokemon.experience", keys: [""], subject: "pokemon", status: "planned", phase: "II.7.3", min: 0, max: 1_000_000,
    description: "Accumulated experience toward species-specific maturity and evolution readiness." },
  { prefix: "pokemon.maturity", keys: [""], subject: "pokemon", status: "planned", phase: "II.7.3", min: 0, max: 100,
    description: "Developmental maturity." },
  { prefix: "pokemon.trust", keys: [""], subject: "pokemon", status: "planned", phase: "II.7.5", min: 0, max: 100,
    description: "Trust and attachment toward the keeper, separate from legal custody." },
  { prefix: "pokemon.capability.", keys: "open", subject: "pokemon", status: "planned", phase: "II.7.6", min: 0, max: 10,
    description: "Proficiency in one move or capability; no four-move cap." },
  { prefix: "character.attribute.", keys: ATTRIBUTES, subject: "character", status: "planned", phase: "II.8.1", min: 0, max: 30,
    description: "Persistent human attribute used by action checks." },
  { prefix: "character.skill.", keys: "open", subject: "character", status: "planned", phase: "II.8.1", min: 0, max: 10,
    description: "Skill rank earned through practice, study and mentorship." },
  { prefix: "character.credential.", keys: "open", subject: "character", status: "planned", phase: "II.8.1", min: 1, max: 1,
    description: "A held qualification (value 1)." },
];
const identifier = (x: unknown): x is string => typeof x === "string" && /^[a-z][a-z0-9._-]{1,95}$/.test(x);
const words = (x: unknown, max = 2000): x is string =>
  typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !/[\0-\x08\x0b-\x1f]/.test(x);
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const digest = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
function exact(x: Record<string, unknown>, required: string[], optional: string[], what: string): void {
  const missing = required.find(k => !Object.hasOwn(x, k)), extra = Object.keys(x).find(k => ![...required, ...optional].includes(k));
  if (missing || extra) throw new Error(`Invalid ${what}: ${missing ? `missing ${missing}` : `unexpected ${extra}`}.`);
}

export function resolveMechanicsTarget(id: string): MechanicsTarget | undefined {
  for (const { prefix, keys, ...target } of TARGET_FAMILIES) {
    if (!id.startsWith(prefix)) continue;
    const key = id.slice(prefix.length);
    if (keys === "open" ? /^[a-z][a-z0-9-]{1,63}$/.test(key) : keys.includes(key)) return { id, ...target };
  }
  return undefined;
}
/** Every target family, for operator reference. */
export function listMechanicsTargets(): { pattern: string; subject: MechanicsSubjectKind; status: string; phase?: string; min: number; max: number; description: string }[] {
  return TARGET_FAMILIES.map(({ prefix, keys, ...t }) => ({
    pattern: keys === "open" ? `${prefix}<id>` : keys.length === 1 && keys[0] === "" ? prefix : `${prefix}{${keys.join(",")}}`, ...t,
  }));
}

/** One recorded legacy mechanic, verbatim and permanent. */
export interface ArchivalMechanic {
  /** `<recordId>:m1` — the position in that record's recordedMechanics. */
  readonly id: string;
  readonly subjectId: string;
  readonly subjectKind: MechanicsSubjectKind;
  readonly recordId: string;
  readonly text: string;
  readonly passageIds: readonly string[];
}
/** Archival entries for every character and Pokémon identity in reconciled history. */
export function archivalMechanics(history: LegacyReconciliationResult): ArchivalMechanic[] {
  const records = new Map(history.records.map(r => [r.id, r]));
  return history.identities.filter(i => i.kind === "character" || i.kind === "pokemon").flatMap(identity =>
    identity.recordIds.flatMap(recordId => {
      const r = records.get(recordId)!;
      return ((r.fields.recordedMechanics as string[] | undefined) ?? []).map((text, i) => ({
        id: `${recordId}:m${i + 1}`, subjectId: identity.id, subjectKind: identity.kind as MechanicsSubjectKind,
        recordId, text, passageIds: r.passageIds,
      }));
    }));
}

export type ConversionProposal = {
  readonly id: string;
  readonly subjectId: string;
  readonly mechanicIds: readonly string[];
  readonly rationale: string;
} & (
  /** method: how the value was derived, e.g. "Level 12 of 100 → maturity 12". */
  | { readonly kind: "convert"; readonly target: string; readonly value: number; readonly method: string }
  /** No current or planned equivalent; the mechanic survives only as an archival record. */
  | { readonly kind: "archive_only" }
);
export interface ConversionApproval {
  readonly proposalId: string;
  readonly decision: "approved" | "rejected";
  readonly decidedBy: string;
  /** Digest of the proposal as decided; any later edit invalidates the decision. */
  readonly proposalSha256: string;
  readonly note?: string;
}
export interface MechanicsConversionFile {
  readonly version: 1;
  readonly campaign: string;
  /** SHA-256 of the reconciliation file the proposals were made against. */
  readonly reconciliationSha256: string;
  readonly proposedBy: string;
  readonly proposals: readonly ConversionProposal[];
  readonly approvals: readonly ConversionApproval[];
}

const canonicalJson = (x: unknown): string => Array.isArray(x) ? `[${x.map(canonicalJson).join(",")}]`
  : object(x) ? `{${Object.keys(x).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(x[k])}`).join(",")}}` : JSON.stringify(x);
/** Content digest of a proposal, independent of key order and formatting. */
export const proposalDigest = (p: ConversionProposal) => createHash("sha256").update(canonicalJson(p)).digest("hex");

export function parseMechanicsConversion(input: unknown): MechanicsConversionFile {
  if (!object(input)) throw new Error("Invalid mechanics conversion file.");
  exact(input, ["version", "campaign", "reconciliationSha256", "proposedBy", "proposals", "approvals"], [], "mechanics conversion file");
  if (input.version !== 1 || !identifier(input.campaign) || !digest(input.reconciliationSha256) || !words(input.proposedBy, 200) ||
    !Array.isArray(input.proposals) || !Array.isArray(input.approvals) || input.proposals.length > 100000)
    throw new Error("Unsupported mechanics conversion file.");
  const ids = new Set<string>();
  const proposals = input.proposals.map((raw): ConversionProposal => {
    if (!object(raw)) throw new Error("Invalid conversion proposal.");
    const convert = raw.kind === "convert";
    if (!convert && raw.kind !== "archive_only") throw new Error(`Proposal ${String(raw.id)}: kind must be convert or archive_only.`);
    exact(raw, ["id", "kind", "subjectId", "mechanicIds", "rationale", ...(convert ? ["target", "value", "method"] : [])], [], `proposal ${String(raw.id)}`);
    if (!identifier(raw.id) || ids.has(raw.id)) throw new Error(`Invalid or duplicate proposal identity: ${String(raw.id)}.`);
    const id = raw.id; ids.add(id);
    if (!identifier(raw.subjectId)) throw new Error(`Proposal ${id}: invalid subjectId.`);
    if (!Array.isArray(raw.mechanicIds) || !raw.mechanicIds.length || raw.mechanicIds.length > 64 || new Set(raw.mechanicIds).size !== raw.mechanicIds.length ||
      !raw.mechanicIds.every(m => typeof m === "string" && /^[a-z][a-z0-9._-]{1,95}:m\d{1,2}$/.test(m)))
      throw new Error(`Proposal ${id}: invalid mechanicIds.`);
    if (!words(raw.rationale)) throw new Error(`Proposal ${id}: a rationale is required.`);
    const base = { id, subjectId: raw.subjectId, mechanicIds: [...raw.mechanicIds] as string[], rationale: raw.rationale };
    if (!convert) return { ...base, kind: "archive_only" };
    if (typeof raw.target !== "string") throw new Error(`Proposal ${id}: invalid target.`);
    const target = resolveMechanicsTarget(raw.target);
    if (!target) throw new Error(`Proposal ${id}: unknown conversion target ${raw.target}.`);
    if (!Number.isSafeInteger(raw.value) || (raw.value as number) < target.min || (raw.value as number) > target.max)
      throw new Error(`Proposal ${id}: ${target.id} takes a whole number from ${target.min} to ${target.max}.`);
    if (!words(raw.method)) throw new Error(`Proposal ${id}: the conversion method must be stated.`);
    return { ...base, kind: "convert", target: target.id, value: raw.value as number, method: raw.method };
  });
  const decided = new Set<string>();
  const approvals = input.approvals.map((raw): ConversionApproval => {
    if (!object(raw)) throw new Error("Invalid conversion approval.");
    exact(raw, ["proposalId", "decision", "decidedBy", "proposalSha256"], ["note"], `approval of ${String(raw.proposalId)}`);
    if (!identifier(raw.proposalId) || !ids.has(raw.proposalId)) throw new Error(`Approval for unknown proposal ${String(raw.proposalId)}.`);
    if (decided.has(raw.proposalId)) throw new Error(`Proposal ${raw.proposalId} has more than one decision.`);
    decided.add(raw.proposalId);
    if ((raw.decision !== "approved" && raw.decision !== "rejected") || !words(raw.decidedBy, 200) || !digest(raw.proposalSha256) ||
      (raw.note !== undefined && !words(raw.note)))
      throw new Error(`Approval of ${raw.proposalId}: invalid decision.`);
    return { proposalId: raw.proposalId, decision: raw.decision, decidedBy: raw.decidedBy, proposalSha256: raw.proposalSha256,
      ...(raw.note !== undefined && { note: raw.note as string }) };
  });
  return structuredClone({ version: 1, campaign: input.campaign, reconciliationSha256: input.reconciliationSha256,
    proposedBy: input.proposedBy, proposals, approvals });
}

export type ProposalStatus = "pending" | "approved" | "rejected" | "stale";
export interface ConvertedValue {
  readonly subjectId: string;
  readonly target: string;
  readonly value: number;
  readonly proposalId: string;
  readonly mechanicIds: readonly string[];
  readonly approvedBy: string;
}
export interface DeferredValue extends ConvertedValue { readonly phase: string }
export interface MechanicsOpenItem {
  readonly kind: "unproposed" | "pending_approval" | "stale_approval" | "no_approved_proposal";
  readonly mechanicIds: readonly string[];
  readonly proposalId: string | null;
  readonly detail: string;
}
export interface MechanicsConversionPlan {
  /** approved: every mechanic has an approved proposal and nothing awaits a decision. */
  readonly status: "approved" | "awaiting_review";
  readonly campaign: string;
  /** Every legacy mechanic, verbatim. Kept whatever is decided. */
  readonly archive: readonly ArchivalMechanic[];
  readonly proposals: readonly (ConversionProposal & { readonly status: ProposalStatus; readonly sha256: string })[];
  /** Approved values for state the engine supports today; II.5.5 includes them in the dry-run import. */
  readonly applicable: readonly ConvertedValue[];
  /** Approved values for planned systems, held until those phases implement them. */
  readonly deferred: readonly DeferredValue[];
  /** Mechanics whose approved outcome is archive-only. */
  readonly archivedOnly: readonly string[];
  readonly open: readonly MechanicsOpenItem[];
}

/** Check proposals against reconciled history and work out what is approved. */
export function planMechanicsConversion(history: LegacyReconciliationResult, reconciliationSha256: string, input: unknown): MechanicsConversionPlan {
  const file = parseMechanicsConversion(input);
  if (file.campaign !== history.campaign) throw new Error("The conversion file belongs to a different campaign.");
  if (file.reconciliationSha256 !== reconciliationSha256)
    throw new Error("The reconciliation has changed since these proposals were made. Review them and update reconciliationSha256.");
  const archive = archivalMechanics(history);
  const byMechanic = new Map(archive.map(m => [m.id, m]));
  const identities = new Map(history.identities.map(i => [i.id, i]));
  const targets = new Set<string>(), convertedMechanics = new Set<string>(), archiveOnlyMechanics = new Set<string>();
  for (const p of file.proposals) {
    const subject = identities.get(p.subjectId);
    if (!subject || (subject.kind !== "character" && subject.kind !== "pokemon"))
      throw new Error(`Proposal ${p.id}: ${p.subjectId} is not a character or Pokémon identity in reconciled history.`);
    for (const m of p.mechanicIds) {
      const mechanic = byMechanic.get(m);
      if (!mechanic) throw new Error(`Proposal ${p.id}: unknown mechanic ${m}.`);
      if (mechanic.subjectId !== p.subjectId) throw new Error(`Proposal ${p.id}: ${m} belongs to ${mechanic.subjectId}, not ${p.subjectId}.`);
      (p.kind === "convert" ? convertedMechanics : archiveOnlyMechanics).add(m);
    }
    if (p.kind === "convert") {
      const target = resolveMechanicsTarget(p.target)!;
      if (target.subject !== subject.kind) throw new Error(`Proposal ${p.id}: ${p.target} applies to a ${target.subject}, not a ${subject.kind}.`);
      const key = `${p.subjectId}|${p.target}`;
      if (targets.has(key)) throw new Error(`Proposal ${p.id}: ${p.subjectId} already has a proposal for ${p.target}.`);
      targets.add(key);
    }
  }
  for (const m of archiveOnlyMechanics) if (convertedMechanics.has(m))
    throw new Error(`Mechanic ${m} is proposed both for conversion and as archive only.`);

  const approvals = new Map(file.approvals.map(a => [a.proposalId, a]));
  const proposals = file.proposals.map(p => {
    const sha256 = proposalDigest(p), a = approvals.get(p.id);
    const status: ProposalStatus = !a ? "pending" : a.proposalSha256 !== sha256 ? "stale" : a.decision;
    return { ...p, status, sha256 };
  });
  const open: MechanicsOpenItem[] = [];
  for (const p of proposals) {
    if (p.status === "pending") open.push({ kind: "pending_approval", mechanicIds: p.mechanicIds, proposalId: p.id, detail: "Awaiting a decision." });
    if (p.status === "stale") open.push({ kind: "stale_approval", mechanicIds: p.mechanicIds, proposalId: p.id,
      detail: "The proposal changed after it was decided; it needs a fresh decision." });
  }
  const approved = proposals.filter(p => p.status === "approved");
  const covered = new Set(approved.flatMap(p => p.mechanicIds));
  const proposed = new Set(file.proposals.flatMap(p => p.mechanicIds));
  for (const m of archive) {
    if (!proposed.has(m.id)) open.push({ kind: "unproposed", mechanicIds: [m.id], proposalId: null, detail: `No proposal yet for "${m.text}".` });
    else if (!covered.has(m.id) && proposals.filter(p => p.mechanicIds.includes(m.id)).every(p => p.status === "rejected"))
      open.push({ kind: "no_approved_proposal", mechanicIds: [m.id], proposalId: null, detail: `Every proposal for "${m.text}" was rejected.` });
  }
  const values = approved.filter(p => p.kind === "convert").map(p => {
    const target = resolveMechanicsTarget((p as { target: string }).target)!;
    const v = { subjectId: p.subjectId, target: target.id, value: (p as { value: number }).value, proposalId: p.id,
      mechanicIds: p.mechanicIds, approvedBy: approvals.get(p.id)!.decidedBy };
    return { v, target };
  });
  return {
    status: open.length ? "awaiting_review" : "approved", campaign: history.campaign, archive, proposals,
    applicable: values.filter(x => x.target.status === "supported").map(x => x.v),
    deferred: values.filter(x => x.target.status === "planned").map(x => ({ ...x.v, phase: x.target.phase! })),
    archivedOnly: archive.map(m => m.id).filter(m => approved.some(p => p.kind === "archive_only" && p.mechanicIds.includes(m)) &&
      !approved.some(p => p.kind === "convert" && p.mechanicIds.includes(m))),
    open,
  };
}

export const reconciliationDigest = extractionDigest;

/** Load the whole chain: archive → extraction → reconciliation → conversion. */
export function loadMechanicsConversion(archiveDir: string, extractionPath: string, reconciliationPath: string, conversionPath: string): MechanicsConversionPlan {
  const history = loadLegacyReconciliation(archiveDir, extractionPath, reconciliationPath);
  return planMechanicsConversion(history, reconciliationDigest(readFileSync(reconciliationPath)), JSON.parse(readFileSync(conversionPath, "utf8")));
}
