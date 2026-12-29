import { applyBadgePlace } from "../helpers/badgePlace";
import { operation, readSettings, writeSettings } from "../helpers/gql";
import { Options } from "../helpers/rules";
import { Field, fieldProblem, FIELDS, GROUPS, summarize, toForm, toSettings, Values } from "../helpers/settings";
import { Check } from "./Fields";
import Fold from "./Fold";

const { PluginApi } = window;
const { React } = PluginApi;
const { Form } = PluginApi.libraries.Bootstrap;

/** Saved with the rules, because they change what is selected. */
const OPTIONS: { key: keyof Options; label: string; help: string }[] = [
  { key: "sidecars", label: "Subtitles and funscripts", help: "Back up the ones stored next to the scene files." },
  { key: "all_files", label: "Every version of a scene", help: "Back up all its files, not only the primary one." },
  { key: "linked_galleries", label: "Linked galleries",
    help: "Also back up the galleries linked to a selected scene, even if they do not match any rule themselves." },
  { key: "linked_scenes", label: "Linked scenes",
    help: "Also back up the scenes linked to a selected gallery, even if they do not match any rule themselves." },
];

const Line: React.FC<{ label: string; help: string; children: React.ReactNode }> = ({ label, help, children }) => (
  <div className="setting">
    <div>
      <h3>{label}</h3>
      {help && <div className="sub-heading">{help}</div>}
    </div>
    <div>{children}</div>
  </div>
);

/** What the shared bar of the page can ask of the form. */
export interface SettingsForm { save: () => Promise<void>; reset: () => void }
export interface SettingsStatus { dirty: boolean; invalid: boolean }

/** Self-contained: still usable when a wrong setting keeps the engine from answering. */
const Settings: React.FC<{
  open: boolean;
  /** Absent until the engine has answered. */
  options: Options | null;
  form: React.MutableRefObject<SettingsForm | null>;
  onStatus: (status: SettingsStatus) => void;
  onSaved: () => Promise<unknown>;
}> = ({ open, options, form, onStatus, onSaved }) => {
  const [saved, setSaved] = React.useState<Values | null>(null);
  const [values, setValues] = React.useState<Values>({});
  /** Changed options, not saved yet. */
  const [changes, setChanges] = React.useState<Partial<Options>>({});
  const [failure, setFailure] = React.useState("");

  React.useEffect(() => {
    readSettings().then((stored) => {
      setSaved(toForm(stored));
      setValues(toForm(stored));
    }).catch((e) => setFailure((e as Error).message));
  }, []);

  const fieldsDirty = !!saved && FIELDS.some((f) => values[f.key] !== saved[f.key]);
  const optionsDirty = !!options && OPTIONS.some(({ key }) => (changes[key] ?? options[key]) !== options[key]);
  const dirty = fieldsDirty || optionsDirty;
  const invalid = !!saved && FIELDS.some((f) => !!fieldProblem(f, values[f.key]));
  React.useEffect(() => { onStatus({ dirty, invalid }); }, [dirty, invalid]);

  form.current = {
    save: async () => {
      if (fieldsDirty) {
        // Read again just before: another tab may have changed something.
        const stored = toSettings(values, await readSettings());
        await writeSettings(stored);
        applyBadgePlace(stored);
        setSaved(toForm(stored));
        // A change made while saving still has to be saved.
        setValues((now) => (now === values ? toForm(stored) : now));
      }
      if (optionsDirty) await operation("save_rules", { options: { ...options, ...changes } });
      await onSaved();
      setChanges((now) => (now === changes ? {} : now));
    },
    reset: () => {
      if (saved) setValues(saved);
      setChanges({});
    },
  };

  const moved = !!saved && ["remote1", "folder"].some((key) => values[key] !== saved[key]);
  const optionLine = ({ key, label, help }: typeof OPTIONS[number], current: Options) => {
    const checked = changes[key] ?? current[key];
    return (
      <Line key={key} label={label} help={help}>
        <Check
          type="switch" label="" title={label} checked={checked}
          onChange={() => setChanges({ ...changes, [key]: !checked })}
        />
      </Line>
    );
  };
  const fieldLine = (field: Field) => {
    const value = values[field.key];
    const wrong = fieldProblem(field, value);
    const set = (next: string | boolean) => setValues({ ...values, [field.key]: next });
    return (
      <Line key={field.key} label={field.label} help={field.help}>
        {field.type === "check" ? (
          <Check type="switch" label="" title={field.label} checked={value === true} onChange={() => set(!value)} />
        ) : field.type === "choice" ? (
          <Form.Control
            as="select" className="input-control" aria-label={field.label} value={String(value)}
            onChange={(e: any) => set(e.target.value)}
          >
            {field.choices.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
          </Form.Control>
        ) : (
          <Form.Control
            id={`cmb-setting-${field.key}`} className="text-input" aria-label={field.label} value={String(value)}
            inputMode={field.type === "number" ? "decimal" : undefined} isInvalid={!!wrong}
            placeholder={field.placeholder} onChange={(e: any) => set(e.target.value)}
          />
        )}
        {wrong && <small className="text-danger">{wrong}</small>}
      </Line>
    );
  };

  return (
    <>
      <h4>Settings</h4>
      <p className="text-muted">General options for the plugin.</p>
      <div className="setting-section cmb-settings">
        <Fold summary={saved ? summarize(saved) : []} action="Edit" label="the settings" startOpen={open}>
          {failure && <p className="text-danger">{failure}</p>}
          {/* Without an answer from the engine, the options are unknown: their group is absent. */}
          {saved && GROUPS.filter((group) => group !== "Files" || options).map((group) => (
            <div key={group} className="cmb-group">
              <h5>{group}</h5>
              {group === "Files" && options && OPTIONS.map((option) => optionLine(option, options))}
              {FIELDS.filter((f) => f.group === group).map(fieldLine)}
              {group === "Destination" && moved && (
                <p className="text-warning">
                  With another remote or folder, the next sync uploads everything again. The current copies stay
                  where they are.
                </p>
              )}
            </div>
          ))}
        </Fold>
      </div>
    </>
  );
};

export default Settings;
