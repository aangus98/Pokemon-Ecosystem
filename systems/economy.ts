import { EntityStatus, EntityType } from "../engine/types.js";
import type { EntityId, InventoryEntry } from "../engine/types.js";
import type { WorldState } from "../saves/worldstate.js";

interface Wallet {
  balance: number;
  inventory: InventoryEntry[];
}

export interface ShopStock extends InventoryEntry {
  unitPrice: number;
}

export interface EconomySnapshot {
  wallets: (Wallet & { actorId: EntityId })[];
  shops: { shopId: EntityId; stock: ShopStock[] }[];
}

type EconomyWorld = Pick<WorldState, "entities" | "actions" | "getTime">;

function isNonnegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export class EconomySystem {
  private wallets = new Map<EntityId, Wallet>();
  private shops = new Map<EntityId, ShopStock[]>();

  constructor(private readonly world: EconomyWorld) {}

  openWallet(actorId: EntityId, balance: number, inventory: readonly InventoryEntry[] = []): void {
    if (this.world.entities.get(actorId)?.type !== EntityType.HUMAN) {
      throw new Error("A wallet requires a human owner.");
    }
    if (this.wallets.has(actorId)) throw new Error("This character already has a wallet.");
    if (!isNonnegativeInteger(balance)) throw new Error("Invalid wallet balance.");
    this.validateItems(inventory, 1);
    this.wallets.set(actorId, { balance, inventory: structuredClone([...inventory]) });
  }

  registerShop(shopId: EntityId, stock: readonly ShopStock[]): void {
    if (this.world.entities.get(shopId)?.type !== EntityType.BUSINESS) {
      throw new Error("Shop stock requires a business.");
    }
    if (this.shops.has(shopId)) throw new Error("This shop is already registered.");
    this.validateItems(stock, 0);
    if (stock.some(item => !Number.isSafeInteger(item.unitPrice) || item.unitPrice <= 0)) {
      throw new Error("Shop prices must be positive whole amounts.");
    }
    this.shops.set(shopId, structuredClone([...stock]));
  }

  getWallet(actorId: EntityId): Wallet {
    return structuredClone(this.wallets.get(actorId) ?? { balance: 0, inventory: [] });
  }

  getItemQuantity(actorId: EntityId, itemId: EntityId): number {
    return this.wallets.get(actorId)?.inventory.find(item => item.itemId === itemId)?.quantity ?? 0;
  }

  consumeItem(actorId: EntityId, itemId: EntityId, quantity: number): void {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error("Invalid consumption quantity.");
    const inventory = this.wallets.get(actorId)?.inventory;
    const item = inventory?.find(entry => entry.itemId === itemId);
    if (!inventory || !item || item.quantity < quantity) throw new Error("Insufficient inventory.");
    if (item.quantity === quantity) inventory.splice(inventory.indexOf(item), 1);
    else item.quantity -= quantity;
  }

  /** Fare charged once at boarding by an approved, transactional gateway action. */
  debit(actorId:EntityId,amount:number):void {
    if(!Number.isSafeInteger(amount)||amount<0)throw new Error("Invalid fare.");
    const wallet=this.wallets.get(actorId);
    if(!wallet||wallet.balance<amount)throw new Error("Insufficient fare balance.");
    wallet.balance-=amount;
  }

  credit(actorId: EntityId, amount: number): void {
    const wallet = this.wallets.get(actorId);
    const balance = (wallet?.balance ?? 0) + amount;
    if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(balance)) {
      throw new Error("Invalid credit amount or wallet balance overflow.");
    }
    if (wallet) wallet.balance = balance;
    else this.openWallet(actorId, balance);
  }

  getStock(shopId: EntityId): ShopStock[] {
    return structuredClone(this.shops.get(shopId) ?? []);
  }

  purchase(buyerId: EntityId, shopId: EntityId, itemId: EntityId, quantity: number) {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
      throw new Error("Purchase quantity must be a positive whole number.");
    }
    const { entities } = this.world;
    const buyer = entities.get(buyerId);
    const shop = entities.get(shopId);
    const location = shop?.locationId ? entities.get(shop.locationId) : undefined;
    const now = this.world.getTime();
    if (
      buyer?.type !== EntityType.HUMAN || buyer.status !== EntityStatus.ACTIVE || buyer.updatedAt > now ||
      shop?.status !== EntityStatus.ACTIVE || shop.updatedAt > now || location?.status !== EntityStatus.ACTIVE ||
      (location.type !== EntityType.LOCATION && location.type !== EntityType.HABITAT) ||
      location.updatedAt > now || buyer.locationId !== location.id
    ) {
      throw new Error("The buyer must be at the open shop.");
    }
    if (this.world.actions.getPending()?.request.actorId === buyerId) {
      throw new Error("The buyer is already performing an action.");
    }

    const stock = this.shops.get(shopId)?.find(entry => entry.itemId === itemId);
    if (!stock || quantity > stock.quantity) throw new Error("The shop has insufficient stock.");
    const wallet = this.wallets.get(buyerId);
    const total = quantity * stock.unitPrice;
    if (!Number.isSafeInteger(total) || !wallet || wallet.balance < total) {
      throw new Error("The buyer has insufficient funds.");
    }
    const item = wallet.inventory.find(entry => entry.itemId === itemId);
    const owned = (item?.quantity ?? 0) + quantity;
    if (!Number.isSafeInteger(owned)) throw new Error("Inventory quantity would overflow.");

    // All checks finish before the three records change together.
    wallet.balance -= total;
    stock.quantity -= quantity;
    if (item) item.quantity = owned;
    else wallet.inventory.push({ itemId, quantity: owned });
    return { itemId, quantity, total, balance: wallet.balance, stockRemaining: stock.quantity };
  }

  exportSnapshot(): EconomySnapshot {
    return structuredClone({
      wallets: Array.from(this.wallets, ([actorId, wallet]) => ({ actorId, ...wallet })),
      shops: Array.from(this.shops, ([shopId, stock]) => ({ shopId, stock }))
    });
  }

  restore(snapshot: EconomySnapshot): void {
    if (!snapshot || !Array.isArray(snapshot.wallets) || !Array.isArray(snapshot.shops)) {
      throw new Error("Invalid saved economy.");
    }
    const restored = new EconomySystem(this.world);
    for (const { actorId, balance, inventory } of snapshot.wallets) {
      if (!Array.isArray(inventory)) throw new Error("Invalid saved inventory.");
      restored.openWallet(actorId, balance, inventory);
    }
    for (const { shopId, stock } of snapshot.shops) restored.registerShop(shopId, stock);
    this.wallets = restored.wallets;
    this.shops = restored.shops;
  }

  private validateItems(items: readonly InventoryEntry[], minimum: number): void {
    if (!Array.isArray(items)) throw new Error("Invalid item list.");
    const ids = new Set<EntityId>();
    for (const item of items) {
      if (
        !item || this.world.entities.get(item.itemId)?.type !== EntityType.ITEM || ids.has(item.itemId) ||
        !Number.isSafeInteger(item.quantity) || item.quantity < minimum
      ) {
        throw new Error("Invalid or duplicate item quantity.");
      }
      ids.add(item.itemId);
    }
  }
}
