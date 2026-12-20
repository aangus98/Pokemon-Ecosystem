/** Phase II.9.2 — accounting.
 *
 * Money and financial histories reconcile. This is a double-entry journal
 * underneath the existing wallet and job interfaces, which keep working
 * unchanged.
 *
 * - **Accounts.** One per holder:
 *   - `person:<id>` for people's wallets;
 *   - `organization:<id>` for organization treasuries (II.9.1);
 *   - `business:<id>` for shops;
 *   - `household:<id>` for a household's joint account.
 *   System accounts record where money enters or leaves the modelled world:
 *   - `world:issuance` for opening balances;
 *   - `world:transport` for fares;
 *   - `world:delivery-clients` for courier pay;
 *   - `world:unattributed` for a bare wallet debit or credit that names no
 *     counterparty.
 * - **Transactions** have postings that sum to zero, so every movement is a
 *   pair. The journal is append-only: a mistake is undone by `reverse`, which
 *   posts the opposite entries and keeps both.
 * - **The economy posts automatically.** Opening a wallet, debits, credits,
 *   transfers and shop purchases all post. Other systems name the
 *   counterparty, for example an employer's wallet or an organization's
 *   treasury, so their movements are attributed.
 * - **Households** group people. A household statement combines the members'
 *   accounts with the joint account.
 * - **Statements** give an opening balance, entries with a running balance,
 *   and a closing balance over any period.
 * - **Audit.** It checks three things:
 *   - every transaction balances, and so do the books as a whole;
 *   - every wallet equals its account;
 *   - every organization treasury equals its account.
 *   It also reports money issued into the world and money left unattributed.
 *   A world saved before accounting existed can adopt its balances as
 *   labelled opening entries.
 * - **Closing the books (II.10.5).** The journal keeps every transaction of the
 *   current calendar year and the two before it. Older years are closed as they
 *   fall out of that window: each becomes a summary of its transactions (how
 *   many, the first and last IDs, totals by cause) and of every account's net
 *   movement. The balances at the end of the last closed year are kept as the
 *   books' opening balances. Balances, audits and statements carry on
 *   across closed years: a statement shows a closed year as one summary line. A
 *   closed transaction can no longer be reversed. This keeps a century of
 *   accounts to a bounded journal while the record of every year survives. */

