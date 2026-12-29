import { Condition, ConditionType, OPS } from "../helpers/conditions";
import { Check, DateField } from "./Fields";

const { PluginApi } = window;
const { React } = PluginApi;
const { Form } = PluginApi.libraries.Bootstrap;

interface EditorProps {
  type: ConditionType;
  condition: Condition;
  onChange: (value: any) => void;
  /** In a dialog, the lists must be able to overflow it. */
  inDialog?: boolean;
}

/** Keeps the input as typed: "4." must be allowed before "4.5". */
const NumberInput: React.FC<{
  value: number | undefined;
  onChange: (n: number | undefined) => void;
  label: string;
  placeholder?: string;
}> = ({ value, onChange, label, placeholder }) => {
  const show = (n: number | undefined) => (n === undefined || Number.isNaN(n) ? "" : String(n));
  const [draft, setDraft] = React.useState(show(value));
  const parse = (s: string) => (s.trim() === "" ? undefined : Number(s.replace(",", ".")));
  React.useEffect(() => {
    if (!Object.is(parse(draft), value) && !Number.isNaN(value)) setDraft(show(value));
  }, [value]);
  return (
    <Form.Control
      className="text-input cmb-number" inputMode="decimal" aria-label={label} placeholder={placeholder} value={draft}
      onChange={(e: any) => {
        setDraft(e.target.value);
        onChange(parse(e.target.value));
      }}
    />
  );
};

const ValueEditor: React.FC<EditorProps> = ({ type, condition, onChange, inDialog }) => {
  const { editor, label } = type;
  const { value } = condition;
  const set = (part: object) => onChange({ ...value, ...part });

  const ops = OPS.filter(([id]) => id !== "eq" || !(editor.as === "number" && editor.noExact));
  const operator = () => (
    <Form.Control
      as="select" className="input-control cmb-auto pr-4" aria-label={`${label}: comparison`} value={value.op}
      onChange={(e: any) => set({ op: e.target.value })}
    >
      {ops.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
    </Form.Control>
  );
  const check = (key: string, text: string) => (
    <Check label={text} checked={!!value[key]} onChange={() => set({ [key]: !value[key] })} />
  );

  switch (editor.as) {
    case "items": {
      const Select = PluginApi.components[`${editor.entity}IDSelect`];
      if (!Select) return <span className="text-danger">Selector unavailable, reload the page</span>;
      return (
        <>
          <div className="cmb-select">
            <Select
              isMulti ids={value.ids} menuPortalTarget={inDialog ? document.body : undefined}
              onSelect={(items: any[]) => set({ ids: items.map((i) => i.id) })}
            />
          </div>
          {editor.all && value.ids.length > 1 && check("all", "must include all of them")}
          {editor.depth && check("deep", editor.depth)}
        </>
      );
    }
    case "rating":
      return (
        <>
          {operator()}
          <NumberInput label={label} value={value.n} onChange={(n) => set({ n: n ?? NaN })} />
          <span>stars out of 5</span>
        </>
      );
    case "number":
      return (
        <>
          {editor.ops && operator()}
          <NumberInput label={label} value={value.n} onChange={(n) => set({ n: n ?? NaN })} />
          {editor.unit && <span>{editor.unit}</span>}
        </>
      );
    case "choice":
      if (editor.multi) {
        return (
          <>
            {editor.choices.map(([id, text]) => (
              <Check
                key={id} label={text} checked={value.includes(id)}
                onChange={() => onChange(value.includes(id) ? value.filter((v: string) => v !== id) : [...value, id])}
              />
            ))}
          </>
        );
      }
      // Two choices: radio buttons, like the yes / no filters of Stash.
      if (editor.choices.length === 2) {
        return (
          <>
            {editor.choices.map(([id, text]) => (
              <Check key={id} type="radio" label={text} checked={value === id} onChange={() => onChange(id)} />
            ))}
          </>
        );
      }
      return (
        <Form.Control
          as="select" className="input-control cmb-auto pr-4" aria-label={label} value={value}
          onChange={(e: any) => onChange(e.target.value)}
        >
          {editor.choices.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        </Form.Control>
      );
    case "text":
      return (
        <Form.Control
          className="text-input cmb-text" aria-label={label} placeholder={editor.placeholder} value={value}
          onChange={(e: any) => onChange(e.target.value)}
        />
      );
    case "dates":
      return (
        <>
          <span>from</span>
          <DateField label={`${label}: from`} value={value.from} onChange={(from) => set({ from })} />
          <span>to</span>
          <DateField label={`${label}: to`} value={value.to} onChange={(to) => set({ to })} />
        </>
      );
  }
};

export default ValueEditor;
