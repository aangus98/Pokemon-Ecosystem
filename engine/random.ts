
// ==========================================
// Pokemon Ecosystem
// Core Engine — Randomness Engine
// ==========================================

import { randomBytes } from "node:crypto";

// ==========================================
// Random State
// ==========================================

export interface RandomSnapshot {
  algorithm: "mulberry32";
  seed: number;
  state: number;
  draws: number;
}

// ==========================================
// Weighted Selection
// ==========================================

export interface WeightedOption<T> {
  value: T;
  weight: number;
}

// ==========================================
// Dice Results
// ==========================================

export interface DiceResult {
  count: number;
  sides: number;
  rolls: number[];
  modifier: number;
  subtotal: number;
  total: number;
}

// ==========================================
// Constants
// ==========================================

const UINT32_RANGE = 4294967296;

// ==========================================
// Seed Generation
// ==========================================

export function generateSeed(): number {
  return randomBytes(4).readUInt32LE(0);
}

export function hashSeed(value: string): number {
  let hash = 2166136261;

  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  return hash >>> 0;
}

// ==========================================
// Randomness Engine
// ==========================================

export class RandomEngine {

  private seed: number;

  private state: number;

  private draws = 0;

  constructor(seed: number | string = generateSeed()) {

    const numericSeed =
      typeof seed === "string"
        ? hashSeed(seed)
        : seed;

    if (
      !Number.isInteger(numericSeed) ||
      numericSeed < 0 ||
      numericSeed >= UINT32_RANGE
    ) {
      throw new Error("Invalid random seed.");
    }

    this.seed = numericSeed;
    this.state = numericSeed;
  }

  // ========================================
  // Core Random Number Generator
  // ========================================

  next(): number {

    if (this.draws >= Number.MAX_SAFE_INTEGER) {
      throw new Error("Random draw counter overflow.");
    }

    this.state =
      (this.state + 0x6D2B79F5) >>> 0;

    let value = this.state;

    value = Math.imul(
      value ^ (value >>> 15),
      value | 1
    );

    value ^= value + Math.imul(
      value ^ (value >>> 7),
      value | 61
    );

    this.draws += 1;

    return (
      (value ^ (value >>> 14)) >>> 0
    ) / UINT32_RANGE;
  }

  // ========================================
  // Random Information
  // ========================================

  getSeed(): number {
    return this.seed;
  }

  getDrawCount(): number {
    return this.draws;
  }

  // ========================================
  // Random Integer
  // ========================================

  integer(min: number, max: number): number {

    if (
      !Number.isSafeInteger(min) ||
      !Number.isSafeInteger(max) ||
      min > max
    ) {
      throw new Error("Invalid integer range.");
    }

    const range = max - min + 1;

    if (
      !Number.isSafeInteger(range) ||
      range > UINT32_RANGE
    ) {
      throw new Error("Integer range is too large.");
    }

    // Rejection sampling prevents modulo bias.

    const limit =
      Math.floor(UINT32_RANGE / range) * range;

    let value: number;

    do {
      value = Math.floor(
        this.next() * UINT32_RANGE
      );
    } while (value >= limit);

    return min + (value % range);
  }

  // ========================================
  // Random Decimal
  // ========================================

  decimal(min: number, max: number): number {

    if (
      !Number.isFinite(min) ||
      !Number.isFinite(max) ||
      min > max ||
      !Number.isFinite(max - min)
    ) {
      throw new Error("Invalid decimal range.");
    }

    if (min === max) {
      return min;
    }

    return min + this.next() * (max - min);
  }

  // ========================================
  // Probability Checks
  // ========================================

  chance(probability: number): boolean {

    if (
      !Number.isFinite(probability) ||
      probability < 0 ||
      probability > 1
    ) {
      throw new Error(
        "Probability must be between 0 and 1."
      );
    }

    if (probability === 0) return false;
    if (probability === 1) return true;

    return this.next() < probability;
  }

  percentage(percent: number): boolean {
    return this.chance(percent / 100);
  }

  // ========================================
  // Dice Rolling
  // ========================================

  roll(sides: number): number {

    if (
      !Number.isSafeInteger(sides) ||
      sides < 2 ||
      sides > UINT32_RANGE
    ) {
      throw new Error("Invalid number of dice sides.");
    }

    return this.integer(1, sides);
  }

