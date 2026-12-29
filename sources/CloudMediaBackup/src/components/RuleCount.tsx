import { Filter, Kind } from "../helpers/conditions";
import { gql } from "../helpers/gql";
import { compile, formatSize, imagesOf, inRange, problem, Rule, Sizes, sizesOf } from "../helpers/rules";
import { countBlocked, RulesDoc, sizesToCheck } from "../helpers/status";
import { find } from "../helpers/statusStore";

const { React } = window.PluginApi;

const QUERIES: Record<Kind, string> = {
  scene: `query ($f: SceneFilterType) { r: findScenes(scene_filter: $f, filter: { per_page: 0 }) { count filesize } }`,
  // Stash does not give the size of a gallery: we add up those of its images.
  gallery: `query ($f: GalleryFilterType, $i: ImageFilterType) {
    r: findGalleries(gallery_filter: $f, filter: { per_page: 0 }) { count }
    images: findImages(image_filter: $i, filter: { per_page: 0 }) { filesize }
  }`,
};

type Result = { count: number; filesize: number };
type Subject = Sizes & { filters: Partial<Record<Kind, Filter>> };

/** Stash cannot filter by size: we read the list and count here. */
async function measureSized(kind: Kind, filter: Filter, sizes: Sizes, allFiles: boolean): Promise<Result> {
  const total = { count: 0, filesize: 0 };
  let folders = false;
  for (const item of await find(kind, filter, { per_page: -1 }, "id files { size }")) {
    const matching = sizesToCheck(item, kind, allFiles).filter((size) => inRange(size, sizes));
    if (!matching.length) continue;
    total.count++;
    if (item.files?.length) total.filesize += matching.reduce((a, b) => a + b);
    else folders = true;
  }
  if (kind === "gallery" && folders) {
    // Folder galleries only have the size of their images.
    const inFolders = { ...(Object.keys(filter).length && { AND: filter }), is_zip: false };
    const { images } = await gql<{ images: { filesize: number } }>(
      "query ($i: ImageFilterType) { images: findImages(image_filter: $i, filter: { per_page: 0 }) { filesize } }",
      { i: imagesOf(inFolders) },
    );
    total.filesize += images.filesize;
  }
  return total;
}

async function measure(
  { filters, larger_than, smaller_than }: Subject, allFiles: boolean,
): Promise<Partial<Record<Kind, Result>>> {
  const kinds = Object.keys(filters) as Kind[];
  const results = await Promise.all(kinds.map(async (kind) => {
    const f = filters[kind]!;
    if (larger_than || smaller_than) return [kind, await measureSized(kind, f, { larger_than, smaller_than }, allFiles)];
    const { r, images } = await gql<{ r: Result; images?: { filesize: number } }>(
      QUERIES[kind], kind === "gallery" ? { f, i: imagesOf(f) } : { f },
    );
    return [kind, { count: r.count, filesize: images?.filesize ?? r.filesize }];
  }));
  return Object.fromEntries(results);
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;

async function describeRule(rule: Subject, allFiles: boolean): Promise<string> {
  const { scene, gallery } = await measure(rule, allFiles);
  const parts: string[] = [];
  if (scene) parts.push(`${plural(scene.count, "scene", "scenes")} (${formatSize(scene.filesize)})`);
  if (gallery) parts.push(`${plural(gallery.count, "gallery", "galleries")} (${formatSize(gallery.filesize)})`);
  return parts.join(", ") + (scene && gallery ? `. Total: ${formatSize(scene.filesize + gallery.filesize)}` : "");
}

async function describeExclusion(exclusion: Rule, doc: RulesDoc): Promise<string> {
  const { scene, gallery } = await countBlocked(exclusion, doc, find);
  const parts: string[] = [];
  if (scene) parts.push(plural(scene, "scene", "scenes"));
  if (gallery) parts.push(plural(gallery, "gallery", "galleries"));
  const verb = exclusion.enabled ? "Blocks" : "Would block";
  return `${verb} ${parts.join(" and ") || "nothing"} selected by your rules`;
}

/** What the rule matches in the library, or what the exclusion takes out of `doc`. */
const RuleCount: React.FC<{ rule: Rule; doc: RulesDoc }> = ({ rule, doc }) => {
  const error = problem(rule);
  const exclude = rule.action === "exclude";
  const key = error ? "" : JSON.stringify(
    exclude ? [{ action: rule.action, enabled: rule.enabled, filters: compile(rule), ...sizesOf(rule) }, doc]
      : [{ filters: compile(rule), ...sizesOf(rule) }, doc.options.all_files],
  );
  const [state, setState] = React.useState<{ key: string; text: string; failed?: boolean }>({ key: "", text: "" });

  React.useEffect(() => {
    if (!key) return;
    let current = true;
    const timer = setTimeout(async () => {
      let next: typeof state;
      try {
        const [subject, against] = JSON.parse(key);
        next = { key, text: await (exclude ? describeExclusion(subject, against) : describeRule(subject, against)) };
      } catch (e) {
        next = { key, text: (e as Error).message, failed: true };
      }
      if (current) setState(next);
    }, 500);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key]);

  if (error) return <span className="text-warning">To complete: {error}</span>;
  if (state.key !== key) return <span className="text-muted">Counting...</span>;
  if (state.failed) return <span className="text-danger">Error: {state.text}</span>;
  return (
    <span
      title={exclude ? "Items selected by your rules that this exclusion keeps out of the backup"
        : "Quick estimate. Run a dry run for exact sizes."}
    >
      {state.text}
    </span>
  );
};

export default RuleCount;