import { EntityType } from "../engine/types.js";
import type { EntityId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

export const ISSUANCE = "world:issuance", UNATTRIBUTED = "world:unattributed";
export interface PostingLine { readonly account: string; readonly amount: number }
export interface Transaction {
  readonly id: string; readonly at: SimulationTime; readonly memo: string; readonly cause: string | null;
  readonly postings: readonly PostingLine[]; readonly reverses: string | null;
}
export interface Household { readonly id: string; readonly name: string; readonly members: readonly EntityId[]; readonly formedAt: SimulationTime }
export interface StatementLine { readonly transactionId: string; readonly at: SimulationTime; readonly memo: string; readonly amount: number; readonly balance: number; readonly counterparties: readonly string[] }
export interface Statement { readonly accounts: readonly string[]; readonly from: SimulationTime; readonly to: SimulationTime; readonly opening: number; readonly lines: readonly StatementLine[]; readonly closing: number }
export interface Audit {
  readonly transactions: number; readonly balanced: boolean; readonly unbalanced: readonly string[];
  readonly reconciliation: readonly { readonly account: string; readonly ledger: number; readonly actual: number; readonly ok: boolean }[];
  readonly reconciles: boolean; readonly issued: number; readonly unattributed: number;
}
/** A calendar year whose transactions have been summarised. */
export interface ClosedYear {
  readonly year: number; readonly from: SimulationTime; readonly to: SimulationTime;
  readonly transactions: number; readonly firstId: string; readonly lastId: string;
  /** Count and total moved (the sum of positive postings) by cause; "none" for no cause. */
  readonly causes: Readonly<Record<string, { readonly transactions: number; readonly amount: number }>>;
  /** Each account's net movement over the year, for every account that moved. */
  readonly net: Readonly<Record<string, number>>;
}
export interface AccountingSnapshot {
  readonly journal: Transaction[]; readonly households: Household[]; readonly closed?: ClosedYear[]; readonly next?: number;
  /** Non-zero balances at the end of the last closed year. */
  readonly opening?: Readonly<Record<string, number>>;
}

/** Calendar years kept in full besides the current one. */
export const RETAINED_YEARS = 2;

type AccountingWorld = Pick<WorldState, "entities" | "getTime" | "getCurrentDate" | "optionalModule">;

const ACCOUNT = /^(person|organization|business|household|world):[A-Za-z0-9._:-]{1,160}$/;
const text = (v: unknown): v is string => typeof v === "string" && !!v.trim() && v.length <= 200;

export class AccountingSystem {
  private journal: Transaction[] = [];
  private households = new Map<string, Household>();
  private balances = new Map<string, number>();
  private closed: ClosedYear[] = [];
  private opening: Record<string, number> = {};
  private next = 1;

  constructor(private readonly world: AccountingWorld) {}

  /** Post a balanced transaction. */
  record(o: { memo: string; cause?: string; postings: readonly PostingLine[] }): Transaction {
    if (!text(o.memo)) throw new Error("A transaction needs a memo.");
    const lines = o.postings.filter(p => p.amount !== 0);
    if (lines.length < 2) throw new Error("A transaction moves money between at least two accounts.");
    for (const p of lines) {
      if (!ACCOUNT.test(p.account)) throw new Error(`Unknown kind of account: ${p.account}.`);
      if (!Number.isSafeInteger(p.amount)) throw new Error("Amounts are whole numbers.");
    }
    if (lines.reduce((s, p) => s + p.amount, 0) !== 0) throw new Error("A transaction must balance: its postings sum to zero.");
    const t: Transaction = {
      id: this.newId(), at: this.world.getTime(), memo: o.memo, cause: o.cause ?? null,
      postings: lines.map(p => ({ ...p })), reverses: null
    };
    this.append(t);
    return structuredClone(t);
  }

  /** Undo a transaction by posting its opposite. Nothing is erased. */
  reverse(transactionId: string, reason: string): Transaction {
    const t = this.journal.find(x => x.id === transactionId);
    if (!t) {
      const year = this.closedYearOf(transactionId);
      throw new Error(year ? `That transaction is in ${year.year}, whose books are closed.` : "Unknown transaction.");
    }
    if (!text(reason)) throw new Error("A reversal needs a reason.");
    if (t.reverses || this.journal.some(x => x.reverses === transactionId)) throw new Error("That transaction is already a reversal or reversed.");
    this.checkCanReverse(t);
    const r: Transaction = {
      id: this.newId(), at: this.world.getTime(), memo: `Reversal of ${t.id}: ${reason}`, cause: t.cause,
      postings: t.postings.map(p => ({ account: p.account, amount: -p.amount })), reverses: t.id
    };
    this.append(r);
    this.applyToHolders(r);
    return structuredClone(r);
  }

  balance(account: string): number { return this.balances.get(account) ?? 0; }
  accounts(): { account: string; balance: number }[] {
    return [...this.balances].sort(([a], [b]) => a.localeCompare(b)).map(([account, balance]) => ({ account, balance }));
  }
  transaction(id: string): Transaction | undefined { const t = this.journal.find(x => x.id === id); return t && structuredClone(t); }
  /** The closed years, oldest first. */
  closedYears(): ClosedYear[] { return structuredClone(this.closed); }
  /** The closed year a transaction was summarised into, if it was. */
  closedYearOf(id: string): ClosedYear | undefined {
    const n = this.number(id);
    const y = n === null ? undefined : this.closed.find(c => this.number(c.firstId)! <= n && n <= this.number(c.lastId)!);
    return y && structuredClone(y);
  }
  transactions(filter: { account?: string; cause?: string } = {}): Transaction[] {
    return structuredClone(this.journal.filter(t => (!filter.account || t.postings.some(p => p.account === filter.account)) && (!filter.cause || t.cause === filter.cause)));
  }

  /** One account, or several taken together (as for a household), over a period. */
  statement(accounts: string | readonly string[], period: { from?: SimulationTime; to?: SimulationTime } = {}): Statement {
    const set = new Set(typeof accounts === "string" ? [accounts] : accounts), from = period.from ?? 0, to = period.to ?? this.world.getTime();
    let opening = 0, balance = 0;
    const lines: StatementLine[] = [];
    for (const c of this.closed) {
      if (c.from > to) break;
      const amount = [...set].reduce((sum, a) => sum + (c.net[a] ?? 0), 0);
      if (c.to < from) { opening += amount; balance += amount; continue; }
      if (amount === 0) continue;
      balance += amount;
      lines.push({ transactionId: `closed:${c.year}`, at: c.to, memo: `Closed year ${c.year}: ${c.transactions} transactions summarised`, amount, balance, counterparties: [] });
    }
    for (const t of this.journal) {
      if (t.at > to) break;
      const mine = t.postings.filter(p => set.has(p.account)), amount = mine.reduce((s, p) => s + p.amount, 0);
      if (!mine.length) continue;
      if (t.at < from) { opening += amount; balance += amount; continue; }
      if (amount === 0) continue; // a movement inside the group
      balance += amount;
      lines.push({ transactionId: t.id, at: t.at, memo: t.memo, amount, balance, counterparties: [...new Set(t.postings.filter(p => !set.has(p.account)).map(p => p.account))] });
    }
    return structuredClone({ accounts: [...set], from, to, opening, lines, closing: balance });
  }

  // -------------------------------------------------------------- households
  formHousehold(o: { id: string; name: string; members: readonly EntityId[] }): Household {
    if (!/^[a-z][a-z0-9-]{1,63}$/.test(o.id) || this.households.has(o.id)) throw new Error("A household needs a new lowercase ID.");
    if (!text(o.name) || !o.members.length) throw new Error("A household needs a name and members.");
    for (const m of o.members) {
      if (this.world.entities.get(m)?.type !== EntityType.HUMAN) throw new Error("Households are made of people.");
      if ([...this.households.values()].some(h => h.members.includes(m))) throw new Error(`${this.world.entities.get(m)!.name} already belongs to a household.`);
    }
    const h: Household = { id: o.id, name: o.name, members: [...new Set(o.members)], formedAt: this.world.getTime() };
    this.households.set(h.id, h);
    return structuredClone(h);
  }
  household(id: string): Household | undefined { const h = this.households.get(id); return h && structuredClone(h); }
  householdAccounts(id: string): string[] {
    const h = this.households.get(id);
    if (!h) throw new Error("Unknown household.");
    return [`household:${id}`, ...h.members.map(m => `person:${m}`)];
  }
  /** A member pays into the household's joint account. */
  contribute(householdId: string, personId: EntityId, amount: number, memo: string): Transaction {
    const h = this.households.get(householdId);
    if (!h?.members.includes(personId)) throw new Error("Only a member contributes.");
    const economy = this.economy();
    economy.debit(personId, amount, { counterparty: `household:${householdId}`, memo, cause: "household" });
    return this.journal.at(-1)!;
  }
  /** The joint account pays a member. */
  draw(householdId: string, personId: EntityId, amount: number, memo: string): Transaction {
    const h = this.households.get(householdId);
    if (!h?.members.includes(personId)) throw new Error("Only a member draws.");
    if (this.balance(`household:${householdId}`) < amount) throw new Error("The joint account cannot cover it.");
    this.economy().credit(personId, amount, { counterparty: `household:${householdId}`, memo, cause: "household" });
    return this.journal.at(-1)!;
  }

  // ------------------------------------------------------------------- audit
  audit(): Audit {
    const unbalanced = this.journal.filter(t => t.postings.reduce((s, p) => s + p.amount, 0) !== 0).map(t => t.id);
    const total = [...this.balances.values()].reduce((s, x) => s + x, 0);
    return structuredClone({
      transactions: this.closed.reduce((n, c) => n + c.transactions, 0) + this.journal.length, balanced: !unbalanced.length && total === 0, unbalanced,
      ...this.reconciliation(), issued: -this.balance(ISSUANCE), unattributed: this.balance(UNATTRIBUTED)
    });
  }

  /** For a world saved before accounting: post any difference between holders and their accounts as a labelled opening entry. */
  adoptOpeningBalances(): Transaction[] {
    const out: Transaction[] = [];
    for (const r of this.reconciliation().reconciliation) {
      if (r.ok) continue;
      out.push(this.record({ memo: "Opening balance adopted from a save made before accounting", cause: "adoption", postings: [{ account: r.account, amount: r.actual - r.ledger }, { account: ISSUANCE, amount: r.ledger - r.actual }] }));
    }
    return out;
  }

  isEmpty(): boolean { return !this.journal.length && !this.households.size && !this.closed.length; }
  exportSnapshot(): AccountingSnapshot {
    return structuredClone({ journal: this.journal, households: [...this.households.values()], ...(this.closed.length && { closed: this.closed, next: this.next, opening: Object.fromEntries(Object.entries(this.opening).sort(([x], [y]) => x.localeCompare(y))) }) });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as AccountingSnapshot;
    if (!s || !Array.isArray(s.journal) || !Array.isArray(s.households) || (s.closed !== undefined && !Array.isArray(s.closed))) throw new Error("Invalid accounting snapshot.");
    this.journal = []; this.balances.clear(); this.closed = []; this.opening = {};
    let last = 0;
    for (const c of structuredClone(s.closed ?? [])) {
      const first = this.number(c?.firstId), end = this.number(c?.lastId);
      if (!c || first === null || end === null || first !== last + 1 || end < first || !Number.isSafeInteger(c.year) || c.to < c.from || !c.net || typeof c.net !== "object") throw new Error("Invalid closed year.");
      last = end;
      this.closed.push(c);
    }
    if (this.closed.length && (!s.opening || typeof s.opening !== "object")) throw new Error("Invalid accounting snapshot: closed years without opening balances.");
    for (const [a, v] of Object.entries(s.opening ?? {})) {
      if (!Number.isSafeInteger(v)) throw new Error("Invalid opening balance.");
      if (v !== 0) { this.balances.set(a, v); this.opening[a] = v; }
    }
    this.next = s.next ?? 1;
    for (const t of structuredClone(s.journal)) {
      const n = this.number(t?.id);
      if (n === null || n <= last) throw new Error("Invalid accounting snapshot: transactions out of order.");
      last = n;
      this.append(t);
    }
    this.next = Math.max(this.next, last + 1);
    this.households = new Map(structuredClone(s.households).map(h => [h.id, h]));
  }

  // ---------------------------------------------------------------- internals
  private newId(): string {
    this.closeOldYears();
    return `tx-${String(this.next++).padStart(7, "0")}`;
  }
  private number(id: unknown): number | null {
    const m = typeof id === "string" ? /^tx-(\d+)$/.exec(id) : null;
    return m ? Number(m[1]) : null;
  }
  private yearOf(at: SimulationTime): number {
    return new Date(this.world.getCurrentDate().getTime() + (at - this.world.getTime()) * 1000).getUTCFullYear();
  }
  private yearStart(year: number): SimulationTime {
    return Math.max(0, Math.round((Date.UTC(year, 0, 1) - this.world.getCurrentDate().getTime()) / 1000) + this.world.getTime());
  }
  /** Close every year older than the retained window, oldest first. */
  private closeOldYears(): void {
    const keepFrom = this.yearOf(this.world.getTime()) - RETAINED_YEARS;
    while (this.journal.length && this.yearOf(this.journal[0]!.at) < keepFrom) {
      const year = this.yearOf(this.journal[0]!.at), end = this.yearStart(year + 1);
      let n = 0;
      while (n < this.journal.length && this.journal[n]!.at < end) n++;
      const txs = this.journal.slice(0, n);
      const causes: Record<string, { transactions: number; amount: number }> = {}, moved: Record<string, number> = {};
      for (const t of txs) {
        const c = (causes[t.cause ?? "none"] ??= { transactions: 0, amount: 0 });
        c.transactions++; c.amount += t.postings.reduce((sum, p) => sum + Math.max(0, p.amount), 0);
        for (const p of t.postings) moved[p.account] = (moved[p.account] ?? 0) + p.amount;
      }
      const net: Record<string, number> = {};
      for (const a of Object.keys(moved).sort()) { net[a] = moved[a]!; const v = (this.opening[a] ?? 0) + moved[a]!; if (v) this.opening[a] = v; else delete this.opening[a]; }
      const prev = this.closed.at(-1);
      this.closed.push({ year, from: prev ? prev.to + 1 : this.yearStart(year), to: end - 1, transactions: n, firstId: txs[0]!.id, lastId: txs.at(-1)!.id, causes, net });
      this.journal = this.journal.slice(n);
    }
  }
  private append(t: Transaction): void {
    this.journal.push(t);
    for (const p of t.postings) this.balances.set(p.account, (this.balances.get(p.account) ?? 0) + p.amount);
  }
  private reconciliation(): Pick<Audit, "reconciliation" | "reconciles"> {
    const rows: { account: string; ledger: number; actual: number; ok: boolean }[] = [];
    const economy = this.world.optionalModule("economy"), orgs = this.world.optionalModule("organizations");
    for (const w of economy?.exportSnapshot().wallets ?? []) {
      const account = `person:${w.actorId}`, ledger = this.balance(account);
      rows.push({ account, ledger, actual: w.balance, ok: ledger === w.balance });
    }
    for (const o of orgs?.list() ?? []) {
      const account = `organization:${o.id}`, ledger = this.balance(account);
      rows.push({ account, ledger, actual: o.treasury, ok: ledger === o.treasury });
    }
    rows.sort((a, b) => a.account.localeCompare(b.account));
    return { reconciliation: rows, reconciles: rows.every(r => r.ok) };
  }
  /** A reversal must be possible for the holders whose money it moves back. */
  private checkCanReverse(t: Transaction): void {
    const economy = this.world.optionalModule("economy");
    for (const p of t.postings) if (p.amount > 0 && p.account.startsWith("person:") && (economy?.getWallet(p.account.slice(7)).balance ?? 0) < p.amount)
      throw new Error("The money has already been spent; post a new, separate transaction instead.");
    for (const p of t.postings) if (p.amount > 0 && !p.account.startsWith("person:") && !p.account.startsWith("world:") && this.balance(p.account) < p.amount)
      throw new Error("The money has already been spent; post a new, separate transaction instead.");
  }
  /** Reversals also move the money back in the holders' own records. */
  private applyToHolders(t: Transaction): void {
    const economy = this.world.optionalModule("economy"), orgs = this.world.optionalModule("organizations");
    for (const p of t.postings) {
      if (p.account.startsWith("person:")) economy?.adjustForReversal(p.account.slice(7), p.amount);
      if (p.account.startsWith("organization:")) orgs?.adjustForReversal(p.account.slice(13), p.amount, t.memo);
    }
  }
  private economy() {
    const e = this.world.optionalModule("economy");
    if (!e) throw new Error("Accounts need the economy module.");
    return e;
  }
}
