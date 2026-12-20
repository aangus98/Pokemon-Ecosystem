/** Phase II.9.4 — property and finance.
 *
 * Ownership and finance affect life choices. Holders are people
 * (`person:<id>`) and organizations (`organization:<id>`, II.9.1). Every
 * movement of money is a balanced entry in the II.9.2 books, and the holders'
 * own wallets and treasuries move with it.
 *
 * - **Land.** Parcels at a place have an area, a use (farmland, residential,
 *   commercial, wild), an owner, an assessed value and a title history.
 *   - Owners sell at an agreed price; the buyer pays.
 *   - A changed use must be allowed where the parcel lies.
 * - **Regional rules.** The policies in force at the parcel's place (II.9.1)
 *   apply, from every government over it:
 *   - `land-tax` `{ perHaPerMonth }` is levied on the 1st of each month and
 *     paid to the government that set it. Unpaid tax becomes arrears, and three
 *     unpaid levies put a lien on the title, which blocks a sale.
 *   - `transfer-tax` `{ rate }` is paid by the buyer on a sale.
 *   - `land-use` `{ forbid: [uses] }` refuses those uses.
 *   - `interest-cap` `{ maxAnnualRate }` refuses dearer loans from a lender
 *     seated there.
 * - **Banking.** An organization opens a bank with a deposit rate. Depositors'
 *   money goes into its treasury and is owed back to them, with interest paid
 *   monthly while the treasury can afford it. Withdrawals are paid while the
 *   bank has the money.
 * - **Loans.** A lender's officer (with the power to spend) lends to a holder
 *   for a number of monthly instalments, amortized at an annual rate.
 *   - Loans above 500 need collateral: an unencumbered parcel the borrower owns,
 *     worth at least the loan.
 *   - Instalments fall due every 30 days. A missed instalment becomes
 *     arrears. After three missed in a row the loan defaults, and any
 *     collateral passes to the lender.
 *   - A holder who has defaulted gets no new loan.
 * - **Grants.** An organization offers fixed grants from a budget, optionally
 *   only to holders who own land of a given use in its jurisdiction. Each holder
 *   may claim a grant once.
 * - **Farming and investment.** A farmland owner can farm a parcel. This makes
 *   a II.9.3 producer whose capacity and crew follow the area. The owner puts
 *   in the starting capital and holds all the shares. Others may invest for
 *   new shares at the farm's current book value. On the 1st of each month,
 *   cash beyond a 30-day wage reserve is paid out to shareholders pro rata. */

import propertyData from "../data/property.json" with { type: "json" };
import { TIME } from "../engine/clock.js";
import type { JsonValue } from "../engine/events.js";
import { EntityType } from "../engine/types.js";
import type { EntityId, LocationId, SimulationTime } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

const TICK = "finance.day";
const DATA = propertyData as unknown as { uses: Record<string, { valuePerHa: number }>; farming: Record<string, { yieldPerHaPerDay: number; haPerWorker: number }> };
export const LAND_USES = ["farmland", "residential", "commercial", "wild"] as const;
export type LandUse = typeof LAND_USES[number];
/** `person:<id>` or `organization:<id>`. */
export type Holder = string;
const UNSECURED_LIMIT = 500, DEFAULT_AFTER = 3, LIEN_AFTER = 3;

export interface Parcel {
  readonly id: string; readonly placeId: LocationId; readonly areaHa: number; readonly use: LandUse; readonly owner: Holder; readonly value: number;
  readonly taxArrears: Readonly<Record<string, number>>; readonly unpaidLevies: number; readonly lien: boolean; readonly farmId: string | null;
  readonly title: readonly { readonly at: SimulationTime; readonly owner: Holder; readonly how: string; readonly price: number | null }[];
}
export interface Bank { readonly orgId: string; readonly depositRate: number; readonly deposits: Readonly<Record<string, number>> }
export interface Loan {
  readonly id: string; readonly lender: string; readonly borrower: Holder; readonly principal: number; readonly annualRate: number; readonly months: number;
  readonly instalment: number; readonly collateral: string | null; readonly startedAt: SimulationTime; readonly nextDue: SimulationTime;
  readonly paidInstalments: number; readonly missedInARow: number; readonly arrears: number; readonly outstanding: number;
  readonly status: "active" | "repaid" | "defaulted"; readonly history: readonly { readonly at: SimulationTime; readonly event: string }[];
}
export interface Grant { readonly id: string; readonly grantor: string; readonly purpose: string; readonly amountEach: number; readonly remaining: number; readonly requiresUse: LandUse | null; readonly claimedBy: readonly Holder[] }
export interface Farm { readonly id: string; readonly parcelId: string; readonly producerId: string; readonly shares: Readonly<Record<string, number>>; readonly dividends: readonly { readonly at: SimulationTime; readonly total: number }[] }
export interface FinanceSnapshot { readonly parcels: Parcel[]; readonly banks: Bank[]; readonly loans: Loan[]; readonly grants: Grant[]; readonly farms: Farm[]; readonly lastMonth: string | null }

