import type { AssembledPlayerContext, ContextAssemblyRequest } from "../gateway/contracts.js";
import type { ProposalReasoner } from "../gateway/reasoning-coordinator.js";

/** One replaceable AI provider (II.11.4). The campaign never records which
 * provider proposed anything: a proposal is checked and approved on its own. */
export interface NamedProvider {
  readonly name: string;
  readonly reasoner: ProposalReasoner;
  /** Longest wait for one proposal, in milliseconds (default 20 s). */
  readonly timeoutMs?: number;
}
export interface ProviderHealth {
  readonly name: string;
  readonly calls: number;
  readonly successes: number;
  readonly failures: number;
  readonly timeouts: number;
  readonly lastOutcome: "none" | "proposed" | "failed" | "timed_out";
}
export class ProviderTimeout extends Error {}

/** Tries providers in order and returns the first proposal. A provider that
 * throws, times out or returns an unusable proposal moves the request to the next; if all
 * fail, the caller gets one error and the player can still act without a
 * model. A proposal from any provider still goes through gateway validation and
 * explicit player approval, so swapping providers changes no authority. */
export class ProviderChain implements ProposalReasoner {
  readonly #providers: readonly NamedProvider[];
  readonly #health = new Map<string, { calls: number; successes: number; failures: number; timeouts: number; lastOutcome: ProviderHealth["lastOutcome"] }>();
  constructor(providers: readonly NamedProvider[]) {
    if (!Array.isArray(providers) || providers.length < 1 || providers.length > 8) throw new Error("Configure one to eight providers.");
    const names = new Set<string>();
    for (const p of providers) {
      if (!p || typeof p.name !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(p.name) || names.has(p.name) || typeof p.reasoner?.propose !== "function" ||
        (p.timeoutMs !== undefined && (!Number.isSafeInteger(p.timeoutMs) || p.timeoutMs < 1 || p.timeoutMs > 120_000)))
        throw new Error("Invalid provider configuration.");
      names.add(p.name);
      this.#health.set(p.name, { calls: 0, successes: 0, failures: 0, timeouts: 0, lastOutcome: "none" });
    }
    this.#providers = [...providers];
  }
  /** Replace the provider list for later requests; health counters carry over by name. */
  replace(providers: readonly NamedProvider[]): ProviderChain {
    const next = new ProviderChain(providers);
    for (const [name, h] of this.#health) if (next.#health.has(name)) next.#health.set(name, { ...h });
    return next;
  }
  health(): ProviderHealth[] { return this.#providers.map(p => ({ name: p.name, ...this.#health.get(p.name)! })); }
  async propose(packet: AssembledPlayerContext, focus: ContextAssemblyRequest): Promise<unknown> {
    for (const provider of this.#providers) {
      const h = this.#health.get(provider.name)!;
      h.calls++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          provider.reasoner.propose(structuredClone(packet), structuredClone(focus)),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ProviderTimeout()), provider.timeoutMs ?? 20_000); })
        ]);
        // A proposal for another scope, revision or action is treated as this provider failing.
        const r = result as Record<string, unknown> | null;
        if (typeof r !== "object" || r === null || r.kind !== "propose" || r.campaignId !== packet.campaignId || r.timelineId !== packet.timelineId ||
          r.expectedRevision !== packet.revision || (focus.intent && (r.intent as { kind?: unknown } | undefined)?.kind !== focus.intent.kind)) throw new Error("Unusable proposal.");
        h.successes++; h.lastOutcome = "proposed";
        return result;
      } catch (error) {
        if (error instanceof ProviderTimeout) { h.timeouts++; h.lastOutcome = "timed_out"; }
        else { h.failures++; h.lastOutcome = "failed"; }
      } finally { clearTimeout(timer); }
    }
    throw new Error("No configured provider produced a proposal.");
  }
}
