const { PluginApi } = window;
const { React } = PluginApi;
const { Badge, Button, Card, Collapse } = PluginApi.libraries.Bootstrap;
const { FontAwesomeIcon } = PluginApi.libraries.ReactFontAwesome;
const { FontAwesomeSolid } = PluginApi.libraries;
const { faChevronDown, faChevronUp } = FontAwesomeSolid;

/** Name of a Font Awesome icon, or a ready-made icon, then text. */
export type Tag = [icon: string | React.ReactElement, text: string];

/** A block collapsed to its summary, presented like the collapsible sections of Stash. */
const Fold: React.FC<{
  summary: Tag[];
  /** Button text. By default: "Show", then "Hide". */
  action?: string;
  /** What the button expands, for screen readers. */
  label: string;
  startOpen?: boolean;
  children: React.ReactNode;
}> = ({ summary, action, label, startOpen = false, children }) => {
  const [open, setOpen] = React.useState(startOpen);
  const text = action ?? (open ? "Hide" : "Show");
  return (
    <Card className="cmb-fold">
      <div className="setting-group collapsible">
        <div className="setting" onClick={() => setOpen(!open)}>
          <div className="cmb-tags">
            {summary.map(([icon, words]) => (
              <Badge key={words} className="tag-item" variant="secondary">
                {typeof icon === "string" ? <FontAwesomeIcon icon={FontAwesomeSolid[icon]} fixedWidth /> : icon} {words}
              </Badge>
            ))}
          </div>
          <div className="cmb-actions">
            <Button
              className="setting-group-collapse-button" variant="minimal" aria-expanded={open}
              aria-label={`${text} ${label}`}
            >
              <FontAwesomeIcon icon={open ? faChevronUp : faChevronDown} fixedWidth /> <span>{text}</span>
            </Button>
          </div>
        </div>
        {/* Mounted when first opened: a long list costs nothing while it is closed. */}
        <Collapse in={open} mountOnEnter>
          <div className="collapsible-section">{children}</div>
        </Collapse>
      </div>
    </Card>
  );
};

export default Fold;
