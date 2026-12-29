/**
 * The state shown on each card. No dependency on Stash or on the browser.
 *
 * The selection is computed here the same way as in selection.py: a favorite added in Stash
 * shows up as "waiting" without running a task.
 */
import { Filter, Kind } from "./conditions";
import { inRange, Options, Rule, Sizes } from "./rules";

/** Keep equal to STATUS_VERSION in store.py. */
export const STATUS_VERSION = 3;

export type Mark = "always" | "never";

/** In the last run: [backed up, wanted, failed, removable, not found on disk] */
export type Counts = [number, number, number, number, number];

export interface RulesDoc {
  rules: Rule[];
  marks: Record<Kind, Record<string, Mark>>;
  options: Options;
}

export interface Status {
  version: number;
  items: Record<Kind, Record<string, Counts>>;
  rules: RulesDoc;
}

/** What the rules select, before the individual choices. */
export interface Selected {
  scene: Set<string>;
  gallery: Set<string>;
  /** Picked by a rule, then left out by an exclusion. */
  blocked: Record<Kind, Set<string>>;
}

export interface Item {
  id: string;
  files?: { size: number }[];
  galleries?: Item[];
  scenes?: Item[];
}

export type Find = (kind: Kind, filter: Filter, paging: object, fields: string) => Promise<Item[]>;

/** The sizes to compare. A folder gallery has no file of its own, only images: they are assumed to be small. */
export function sizesToCheck(item: Item, kind: Kind, allFiles: boolean): number[] {
  const files = item.files ?? [];
  return files.length ? (kind === "scene" && !allFiles ? files.slice(0, 1) : files).map((f) => f.size) : [1];
}

export async function evaluate(doc: RulesDoc, find: Find): Promise<Selected> {
  const { options } = doc;
  /** Per item, what each rule accepts or refuses. */
  const wanted: Record<Kind, Map<string, { sizes: number[]; accepted: Sizes[] }>> = { scene: new Map(), gallery: new Map() };
  /** The empty key applies to every item. */
  const refused: Record<Kind, Map<string, Sizes[]>> = { scene: new Map(), gallery: new Map() };

  const active = doc.rules.filter((r) => r.enabled);
  const sized = active.some((r) => r.larger_than || r.smaller_than);
  const fields = sized ? "id files { size }" : "id";
  const add = (kind: Kind, item: Item, accepted: Sizes) => {
    const known = wanted[kind].get(item.id);
    if (known) known.accepted.push(accepted);
    else wanted[kind].set(item.id, { sizes: sizesToCheck(item, kind, options.all_files), accepted: [accepted] });
  };

  const refusals = (kind: Kind, id: string) => [...(refused[kind].get("") ?? []), ...(refused[kind].get(id) ?? [])];

  // Exclusions first: an excluded item does not bring along the ones linked to it.
  for (const rule of [...active.filter((r) => r.action === "exclude"), ...active.filter((r) => r.action !== "exclude")]) {
    for (const kind of Object.keys(rule.filters) as Kind[]) {
      const filter = rule.filters[kind]!;
      const query = (wantedFields: string) => find(kind, filter, { per_page: -1 }, wantedFields);
      if (rule.action === "exclude") {
        // Without any other condition it applies to everything: no need to read the library.
        const ids = Object.keys(filter).length ? (await query("id")).map((i) => i.id) : [""];
        for (const id of ids) refused[kind].set(id, [...(refused[kind].get(id) ?? []), rule]);
        continue;
      }
      const other = kind === "scene" ? "gallery" : "scene";
      const link = kind === "scene" ? options.linked_galleries : options.linked_scenes;
      const linkField = link ? ` ${kind === "scene" ? "galleries" : "scenes"} { ${fields} }` : "";
      for (const item of await query(fields + linkField)) {
        if (!sizesToCheck(item, kind, options.all_files).some((size) => inRange(size, rule))) continue;
        add(kind, item, rule);
        const mark = doc.marks[kind][item.id];
        const no = mark === "always" ? [] : refusals(kind, item.id);
        const kept = mark !== "never" && sizesToCheck(item, kind, options.all_files)
          .some((size) => inRange(size, rule) && !no.some((r) => inRange(size, r)));
        for (const o of (link && kept && (item.galleries ?? item.scenes)) || []) add(other, o, {});
      }
    }
  }

  const result = (kind: Kind, blocked: boolean) => new Set([...wanted[kind]].filter(([id, { sizes, accepted }]) => {
    const no = refusals(kind, id);
    const kept = sizes.some((s) => accepted.some((r) => inRange(s, r)) && !no.some((r) => inRange(s, r)));
    return kept !== blocked;
  }).map(([id]) => id));
  return {
    scene: result("scene", false), gallery: result("gallery", false),
    blocked: { scene: result("scene", true), gallery: result("gallery", true) },
  };
}

