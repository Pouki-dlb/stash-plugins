import { Condition, CONDITIONS, ConditionType, describeCondition, matchAll } from "../helpers/conditions";
import { useNames } from "../helpers/names";
import { Rule } from "../helpers/rules";
import ValueEditor from "./ValueEditor";

const { PluginApi } = window;
const { React } = PluginApi;
const { Button, Card, Form, Modal } = PluginApi.libraries.Bootstrap;
const { FontAwesomeIcon } = PluginApi.libraries.ReactFontAwesome;
const { faCheck, faChevronDown, faChevronRight } = PluginApi.libraries.FontAwesomeSolid;

interface Props {
  rule: Rule;
  onApply: (conditions: Condition[]) => void;
  onCancel: () => void;
}

/**
 * Picks the conditions of a rule, modeled on the filter dialog of Stash.
 * Stash does not share its own with plugins: we reuse its classes, and so the theme.
 */
const ConditionDialog: React.FC<Props> = ({ rule, onApply, onCancel }) => {
  const [draft, setDraft] = React.useState<Condition[]>(rule.conditions);
  const [search, setSearch] = React.useState("");
  const [open, setOpen] = React.useState("");
  const names = useNames({ ...rule, conditions: draft });
  const opened = React.useRef<HTMLDivElement>(null);
  const field = React.useRef<HTMLInputElement>(null);

  // On a touch screen, the keyboard would hide the list.
  React.useEffect(() => { if (!window.matchMedia("(pointer: coarse)").matches) field.current?.focus(); }, []);
  React.useEffect(() => { opened.current?.scrollIntoView({ block: "nearest" }); }, [open]);

  const words = search.trim().toLowerCase();
  const shown = CONDITIONS.filter((c) => `${c.label} ${c.group}`.toLowerCase().includes(words));
  const inRule = (type: string) => draft.find((c) => c.type === type);
  const groups = [...new Set(shown.map((c) => c.group))];

  const set = (type: string, value: any) => setDraft(
    inRule(type) ? draft.map((c) => (c.type === type ? { ...c, value } : c)) : [...draft, { type, value }],
  );

  const card = (type: ConditionType) => {
    const used = inRule(type.type);
    // It would leave out every item of the other type. If the rule already has it, it must be removable.
    const other = rule.kinds.find((k) => !type.kinds.includes(k));
    const unavailable = !!other && !used;
    const isOpen = open === type.type && !unavailable;
    return (
      <Card
        key={type.type} ref={isOpen ? opened : undefined} className={unavailable ? "cmb-unavailable" : ""}
        title={unavailable ? `Not available: this rule covers ${other === "scene" ? "scenes" : "galleries"}` : undefined}
      >
        <button
          type="button" className="filter-item-header" aria-expanded={isOpen} disabled={unavailable}
          onClick={() => setOpen(isOpen ? "" : type.type)}
        >
          <span className="mr-auto">
            <FontAwesomeIcon className="collapse-icon" icon={isOpen ? faChevronDown : faChevronRight} fixedWidth />{" "}
            {type.label}
          </span>
          {unavailable && <small>{type.kinds[0] === "scene" ? "Scenes only" : "Galleries only"}</small>}
          {used && <span title="In this rule"><FontAwesomeIcon icon={faCheck} /></span>}
        </button>
        {isOpen && (
          <Card.Body className="cmb-row">
            {/* Changing the value is enough to add it: "Add" is for keeping the suggested one. */}
            <ValueEditor
              type={type} condition={used ?? { type: type.type, value: type.initial }}
              onChange={(value) => set(type.type, value)} inDialog
            />
            {used ? (
              <Button
                className="ml-auto" size="sm" variant="secondary"
                onClick={() => setDraft(draft.filter((c) => c !== used))}
              >
                Remove
              </Button>
            ) : (
              <Button className="ml-auto" size="sm" variant="primary" onClick={() => set(type.type, type.initial)}>
                Add
              </Button>
            )}
          </Card.Body>
        )}
      </Card>
    );
  };

  return (
    <Modal show scrollable onHide={onCancel} className="edit-filter-dialog cmb-dialog" aria-label="Conditions">
      <Modal.Header>
        <div>Conditions</div>
        <Form.Control
          className="btn-secondary search-input" ref={field} aria-label="Search conditions" placeholder="Search..."
          value={search} onChange={(e: any) => setSearch(e.target.value)}
        />
        <Card className="cmb-chosen">
          <div><strong>Active conditions:</strong>{!draft.length && " none yet"}</div>
          {!!draft.length && (
            <>
              <ul>
                {draft.map((c) => <li key={c.type}>{describeCondition(c, names)}</li>)}
              </ul>
              <small className="text-muted">{matchAll(rule.kinds)}</small>
            </>
          )}
        </Card>
      </Modal.Header>
      <Modal.Body>
        <div className="criterion-list accordion">
          {groups.map((group) => (
            <React.Fragment key={group}>
              <div className="cmb-group text-muted">{group}</div>
              {shown.filter((c) => c.group === group).map(card)}
            </React.Fragment>
          ))}
        </div>
        {!shown.length && <div className="cmb-group text-muted">No condition found.</div>}
      </Modal.Body>
      <Modal.Footer>
        <div className="ml-auto">
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button variant="primary" onClick={() => onApply(draft)}>Apply</Button>
        </div>
      </Modal.Footer>
    </Modal>
  );
};

export default ConditionDialog;
