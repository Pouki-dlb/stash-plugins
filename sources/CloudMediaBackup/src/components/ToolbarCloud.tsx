import { Kind } from "../helpers/conditions";
import { badge, describe, Mark } from "../helpers/status";
import { setMark, useStatus } from "../helpers/statusStore";
import { CloudIcon } from "./Badge";

const { PluginApi } = window;
const { React, ReactDOM } = PluginApi;
const { Dropdown } = PluginApi.libraries.Bootstrap;
const { FontAwesomeIcon } = PluginApi.libraries.ReactFontAwesome;
const { faCheck } = PluginApi.libraries.FontAwesomeSolid;

const CHOICES: [Mark | undefined, string][] = [
  [undefined, "Follow the rules"], ["always", "Always back up"], ["never", "Never back up"],
];

interface Props {
  kind: Kind;
  id: string;
}

const CloudMenu: React.FC<Props> = ({ kind, id }) => {
  const Toast = PluginApi.hooks.useToast();
  const { status, selected } = useStatus();
  const [open, setOpen] = React.useState(false);
  if (!status) return null;
  const info = badge(kind, id, status, selected);
  const text = describe(info);
  const choose = (mark: Mark | undefined) => {
    setOpen(false);
    if (mark !== info.mark) setMark(kind, id, mark).catch((e) => Toast.error(e));
  };
  return (
    <Dropdown show={open} onToggle={(next: boolean) => setOpen(next)} alignRight>
      {/* Same prefix as the Stash menus: themes rely on it. */}
      <Dropdown.Toggle
        id="stash-menu-cloud-media-backup" variant="secondary" className="minimal"
        title={`Cloud Media Backup: ${text}`} aria-label={`Cloud Media Backup: ${text}`}
      >
        <CloudIcon state={info.state} />
      </Dropdown.Toggle>
      <Dropdown.Menu className="cmb-menu">
        <div className="dropdown-header text-muted">{text}</div>
        {/* No Dropdown.Item: it would also notify the Stash tabs, which would
           switch pages. */}
        {CHOICES.map(([mark, label]) => (
          <button
            key={label} type="button" className="dropdown-item" role="menuitemradio" aria-checked={mark === info.mark}
            onClick={() => choose(mark)}
          >
            <span className={mark === info.mark ? "" : "invisible"}><FontAwesomeIcon icon={faCheck} fixedWidth /></span>
            {label}
          </button>
        ))}
        <div className="dropdown-header text-muted">Applies at the next sync</div>
      </Dropdown.Menu>
    </Dropdown>
  );
};

/**
 * The cloud of the toolbar with the stars, on a scene or gallery page.
 *
 * Stash has no extension point there. We start from an extensible panel of the same page
 * and draw into the toolbar through a portal. If the toolbar changes in a future version,
 * the cloud goes away without breaking anything.
 */
const ToolbarCloud: React.FC<Props> = ({ kind, id }) => {
  const anchor = React.useRef<HTMLSpanElement>(null);
  const [host, setHost] = React.useState<Element | null>(null);

  React.useLayoutEffect(() => {
    let group: Element | null = null;
    for (let from = anchor.current?.parentElement; from && !group; from = from.parentElement) {
      group = from.querySelector(`.${kind}-toolbar .${kind}-toolbar-group:last-child`);
    }
    if (!group) return;
    const place = document.createElement("span");
    // Right before the "..." menu, always last.
    group.insertBefore(place, group.lastElementChild);
    setHost(place);
    return () => place.remove();
  }, [kind]);

  return (
    <>
      <span ref={anchor} hidden />
      {host && ReactDOM.createPortal(<CloudMenu key={id} kind={kind} id={id} />, host)}
    </>
  );
};

export default ToolbarCloud;
