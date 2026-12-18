/** Phase II.5.6 — the legacy chronicle.
 *
 * The part of a reconstructed campaign's history that its player character was
 * party to: events, conversations, relationships, studies and appointments, and
 * the explicit gaps a reviewer could not settle. It travels inside the world
 * checkpoint, is fixed at import and never changes afterwards, so a new
 * conversation through the gateway can recall what happened before play
 * resumed. Every entry cites the archived passages it came from.
 *
 * Text is assembled from reconciled field values only. Nothing is paraphrased,
 * summarised or filled in. */
import type { EntityId } from "./types.js";

export type LegacyChronicleKind = "event" | "dialogue" | "relationship" | "study" | "appointment";
export interface LegacyChronicleEntry {
  /** The reconciled record ID. */
  readonly id: string;
  readonly kind: LegacyChronicleKind;
  readonly text: string;
  /** The source's own wording for when it happened, if it gives one. */
  readonly when: string | null;
  readonly date: string | null;
  readonly time: string | null;
  /** inferred: a reviewer accepted an inference the sources do not state outright. */
  readonly certainty: "stated" | "inferred";
  readonly entityIds: readonly EntityId[];
  readonly locationId: EntityId | null;
  /** Only appointments: the status the sources record. */
  readonly status?: string;
  readonly passageIds: readonly string[];
}
export interface LegacyChronicleGap {
  readonly id: string;
  readonly question: string;
  readonly recordIds: readonly string[];
  readonly passageIds: readonly string[];
}
export interface LegacyChronicleSource {
  readonly sourceId: string;
  readonly title: string;
  readonly sha256: string;
}
export interface LegacyChronicle {
  readonly version: 1;
  readonly campaign: string;
  readonly resumeAt: string;
  readonly sources: readonly LegacyChronicleSource[];
  readonly entries: readonly LegacyChronicleEntry[];
  readonly gaps: readonly LegacyChronicleGap[];
}

const KINDS: readonly LegacyChronicleKind[] = ["event", "dialogue", "relationship", "study", "appointment"];
const object = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const id = (x: unknown): x is string => typeof x === "string" && /^[a-z][a-z0-9._-]{1,95}$/.test(x);
const passage = (x: unknown): x is string => typeof x === "string" && /^[a-z][a-z0-9._-]{1,95}:p\d{4}$/.test(x);
const text = (x: unknown, max = 8000): x is string =>
  typeof x === "string" && x.trim() === x && x.length > 0 && x.length <= max && !/[\0-\x08\x0b-\x1f]/.test(x);
const nullable = <T>(x: unknown, ok: (v: unknown) => v is T): x is T | null => x === null || ok(x);
const list = <T>(x: unknown, ok: (v: unknown) => v is T, min = 0): x is T[] =>
  Array.isArray(x) && x.length >= min && x.length <= 256 && x.every(ok) && new Set(x).size === x.length;
function exact(x: Record<string, unknown>, required: string[], optional: string[] = []): boolean {
  return required.every(k => Object.hasOwn(x, k)) && Object.keys(x).every(k => required.includes(k) || optional.includes(k));
}

/** Structural check, plus every entity and passage reference must resolve. */
export function validateLegacyChronicle(input: unknown, entityExists: (id: string) => boolean): LegacyChronicle {
  const fail = (what: string): never => { throw new Error(`Invalid legacy chronicle: ${what}.`); };
  if (!object(input) || !exact(input, ["version", "campaign", "resumeAt", "sources", "entries", "gaps"])) return fail("shape");
  if (input.version !== 1 || !id(input.campaign) || typeof input.resumeAt !== "string" || Number.isNaN(Date.parse(input.resumeAt))) return fail("header");
  if (!Array.isArray(input.sources) || !Array.isArray(input.entries) || !Array.isArray(input.gaps) || input.entries.length > 10000 || input.gaps.length > 1000)
    return fail("lists");
  const sources = new Set<string>();
  for (const s of input.sources) {
    if (!object(s) || !exact(s, ["sourceId", "title", "sha256"]) || !id(s.sourceId) || sources.has(s.sourceId) || !text(s.title, 400) ||
      typeof s.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(s.sha256)) return fail("source");
    sources.add(s.sourceId);
  }
  const cited = (ps: readonly string[]) => ps.every(p => sources.has(p.slice(0, p.lastIndexOf(":"))));
  const seen = new Set<string>();
  for (const e of input.entries) {
    if (!object(e) || !exact(e, ["id", "kind", "text", "when", "date", "time", "certainty", "entityIds", "locationId", "passageIds"], ["status"])) return fail("entry");
    if (!id(e.id) || seen.has(e.id) || !KINDS.includes(e.kind as LegacyChronicleKind) || !text(e.text) || !nullable(e.when, (v): v is string => text(v, 200)) ||
      !nullable(e.date, (v): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) ||
      !nullable(e.time, (v): v is string => typeof v === "string" && /^\d{2}:\d{2}$/.test(v)) ||
      (e.certainty !== "stated" && e.certainty !== "inferred") ||
      !list(e.entityIds, (v): v is string => typeof v === "string" && entityExists(v), 1) ||
      !nullable(e.locationId, (v): v is string => typeof v === "string" && entityExists(v)) ||
      !list(e.passageIds, passage, 1) || !cited(e.passageIds as string[]) ||
      ((e.kind === "appointment") !== (e.status !== undefined)) || (e.status !== undefined && !text(e.status, 40))) return fail(`entry ${String(e.id)}`);
    seen.add(e.id);
  }
  const gaps = new Set<string>();
  for (const g of input.gaps) {
    if (!object(g) || !exact(g, ["id", "question", "recordIds", "passageIds"]) || !id(g.id) || gaps.has(g.id) || !text(g.question) ||
      !list(g.recordIds, id) || !list(g.passageIds, passage) || !cited(g.passageIds as string[])) return fail(`gap ${String(g.id)}`);
    gaps.add(g.id);
  }
  return structuredClone(input as unknown as LegacyChronicle);
}

/** A chronicle appointment's standing at a given moment. The sources record
 * only that it was scheduled; whether it was kept after resume is play. */
export function appointmentTiming(entry: Pick<LegacyChronicleEntry, "date" | "time">, now: Date): "upcoming" | "past" | "undated" {
  if (!entry.date) return "undated";
  if (!entry.time) return entry.date >= now.toISOString().slice(0, 10) ? "upcoming" : "past";
  return Date.parse(`${entry.date}T${entry.time}:00Z`) >= now.getTime() ? "upcoming" : "past";
}