type FinanceWorld = Pick<WorldState, "entities" | "events" | "getTime" | "getCurrentDate" | "optionalModule">;

const slug = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z0-9-]{1,63}$/.test(v);

export class FinanceSystem {
  private parcels = new Map<string, Parcel>();
  private banks = new Map<string, Bank>();
  private loans: Loan[] = [];
  private grants = new Map<string, Grant>();
  private farms = new Map<string, Farm>();
  private lastMonth: string | null = null;

  constructor(private readonly world: FinanceWorld) {
    world.events.registerHandler(TICK, { routine: true, execute: (_e, report) => report(this.day()) });
  }

  // ---------------------------------------------------------------- money
  /** What a holder can spend. */
  balanceOf(holder: Holder): number {
    if (holder.startsWith("person:")) return this.world.optionalModule("economy")?.getWallet(holder.slice(7)).balance ?? 0;
    if (holder.startsWith("organization:")) return this.orgs().get(holder.slice(13))?.treasury ?? 0;
    if (holder.startsWith("business:")) return this.world.optionalModule("markets")?.producer(holder.slice(9)).cash ?? 0;
    throw new Error(`Unknown holder: ${holder}.`);
  }

  /** Move money between holders as one balanced entry. */
  private move(from: string, to: string, amount: number, memo: string, cause: string): void {
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Amounts are positive whole numbers.");
    if (this.balanceOf(from) < amount) throw new Error(`${this.label(from)} cannot cover ${amount}.`);
    this.adjust(from, -amount, to, memo);
    this.adjust(to, amount, from, memo);
    this.world.optionalModule("accounting")?.record({ memo, cause, postings: [{ account: from, amount: -amount }, { account: to, amount }] });
  }
  private adjust(holder: string, delta: number, counterparty: string, memo: string): void {
    if (holder.startsWith("person:")) this.economy().adjustBalance(holder.slice(7), delta);
    else if (holder.startsWith("organization:")) this.orgs().adjustTreasury(holder.slice(13), delta, counterparty, memo);
    else if (holder.startsWith("business:")) this.markets().adjustCash(holder.slice(9), delta);
    else throw new Error(`Unknown holder: ${holder}.`);
  }

  // ----------------------------------------------------------------- land
  registerParcel(o: { id: string; placeId: LocationId; areaHa: number; use: LandUse; owner: Holder; value?: number }): Parcel {
    if (!slug(o.id) || this.parcels.has(o.id)) throw new Error("A parcel needs a new lowercase ID.");
    const t = this.world.entities.get(o.placeId)?.type;
    if (t !== EntityType.LOCATION && t !== EntityType.HABITAT) throw new Error("A parcel lies at a place.");
    if (!(o.areaHa > 0) || !LAND_USES.includes(o.use)) throw new Error("A parcel needs an area and a known use.");
    this.holder(o.owner);
    this.checkUse(o.placeId, o.use);
    const value = o.value ?? Math.round(o.areaHa * DATA.uses[o.use]!.valuePerHa);
    const p: Parcel = { id: o.id, placeId: o.placeId, areaHa: o.areaHa, use: o.use, owner: o.owner, value, taxArrears: {}, unpaidLevies: 0, lien: false, farmId: null,
      title: [{ at: this.world.getTime(), owner: o.owner, how: "Registered", price: null }] };
    this.parcels.set(p.id, p);
    this.schedule();
    return structuredClone(p);
  }

  sell(parcelId: string, o: { buyer: Holder; price: number; by: EntityId; buyerBy?: EntityId }): Parcel {
    const p = this.parcel(parcelId);
    this.authorize(p.owner, o.by, "sell this parcel");
    this.holder(o.buyer);
    if (o.buyer === p.owner) throw new Error("The buyer already owns it.");
    if (o.buyer.startsWith("organization:")) this.authorize(o.buyer, o.buyerBy ?? o.by, "buy for the organization");
    if (p.lien) throw new Error("A lien for unpaid tax blocks the sale.");
    if (this.loans.some(l => l.collateral === parcelId && l.status === "active")) throw new Error("The parcel secures a loan; repay it first.");
    if (!Number.isSafeInteger(o.price) || o.price <= 0) throw new Error("A sale needs a price.");
    const taxes = this.policies(p.placeId, "transfer-tax").map(x => ({ gov: x.organizationId, due: Math.round(o.price * Number((x.value as { rate: number }).rate)) })).filter(x => x.due > 0);
    const needed = o.price + taxes.reduce((s, x) => s + x.due, 0);
    if (this.balanceOf(o.buyer) < needed) throw new Error(`${this.label(o.buyer)} needs ${needed}, the price and transfer tax.`);
    this.move(o.buyer, p.owner, o.price, `Purchase of parcel ${p.id}`, "property");
    for (const t of taxes) this.move(o.buyer, `organization:${t.gov}`, t.due, `Transfer tax on parcel ${p.id}`, "tax");
    if (p.farmId) this.transferShares(p.farmId, p.owner, o.buyer);
    return this.setParcel(parcelId, { owner: o.buyer, value: o.price, title: [...p.title, { at: this.world.getTime(), owner: o.buyer, how: "Sold", price: o.price }] });
  }

