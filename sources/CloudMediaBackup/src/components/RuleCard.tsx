import { conditionType, Kind } from "../helpers/conditions";
import { useNames } from "../helpers/names";
import { Rule, summary } from "../helpers/rules";
import { RulesDoc } from "../helpers/status";
import ConditionDialog from "./ConditionDialog";
import { Check, Word } from "./Fields";
import RuleCount from "./RuleCount";
import ValueEditor from "./ValueEditor";

const { PluginApi } = window;
const { React } = PluginApi;
const { Badge, Button, Card, Collapse, Dropdown, Form } = PluginApi.libraries.Bootstrap;
const { FontAwesomeIcon } = PluginApi.libraries.ReactFontAwesome;
const {
  faArrowDown, faArrowUp, faChevronDown, faChevronUp, faCopy, faEllipsisV, faImages, faPlayCircle, faPlus, faTrash,
  faXmark,
} = PluginApi.libraries.FontAwesomeSolid;

// Same icons as the Stash menu.
const KINDS: [Kind, string, any][] = [["scene", "Scenes", faPlayCircle], ["gallery", "Galleries", faImages]];

interface Props {
  rule: Rule;
  /** The rules that back up, as displayed: an exclusion is counted against them. */
  doc: RulesDoc;
  /** Rank of the rule, which is also its priority; absent for an exclusion, whose order does not matter. */
  number?: number;
  open: boolean;
  first: boolean;
  last: boolean;
  onToggle: () => void;
  onChange: (rule: Rule) => void;
  onMove: (by: number) => void;
  onCopy: () => void;
  onDelete: () => void;
}

/** A line of the expanded rule, presented like a Stash setting. */
const Row: React.FC<{ label: string; onRemove?: () => void; children: React.ReactNode }> = ({
  label, onRemove, children,
}) => (
  <div className="setting">
    <div><h3>{label}</h3></div>
    <div>
      <div className="cmb-row">{children}</div>
      {onRemove && (
        <Button
          variant="secondary" className="minimal" title="Remove condition" aria-label={`Remove condition: ${label}`}
          onClick={onRemove}
        >
          <FontAwesomeIcon icon={faXmark} />
        </Button>
      )}
    </div>
  </div>
);

const RuleCard: React.FC<Props> = ({
  rule, doc, number, open, first, last, onToggle, onChange, onMove, onCopy, onDelete,
}) => {
  const names = useNames(rule);
  /** True when the conditions dialog is open. */
  const [picking, setPicking] = React.useState(false);
  const set = (part: Partial<Rule>) => onChange({ ...rule, ...part });
  const { conditions } = rule;
  const include = rule.action === "include";
  const name = rule.name.trim() || (include ? "New rule" : "New exclusion");

  const action = (text: string, icon: any, onClick: () => void, disabled = false) => (
    <Dropdown.Item as="button" type="button" onClick={onClick} disabled={disabled}>
      <FontAwesomeIcon icon={icon} fixedWidth /> {text}
    </Dropdown.Item>
  );

  return (
    <Card className={`cmb-rule ${rule.enabled ? "" : "cmb-off"}`}>
      <div className="setting-group collapsible">
        <div
          className="setting"
          onClick={(e: any) => {
            // The switch and the menu have their own effect.
            if (!e.target.closest("input, label, .dropdown")) onToggle();
          }}
        >
          <div>
            <div className="cmb-row">
              <Check
                type="switch" label="" title={`Enable or disable ${name}`} checked={rule.enabled}
                onChange={() => set({ enabled: !rule.enabled })}
              />
              <h3>
                {/* Clearly separated: "1. 5 stars" would read as "1.5 stars". */}
                {number && <><span className="cmb-rank text-muted">#{number}</span>{" "}</>}{name}
              </h3>
              <span className="sub-heading"><RuleCount rule={rule} doc={doc} /></span>
            </div>
            <div className="cmb-tags">
              {KINDS.filter(([kind]) => rule.kinds.includes(kind)).map(([kind, text, icon]) => (
                <Badge key={kind} className="tag-item" variant="secondary">
                  <FontAwesomeIcon icon={icon} fixedWidth /> {text}
                </Badge>
              ))}
              {!!conditions.length && !!rule.kinds.length && <Word>with</Word>}
              {summary(rule, names).map((text, i) => (
                <React.Fragment key={text}>
                  {i > 0 && <Word>and</Word>}
                  <Badge className="tag-item" variant="secondary">{text}</Badge>
                </React.Fragment>
              ))}
            </div>
          </div>
          <div className="cmb-actions">
            {/* Same button as the collapsible sections of Stash; the whole line handles the click. */}
            <Button
              className="setting-group-collapse-button" variant="minimal" aria-expanded={open} aria-label={`Edit ${name}`}
            >
              <FontAwesomeIcon icon={open ? faChevronUp : faChevronDown} fixedWidth /> <span>Edit</span>
            </Button>
            <Dropdown alignRight>
              <Dropdown.Toggle
                id={`stash-menu-${rule.id}`} variant="secondary" className="minimal" title="More actions"
                aria-label={`More actions for ${name}`}
              >
                <FontAwesomeIcon icon={faEllipsisV} />
              </Dropdown.Toggle>
              <Dropdown.Menu className="cmb-menu">
                {/* The order of the exclusions changes nothing: they all apply. */}
                {include && action("Move up", faArrowUp, () => onMove(-1), first)}
                {include && action("Move down", faArrowDown, () => onMove(1), last)}
                {action("Duplicate", faCopy, onCopy)}
                {action("Delete", faTrash, onDelete)}
              </Dropdown.Menu>
            </Dropdown>
          </div>
        </div>

        <Collapse in={open} mountOnEnter unmountOnExit>
          <div className="collapsible-section">
            <Row label="Name">
              <Form.Control
                className="text-input cmb-text" aria-label="Rule name" placeholder="Rule name" value={rule.name}
                onChange={(e: any) => set({ name: e.target.value })}
              />
            </Row>
            <Row label={include ? "Back up" : "Exclude"}>
              {KINDS.map(([kind, text]) => (
                <Check
                  key={kind} label={text} checked={rule.kinds.includes(kind)}
                  onChange={() => set({
                    kinds: KINDS.map(([k]) => k).filter((k) => (k === kind) !== rule.kinds.includes(k)),
                  })}
                />
              ))}
            </Row>

            {conditions.map((condition) => {
              const type = conditionType(condition.type);
              return (
                <Row
                  key={condition.type} label={type?.label ?? condition.type}
                  onRemove={() => set({ conditions: conditions.filter((c) => c !== condition) })}
                >
                  {type && (
                    <ValueEditor
                      type={type} condition={condition}
                      onChange={(value) => set({ conditions: conditions.map((c) => (c === condition ? { ...c, value } : c)) })}
                    />
                  )}
                </Row>
              );
            })}

            <Row label="Conditions">
              <Button variant="secondary" onClick={() => setPicking(true)}>
                <FontAwesomeIcon icon={faPlus} fixedWidth /> Add a condition
              </Button>
              {picking && (
                <ConditionDialog
                  rule={rule} onCancel={() => setPicking(false)}
                  onApply={(next) => { setPicking(false); set({ conditions: next }); }}
                />
              )}
              {!conditions.length && include && (
                <span className="text-warning">Without conditions, this rule takes the whole library</span>
              )}
            </Row>
          </div>
        </Collapse>
      </div>
    </Card>
  );
};

export default RuleCard;
