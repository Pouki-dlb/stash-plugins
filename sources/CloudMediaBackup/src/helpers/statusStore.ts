/** State shared by all the cards of the page. */
import { Kind } from "./conditions";
import { gql, operation, pluginAsset } from "./gql";
import { evaluate, Find, Mark, Selected, Status, STATUS_VERSION } from "./status";

const { React } = window.PluginApi;

const MIN_AGE = 60_000;
/** On a large library, never spend more than 5% of the time computing. */
const COST_FACTOR = 20;

let status: Status | undefined;
let selected: Selected | undefined;
let nextRefresh = 0;
let running: Promise<void> | undefined;
let stale = false;
let marking = 0; // changes with each individual choice
let unsaved = 0; // choices being saved
const listeners = new Set<() => void>();

const notify = () => listeners.forEach((listener) => listener());

export const find: Find = async (kind, filter, paging, fields) => {
  const [type, query, list] = kind === "scene"
    ? ["SceneFilterType", "findScenes(scene_filter", "scenes"]
    : ["GalleryFilterType", "findGalleries(gallery_filter", "galleries"];
  const data = await gql<any>(
    `query ($f: ${type}, $p: FindFilterType) { r: ${query}: $f, filter: $p) { items: ${list} { ${fields} } } }`,
    { f: filter, p: paging },
  );
  return data.r.items;
};

async function fetchStatus(): Promise<Status> {
  const found = await pluginAsset<Status>("status.json");
  // Absent after a reinstall, or written by a previous version.
  return found?.version === STATUS_VERSION ? found : operation<Status>("refresh_status");
}

async function refresh(): Promise<void> {
  const start = Date.now();
  stale = false;
  try {
    const marksBefore = marking;
    const next = await fetchStatus();
    // A choice made during the read is more recent than this file.
    if (status && (unsaved || marking !== marksBefore)) next.rules.marks = status.rules.marks;
    status = next;
    notify();
    selected = await evaluate(next.rules, find);
    notify();
  } catch (e) {
    // The badges must never get in the way of Stash: keep the last known state.
    console.warn("Cloud Media Backup: badges not updated", e);
  }
  nextRefresh = Date.now() + Math.max(MIN_AGE, (Date.now() - start) * COST_FACTOR);
}

/** Does nothing if the state is recent. */
export function refreshIfNeeded() {
  if (running || (!stale && Date.now() < nextRefresh)) return;
  running = refresh().finally(() => {
    running = undefined;
    if (stale) refreshIfNeeded();
  });
}

/** To be called when the rules have just changed. */
export function invalidateStatus() {
  stale = true;
  refreshIfNeeded();
}

/** Subscribes a component to the state. Mounting a card triggers the update. */
export function useStatus(): { status?: Status; selected?: Selected } {
  const [, redraw] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    listeners.add(redraw);
    refreshIfNeeded();
    return () => {
      listeners.delete(redraw);
    };
  }, []);
  return { status, selected };
}

function applyMark(kind: Kind, id: string, mark: Mark | undefined) {
  if (!status) return;
  const marks = { ...status.rules.marks[kind] };
  if (mark) marks[id] = mark;
  else delete marks[id];
  status = {
    ...status,
    rules: { ...status.rules, marks: { ...status.rules.marks, [kind]: marks } },
  };
  marking++;
  notify();
}

/** Saves an individual choice. The display changes right away, and reverts if it fails. */
export async function setMark(kind: Kind, id: string, mark: Mark | undefined): Promise<void> {
  const previous = status?.rules.marks[kind][id];
  unsaved++;
  applyMark(kind, id, mark);
  try {
    await operation("set_mark", { kind, id, mark: mark ?? null });
    marking++;
  } catch (e) {
    applyMark(kind, id, previous);
    throw e;
  } finally {
    unsaved--;
  }
}