  changeUse(parcelId: string, use: LandUse, by: EntityId): Parcel {
    const p = this.parcel(parcelId);
    this.authorize(p.owner, by, "change the use of this parcel");
    if (!LAND_USES.includes(use)) throw new Error("Unknown use.");
    if (p.farmId && use !== "farmland") throw new Error("Stop farming it first.");
    this.checkUse(p.placeId, use);
    return this.setParcel(parcelId, { use, title: [...p.title, { at: this.world.getTime(), owner: p.owner, how: `Use changed to ${use}`, price: null }] });
  }

  /** Pay off tax arrears; the lien lifts when nothing is owed. */
  payTaxArrears(parcelId: string, by: EntityId): Parcel {
    const p = this.parcel(parcelId);
    this.authorize(p.owner, by, "pay this parcel's tax");
    for (const [gov, due] of Object.entries(p.taxArrears)) if (due > 0) this.move(p.owner, `organization:${gov}`, due, `Tax arrears on parcel ${p.id}`, "tax");
    return this.setParcel(parcelId, { taxArrears: {}, unpaidLevies: 0, lien: false });
  }

  // -------------------------------------------------------------- banking
  openBank(orgId: string, depositRate: number, by: EntityId): Bank {
    this.authorize(`organization:${orgId}`, by, "open a bank");
    if (this.banks.has(orgId)) throw new Error("Already a bank.");
    if (!(depositRate >= 0 && depositRate < 1)) throw new Error("A deposit rate is a yearly fraction.");
    const b: Bank = { orgId, depositRate, deposits: {} };
    this.banks.set(orgId, b);
    this.schedule();
    return structuredClone(b);
  }
  deposit(orgId: string, personId: EntityId, amount: number): Bank {
    const b = this.bank(orgId), who = `person:${personId}`;
    this.move(who, `organization:${orgId}`, amount, "Bank deposit", "banking");
    return this.setBank(orgId, { deposits: { ...b.deposits, [who]: (b.deposits[who] ?? 0) + amount } });
  }
  withdraw(orgId: string, personId: EntityId, amount: number): Bank {
    const b = this.bank(orgId), who = `person:${personId}`;
    if ((b.deposits[who] ?? 0) < amount) throw new Error("More than is on deposit.");
    if (this.balanceOf(`organization:${orgId}`) < amount) throw new Error("The bank cannot pay out that much today.");
    this.move(`organization:${orgId}`, who, amount, "Bank withdrawal", "banking");
    return this.setBank(orgId, { deposits: { ...b.deposits, [who]: b.deposits[who]! - amount } });
  }

  // ---------------------------------------------------------------- loans
  lend(o: { id: string; lender: string; borrower: Holder; amount: number; annualRate: number; months: number; collateral?: string; by: EntityId; borrowerBy?: EntityId }): Loan {
    if (!slug(o.id) || this.loans.some(l => l.id === o.id)) throw new Error("A loan needs a new lowercase ID.");
    const lender = this.orgs().get(o.lender);
    if (!lender) throw new Error("Unknown lender.");
    this.authorize(`organization:${o.lender}`, o.by, "lend for the organization");
    this.holder(o.borrower);
    if (o.borrower.startsWith("organization:")) this.authorize(o.borrower, o.borrowerBy ?? o.by, "borrow for the organization");
    if (!Number.isSafeInteger(o.amount) || o.amount <= 0 || !Number.isSafeInteger(o.months) || o.months < 1 || !(o.annualRate >= 0)) throw new Error("A loan needs an amount, a term and a rate.");
    for (const cap of this.policies(lender.seatId, "interest-cap")) {
      const max = Number((cap.value as { maxAnnualRate: number }).maxAnnualRate);
      if (o.annualRate > max) throw new Error(`${this.orgs().get(cap.organizationId)!.name} caps interest at ${Math.round(max * 100)}% a year.`);
    }
    if (this.loans.some(l => l.borrower === o.borrower && l.status === "defaulted")) throw new Error(`${this.label(o.borrower)} has defaulted on a loan.`);
    if (o.collateral) {
      const p = this.parcel(o.collateral);
      if (p.owner !== o.borrower) throw new Error("Collateral must be the borrower's own land.");
      if (p.lien || this.loans.some(l => l.collateral === p.id && l.status === "active")) throw new Error("That parcel is already encumbered.");
      if (p.value < o.amount) throw new Error(`The parcel is worth ${p.value}, less than the loan.`);
    } else if (o.amount > UNSECURED_LIMIT) throw new Error(`Loans above ${UNSECURED_LIMIT} need land as collateral.`);
    const r = o.annualRate / 12, instalment = Math.ceil(r === 0 ? o.amount / o.months : o.amount * r / (1 - Math.pow(1 + r, -o.months)));
    this.move(`organization:${o.lender}`, o.borrower, o.amount, `Loan ${o.id}`, `loan:${o.id}`);
    const now = this.world.getTime();
    const loan: Loan = { id: o.id, lender: o.lender, borrower: o.borrower, principal: o.amount, annualRate: o.annualRate, months: o.months, instalment,
      collateral: o.collateral ?? null, startedAt: now, nextDue: now + 30 * TIME.DAY, paidInstalments: 0, missedInARow: 0, arrears: 0, outstanding: instalment * o.months,
      status: "active", history: [{ at: now, event: `Lent ${o.amount} at ${Math.round(o.annualRate * 1000) / 10}% for ${o.months} months: ${instalment} a month.` }] };
    this.loans.push(loan);
    this.schedule();
    return structuredClone(loan);
  }

