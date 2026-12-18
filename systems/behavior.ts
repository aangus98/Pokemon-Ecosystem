import type { LocationId, NpcProfile, Personality, SimulationTime } from "../engine/types.js";

const neutralPersonality: Personality = Object.freeze({
  openness: 50, conscientiousness: 50, extraversion: 50, agreeableness: 50,
  emotionalStability: 50, ambition: 50, courage: 50, compassion: 50, integrity: 50, patience: 50
});

const priority = { commitment: 3, routine: 2, discretionary: 1 } as const;

export interface ActivityOption {
  id: string;
  activity: string;
  locationId: LocationId;
  priority: keyof typeof priority;
  trait: keyof Personality;
  deadline?: SimulationTime;
  reschedulable?: boolean;
  continuing?: boolean;
  roles?: readonly string[];
  /** A need this activity meets, such as rest or sustenance. */
  satisfies?: string;
}

export const defaultNpcProfile: NpcProfile = { role: "unassigned", personality: neutralPersonality };

export function createNpcProfile(role: string, traits: Partial<Personality>): NpcProfile {
  const name = role.trim();
  if (!name) throw new Error("NPC role cannot be empty.");
  for (const [trait, value] of Object.entries(traits)) {
    if (!Object.hasOwn(neutralPersonality, trait) || !Number.isInteger(value) || value < 0 || value > 100) {
      throw new Error(`Invalid personality trait: ${trait}.`);
    }
  }
  return { role: name, personality: { ...neutralPersonality, ...traits } };
}

export function validateOptions(options: readonly ActivityOption[], dueAt: SimulationTime): void {
  if (!Array.isArray(options) || options.length === 0) throw new Error("Provide at least one activity option.");
  const ids = new Set<string>();
  for (const option of options) {
    if (
      !option || typeof option.id !== "string" || !option.id.trim() || ids.has(option.id) ||
      typeof option.activity !== "string" || !option.activity.trim() ||
      typeof option.locationId !== "string" || !option.locationId.trim() ||
      !Object.hasOwn(priority, option.priority) || !Object.hasOwn(neutralPersonality, option.trait) ||
      (option.deadline !== undefined && (!Number.isSafeInteger(option.deadline) || option.deadline < dueAt)) ||
      (option.reschedulable !== undefined && typeof option.reschedulable !== "boolean") ||
      (option.continuing !== undefined && typeof option.continuing !== "boolean") ||
      (option.satisfies !== undefined && !["rest", "sustenance", "safety", "belonging", "purpose"].includes(option.satisfies)) ||
      (option.roles !== undefined && (
        !Array.isArray(option.roles) || !option.roles.length ||
        option.roles.some((role: unknown) => typeof role !== "string" || !role.trim())
      ))
    ) throw new Error("Invalid or duplicate NPC activity option.");
    ids.add(option.id);
  }
}

export function chooseActivity(
  options: readonly ActivityOption[],
  profile: NpcProfile,
  now: SimulationTime,
  isOpen: (locationId: LocationId) => boolean,
  /** How pressing a need is, 0–100. Only a need at 50 or more changes a choice. */
  urgency: (need: string) => number = () => 0
): ActivityOption | undefined {
  const pressing = (o: ActivityOption) => { const u = o.satisfies ? urgency(o.satisfies) : 0; return u >= 50 ? u : 0; };
  const noDeadline = Number.MAX_SAFE_INTEGER + 1;
  return options.filter(option =>
    (option.deadline === undefined || option.deadline >= now) &&
    (!option.roles || option.roles.includes(profile.role)) &&
    isOpen(option.locationId)
  ).sort((a, b) =>
    priority[b.priority] - priority[a.priority] ||
    (a.deadline ?? noDeadline) - (b.deadline ?? noDeadline) ||
    Number(a.reschedulable !== false) - Number(b.reschedulable !== false) ||
    pressing(b) - pressing(a) ||
    profile.personality[b.trait] - profile.personality[a.trait] ||
    Number(b.continuing === true) - Number(a.continuing === true)
  )[0];
}
