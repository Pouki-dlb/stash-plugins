/** Place of the cloud on the cards, chosen in the settings. */
import { readSettings } from "./gql";
import { BADGE_PLACE, BadgePlace, badgePlace } from "./settings";

const { React } = window.PluginApi;

let place: BadgePlace | undefined;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

export function applyBadgePlace(settings: Record<string, unknown>) {
  place = badgePlace(settings[BADGE_PLACE]);
  listeners.forEach((listener) => listener());
}

/** Absent until the setting is read, so that the cloud does not show up and then jump elsewhere. */
export function useBadgePlace(): BadgePlace | undefined {
  const [, redraw] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    listeners.add(redraw);
    loading ??= readSettings().catch(() => ({})).then((settings) => {
      // A save made in the meantime is more recent.
      if (!place) applyBadgePlace(settings);
    });
    redraw();
    return () => {
      listeners.delete(redraw);
    };
  }, []);
  return place;
}
