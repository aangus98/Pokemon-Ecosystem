/** In-process service metrics (II.11.4). Counts and timings only: no request
 * bodies, tokens, principals or campaign content are kept. */
interface Series { count: number; statuses: Map<number, number>; recent: number[]; maxMs: number }
const RECENT = 200;
const percentile = (sorted: readonly number[], p: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]! : 0;
const round = (ms: number) => Math.round(ms * 10) / 10;

export interface EndpointMetrics {
  readonly endpoint: string;
  readonly count: number;
  readonly statuses: Readonly<Record<string, number>>;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}
export interface MetricsSnapshot {
  readonly startedAt: string;
  readonly uptimeSeconds: number;
  readonly totals: { readonly requests: number; readonly clientErrors: number; readonly serverErrors: number; readonly unauthenticated: number; readonly rateLimited: number; readonly commits: number };
  readonly lastCommitAt: string | null;
  readonly endpoints: readonly EndpointMetrics[];
}
const COMMITS = new Set(["execute", "correction_apply", "admin_correction_apply"]);

export class ServiceMetrics {
  readonly #started = new Date();
  readonly #series = new Map<string, Series>();
  #lastCommit: Date | null = null;
  constructor(private readonly clock: () => Date = () => new Date()) {}
  observe(endpoint: string, status: number, ms: number): void {
    const s: Series = this.#series.get(endpoint) ?? { count: 0, statuses: new Map(), recent: [], maxMs: 0 };
    s.count++;
    s.statuses.set(status, (s.statuses.get(status) ?? 0) + 1);
    s.recent.push(ms); if (s.recent.length > RECENT) s.recent.shift();
    s.maxMs = Math.max(s.maxMs, ms);
    this.#series.set(endpoint, s);
    if (status === 200 && COMMITS.has(endpoint)) this.#lastCommit = this.clock();
  }
  snapshot(): MetricsSnapshot {
    let requests = 0, clientErrors = 0, serverErrors = 0, unauthenticated = 0, rateLimited = 0, commits = 0;
    const endpoints: EndpointMetrics[] = [];
    for (const [endpoint, s] of [...this.#series].sort(([a], [b]) => a.localeCompare(b))) {
      requests += s.count;
      for (const [status, n] of s.statuses) {
        if (status >= 500) serverErrors += n; else if (status >= 400) clientErrors += n;
        if (status === 401) unauthenticated += n;
        if (status === 429) rateLimited += n;
        if (status === 200 && COMMITS.has(endpoint)) commits += n;
      }
      const sorted = [...s.recent].sort((a, b) => a - b);
      endpoints.push({ endpoint, count: s.count, statuses: Object.fromEntries([...s.statuses].sort(([a], [b]) => a - b).map(([k, v]) => [String(k), v])),
        p50Ms: round(percentile(sorted, 0.5)), p95Ms: round(percentile(sorted, 0.95)), maxMs: round(s.maxMs) });
    }
    return {
      startedAt: this.#started.toISOString(), uptimeSeconds: Math.max(0, Math.floor((this.clock().getTime() - this.#started.getTime()) / 1000)),
      totals: { requests, clientErrors, serverErrors, unauthenticated, rateLimited, commits },
      lastCommitAt: this.#lastCommit?.toISOString() ?? null, endpoints
    };
  }
}
