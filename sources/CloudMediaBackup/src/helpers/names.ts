/** Names of the performers, studios, tags and groups used in the rules. */
import { conditionType } from "./conditions";
import { gql } from "./gql";
import { Rule } from "./rules";

const { React } = window.PluginApi;

/** Name by "Performer:12", kept for the whole visit. */
const known: Record<string, string> = {};

export function useNames(rule: Rule): Record<string, string> {
  const [, redraw] = React.useReducer((n: number) => n + 1, 0);
  const missing = rule.conditions.flatMap(({ type, value }) => {
    const editor = conditionType(type)?.editor;
    return editor?.as === "items" ? (value.ids as string[]).map((id) => `${editor.entity}:${id}`) : [];
  }).filter((key) => !(key in known));
  const wanted = missing.join();

  React.useEffect(() => {
    if (!wanted) return;
    let current = true;
    const query = missing.map((key, i) => {
      const [entity, id] = key.split(":");
      return `n${i}: find${entity}(id: ${JSON.stringify(id)}) { name }`;
    });
    gql<Record<string, { name: string } | null>>(`{ ${query.join(" ")} }`).then((data) => {
      missing.forEach((key, i) => { known[key] = data[`n${i}`]?.name ?? "deleted item"; });
      if (current) redraw();
    }).catch(() => {}); // The summary then shows the ids.
    return () => {
      current = false;
    };
  }, [wanted]);
  return known;
}
