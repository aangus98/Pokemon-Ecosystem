import type { SimulationTime } from './types.js';
import type { RandomEngine } from './random.js';

export type EventKind = 'scheduled' | 'recurring' | 'probabilistic' | 'conditional' | 'emergent';
export type EventPriority = 0 | 1 | 2 | 3 | 4;
export type EventOutcome = 'completed' | 'skipped' | 'cancelled' | 'failed';
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export interface EventOptions {
  type: string;
  kind: EventKind;
  dueAt: SimulationTime;
  priority?: EventPriority;
  entityIds?: string[];
  payload?: JsonValue;
  probability?: number;
  repeatEvery?: number;
  requiresPlayer?: boolean;
}
export interface WorldEvent {
  id: string;
  sequence: number;
  type: string;
  kind: EventKind;
  dueAt: SimulationTime;
  priority: EventPriority;
  entityIds: string[];
  payload: JsonValue;
  probability: number;
  repeatEvery: number | null;
  requiresPlayer: boolean;
}
export interface EventRecord {
  event: WorldEvent;
  outcome: EventOutcome;
  processedAt: SimulationTime;
  reason: string | null;
  result?: JsonValue;
}
/** Routine ticks (II.10.4) are counted per type rather than kept one record at a time. */
export interface RoutineTally {
  type: string;
  completed: number;
  skipped: number;
  firstAt: SimulationTime;
  lastAt: SimulationTime;
}
export interface EventSnapshot {
  nextSequence: number;
  pending: WorldEvent[];
  history: EventRecord[];
  routine?: RoutineTally[];
}
export interface EventContext {
  getTime(): SimulationTime;
  setTime(time: SimulationTime): void;
  random: RandomEngine;
  assertEventModule?(type:string):void;
}
export interface EventHandler {
  /** Return true to proceed, false to skip, or a string explaining the skip. */
  condition?: (event: WorldEvent) => boolean | string;
  execute: (event: WorldEvent, reportResult: (value: JsonValue) => void) => void;
  /** A module's own recurring tick. Its completed and skipped runs are tallied by type
   * instead of entering history, and do not count towards the runaway-event limit,
   * because each run reschedules itself a whole interval later. Failures are recorded. */
  routine?: boolean;
}
export interface EventProcessingResult {
  processed: EventRecord[];
  /** Routine ticks run in this call; they are tallied, not listed in processed. */
  routine?: number;
  interruptedBy: WorldEvent | null;
  reachedTime: SimulationTime;
}
const kinds: EventKind[] = ['scheduled','recurring','probabilistic','conditional','emergent'];
function validTime(time: number): void {
  if (!Number.isSafeInteger(time) || time < 0) throw new Error('Invalid event time.');
}
function validate(event: WorldEvent): void {
  validTime(event.dueAt);
  if (!Number.isSafeInteger(event.sequence) || event.sequence < 1 || event.id !== `event-${event.sequence}`) throw new Error('Invalid event identity.');
  if (!event.type.trim() || !kinds.includes(event.kind)) throw new Error('Invalid event type or kind.');
  if (!Number.isInteger(event.priority) || event.priority < 0 || event.priority > 4) throw new Error('Invalid event priority.');
  if (!Number.isFinite(event.probability) || event.probability < 0 || event.probability > 1) throw new Error('Invalid event probability.');
  if (event.repeatEvery !== null && (!Number.isSafeInteger(event.repeatEvery) || event.repeatEvery <= 0)) throw new Error('Invalid recurrence interval.');
  if (event.kind === 'recurring' && event.repeatEvery === null) throw new Error('Recurring events require an interval.');
}
function compare(a: WorldEvent, b: WorldEvent): number {
  return a.dueAt - b.dueAt || b.priority - a.priority || a.sequence - b.sequence;
}
export function requiresPlayerDecision(event: WorldEvent): boolean {
  return event.requiresPlayer && event.priority >= 3;
}

