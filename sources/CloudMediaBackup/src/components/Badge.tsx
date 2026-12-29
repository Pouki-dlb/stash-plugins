import { useBadgePlace } from "../helpers/badgePlace";
import { Kind } from "../helpers/conditions";
import { BadgePlace } from "../helpers/settings";
import { badge, countWaiting, describe, State } from "../helpers/status";
import { refreshIfNeeded, useStatus } from "../helpers/statusStore";

const { PluginApi } = window;
const { React, ReactDOM } = PluginApi;
const { Badge, Button, ButtonGroup, OverlayTrigger, Tooltip } = PluginApi.libraries.Bootstrap;
const { useLocation } = PluginApi.libraries.ReactRouterDOM;
const { FontAwesomeIcon } = PluginApi.libraries.ReactFontAwesome;
const { faArrowUp, faCheck, faCloud, faCloudArrowUp, faExclamation, faMinus, faXmark } = PluginApi.libraries.FontAwesomeSolid;

const SYMBOLS: Record<State, any> = {
  none: null, saved: faCheck, partial: faArrowUp, pending: faArrowUp, removing: faMinus, failed: faExclamation,
  missing: faXmark, never: null, blocked: null,
};

// Bootstrap colors, so those of the theme.
const COLORS: Record<State, string> = {
  none: "text-muted", saved: "text-success", partial: "text-primary", pending: "text-primary",
  removing: "text-warning", failed: "text-danger", missing: "text-muted", never: "text-muted",
  blocked: "text-muted",
};

interface Props {
  kind: Kind;
  id: string;
}

export const CloudIcon: React.FC<{ state: State }> = ({ state }) => (
  <span className={`cmb-cloud ${COLORS[state]}`}>
    <FontAwesomeIcon icon={faCloud} />
    {SYMBOLS[state] && <span className="cmb-symbol"><FontAwesomeIcon icon={SYMBOLS[state]} /></span>}
    {(state === "never" || state === "blocked") && <span className="cmb-slash text-danger" />}
  </span>
);

/** What the cloud of a card shows, null if there is nothing to show in this place. */
function useCardBadge(kind: Kind, id: string, place: BadgePlace) {
  const { status, selected } = useStatus();
  const chosen = useBadgePlace();
  if (!status || chosen !== place) return null;
  const info = badge(kind, id, status, selected);
  if (info.state === "none") return null;
  const text = describe(info);
  return {
    label: { role: "img", "aria-label": `Cloud Media Backup: ${text}` },
    tip: <Tooltip id={`cmb-tip-${kind}-${id}`}>{text}</Tooltip>,
    content: (
      <>
        <CloudIcon state={info.state} />
        {info.state === "partial" && <span>{info.saved}/{info.wanted}</span>}
      </>
    ),
  };
}

/** The cloud placed on the image of a card. */
export const ImageBadge: React.FC<Props> = ({ kind, id }) => {
  const shown = useCardBadge(kind, id, "image");
  return shown && (
    <OverlayTrigger placement="bottom" overlay={shown.tip}>
      <span className="cmb-badge" {...shown.label}>{shown.content}</span>
    </OverlayTrigger>
  );
};

/**
 * The cloud after the small icons of a card.
 *
 * The row is looked up in the page once the card is drawn: other plugins replace these
 * cards, and their row does not exist yet when we are called.
 */
export const IconsBadge: React.FC<Props> = ({ kind, id }) => {
  const shown = useCardBadge(kind, id, "icons");
  const visible = !!shown;
  const anchor = React.useRef<HTMLSpanElement>(null);
  const [row, setRow] = React.useState<Element | null>();
  const [host] = React.useState(() => document.createElement("div"));

  // On every render: the row can come and go with the tags.
  React.useLayoutEffect(() => {
    let found: Element | null = null;
    for (let e = anchor.current?.previousElementSibling; visible && e && !found; e = e.previousElementSibling) {
      found = e.matches(".card-popovers") ? e : e.querySelector(".card-popovers");
    }
    if (found && host.parentElement !== found) found.append(host);
    if (!found) host.remove();
    setRow(found);
  });
  React.useLayoutEffect(() => () => host.remove(), []);

  const icon = shown && (
    <OverlayTrigger placement="bottom" overlay={shown.tip}>
      {/* Like the "Organized" icon of Stash, to inherit the spacing and the theme. */}
      <div className="cmb-icon" {...shown.label}><Button className="minimal" tabIndex={-1}>{shown.content}</Button></div>
    </OverlayTrigger>
  );
  return (
    <>
      <span ref={anchor} hidden />
      {row && ReactDOM.createPortal(icon, host)}
      {/* A card without tags, performers, etc. has no row. */}
      {row === null && icon && <><hr /><ButtonGroup className="card-popovers">{icon}</ButtonGroup></>}
    </>
  );
};

/**
 * Colors of a primary button, read from a button placed outside the top bar: a theme can
 * give the buttons of the bar another color.
 */
function primaryColors() {
  const button = document.createElement("button");
  button.className = "btn btn-primary";
  button.hidden = true;
  document.body.append(button);
  const { backgroundColor, backgroundImage, color } = getComputedStyle(button);
  button.remove();
  return { backgroundColor, backgroundImage, color };
}

/** The button of the top bar, with the number of items to upload. */
export const NavButton: React.FC = () => {
  const { status, selected } = useStatus();
  const { pathname } = useLocation();
  // The bar is mounted only once: navigation is what keeps it up to date.
  React.useEffect(refreshIfNeeded, [pathname]);
  const waiting = countWaiting(status, selected);
  const [colors, setColors] = React.useState({});
  React.useLayoutEffect(() => setColors(primaryColors()), [pathname, waiting]);
  const title = waiting ? `Cloud Media Backup: ${waiting.toLocaleString("en")} waiting for upload` : "Cloud Media Backup";
  return (
    <Button className="minimal d-flex align-items-center h-100" title={title}>
      <span className="cmb-nav">
        <FontAwesomeIcon icon={faCloudArrowUp} />
        {!!waiting && <Badge pill variant="primary" style={colors}>{waiting > 999 ? "999+" : waiting}</Badge>}
      </span>
    </Button>
  );
};