  dice(
    count: number,
    sides: number,
    modifier = 0
  ): DiceResult {

    if (
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > 10000
    ) {
      throw new Error("Invalid dice count.");
    }

    if (
      !Number.isSafeInteger(sides) ||
      sides < 2 ||
      sides > UINT32_RANGE
    ) {
      throw new Error("Invalid number of dice sides.");
    }

    if (
      !Number.isSafeInteger(modifier) ||
      !Number.isSafeInteger(count * sides + modifier) ||
      !Number.isSafeInteger(count + modifier)
    ) {
      throw new Error("Invalid dice modifier or total.");
    }

    const rolls: number[] = [];

    for (let i = 0; i < count; i++) {
      rolls.push(this.roll(sides));
    }

    const subtotal = rolls.reduce(
      (sum, roll) => sum + roll,
      0
    );

    return {
      count,
      sides,
      rolls,
      modifier,
      subtotal,
      total: subtotal + modifier
    };
  }

  // ========================================
  // Random Selection
  // ========================================

  pick<T>(items: readonly T[]): T {

    if (items.length === 0) {
      throw new Error(
        "Cannot select from an empty collection."
      );
    }

    return items[
      this.integer(0, items.length - 1)
    ]!;
  }

  // ========================================
  // Weighted Selection
  // ========================================

  weighted<T>(
    options: readonly WeightedOption<T>[]
  ): T {

    if (options.length === 0) {
      throw new Error(
        "Weighted collection cannot be empty."
      );
    }

    let totalWeight = 0;

    for (const option of options) {

      if (
        !Number.isFinite(option.weight) ||
        option.weight < 0
      ) {
        throw new Error("Invalid selection weight.");
      }

      totalWeight += option.weight;
    }

    if (
      !Number.isFinite(totalWeight) ||
      totalWeight <= 0
    ) {
      throw new Error("Invalid total weight.");
    }

    const target = this.next() * totalWeight;

    let cumulativeWeight = 0;

    for (const option of options) {

      cumulativeWeight += option.weight;

      if (target < cumulativeWeight) {
        return option.value;
      }
    }

    // Floating-point fallback.

    for (let i = options.length - 1; i >= 0; i--) {
      const option = options[i];

      if (option && option.weight > 0) {
        return option.value;
      }
    }

    throw new Error("Weighted selection failed.");
  }

  // ========================================
  // Shuffle
  // ========================================

  shuffle<T>(items: readonly T[]): T[] {

    const result = [...items];

    for (let i = result.length - 1; i > 0; i--) {

      const j = this.integer(0, i);

      const temporary = result[i]!;

      result[i] = result[j]!;
      result[j] = temporary;
    }

    return result;
  }

  // ========================================
  // Normal Distribution
  // ========================================

  normal(mean = 0, standardDeviation = 1): number {

    if (
      !Number.isFinite(mean) ||
      !Number.isFinite(standardDeviation) ||
      standardDeviation < 0
    ) {
      throw new Error(
        "Invalid normal distribution parameters."
      );
    }

    if (standardDeviation === 0) {
      return mean;
    }

    let u = 0;

    while (u === 0) {
      u = this.next();
    }

    const v = this.next();

    const standardNormal =
      Math.sqrt(-2 * Math.log(u)) *
      Math.cos(2 * Math.PI * v);

    return mean +
      standardNormal * standardDeviation;
  }

  // ========================================
  // Random State Persistence
  // ========================================

  exportSnapshot(): RandomSnapshot {
    return {
      algorithm: "mulberry32",
      seed: this.seed,
      state: this.state,
      draws: this.draws
    };
  }

  static fromSnapshot(snapshot: RandomSnapshot): RandomEngine {
    if (snapshot.algorithm !== "mulberry32") {
      throw new Error("Unsupported random number algorithm.");
    }

    if (
      !Number.isInteger(snapshot.state) ||
      snapshot.state < 0 ||
      snapshot.state >= UINT32_RANGE
    ) {
      throw new Error("Invalid random state.");
    }

    if (
      !Number.isSafeInteger(snapshot.draws) ||
      snapshot.draws < 0
    ) {
      throw new Error("Invalid random draw count.");
    }

    const engine = new RandomEngine(snapshot.seed);

    engine.state = snapshot.state;
    engine.draws = snapshot.draws;

    return engine;
  }
}