export class EventEngine {
  private pending = new Map<string, WorldEvent>();
  private history: EventRecord[] = [];
  private nextSequence = 1;
  private handlers = new Map<string, EventHandler>();
  private processing = false;
  private routine = new Map<string, RoutineTally>();
  private last: WorldEvent | null = null;
  constructor(private readonly context: EventContext, snapshot?: EventSnapshot) {
    if (!snapshot) return;
    if (!Number.isSafeInteger(snapshot.nextSequence) || snapshot.nextSequence < 1) throw new Error('Invalid event sequence.');
    const seen = new Set<string>();
    for (const event of [...snapshot.pending, ...snapshot.history.map(r => r.event)]) {
      validate(event);
      this.context.assertEventModule?.(event.type);
      if (seen.has(event.id) || event.sequence >= snapshot.nextSequence) throw new Error('Invalid saved event identity.');
      seen.add(event.id);
    }
    this.nextSequence = snapshot.nextSequence;
    for (const event of snapshot.pending) this.pending.set(event.id, structuredClone(event));
    this.history = structuredClone(snapshot.history);
    for (const t of snapshot.routine ?? []) {
      if (!t || typeof t.type !== 'string' || !t.type.trim() || this.routine.has(t.type) ||
        ![t.completed, t.skipped, t.firstAt, t.lastAt].every(n => Number.isSafeInteger(n) && n >= 0) || t.lastAt < t.firstAt) throw new Error('Invalid routine event tally.');
      this.context.assertEventModule?.(t.type);
      this.routine.set(t.type, { type: t.type, completed: t.completed, skipped: t.skipped, firstAt: t.firstAt, lastAt: t.lastAt });
    }
  }
  registerHandler(type: string, handler: EventHandler): void {
    this.context.assertEventModule?.(type);
    if (!type.trim() || this.handlers.has(type)) throw new Error('Invalid or duplicate event handler.');
    this.handlers.set(type, handler);
  }
  schedule(options: EventOptions): WorldEvent {
    this.context.assertEventModule?.(options.type);
    validTime(options.dueAt);
    if (options.dueAt < this.context.getTime()) throw new Error('Cannot schedule an event in the past.');
    if (this.nextSequence >= Number.MAX_SAFE_INTEGER) throw new Error('Event sequence overflow.');
    const event: WorldEvent = {
      id: `event-${this.nextSequence}`, sequence: this.nextSequence,
      type: options.type, kind: options.kind, dueAt: options.dueAt,
      priority: options.priority ?? 1, entityIds: options.entityIds ?? [],
      payload: options.payload ?? null, probability: options.probability ?? 1,
      repeatEvery: options.repeatEvery ?? null, requiresPlayer: options.requiresPlayer ?? false
    };
    validate(event);
    const copy = structuredClone(event);
    this.nextSequence++;
    this.pending.set(copy.id, copy);
    return structuredClone(copy);
  }
  /** The next event due, as a copy, without copying and sorting the whole queue. */
  private peek(): WorldEvent | undefined {
    let best: WorldEvent | undefined;
    for (const e of this.pending.values()) if (!best || compare(e, best) < 0) best = e;
    return best && structuredClone(best);
  }
  getPending(): WorldEvent[] { return structuredClone([...this.pending.values()].sort(compare)); }
  getHistory(): EventRecord[] { return structuredClone(this.history); }
  getRoutineTally(): RoutineTally[] { return structuredClone([...this.routine.values()].sort((a, b) => a.type.localeCompare(b.type))); }
  /** The event most recently processed or cancelled, routine or not; cheaper than reading history. */
  lastProcessed(): WorldEvent | null { return structuredClone(this.last); }
  historyLength(): number { return this.history.length; }
  cancel(id: string): boolean {
    const event = this.pending.get(id);
    if (!event) return false;
    this.pending.delete(id);
    this.record(event, 'cancelled', 'Cancelled before processing.');
    return true;
  }
  private record(
    event: WorldEvent, outcome: EventOutcome, reason: string | null, result?: JsonValue
  ): EventRecord {
    const record: EventRecord = { event: structuredClone(event), outcome, processedAt: this.context.getTime(), reason };
    if (result !== undefined) record.result = result;
    this.history.push(record);
    this.last = structuredClone(event);
    return structuredClone(record);
  }
  private tally(event: WorldEvent, outcome: 'completed' | 'skipped'): void {
    const at = this.context.getTime(), t = this.routine.get(event.type);
    if (t) { t[outcome]++; t.lastAt = at; }
    else this.routine.set(event.type, { type: event.type, completed: outcome === 'completed' ? 1 : 0, skipped: outcome === 'skipped' ? 1 : 0, firstAt: at, lastAt: at });
    this.last = structuredClone(event);
  }
  processUntil(target: SimulationTime, options: {
    interruptForPlayer?: boolean;
    acknowledgedEventId?: string;
    maxEvents?: number;
    stopAfterEvent?: () => boolean;
  } = {}): EventProcessingResult {
    validTime(target);
    if (target < this.context.getTime()) throw new Error('Cannot process events backward.');
    if (this.processing) throw new Error('Event processing is already running.');
    const maxEvents = options.maxEvents ?? 10000;
    if (!Number.isSafeInteger(maxEvents) || maxEvents < 1) throw new Error('Invalid event processing limit.');
    const processed: EventRecord[] = [];
    let routine = 0;
    const done = (interruptedBy: WorldEvent | null): EventProcessingResult =>
      ({ processed, ...(routine > 0 && { routine }), interruptedBy, reachedTime: this.context.getTime() });
    this.processing = true;
    try {
      while (true) {
        const event = this.peek();
        if (!event || event.dueAt > target) break;
        if (processed.length >= maxEvents) throw new Error('Event processing limit reached; resume from current state.');
        this.context.setTime(Math.max(this.context.getTime(), event.dueAt));
        if (
          options.interruptForPlayer && requiresPlayerDecision(event) &&
          event.id !== options.acknowledgedEventId
        ) {
          return done(event);
        }
        const handler = this.handlers.get(event.type);
        // Missing handlers are configuration errors: retain the pending event.
        if (!handler) throw new Error(`No handler registered for ${event.type}.`);
        this.pending.delete(event.id);
        let outcome: EventOutcome = 'completed';
        let reason: string | null = null;
        let result: JsonValue | undefined;
        try {
          if (event.kind === 'conditional' && !handler.condition) throw new Error('Conditional event requires a condition handler.');
          const condition = handler.condition ? handler.condition(structuredClone(event)) : true;
          if (condition !== true) {
            outcome = 'skipped';
            reason = typeof condition === 'string' ? condition : 'Condition not met.';
          } else if (!this.context.random.chance(event.probability)) {
            outcome = 'skipped'; reason = 'Probability check failed.';
          } else {
            handler.execute(structuredClone(event), value => { result = structuredClone(value); });
          }
        } catch (error) {
          outcome = 'failed'; reason = error instanceof Error ? error.message : String(error);
        }
        if (handler.routine && outcome !== 'failed') { this.tally(event, outcome); routine++; }
        else processed.push(this.record(event, outcome, reason, outcome === 'completed' ? result : undefined));
        // Failed handlers halt advancement: they may have partially mutated world state.
        if (outcome === 'failed') return done(null);
        if (event.repeatEvery !== null) {
          const dueAt = event.dueAt + event.repeatEvery;
          this.schedule({ type: event.type, kind: event.kind, dueAt: Math.max(dueAt, this.context.getTime()), priority: event.priority, entityIds: event.entityIds, payload: event.payload, probability: event.probability, repeatEvery: event.repeatEvery, requiresPlayer: event.requiresPlayer });
        }
        if (options.stopAfterEvent?.()) return done(null);
      }
      this.context.setTime(target);
      return done(null);
    } finally { this.processing = false; }
  }
  exportSnapshot(): EventSnapshot {
    return { nextSequence: this.nextSequence, pending: this.getPending(), history: this.getHistory(), ...(this.routine.size > 0 && { routine: this.getRoutineTally() }) };
  }
}
