/**
 * The catalog of conditions, and their translation into GraphQL filters.
 *
 * This is the only place that knows this translation: the Python engine receives filters
 * that are already compiled. No dependency on Stash or on the browser here.
 */

export type Kind = "scene" | "gallery";
export type Filter = Record<string, any>;

export interface Condition {
  type: string;
  value: any;
}

/** What the editor must show to enter the value. */
export type Editor =
  | { as: "items"; entity: "Performer" | "Studio" | "Tag" | "Group"; all?: boolean; depth?: string }
  | { as: "rating" }
  | { as: "number"; unit?: string; ops?: boolean; noExact?: boolean }
  | { as: "choice"; choices: [string, string][]; multi?: boolean }
  | { as: "text"; placeholder?: string }
  | { as: "dates" };

export interface ConditionType {
  type: string;
  group: string;
  label: string;
  kinds: Kind[];
  editor: Editor;
  initial: any;
  /** Message if the input is incomplete, otherwise null. */
  check?: (value: any) => string | null;
  compile: (value: any, kind: Kind) => Filter;
}

const BOTH: Kind[] = ["scene", "gallery"];
const YES_NO: [string, string][] = [["yes", "yes"], ["no", "no"]];

export const OPS: [string, string][] = [["gte", "at least"], ["eq", "exactly"], ["lte", "at most"]];

/** Stash only has strict > and <; all these values are integers. */
function compare(op: string, n: number): Filter {
  if (op === "eq") return { value: n, modifier: "EQUALS" };
  return op === "gte"
    ? { value: n - 1, modifier: "GREATER_THAN" }
    : { value: n + 1, modifier: "LESS_THAN" };
}

/**
 * A rating goes from 1 to 100 in the database, so 20 points per star. "At most" leaves out
 * the items without a rating, which the database keeps apart.
 */
const rating = (v: any) => compare(v.op, Math.round(v.n * 20));

const items = (v: any): Filter => ({
  value: v.ids,
  modifier: v.all ? "INCLUDES_ALL" : "INCLUDES",
});
const nested = (v: any): Filter => ({ ...items(v), depth: v.deep ? -1 : 0 });

const needItems = (v: any) => (v.ids.length ? null : "pick at least one item");
const needText = (v: any) => (v.trim() ? null : "enter some text");
const needRating = (v: any) => (v.n > 0 && v.n <= 5 ? null : "rating between 0 and 5 expected");
const needCount = (v: any) =>
  Number.isInteger(v.n) && v.n >= 0 ? null : "whole number expected";
const needSize = (v: any) => (v.n > 0 ? null : "enter a size");
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));
const needDates = (v: any) =>
  !v.from && !v.to ? "pick at least one date"
    : [v.from, v.to].some((d) => d && !isDay(d)) ? "write dates as YYYY-MM-DD"
      : v.from && v.to && v.from > v.to ? "dates are reversed" : null;

const GENDERS: [string, string][] = [
  ["FEMALE", "female"], ["MALE", "male"], ["TRANSGENDER_FEMALE", "trans female"],
  ["TRANSGENDER_MALE", "trans male"], ["INTERSEX", "intersex"], ["NON_BINARY", "non-binary"],
];

/**
 * "At least 1080p" becomes "more than the step below": Stash only knows strict comparisons
 * between steps. Its 4K step starts at 1920, to cover VR scenes.
 */
const RESOLUTIONS: [string, string, string][] = [
  ["STANDARD", "480p", "R360P"], ["STANDARD_HD", "720p", "WEB_HD"], ["FULL_HD", "1080p", "STANDARD_HD"],
  ["QUAD_HD", "1440p", "FULL_HD"], ["FOUR_K", "4K", "QUAD_HD"], ["EIGHT_K", "8K", "SEVEN_K"],
];

const number = (n: number) => ({ op: "gte", n });

