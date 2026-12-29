/** Plugin settings. The keys and limits must match the Settings class of cloud_media_backup.py. */
interface Base { key: string; group: Group; label: string; help: string }
/** In page order. "Files" only contains the options, saved with the rules. */
export const GROUPS = ["Files", "Destination", "Speed and time", "Removals", "Display", "Advanced"] as const;
export type Group = typeof GROUPS[number];
export type Field = Base & (
  | { type: "text"; placeholder: string }
  | { type: "number"; placeholder: string; min: number; max: number; whole?: boolean }
  | { type: "check" }
  /** Interface-only setting, unknown to the engine. The first choice is the default. */
  | { type: "choice"; choices: [string, string][] }
);

export const BADGE_PLACE = "badgePlace";
export type BadgePlace = "image" | "icons" | "hidden";

export const badgePlace = (stored: unknown): BadgePlace => (stored === "icons" || stored === "hidden" ? stored : "image");

export const FIELDS: Field[] = [
  { key: "remote1", group: "Destination", type: "text", label: "rclone remote", placeholder: "mega",
    help: "Name of the remote created with \"rclone config\"." },
  { key: "folder", group: "Destination", type: "text", label: "Backup folder", placeholder: "Stash",
    help: "Folder created on the cloud for the backup." },
  { key: "maxMinutes", group: "Speed and time", type: "number", label: "Maximum duration (minutes)", placeholder: "0",
    min: 0, max: 100000,
    help: "Past this limit, a sync finishes the current files and stops. The next one picks up from there. 0 = no limit." },
  { key: "bandwidth", group: "Speed and time", type: "number", label: "Bandwidth limit (MiB/s)", placeholder: "0",
    min: 0, max: 100000,
    help: "0 = no limit." },
  { key: "transfers", group: "Speed and time", type: "number", label: "Simultaneous uploads", placeholder: "2",
    min: 1, max: 8, whole: true, help: "How many files are sent at the same time, from 1 to 8." },
  { key: "hardDelete", group: "Removals", type: "check", label: "Delete permanently",
    help: "Removed files are erased with no way back, instead of going to the Mega rubbish bin." },
  { key: "maxRemovals", group: "Removals", type: "number", label: "Ask before removing more than (files)", placeholder: "20",
    min: 0, max: 1000000, whole: true,
    help: "If a sync wants to remove more files than this from the cloud, it removes none until you confirm." },
  { key: "maxPercent", group: "Removals", type: "number", label: "Ask before removing more than (%)", placeholder: "10",
    min: 0, max: 100,
    help: "Same, but as a percentage of all the files backed up. Ignored when fewer than 5 files would be removed." },
  { key: "rclonePath", group: "Advanced", type: "text", label: "Path to rclone", placeholder: "Found automatically",
    help: "Only needed if the diagnostic does not find rclone." },
  { key: "rcloneConfig", group: "Advanced", type: "text", label: "rclone configuration file",
    placeholder: "The one of the user running Stash", help: "Only needed if the diagnostic does not find the remote." },
  { key: BADGE_PLACE, group: "Display", type: "choice", label: "Badge position on cards",
    choices: [["image", "On the image, top left"], ["icons", "Below, with the small icons"], ["hidden", "Hidden"]],
    help: "Where the cloud is shown on scene and gallery cards. Their own pages always show it." },
];

/** Form content: everything is text, except the checkboxes. */
export type Values = Record<string, string | boolean>;

export function toForm(stored: Record<string, unknown>): Values {
  return Object.fromEntries(FIELDS.map((f) => {
    const value = stored[f.key];
    if (f.type === "check") return [f.key, value === true];
    if (f.type === "choice") return [f.key, (f.choices.find(([id]) => id === value) ?? f.choices[0])[0]];
    return [f.key, String(value ?? "")];
  }));
}

/** Name of the Font Awesome icon, then text. */
export type Label = [icon: string, text: string];

/** Summary: only the essentials, but always shown, default values included. */
export function summarize(values: Values): Label[] {
  const text = (key: string) => String(values[key] ?? "").trim();
  /** An empty field means its default, which is also its placeholder. */
  const number = (key: string) => {
    const field = FIELDS.find((f) => f.key === key);
    return Number(text(key) || (field?.type === "number" ? field.placeholder : 0));
  };
  const folder = text("folder").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const minutes = number("maxMinutes");
  const bandwidth = number("bandwidth");
  const transfers = number("transfers");
  return [
    ["faCloud", `${text("remote1") || "mega"}:${folder || "Stash"}`],
    ["faGaugeHigh", bandwidth ? `Up to ${bandwidth} MiB/s` : "No bandwidth limit"],
    ["faClock", minutes ? `Stops after ${minutes} min` : "No time limit"],
    ["faUpload", `${transfers} simultaneous upload${transfers === 1 ? "" : "s"}`],
  ];
}

/** Error message of a field, or null if it is correct. Empty = default value. */
export function fieldProblem(field: Field, value: string | boolean): string | null {
  const text = String(value).trim();
  if (field.type === "number" && text) {
    const n = Number(text);
    if (!(n >= field.min && n <= field.max)) return `Enter a number between ${field.min} and ${field.max}`;
    if (field.whole && !Number.isInteger(n)) return "Enter a whole number";
  }
  if (field.key === "folder" && text) {
    const folder = text.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!folder || folder.split("/").includes("..")) return "Invalid folder";
  }
  return null;
}

/** Settings to save. `stored` is carried over, because Stash replaces the whole block. */
export function toSettings(values: Values, stored: Record<string, unknown>): Record<string, unknown> {
  const next = { ...stored };
  for (const field of FIELDS) {
    const value = values[field.key];
    const text = String(value).trim();
    if (field.type === "check") next[field.key] = value === true;
    else if (!text || (field.type === "choice" && text === field.choices[0][0])) delete next[field.key];
    else next[field.key] = field.type === "number" ? Number(text) : text;
  }
  return next;
}

/** 480 -> "8 h", 90 -> "1 h 30 min". */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = Math.round((minutes % 60) * 10) / 10;
  return [hours && `${hours} h`, (rest || !hours) && `${rest} min`].filter(Boolean).join(" ");
}
