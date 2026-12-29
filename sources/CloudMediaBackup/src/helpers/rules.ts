import { Condition, conditionType, describeCondition, Filter, Kind } from "./conditions";

/** Accepted sizes, in bytes, bounds excluded. */
export interface Sizes {
  larger_than?: number;
  smaller_than?: number;
}

export interface Rule extends Sizes {
  id: string;
  name: string;
  enabled: boolean;
  action: "include" | "exclude";
  kinds: Kind[];
  conditions: Condition[];
  filters: Partial<Record<Kind, Filter>>;
}

export interface Options {
  linked_galleries: boolean;
  linked_scenes: boolean;
  sidecars: boolean;
  all_files: boolean;
}

let counter = 0;
export const newId = () => `r${Date.now().toString(36)}${counter++}`;

export const newRule = (action: Rule["action"]): Rule => ({
  id: newId(), name: "", enabled: true, action, kinds: ["scene", "gallery"], conditions: [], filters: {},
});

/**
 * Reads a rule from rules.json. Written by hand, it has no conditions: an unknown condition
 * flags it, because an empty list would mean "everything".
 */
export const fromStored = (raw: any): Rule => ({
  ...raw, id: raw.id ?? newId(), kinds: raw.kinds ?? Object.keys(raw.filters),
  conditions: raw.conditions ?? [{ type: "written by hand", value: null }],
});

function merge(target: Filter, source: Filter): Filter {
  for (const [key, value] of Object.entries(source)) {
    const both = target[key];
    if (both === undefined) target[key] = value;
    else if (key.endsWith("_filter")) merge(both, value);
    else throw new Error(`duplicate condition: ${key}`);
  }
  return target;
}

/**
 * Compiles a rule. The conditions on the performer are merged into a single sub-filter:
 * "favorite" and "rating >= 4" then target the same person.
 */
export function compile(rule: Rule): Partial<Record<Kind, Filter>> {
  const filters: Partial<Record<Kind, Filter>> = {};
  for (const kind of rule.kinds) {
    filters[kind] = rule.conditions.reduce(
      (all, c) => merge(all, conditionType(c.type)!.compile(c.value, kind)), {} as Filter,
    );
  }
  return filters;
}

/** The sizes a rule asks for, which the plugin compares itself. */
export function sizesOf(rule: Rule): Sizes {
  const bytes = (type: string) => {
    const size = rule.conditions.find((c) => c.type === type);
    return size && Math.round(size.value.n * 1024 ** 3);
  };
  return { larger_than: bytes("file_size"), smaller_than: bytes("file_size_max") };
}

export const inRange = (size: number, { larger_than = -1, smaller_than = Infinity }: Sizes) =>
  size > larger_than && size < smaller_than;

/** First input error of a rule, or null. */
export function problem(rule: Rule): string | null {
  if (!rule.kinds.length) return "pick scenes, galleries or both";
  if (rule.action === "exclude" && !rule.conditions.length) return "add a condition, it would exclude everything";
  for (const c of rule.conditions) {
    const type = conditionType(c.type);
    if (!type) return `unknown condition: ${c.type}`;
    const wrong = rule.kinds.find((k) => !type.kinds.includes(k));
    if (wrong) {
      return `"${type.label}" does not exist for ${wrong === "scene" ? "scenes" : "galleries"}`;
    }
    const message = type.check?.(c.value);
    if (message) return `${type.label}: ${message}`;
  }
  const { larger_than, smaller_than } = sizesOf(rule);
  if (larger_than && smaller_than && larger_than >= smaller_than) return "no file can match both sizes";
  try {
    compile(rule);
  } catch (e) {
    return '"Path contains" and "Path does not contain" cannot be combined in one rule';
  }
  return null;
}

/** What a rule asks for, as short chips. */
export function summary(rule: Rule, names: Record<string, string>): string[] {
  const parts = rule.conditions.map((c) => describeCondition(c, names));
  if (!parts.length && rule.action === "include") parts.push("Whole library");
  return parts;
}

/** Ready to be saved: filters compiled again. */
export function toStored(rule: Rule, index: number): Rule {
  const stored = { ...rule, ...sizesOf(rule), name: rule.name.trim() || `Rule ${index + 1}`, filters: compile(rule) };
  if (!stored.larger_than) delete stored.larger_than;
  if (!stored.smaller_than) delete stored.smaller_than;
  return stored;
}

/** Filter for the images that belong to the galleries matched by `galleries`. */
export function imagesOf(galleries: Filter): Filter {
  // Stash ignores an empty sub-filter and would also count the images without a gallery.
  const all = { id: { value: 0, modifier: "GREATER_THAN" } };
  return { galleries_filter: Object.keys(galleries).length ? galleries : all };
}

/** Same units and same decimals as Stash (utils/text.ts). */
export function formatSize(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit + 1 < units.length) {
    value /= 1024;
    unit++;
  }
  return `${value.toLocaleString("en", { maximumFractionDigits: unit >= 3 ? 1 : 0 })} ${units[unit]}`;
}