export const CONDITIONS: ConditionType[] = [
  {
    type: "performers", group: "Performers", label: "Performer is one of", kinds: BOTH,
    editor: { as: "items", entity: "Performer", all: true }, initial: { ids: [], all: false },
    check: needItems, compile: (v) => ({ performers: items(v) }),
  },
  {
    type: "performer_favorite", group: "Performers", label: "Favorite performer", kinds: BOTH,
    editor: { as: "choice", choices: YES_NO }, initial: "yes",
    // filter_favorites: false would keep a favorite next to a non-favorite; here, no favorite at all.
    compile: (v) => (v === "no" ? { performer_favorite: false } : { performers_filter: { filter_favorites: true } }),
  },
  {
    type: "performer_rating", group: "Performers", label: "Performer rating", kinds: BOTH,
    editor: { as: "rating" }, initial: { op: "gte", n: 4.5 },
    check: needRating, compile: (v) => ({ performers_filter: { rating100: rating(v) } }),
  },
  {
    type: "performer_tags", group: "Performers", label: "Performer tag", kinds: BOTH,
    editor: { as: "items", entity: "Tag", all: true, depth: "include sub-tags" },
    initial: { ids: [], all: false, deep: true },
    check: needItems, compile: (v) => ({ performers_filter: { tags: nested(v) } }),
  },
  {
    type: "performer_gender", group: "Performers", label: "Performer gender", kinds: BOTH,
    editor: { as: "choice", choices: GENDERS, multi: true }, initial: [],
    check: (v) => (v.length ? null : "pick at least one gender"),
    compile: (v) => ({ performers_filter: { gender: { value_list: v, modifier: "INCLUDES" } } }),
  },
  {
    type: "performer_count", group: "Performers", label: "Number of performers", kinds: BOTH,
    editor: { as: "number", ops: true }, initial: number(1),
    check: needCount, compile: (v) => ({ performer_count: compare(v.op, v.n) }),
  },
  {
    type: "studios", group: "Studios", label: "Studio is one of", kinds: BOTH,
    editor: { as: "items", entity: "Studio", depth: "include sub-studios" }, initial: { ids: [], deep: true },
    check: needItems, compile: (v) => ({ studios: nested(v) }),
  },
  {
    type: "studio_favorite", group: "Studios", label: "Favorite studio", kinds: BOTH,
    editor: { as: "choice", choices: YES_NO }, initial: "yes",
    // An item without a studio is not from a favorite studio, but favorite: false would miss it.
    compile: (v) => (v === "no"
      ? { AND: { studios_filter: { favorite: false }, OR: { studios: { modifier: "IS_NULL" } } } }
      : { studios_filter: { favorite: true } }),
  },
  {
    type: "studio_rating", group: "Studios", label: "Studio rating", kinds: BOTH,
    editor: { as: "rating" }, initial: { op: "gte", n: 4 },
    check: needRating, compile: (v) => ({ studios_filter: { rating100: rating(v) } }),
  },
  {
    type: "rating", group: "Content", label: "Scene or gallery rating", kinds: BOTH,
    editor: { as: "rating" }, initial: { op: "gte", n: 4 },
    check: needRating, compile: (v) => ({ rating100: rating(v) }),
  },
  {
    type: "tags", group: "Content", label: "Tag is one of", kinds: BOTH,
    editor: { as: "items", entity: "Tag", all: true, depth: "include sub-tags" },
    initial: { ids: [], all: false, deep: true },
    check: needItems, compile: (v) => ({ tags: nested(v) }),
  },
  {
    type: "groups", group: "Content", label: "Group is one of", kinds: ["scene"],
    editor: { as: "items", entity: "Group", depth: "include sub-groups" }, initial: { ids: [], deep: true },
    check: needItems, compile: (v) => ({ groups: nested(v) }),
  },
  {
    type: "organized", group: "Content", label: "Marked as organized", kinds: BOTH,
    editor: { as: "choice", choices: YES_NO }, initial: "yes", compile: (v) => ({ organized: v === "yes" }),
  },
  {
    type: "o_counter", group: "Content", label: "O-counter", kinds: ["scene"],
    editor: { as: "number", ops: true }, initial: number(1),
    check: needCount, compile: (v) => ({ o_counter: compare(v.op, v.n) }),
  },
  {
    type: "play_count", group: "Content", label: "Play count", kinds: ["scene"],
    editor: { as: "number", ops: true }, initial: number(1),
    check: needCount, compile: (v) => ({ play_count: compare(v.op, v.n) }),
  },
  {
    type: "has_markers", group: "Content", label: "Has markers", kinds: ["scene"],
    editor: { as: "choice", choices: YES_NO }, initial: "yes",
    compile: (v) => ({ has_markers: v === "yes" ? "true" : "false" }),
  },
  {
    type: "date", group: "Dates", label: "Release date", kinds: BOTH,
    editor: { as: "dates" }, initial: { from: "", to: "" }, check: needDates,
    compile: (v) => ({
      date: v.from && v.to
        ? { value: v.from, value2: v.to, modifier: "BETWEEN" }
        : { value: shiftDay(v.from || v.to, v.from ? -1 : 1), modifier: v.from ? "GREATER_THAN" : "LESS_THAN" },
    }),
  },
  {
    type: "resolution", group: "Technical", label: "Resolution of at least", kinds: BOTH,
    editor: { as: "choice", choices: RESOLUTIONS.map(([id, label]): [string, string] => [id, label]) },
    initial: "FULL_HD",
    compile: (v, kind) => ({
      [kind === "scene" ? "resolution" : "average_resolution"]: {
        value: RESOLUTIONS.find(([id]) => id === v)![2], modifier: "GREATER_THAN",
      },
    }),
  },
  {
    type: "duration", group: "Technical", label: "Duration", kinds: ["scene"],
    // Stash counts in seconds: "exactly" does not mean the same thing there.
    editor: { as: "number", ops: true, noExact: true, unit: "minutes" }, initial: number(10),
    check: needCount,
    compile: (v) => ({ duration: compare(v.op, v.n * 60) }),
  },
  {
    type: "video_codec", group: "Technical", label: "Video codec", kinds: ["scene"],
    editor: { as: "text", placeholder: "h264, hevc, av1..." }, initial: "",
    check: needText, compile: (v) => ({ video_codec: { value: v.trim(), modifier: "EQUALS" } }),
  },
  {
    // Stash cannot filter by size: see sizesOf in rules.ts.
    type: "file_size", group: "Technical", label: "Files larger than", kinds: BOTH,
    editor: { as: "number", unit: "GiB" }, initial: { n: 10 }, check: needSize, compile: () => ({}),
  },
  {
    type: "file_size_max", group: "Technical", label: "Files smaller than", kinds: BOTH,
    editor: { as: "number", unit: "GiB" }, initial: { n: 20 }, check: needSize, compile: () => ({}),
  },
  {
    // The quotes keep Stash from splitting the text into separate words.
    type: "path", group: "Technical", label: "Path contains", kinds: BOTH,
    editor: { as: "text" }, initial: "",
    check: needText, compile: (v) => ({ path: { value: `"${v.trim()}"`, modifier: "INCLUDES" } }),
  },
  {
    type: "not_path", group: "Technical", label: "Path does not contain", kinds: BOTH,
    editor: { as: "text" }, initial: "",
    check: needText, compile: (v) => ({ path: { value: `"${v.trim()}"`, modifier: "EXCLUDES" } }),
  },
  {
    type: "image_count", group: "Galleries", label: "Number of images", kinds: ["gallery"],
    editor: { as: "number", ops: true }, initial: number(10),
    check: needCount, compile: (v) => ({ image_count: compare(v.op, v.n) }),
  },
  {
    type: "is_zip", group: "Galleries", label: "Gallery format", kinds: ["gallery"],
    editor: { as: "choice", choices: [["yes", "zip"], ["no", "folder or manual"]] }, initial: "yes",
    compile: (v) => ({ is_zip: v === "yes" }),
  },
  {
    type: "photographer", group: "Galleries", label: "Photographer", kinds: ["gallery"],
    editor: { as: "text" }, initial: "",
    check: needText, compile: (v) => ({ photographer: { value: `"${v.trim()}"`, modifier: "INCLUDES" } }),
  },
];