/**
 * What an exclusion takes out of the backup, regardless of the other exclusions.
 * An individual choice wins over it: those items are not counted.
 */
export async function countBlocked(exclusion: Rule, doc: RulesDoc, find: Find): Promise<Record<Kind, number>> {
  const rules = [...doc.rules.filter((r) => r.action === "include"), { ...exclusion, enabled: true }];
  const { blocked } = await evaluate({ ...doc, rules }, find);
  const count = (kind: Kind) => [...blocked[kind]].filter((id) => !doc.marks[kind][id]).length;
  return { scene: count("scene"), gallery: count("gallery") };
}

export type State = "none" | "saved" | "partial" | "pending" | "removing" | "failed" | "missing" | "never" | "blocked";

export interface Badge {
  state: State;
  mark?: Mark;
  saved: number;
  /** Without the files that were not found. */
  wanted: number;
  missing: number;
}

/** `selected` is absent until the rules could be evaluated again. */
export function badge(kind: Kind, id: string, status: Status, selected?: Selected): Badge {
  const [saved, total, failed, removable, missing] = status.items[kind][id] ?? [0, 0, 0, 0, 0];
  const wanted = total - missing;
  const mark = status.rules.marks[kind][id];
  const chosen = mark ? mark === "always" : selected?.[kind].has(id);
  const base = { mark, saved, wanted, missing };

  if (chosen) {
    if (failed) return { ...base, state: "failed" };
    if (!saved) return { ...base, state: missing && !wanted ? "missing" : "pending" };
    return { ...base, state: saved < wanted ? "partial" : "saved" };
  }
  if (!saved) {
    return { ...base, state: mark === "never" ? "never" : selected?.blocked[kind].has(id) ? "blocked" : "none" };
  }
  // Until the rules have been evaluated again, no removal is announced.
  return { ...base, state: removable && (mark === "never" || selected) ? "removing" : "saved" };
}

/** Items the next sync will try to upload, null if not known yet. */
export function countWaiting(status?: Status, selected?: Selected): number | null {
  if (!status || !selected) return null;
  let count = 0;
  for (const kind of ["scene", "gallery"] as Kind[]) {
    // badge() already leaves out the "never" choices.
    for (const id of new Set([...selected[kind], ...Object.keys(status.rules.marks[kind])])) {
      if (["pending", "partial", "failed"].includes(badge(kind, id, status, selected).state)) count++;
    }
  }
  return count;
}

export function describe({ state, saved, wanted, missing }: Badge): string {
  switch (state) {
    case "none": return "Not backed up";
    case "never": return "Never backed up, by your choice";
    case "blocked": return "Not backed up: blocked by an exclusion";
    case "missing": return "Cannot be backed up: file not found on disk at the last run";
    case "saved": return missing ? `Backed up, except ${missing} not found on disk` : "Backed up";
    case "partial": return `Partly backed up: ${saved} of ${wanted} files`;
    case "pending": return "Waiting for upload";
    case "removing": return "To be removed from the cloud";
    case "failed": return "Last upload failed";
  }
}
