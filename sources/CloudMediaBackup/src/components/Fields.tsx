/** Stash fields, with its own classes: those are the ones themes change. */
const { PluginApi } = window;
const { React } = PluginApi;
const { Form } = PluginApi.libraries.Bootstrap;

let count = 0;

export const Check: React.FC<{
  label: React.ReactNode;
  checked: boolean;
  onChange: () => void;
  type?: "checkbox" | "radio" | "switch";
  title?: string;
  className?: string;
}> = ({ type = "checkbox", className = "", ...props }) => {
  // Bootstrap links the label to its checkbox through an id.
  const [id] = React.useState(() => `cmb-check-${++count}`);
  return <Form.Check {...props} id={id} type={type} className={`cmb-check ${className}`} />;
};

/** Linking word between two chips. */
export const Word: React.FC<{ children: string }> = ({ children }) => <small className="text-muted"> {children} </small>;

export const DateField: React.FC<{ label: string; value: string; onChange: (value: string) => void }> = ({
  label, value, onChange,
}) => {
  const { DateInput } = PluginApi.components;
  return (
    <div className="cmb-date" role="group" aria-label={label}>
      {DateInput ? <DateInput value={value} onValueChange={onChange} /> : (
        <Form.Control className="text-input" type="date" value={value} onChange={(e: any) => onChange(e.target.value)} />
      )}
    </div>
  );
};