export const conditionType = (type: string): ConditionType | undefined =>
  CONDITIONS.find((c) => c.type === type);

/** Reminder shown with the conditions of a rule; also applies to an exclusion. */
export function matchAll(kinds: Kind[]): string {
  const what = kinds.length === 1 ? (kinds[0] === "scene" ? "scenes" : "galleries") : "scenes and galleries";
  return `Only ${what} that match all of these conditions are selected.`;
}

/**
 * A condition in a few words, for the summary of a rule. `names` gives the names by
 * "Performer:12"; failing that, the id is shown.
 */
export function describeCondition({ type: id, value }: Condition, names: Record<string, string>): string {
  const type = conditionType(id);
  if (!type) return id;
  const { editor } = type;
  const label = type.label.replace(/ is one of$/, "");
  if (type.check?.(value)) return `${label}...`;
  // "Files larger than 10 GiB", but "Duration: at least 10 minutes".
  const say = (text: string) => `${label}${/(at least|contains?|(larger|smaller) than)$/.test(label) ? "" : ":"} ${text}`;
  const op = value.op ? `${OPS.find(([o]) => o === value.op)![1]} ` : "";
  switch (editor.as) {
    case "items": {
      const all = (value.ids as string[]).map((i) => names[`${editor.entity}:${i}`] ?? `#${i}`);
      const shown = all.length > 4 ? [...all.slice(0, 3), `${all.length - 3} more`] : all;
      const last = shown.pop();
      return say(shown.length ? `${shown.join(", ")} ${value.all ? "and" : "or"} ${last}` : last!);
    }
    case "rating":
      return say(`${op}${value.n} ${value.n === 1 ? "star" : "stars"}`);
    case "number":
      return say(`${op}${value.n}${editor.unit ? ` ${value.n === 1 ? editor.unit.replace(/s$/, "") : editor.unit}` : ""}`);
    case "choice":
      return say(editor.choices.filter(([c]) => [value].flat().includes(c)).map(([, text]) => text).join(" or "));
    case "text":
      return say(value.trim());
    case "dates":
      return say([value.from && `from ${value.from}`, value.to && `to ${value.to}`].filter(Boolean).join(" "));
  }
}

function shiftDay(day: string, by: number): string {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + by);
  return date.toISOString().slice(0, 10);
}