  // --------------------------------------------------------------- grants
  offerGrant(o: { id: string; grantor: string; purpose: string; amountEach: number; budget: number; requiresUse?: LandUse; by: EntityId }): Grant {
    if (!slug(o.id) || this.grants.has(o.id)) throw new Error("A grant needs a new lowercase ID.");
    this.authorize(`organization:${o.grantor}`, o.by, "offer grants");
    if (!Number.isSafeInteger(o.amountEach) || o.amountEach <= 0 || !Number.isSafeInteger(o.budget) || o.budget < o.amountEach) throw new Error("A grant needs an amount and a budget for at least one.");
    const g: Grant = { id: o.id, grantor: o.grantor, purpose: o.purpose, amountEach: o.amountEach, remaining: o.budget, requiresUse: o.requiresUse ?? null, claimedBy: [] };
    this.grants.set(g.id, g);
    return structuredClone(g);
  }
  claimGrant(grantId: string, claimant: Holder): Grant {
    const g = this.grants.get(grantId);
    if (!g) throw new Error("Unknown grant.");
    this.holder(claimant);
    if (g.claimedBy.includes(claimant)) throw new Error("Already claimed.");
    if (g.remaining < g.amountEach) throw new Error("The grant's budget is spent.");
    if (g.requiresUse) {
      const org = this.orgs().get(g.grantor)!;
      const eligible = [...this.parcels.values()].some(p => p.owner === claimant && p.use === g.requiresUse &&
        (org.kind !== "government" || this.orgs().governmentsOver(p.placeId).some(x => x.id === org.id)));
      if (!eligible) throw new Error(`Only for owners of ${g.requiresUse}${org.kind === "government" ? ` within ${org.name}'s jurisdiction` : ""}.`);
    }
    this.move(`organization:${g.grantor}`, claimant, g.amountEach, `Grant: ${g.purpose}`, `grant:${g.id}`);
    const next = { ...g, remaining: g.remaining - g.amountEach, claimedBy: [...g.claimedBy, claimant] };
    this.grants.set(g.id, next);
    return structuredClone(next);
  }

  // -------------------------------------------------- farming and investment
  farm(parcelId: string, o: { marketId: string; good: string; capital: number; name: string; by: EntityId }): Farm {
    const p = this.parcel(parcelId);
    this.authorize(p.owner, o.by, "farm this parcel");
    if (p.use !== "farmland") throw new Error("Only farmland is farmed.");
    if (p.farmId) throw new Error("Already farmed.");
    const crop = DATA.farming[o.good];
    if (!crop) throw new Error(`Nothing grows as ${o.good} here.`);
    const id = `farm-${p.id}`;
    this.checkMarketShare(o.marketId, o.good, p.owner, Math.round(p.areaHa * crop.yieldPerHaPerDay));
    if (o.capital > 0 && this.balanceOf(p.owner) < o.capital) throw new Error(`${this.label(p.owner)} cannot cover ${o.capital}.`);
    this.markets().addProducer({ id, marketId: o.marketId, name: o.name, kind: "farm", good: o.good, capacityPerDay: Math.round(p.areaHa * crop.yieldPerHaPerDay),
      workersNeeded: Math.max(1, Math.round(p.areaHa / crop.haPerWorker)), workers: 0, capital: 0, siteId: p.placeId });
    if (o.capital > 0) this.move(p.owner, `business:${id}`, o.capital, `Capital for ${o.name}`, "investment");
    const f: Farm = { id, parcelId, producerId: id, shares: { [p.owner]: Math.max(1, o.capital) }, dividends: [] };
    this.farms.set(id, f);
    this.setParcel(parcelId, { farmId: id });
    return structuredClone(f);
  }

  /** Buy new shares at the farm's book value per share. */
  invest(farmId: string, investor: Holder, amount: number, by: EntityId): Farm {
    const f = this.farm_(farmId);
    this.authorize(investor, by, "invest");
    const cash = this.balanceOf(`business:${f.producerId}`), issued = Object.values(f.shares).reduce((s, x) => s + x, 0);
    const perShare = Math.max(1, cash) / issued, shares = Math.floor(amount / perShare);
    if (shares < 1) throw new Error("Too little to buy a share.");
    this.move(investor, `business:${f.producerId}`, amount, `Investment in ${this.markets().producer(f.producerId).name}`, "investment");
    return this.setFarm(farmId, { shares: { ...f.shares, [investor]: (f.shares[investor] ?? 0) + shares } });
  }

  // ---------------------------------------------------------------- estates (II.10.2)
  /** Settle a dead person's holdings. Deposits are drawn and debts paid first;
   *  a debt the estate cannot cover takes its collateral, and the rest is written
   *  off. Each parcel (with the farm shares on it) goes to its bequest or to the
   *  principal heir, other shares and the cash are divided by the heirs' shares. */
  settleEstate(personId: EntityId, o: { heirs: readonly { holder: Holder; share: number }[]; bequests?: Readonly<Record<string, Holder>>; memo: string }): { lines: string[]; given: { to: Holder; what: string }[]; debtsPaid: number; writtenOff: number } {
    const who = `person:${personId}`, lines: string[] = [], given: { to: Holder; what: string }[] = [], heirs = o.heirs.filter(h => h.share > 0);
    const give = (to: Holder, what: string) => { given.push({ to, what }); lines.push(`${what} to ${this.label(to)}.`); };
    for (const h of heirs) this.holder(h.holder);
    for (const to of Object.values(o.bequests ?? {})) this.holder(to);
    const principal = [...heirs].sort((a, b) => b.share - a.share)[0]?.holder ?? null;
    const cash = () => { try { return this.balanceOf(who); } catch { return 0; } };
    for (const b of [...this.banks.values()].sort((x, y) => x.orgId.localeCompare(y.orgId))) {
      const amount = Math.min(b.deposits[who] ?? 0, this.balanceOf(`organization:${b.orgId}`));
      if (amount <= 0) continue;
      this.move(`organization:${b.orgId}`, who, amount, `${o.memo}: deposit drawn`, "estate");
      this.setBank(b.orgId, { deposits: { ...b.deposits, [who]: b.deposits[who]! - amount } });
      lines.push(`Drew ${amount} on deposit at ${this.label(`organization:${b.orgId}`)}.`);
    }
    let debtsPaid = 0, writtenOff = 0;
    const now = this.world.getTime();
    for (const l of this.loans.filter(x => x.borrower === who && x.status === "active")) {
      const pay = Math.min(l.outstanding, cash());
      const lender = `organization:${l.lender}`;
      if (pay > 0) { this.move(who, lender, pay, `${o.memo}: loan ${l.id} repaid`, "estate"); debtsPaid += pay; }
      const left = l.outstanding - pay, history = [...l.history];
      if (pay > 0) history.push({ at: now, event: `The estate paid ${pay}.` });
      if (left > 0 && l.collateral && this.parcels.get(l.collateral)?.owner === who) {
        const p = this.parcel(l.collateral);
        if (p.farmId) this.transferShares(p.farmId, who, lender);
        this.setParcel(p.id, { owner: lender, title: [...p.title, { at: now, owner: lender, how: `Taken by the lender for the estate's debt`, price: null }] });
        history.push({ at: now, event: `Parcel ${p.id} taken for the remaining ${left}.` });
        lines.push(`Parcel ${p.id} went to ${this.label(lender)} for loan ${l.id}.`);
      } else if (left > 0) { writtenOff += left; history.push({ at: now, event: `${left} written off: the estate could not pay.` }); lines.push(`${left} of loan ${l.id} written off.`); }
      this.loans = this.loans.map(x => x.id === l.id ? { ...x, outstanding: 0, arrears: 0, status: left > 0 && !l.collateral ? "defaulted" as const : "repaid" as const, history } : x);
    }
    for (const p of [...this.parcels.values()].filter(x => x.owner === who).sort((a, b) => a.id.localeCompare(b.id))) {
      const to = o.bequests?.[p.id] ?? principal;
      if (!to) continue;
      if (p.farmId) this.transferShares(p.farmId, who, to);
      this.setParcel(p.id, { owner: to, title: [...p.title, { at: now, owner: to, how: `Inherited from ${this.label(who)}`, price: null }] });
      give(to, `Parcel ${p.id}`);
    }
    for (const f of [...this.farms.values()].filter(x => (x.shares[who] ?? 0) > 0).sort((a, b) => a.id.localeCompare(b.id))) {
      const n = f.shares[who]!, to = o.bequests?.[`farm:${f.id}`], shares = { ...f.shares };
      delete shares[who];
      const parts = to ? [{ holder: to, n }] : heirs.map(h => ({ holder: h.holder, n: Math.floor(n * h.share) }));
      if (!to && principal) parts.find(x => x.holder === principal)!.n += n - parts.reduce((s, x) => s + x.n, 0);
      for (const x of parts) if (x.n > 0) { shares[x.holder] = (shares[x.holder] ?? 0) + x.n; give(x.holder, `${x.n} shares in farm ${f.id}`); }
      if (parts.length) this.setFarm(f.id, { shares });
    }
    const total = cash();
    if (total > 0 && heirs.length) {
      const parts = heirs.map(h => ({ holder: h.holder, amount: Math.floor(total * h.share) }));
      parts.find(x => x.holder === principal)!.amount += total - parts.reduce((s, x) => s + x.amount, 0);
      for (const x of parts) if (x.amount > 0) { this.move(who, x.holder, x.amount, `${o.memo}: inheritance`, "estate"); give(x.holder, `${x.amount} in cash`); }
    }
    return { lines, given, debtsPaid, writtenOff };
  }

  // ------------------------------------------------------------------- reads
  getParcel(id: string): Parcel | undefined { const p = this.parcels.get(id); return p && structuredClone(p); }
  parcelsOf(holder: Holder): Parcel[] { return structuredClone([...this.parcels.values()].filter(p => p.owner === holder)); }
  getLoan(id: string): Loan | undefined { return structuredClone(this.loans.find(l => l.id === id)); }
  loansOf(holder: Holder): Loan[] { return structuredClone(this.loans.filter(l => l.borrower === holder)); }
  getBank(orgId: string): Bank | undefined { const b = this.banks.get(orgId); return b && structuredClone(b); }
  getGrant(id: string): Grant | undefined { const g = this.grants.get(id); return g && structuredClone(g); }
  getFarm(id: string): Farm | undefined { const f = this.farms.get(id); return f && structuredClone(f); }
  /** Land, deposits and farm shares, less what is owed on loans. */
  netWorth(holder: Holder): { cash: number; land: number; deposits: number; shares: number; debts: number; net: number } {
    const cash = this.balanceOf(holder), land = [...this.parcels.values()].filter(p => p.owner === holder).reduce((s, p) => s + p.value, 0);
    const deposits = [...this.banks.values()].reduce((s, b) => s + (b.deposits[holder] ?? 0), 0);
    const shares = Math.round([...this.farms.values()].reduce((s, f) => {
      const issued = Object.values(f.shares).reduce((a, x) => a + x, 0);
      return s + (f.shares[holder] ?? 0) / issued * this.balanceOf(`business:${f.producerId}`);
    }, 0));
    const debts = this.loans.filter(l => l.borrower === holder && l.status !== "repaid").reduce((s, l) => s + l.outstanding, 0);
    return { cash, land, deposits, shares, debts, net: cash + land + deposits + shares - debts };
  }

  isEmpty(): boolean { return !this.parcels.size && !this.banks.size && !this.loans.length && !this.grants.size; }
  exportSnapshot(): FinanceSnapshot {
    return structuredClone({ parcels: [...this.parcels.values()], banks: [...this.banks.values()], loans: this.loans, grants: [...this.grants.values()], farms: [...this.farms.values()], lastMonth: this.lastMonth });
  }
  restore(snapshot: unknown): void {
    const s = snapshot as FinanceSnapshot;
    if (!s || !Array.isArray(s.parcels) || !Array.isArray(s.banks) || !Array.isArray(s.loans) || !Array.isArray(s.grants) || !Array.isArray(s.farms)) throw new Error("Invalid finance snapshot.");
    const c = structuredClone(s);
    this.parcels = new Map(c.parcels.map(x => [x.id, x])); this.banks = new Map(c.banks.map(x => [x.orgId, x]));
    this.loans = c.loans; this.grants = new Map(c.grants.map(x => [x.id, x])); this.farms = new Map(c.farms.map(x => [x.id, x]));
    this.lastMonth = c.lastMonth ?? null;
  }

  // ---------------------------------------------------------------- the daily round
  private day(): JsonValue {
    const now = this.world.getTime(), date = this.world.getCurrentDate(), month = date.toISOString().slice(0, 7);
    let instalments = 0, levies = 0;
    for (const loan of [...this.loans]) {
      if (loan.status !== "active" || loan.nextDue > now) continue;
      instalments++;
      this.collect(loan.id);
    }
    if (date.getUTCDate() === 1 && this.lastMonth !== month) {
      this.lastMonth = month;
      levies = this.levyLandTax();
      this.payInterest();
      this.payDividends();
    }
    return { instalments, levies };
  }

  private collect(loanId: string): void {
    const loan = this.loans.find(l => l.id === loanId)!, now = this.world.getTime(), lender = `organization:${loan.lender}`;
    const due = Math.min(loan.outstanding, loan.instalment + loan.arrears), canPay = Math.min(due, this.balanceOf(loan.borrower));
    if (canPay > 0) this.move(loan.borrower, lender, canPay, `Instalment on loan ${loan.id}`, `loan:${loan.id}`);
    const short = due - canPay, outstanding = loan.outstanding - canPay;
    const history = [...loan.history, { at: now, event: short === 0 ? `Paid ${canPay}.` : `Paid ${canPay} of ${due}; ${short} in arrears.` }];
    const missed = short > 0 ? loan.missedInARow + 1 : 0;
    let status: Loan["status"] = outstanding <= 0 ? "repaid" : "active";
    if (status === "repaid") history.push({ at: now, event: "Repaid in full." });
    if (status === "active" && missed >= DEFAULT_AFTER) {
      status = "defaulted";
      if (loan.collateral) {
        const p = this.parcel(loan.collateral);
        if (p.farmId) this.transferShares(p.farmId, p.owner, lender);
        this.setParcel(p.id, { owner: lender, title: [...p.title, { at: now, owner: lender, how: `Foreclosed for loan ${loan.id}`, price: null }] });
        history.push({ at: now, event: `Defaulted after ${missed} missed instalments; parcel ${p.id} passes to the lender.` });
      } else history.push({ at: now, event: `Defaulted after ${missed} missed instalments.` });
    }
    this.loans = this.loans.map(l => l.id === loanId ? { ...l, outstanding, arrears: short, missedInARow: missed, paidInstalments: l.paidInstalments + (short === 0 ? 1 : 0),
      nextDue: l.nextDue + 30 * TIME.DAY, status, history } : l);
  }

  private levyLandTax(): number {
    let n = 0;
    for (const p of [...this.parcels.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      const taxes = this.policies(p.placeId, "land-tax");
      if (!taxes.length) continue;
      const arrears = { ...p.taxArrears };
      let unpaid = false;
      for (const t of taxes) {
        const due = Math.round(p.areaHa * Number((t.value as { perHaPerMonth: number }).perHaPerMonth));
        if (due <= 0 || p.owner === `organization:${t.organizationId}`) continue;
        n++;
        const paid = Math.min(due, this.balanceOf(p.owner));
        if (paid > 0) this.move(p.owner, `organization:${t.organizationId}`, paid, `Land tax on parcel ${p.id}`, "tax");
        if (paid < due) { arrears[t.organizationId] = (arrears[t.organizationId] ?? 0) + due - paid; unpaid = true; }
      }
      const unpaidLevies = unpaid ? p.unpaidLevies + 1 : 0;
      this.setParcel(p.id, { taxArrears: arrears, unpaidLevies, lien: p.lien || unpaidLevies >= LIEN_AFTER });
    }
    return n;
  }

  private payInterest(): void {
    for (const b of [...this.banks.values()].sort((x, y) => x.orgId.localeCompare(y.orgId))) {
      const deposits = { ...b.deposits };
      for (const [who, amount] of Object.entries(b.deposits).sort(([a], [c]) => a.localeCompare(c))) {
        const interest = Math.floor(amount * b.depositRate / 12);
        if (interest > 0 && this.balanceOf(`organization:${b.orgId}`) >= interest) {
          this.move(`organization:${b.orgId}`, who, interest, "Interest on deposit", "banking");
        }
      }
      this.setBank(b.orgId, { deposits });
    }
  }

  private payDividends(): void {
    const now = this.world.getTime();
    for (const f of [...this.farms.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      const producer = this.markets().producer(f.producerId), wage = this.markets().market(producer.marketId).wage;
      const surplus = producer.cash - 30 * producer.workersNeeded * wage;
      if (surplus <= 0) continue;
      const issued = Object.values(f.shares).reduce((s, x) => s + x, 0);
      let paid = 0;
      for (const [holder, n] of Object.entries(f.shares).sort(([a], [b]) => a.localeCompare(b))) {
        const amount = Math.floor(surplus * n / issued);
        if (amount > 0) { this.move(`business:${f.producerId}`, holder, amount, `Dividend from ${producer.name}`, "investment"); paid += amount; }
      }
      this.setFarm(f.id, { dividends: [...f.dividends, { at: now, total: paid }] });
    }
  }

  // ---------------------------------------------------------------- internals
  private transferShares(farmId: string, from: Holder, to: Holder): void {
    const f = this.farm_(farmId), n = f.shares[from] ?? 0;
    if (!n) return;
    const shares = { ...f.shares, [to]: (f.shares[to] ?? 0) + n };
    delete shares[from];
    this.setFarm(farmId, { shares });
  }
  /** Competition rule (II.9.5): no holder may control more than the allowed share of a good's capacity in a market. */
  private checkMarketShare(marketId: string, good: string, holder: Holder, added: number): void {
    const markets = this.markets(), market = markets.market(marketId);
    const rules = this.policies(market.placeId, "max-market-share");
    if (!rules.length) return;
    const producers = markets.exportSnapshot().producers.filter(p => p.marketId === marketId && p.good === good);
    const controller = (producerId: string) => {
      const f = [...this.farms.values()].find(x => x.producerId === producerId);
      return f ? Object.entries(f.shares).sort(([, a], [, b]) => b - a)[0]![0] : null;
    };
    const total = producers.reduce((s, p) => s + p.capacityPerDay, 0) + added;
    const mine = producers.filter(p => controller(p.id) === holder).reduce((s, p) => s + p.capacityPerDay, 0) + added;
    for (const r of rules) {
      const share = Number((r.value as { share: number }).share);
      if (mine / total > share) throw new Error(`${this.orgs().get(r.organizationId)!.name} limits any one holder to ${Math.round(share * 100)}% of ${good} capacity at ${market.name}; this would be ${Math.round(mine / total * 100)}%.`);
    }
  }
  private checkUse(placeId: LocationId, use: LandUse): void {
    for (const p of this.policies(placeId, "land-use")) {
      const forbid = (p.value as { forbid?: string[] }).forbid ?? [];
      if (forbid.includes(use)) throw new Error(`${this.orgs().get(p.organizationId)!.name} does not allow ${use} land here.`);
    }
  }
  private policies(placeId: LocationId, kind: string) {
    return this.world.optionalModule("organizations")?.policiesAt(placeId).filter(p => p.kind === kind) ?? [];
  }
  /** A person acts for themselves; for an organization they need the power to spend. */
  private authorize(holder: Holder, by: EntityId, what: string): void {
    if (holder.startsWith("person:")) { if (holder.slice(7) !== by) throw new Error(`Only the owner can ${what}.`); return; }
    const org = this.orgs().get(holder.slice(13));
    if (!org) throw new Error(`Unknown holder: ${holder}.`);
    if (!this.orgs().powersOf(org.id, by).includes("spend")) throw new Error(`${this.world.entities.get(by)?.name ?? by} cannot ${what} for ${org.name}.`);
  }
  private holder(h: Holder): void {
    if (h.startsWith("person:") && this.world.entities.get(h.slice(7))?.type === EntityType.HUMAN) return;
    if (h.startsWith("organization:") && this.orgs().get(h.slice(13))) return;
    throw new Error(`Unknown holder: ${h}.`);
  }
  private label(h: string): string {
    if (h.startsWith("person:")) return this.world.entities.get(h.slice(7))?.name ?? h;
    if (h.startsWith("organization:")) return this.orgs().get(h.slice(13))?.name ?? h;
    if (h.startsWith("business:")) return this.world.optionalModule("markets")?.producer(h.slice(9)).name ?? h;
    return h;
  }
  private economy() { const e = this.world.optionalModule("economy"); if (!e) throw new Error("Finance needs the economy module."); return e; }
  private orgs() { const o = this.world.optionalModule("organizations"); if (!o) throw new Error("Finance needs the organizations module."); return o; }
  private markets() { const m = this.world.optionalModule("markets"); if (!m) throw new Error("Farming needs the markets module."); return m; }
  private parcel(id: string): Parcel { const p = this.parcels.get(id); if (!p) throw new Error("Unknown parcel."); return p; }
  private bank(id: string): Bank { const b = this.banks.get(id); if (!b) throw new Error("Not a bank."); return b; }
  private farm_(id: string): Farm { const f = this.farms.get(id); if (!f) throw new Error("Unknown farm."); return f; }
  private setParcel(id: string, c: Partial<Parcel>): Parcel { const p = { ...this.parcel(id), ...c }; this.parcels.set(id, p); return structuredClone(p); }
  private setBank(id: string, c: Partial<Bank>): Bank { const b = { ...this.bank(id), ...c }; this.banks.set(id, b); return structuredClone(b); }
  private setFarm(id: string, c: Partial<Farm>): Farm { const f = { ...this.farm_(id), ...c }; this.farms.set(id, f); return structuredClone(f); }
  private schedule(): void {
    if (this.world.events.getPending().some(x => x.type === TICK)) return;
    const d = this.world.getCurrentDate(), into = d.getUTCHours() * TIME.HOUR + d.getUTCMinutes() * TIME.MINUTE + d.getUTCSeconds();
    this.world.events.schedule({ type: TICK, kind: "recurring", dueAt: this.world.getTime() + TIME.DAY - into, repeatEvery: TIME.DAY, entityIds: [] });
  }
}
