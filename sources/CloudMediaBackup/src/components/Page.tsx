import { activeJob, gql, Job, operation, pluginAsset, queueTask, readSettings } from "../helpers/gql";
import { formatSize, fromStored, newId, newRule, problem, Rule, toStored } from "../helpers/rules";
import { currentStep, pythonMissing, Setup } from "../helpers/setup";
import { RulesDoc } from "../helpers/status";
import { invalidateStatus } from "../helpers/statusStore";
import { usePageTitle } from "../helpers/title";
import { CloudIcon } from "./Badge";
import { Check } from "./Fields";
import Fold, { Tag } from "./Fold";
import RuleCard from "./RuleCard";
import Settings, { SettingsForm, SettingsStatus } from "./Settings";
import SetupGuide, { useServerOS } from "./Setup";
import { Live } from "../helpers/live";
import { ConfirmSync, Held, LastTask, Outcome, Progress } from "./Tasks";

const { PluginApi } = window;
const { React } = PluginApi;
const { FontAwesomeIcon } = PluginApi.libraries.ReactFontAwesome;
const { faCloudArrowUp, faExternalLinkAlt, faImages, faPlayCircle, faPlus, faXmark } = PluginApi.libraries.FontAwesomeSolid;
const { Button, Card, ProgressBar } = PluginApi.libraries.Bootstrap;
const { Link, Prompt } = PluginApi.libraries.ReactRouterDOM;

interface Total { count: number; bytes: number }
interface Run {
  at: number; uploads: Total; no_space: Total; removals: Total; held: Total; moves: number;
  held_reason: string | null; can_confirm: boolean; errors: string[];
  up_to_date: number; up_to_date_bytes?: number; // missing from reports written by an older version
  skipped: { count: number; examples: string[] };
  /** What was done: for a sync only. */
  sent?: number; sent_bytes?: number; removed?: number; moved?: number; failed?: number; remaining?: number;
  stopped?: string | null;
}
interface State {
  rules: RulesDoc;
  /** Remote and folder, for example "mega:Stash". */
  destination: string;
  /** Recorded by the last task that contacted the cloud. */
  space: { at: number; used: number; total: number | null; url?: string | null } | null;
  /** Maximum duration of a sync, 0 = no limit. */
  max_minutes: number;
  orphans: { path: string; size: number }[];
  failures: { path: string; error: string }[];
  /** `partial`: provisional report of the current sync, or of the one Stop interrupted. */
  runs: { dry_run?: Run; sync?: Run; partial?: Run };
  last_task: LastTask | null;
  /** What is installed. Null once the cloud has been reached. */
  setup: Setup | null;
}

const files = (t: Total) => `${t.count.toLocaleString("en")} (${formatSize(t.bytes)})`;
const when = (at: number) => new Date(at * 1000).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });

/** Official logo, taken from mega.io. Its colors are the only ones that ignore the theme. */
const MegaLogo: React.FC = () => (
  <svg className="cmb-logo" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 24C5.376 24 0 18.624 0 12C0 5.376 5.376 0 12 0C18.624 0 24 5.376 24 12C24 18.624 18.624 24 12 24Z" fill="#DD1405" />
    <path d="M18 15.653C18 15.848 17.8425 15.9997 17.6475 15.9997H16.1325C15.9375 15.9997 15.78 15.848 15.78 15.653V11.1247C15.78 11.0813 15.7275 11.0669 15.705 11.0886L12.5025 14.2086C12.225 14.483 11.775 14.483 11.4975 14.2086L8.295 11.0886C8.2725 11.0669 8.22 11.0813 8.22 11.1247V15.653C8.22 15.848 8.0625 15.9997 7.8675 15.9997H6.3525C6.1575 15.9997 6 15.848 6 15.653V7.67967C6 7.48467 6.1575 7.33301 6.3525 7.33301H7.395C7.5825 7.33301 7.7625 7.40523 7.8975 7.53523L11.8725 11.4136C11.94 11.4786 12.06 11.4786 12.1275 11.4136L16.1025 7.53523C16.2375 7.40523 16.4175 7.33301 16.605 7.33301H17.6475C17.8425 7.33301 18 7.48467 18 7.67967V15.653Z" fill="white" />
  </svg>
);

/** Above this, the bar takes the warning color. */
const ALMOST_FULL = 90;

/** One line per account: others can be added below later. */
const Storage: React.FC<{ space: State["space"]; destination: string }> = ({ space, destination }) => {
  const { used = 0, total, url } = space ?? {};
  const percent = total ? Math.round((used / total) * 100) : null;
  const full = percent !== null && percent >= ALMOST_FULL;
  const mega = !!url?.startsWith("https://mega.nz/");
  return (
    <div className="card cmb-storage">
      <h5>Cloud storage</h5>
      {!space ? <p className="text-muted">Run a diagnostic to see the space used on {destination}.</p> : (
        <div className="cmb-account" title={`Whole account, as of ${when(space.at)}. Updated by every task.`}>
          {mega && <MegaLogo />}
          <div>
            {mega && <div>Mega</div>}
            <small className="text-muted">{destination}</small>
          </div>
          {percent !== null && (
            <ProgressBar now={percent} variant={full ? "warning" : undefined} aria-label={`Space used on ${destination}`} />
          )}
          <span className={full ? "text-warning" : undefined}>
            {total ? `${formatSize(used)} of ${formatSize(total)} (${percent}%)` : `${formatSize(used)} used`}
          </span>
          {url && (
            <a href={url} target="_blank" rel="noopener noreferrer" title="Open my account" aria-label="Open my account">
              <FontAwesomeIcon icon={faExternalLinkAlt} size="sm" />
            </a>
          )}
        </div>
      )}
    </div>
  );
};

const RunSummary: React.FC<{ title: string; run?: Run; real?: boolean }> = ({ title, run, real }) => {
  const moves = (real ? run?.moved : run?.moves) ?? 0;
  return (
    <div className="card cmb-run">
      <h5>{title}</h5>
      {!run ? (
        <p className="text-muted">Never run</p>
      ) : (
        <>
          <p className="text-muted">{when(run.at)}</p>
          <dl>
            <dt>{real ? "Uploaded" : "To upload"}</dt>
            <dd>{real ? files({ count: run.sent!, bytes: run.sent_bytes! }) : files(run.uploads)}</dd>
            <dt>Up to date</dt>
            <dd>
              {run.up_to_date_bytes === undefined ? run.up_to_date.toLocaleString("en")
                : files({ count: run.up_to_date, bytes: run.up_to_date_bytes })}
            </dd>
            {moves > 0 && <><dt>{real ? "Moved" : "To move"}</dt><dd>{moves.toLocaleString("en")}</dd></>}
            <dt>{real ? "Removed" : "To remove"}</dt><dd>{real ? run.removed : files(run.removals)}</dd>
            {run.no_space.count > 0 && (
              <><dt className="text-warning">Does not fit</dt><dd className="text-warning">{files(run.no_space)}</dd></>
            )}
            {run.held.count > 0 && (
              <>
                <dt className="text-warning">Removals on hold</dt>
                <dd className="text-warning">{run.held.count}: {run.held_reason}</dd>
              </>
            )}
            {!!run.failed && <><dt className="text-danger">Errors</dt><dd className="text-danger">{run.failed}</dd></>}
            {run.stopped && <><dt className="text-warning">Stopped</dt><dd>{run.stopped}, {run.remaining} left</dd></>}
          </dl>
          {!!run.skipped.count && (
            <div className="text-warning">
              <p>{run.skipped.count} selected file{run.skipped.count > 1 ? "s" : ""} skipped:</p>
              <ul>{run.skipped.examples.map((e) => <li key={e} className="cmb-check">{e}</li>)}</ul>
            </div>
          )}
          {run.errors.map((e) => <p key={e} className="text-danger">{e}</p>)}
        </>
      )}
    </div>
  );
};

// Same icons as the Stash menu.
const KINDS = {
  scene: { label: "Scene", icon: faPlayCircle, path: "/scenes/" },
  gallery: { label: "Gallery", icon: faImages, path: "/galleries/" },
};

const MARKS = {
  // Text color, as in the summary of the collapsed block.
  always: { label: "Always back up", icon: <FontAwesomeIcon icon={faCloudArrowUp} /> },
  // Same cloud as on the scene or gallery page.
  never: { label: "Never back up", icon: <CloudIcon state="never" /> },
};

/** A list in the same frame as the rules and the settings. */
const Panel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="setting-section cmb-panel"><Card>{children}</Card></div>
);

const Marks: React.FC<{ marks: State["rules"]["marks"]; onRemove: (kind: string, id: string) => void }> = ({
  marks, onRemove,
}) => {
  const list = (["scene", "gallery"] as const).flatMap((kind) =>
    Object.entries(marks[kind]).map(([id, mark]) => ({ kind, id, mark })));
  const key = list.map((m) => m.kind + m.id).join();
  const [titles, setTitles] = React.useState<Record<string, string>>({});

  React.useEffect(() => {
    if (!list.length) return; // the last choice was just forgotten
    const query = list.map(({ kind, id }) =>
      `${kind}${id}: ${kind === "scene" ? "findScene" : "findGallery"}(id: "${id}") { title files { basename } }`);
    gql<Record<string, any>>(`{ ${query.join(" ")} }`).then((data) => {
      setTitles(Object.fromEntries(Object.entries(data).map(([k, v]) =>
        [k, v ? v.title || v.files[0]?.basename || "Untitled" : "Item deleted from Stash"])));
    }).catch(() => {});
  }, [key]);

  return (
    <ul className="cmb-list">
      {list.map(({ kind, id, mark }) => (
        <li key={kind + id} className="setting">
          <span className="cmb-kind text-muted"><FontAwesomeIcon icon={KINDS[kind].icon} fixedWidth /> {KINDS[kind].label}</span>
          <Link to={KINDS[kind].path + id}>{titles[kind + id] ?? `#${id}`}</Link>
          <span className="cmb-mark">
            <span className="cmb-mark-icon">{MARKS[mark].icon}</span> {MARKS[mark].label}
          </span>
          {/* A cross and not a bin: no file is deleted. */}
          <Button
            variant="secondary" className="minimal" title="Forget this choice"
            aria-label={`Forget this choice: ${titles[kind + id] ?? `#${id}`}`} onClick={() => onRemove(kind, id)}
          >
            <FontAwesomeIcon icon={faXmark} />
          </Button>
        </li>
      ))}
    </ul>
  );
};

const countMarks = (marks: State["rules"]["marks"], mark: string) =>
  Object.values(marks).flatMap((ids) => Object.values(ids)).filter((m) => m === mark).length;

const summarizeMarks = (marks: State["rules"]["marks"]): Tag[] => {
  const always = countMarks(marks, "always");
  const never = countMarks(marks, "never");
  const labels: Tag[] = [];
  if (always) labels.push(["faCloudArrowUp", `${always.toLocaleString("en")} always backed up`]);
  if (never) labels.push([<CloudIcon state="never" />, `${never.toLocaleString("en")} never backed up`]);
  return labels;
};

const summarizeOrphans = (orphans: State["orphans"]): Tag[] => [
  ["faFile", `${orphans.length.toLocaleString("en")} file${orphans.length > 1 ? "s" : ""}`],
  ["faHardDrive", formatSize(orphans.reduce((sum, o) => sum + o.size, 0))],
];

const Orphans: React.FC<{
  orphans: State["orphans"]; disabled: boolean; onDelete: (paths: string[]) => void;
}> = ({ orphans, disabled, onDelete }) => {
  const [picked, setChosen] = React.useState<string[]>([]);
  const [asking, setAsking] = React.useState(false);
  // The list may have been updated since.
  const present = new Set(orphans.map((o) => o.path));
  const chosen = picked.filter((path) => present.has(path));
  const all = chosen.length === orphans.length;
  return (
    <>
      <Check label="Select all" checked={all} onChange={() => setChosen(all ? [] : orphans.map((o) => o.path))} />
      <ul className="cmb-list">
        {orphans.map((o) => (
          <li key={o.path} className="setting">
            <Check
              label={o.path} checked={chosen.includes(o.path)}
              onChange={() => setChosen(chosen.includes(o.path) ? chosen.filter((p) => p !== o.path) : [...chosen, o.path])}
            />
            <span>{formatSize(o.size)}</span>
          </li>
        ))}
      </ul>
      {asking ? (
        <div className="cmb-row">
          <span className="text-warning">These may be your last copies. Remove them from the cloud?</span>
          <Button
            variant="danger" size="sm" disabled={disabled}
            onClick={() => { setAsking(false); setChosen([]); onDelete(chosen); }}
          >
            Remove {chosen.length} file{chosen.length > 1 ? "s" : ""}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setAsking(false)}>Cancel</Button>
        </div>
      ) : (
        <Button variant="secondary" size="sm" disabled={!chosen.length} onClick={() => setAsking(true)}>
          Remove from the cloud...
        </Button>
      )}
    </>
  );
};

const Page: React.FC = () => {
  usePageTitle("Cloud Media Backup");
  const Toast = PluginApi.hooks.useToast();
  const { loadableComponents: lazy } = PluginApi;
  const loading = PluginApi.hooks.useLoadComponents(
    [lazy.Performers, lazy.Studios, lazy.Tags, lazy.Groups, lazy.SceneCreate].filter(Boolean),
  );
  const [state, setState] = React.useState<State | null>(null);
  const [failure, setFailure] = React.useState("");
  const os = useServerOS();
  /** Paths of rclone and its configuration, for the commands of the guide. */
  const [paths, setPaths] = React.useState({ binary: "", config: "" });
  const [rules, setRules] = React.useState<Rule[]>([]);
  /** Expanded rules, by id. */
  const [unfolded, setUnfolded] = React.useState<string[]>([]);
  const [dirty, setDirty] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  /** True while asking for confirmation before a sync without a time limit. */
  const [asking, setAsking] = React.useState(false);
  const [settingsStatus, setSettingsStatus] = React.useState<SettingsStatus>({ dirty: false, invalid: false });
  const settingsDirty = settingsStatus.dirty;
  const settingsForm = React.useRef<SettingsForm | null>(null);
  const [job, setJob] = React.useState<Job | null>(null);
  /** Details of the current uploads, null if the task publishes none. */
  const [live, setLive] = React.useState<Live | null>(null);
  /** Goes up to restart the task tracking. */
  const [watch, setWatch] = React.useState(0);
  const lastJob = React.useRef<string | null>(null);
  /** True once the rules have been received. */
  const received = React.useRef(false);
  /** What is displayed right now, for the answers that come later. */
  const shown = React.useRef({ rules, dirty });
  shown.current = { rules, dirty };

  const load = React.useCallback(async (keepEdits: boolean) => {
    try {
      const next = await operation<State>("get_state");
      if (next.setup) {
        const stored = await readSettings();
        setPaths({ binary: String(stored.rclonePath ?? ""), config: String(stored.rcloneConfig ?? "") });
      }
      setState(next);
      setFailure("");
      // Without a first read there is nothing to keep: the empty list would pass for the user's own.
      // Without changes, take the server's: another tab may have changed them.
      if (!keepEdits || !received.current || !shown.current.dirty) {
        received.current = true;
        setRules(next.rules.rules.map(fromStored));
        if (!keepEdits) setUnfolded([]);
        setDirty(false);
      }
    } catch (e) {
      setFailure((e as Error).message);
    }
  }, []);

  React.useEffect(() => { load(false); }, [load]);

  // Follows our task to the end, then reloads the report.
  React.useEffect(() => {
    let timer = 0;
    let current = true;
    const check = async () => {
      // A short network failure must not stop the tracking.
      const next = await activeJob().catch(() => undefined);
      if (!current) return;
      if (next !== undefined) {
        const ended = lastJob.current && lastJob.current !== next?.id;
        lastJob.current = next?.id ?? null;
        if (ended) {
          await load(true);
          invalidateStatus();
          if (!current) return;
        }
        // Before the first percentage, an old file could still be there.
        const sending = next?.name.startsWith("Sync") && (next.progress ?? 0) > 0;
        const details = sending ? await pluginAsset<Live>("progress.json").catch(() => null) : null;
        if (!current) return;
        setLive(details);
        setJob(next);
      }
      if (next !== null) timer = window.setTimeout(check, 2000);
    };
    check();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [watch, load]);

  // A task or a choice may have been made elsewhere in the meantime.
  React.useEffect(() => {
    let last = Date.now();
    const back = () => {
      // Coming back triggers both events, and each read launches the engine.
      if (document.hidden || busy || Date.now() - last < 3000) return;
      last = Date.now();
      load(true);
      setWatch((n) => n + 1);
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [busy, load]);
  const unsaved = dirty || settingsDirty;
  React.useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  const settings = (
    <Settings
      open={!!failure && !state} options={state?.rules.options ?? null} form={settingsForm} onStatus={setSettingsStatus}
      onSaved={async () => {
        // The badges depend on the destination.
        await operation("refresh_status");
        invalidateStatus();
        await load(true);
      }}
    />
  );

  /** Runs an action, showing its result or its error. */
  const act = async (message: string, action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      Toast.success(message);
    } catch (e) {
      Toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  const save = () => act("Changes saved", async () => {
    // Settings first: they can unblock the engine, which saves the rules.
    if (settingsDirty) await settingsForm.current?.save();
    if (dirty) {
      const ordered = [...rules.filter((r) => r.action === "include"), ...rules.filter((r) => r.action === "exclude")];
      await operation("save_rules", { rules: ordered.map(toStored) });
      invalidateStatus();
      // A change made while saving still has to be saved.
      await load(shown.current.rules !== rules);
    }
  });
  const cancel = () => {
    settingsForm.current?.reset();
    if (dirty) load(false);
  };
  const wrong = dirty && rules.some(problem) ? "A rule must be completed before saving"
    : settingsStatus.invalid ? "A setting must be corrected before saving" : "";
  // Last element of the page, so that it floats over its full height.
  const saveBar = unsaved && (
    <div className="cmb-save card">
      <span>{wrong || "Unsaved changes"}</span>
      <Button variant="secondary" disabled={busy} onClick={cancel}>Cancel</Button>
      <Button variant="primary" disabled={busy || !!wrong} onClick={save}>Save</Button>
    </div>
  );
  const check = async () => {
    setBusy(true);
    await load(true);
    setBusy(false);
  };
  if (failure && !state && pythonMissing(failure, os)) {
    return (
      <div className="cmb-page">
        <h2><FontAwesomeIcon icon={faCloudArrowUp} /> Cloud Media Backup</h2>
        <SetupGuide os={os} noPython={failure} setup={null} everRun={false} busy={busy} onCheck={check} />
      </div>
    );
  }
  if (failure && !state) {
    return <div className="cmb-page"><p className="text-danger">Cloud Media Backup: {failure}</p>{settings}{saveBar}</div>;
  }
  if (!state || loading) return <div className="cmb-page"><p className="text-muted">Loading...</p></div>;

  const edit = (next: Rule[]) => { setRules(next); setDirty(true); };
  // Without the name, which would trigger a new count on every keystroke.
  const doc: RulesDoc = {
    ...state.rules,
    rules: rules.filter((r) => r.action === "include" && r.enabled && !problem(r))
      .map((r, i) => ({ ...toStored(r, i), name: "" })),
  };

  const run = (label: string, mode: string, args: object = {}) => {
    setAsking(false);
    return act(`${label} added to the task queue`, async () => {
      lastJob.current = await queueTask(label, { ...args, mode });
      setWatch((n) => n + 1);
    });
  };
  const blocked = busy || !!job;
  const lastSync = job?.name.startsWith("Sync") ? state.runs.sync : state.runs.partial ?? state.runs.sync;
  const everRun = !!(state.runs.dry_run || lastSync);
  const step = currentStep(state.setup, everRun);
  // Nothing useful to show before the connection, except to someone who already has rules.
  const installing = !!step && step !== "rule" && !everRun && !state.rules.rules.length;
  const unsavedHint = unsaved ? "Save your changes first" : "";
  const marks = summarizeMarks(state.rules.marks);
  const latest = [state.runs.dry_run, lastSync].reduce((a, b) => (b && (!a || b.at > a.at) ? b : a));

  const section = (action: Rule["action"]) => {
    const own = rules.filter((r) => r.action === action);
    const move = (rule: Rule, by: number) => {
      const other = own[own.indexOf(rule) + by];
      edit(rules.map((r) => (r === rule ? other : r === other ? rule : r)));
    };
    /** A rule that was just added opens right away: it is there to be edited. */
    const add = (rule: Rule, after = rules.length - 1) => {
      edit([...rules.slice(0, after + 1), rule, ...rules.slice(after + 1)]);
      setUnfolded([...unfolded, rule.id]);
    };
    return (
      <div className="setting-section cmb-rules">
        {own.map((rule, i) => (
          <React.Fragment key={rule.id}>
            {i > 0 && <div className="cmb-plus text-muted">plus</div>}
            <RuleCard
              rule={rule} doc={doc} number={action === "include" ? i + 1 : undefined} first={i === 0} last={i === own.length - 1}
              open={unfolded.includes(rule.id)}
              onToggle={() => setUnfolded(unfolded.includes(rule.id)
                ? unfolded.filter((id) => id !== rule.id) : [...unfolded, rule.id])}
              onChange={(next) => edit(rules.map((r) => (r === rule ? next : r)))}
              onMove={(by) => move(rule, by)}
              onCopy={() => add({ ...rule, id: newId(), name: rule.name && `${rule.name} (copy)` }, rules.indexOf(rule))}
              onDelete={() => edit(rules.filter((r) => r !== rule))}
            />
          </React.Fragment>
        ))}
        <Button variant="secondary" onClick={() => add(newRule(action))}>
          <FontAwesomeIcon icon={faPlus} fixedWidth /> {action === "include" ? "Add a rule" : "Add an exclusion"}
        </Button>
      </div>
    );
  };

  return (
    <div className="cmb-page">
      <Prompt when={unsaved} message="Your changes are not saved. Leave the page?" />
      <header className="cmb-row">
        <h2><FontAwesomeIcon icon={faCloudArrowUp} /> Cloud Media Backup</h2>
        {!installing && <span className="cmb-push cmb-row">
          <Button
            variant="secondary" disabled={blocked || settingsDirty} onClick={() => run("Diagnostic", "diagnostic")}
            title="Checks rclone, the connection, the free space and the rules, then measures the speed with a small test file"
          >
            Diagnostic
          </Button>
          <Button
            variant="secondary" disabled={blocked || unsaved} title={unsavedHint}
            onClick={() => run("Dry run", "dry_run")}
          >
            Dry run
          </Button>
          <Button
            variant="primary" disabled={blocked || unsaved} title={unsavedHint}
            onClick={() => (state.max_minutes ? run("Sync", "sync") : setAsking(true))}
          >
            Sync
          </Button>
        </span>}
      </header>
      {failure && <p className="text-danger">{failure}</p>}
      <SetupGuide
        os={os} setup={state.setup} everRun={everRun} destination={state.destination} {...paths} busy={blocked}
        hint={settingsDirty ? "Save your changes first" : ""} onCheck={check}
        onDiagnostic={() => run("Diagnostic", "diagnostic")}
      />
      {asking && !state.max_minutes && !blocked && !unsaved && (
        <ConfirmSync
          onCancel={() => setAsking(false)} onConfirm={() => run("Sync", "sync")}
        />
      )}
      {job ? <Progress job={job} minutes={state.max_minutes} live={live} /> : <Outcome task={state.last_task} />}
      {!job && !!latest?.held.count && (
        <Held
          count={latest.held.count} reason={latest.held_reason} canConfirm={latest.can_confirm}
          minutes={state.max_minutes} disabled={blocked || unsaved}
          onConfirm={() => run("Sync with confirmed removals", "sync_confirmed")}
        />
      )}

      {!installing && <>
        <div className="cmb-runs">
          <RunSummary title="Last dry run" run={state.runs.dry_run} />
          <RunSummary title="Last sync" run={lastSync} real />
        </div>
        {!state.setup && <Storage space={state.space} destination={state.destination} />}

        <h4>What to back up</h4>
        <p className="text-muted">
          Add conditions to a rule to narrow it down. Add another rule to back up more.
          <br />
          An item that matches several rules is only uploaded once.
          {rules.filter((r) => r.action === "include").length > 1 && " If space runs out, the first rules go first."}
        </p>
        {section("include")}

        <h4>Exclusions</h4>
        <p className="text-muted">Never backed up, even when a rule above selects them.</p>
        {section("exclude")}

        <h4>Individual choices</h4>
        <p className="text-muted">
          Made with the cloud next to the rating on a scene or gallery page. They win over the rules and the exclusions.
        </p>
        {marks.length ? (
          <div className="setting-section cmb-panel">
            <Fold summary={marks} label="the individual choices">
              <Marks
                marks={state.rules.marks}
                onRemove={(kind, id) => act("Choice forgotten", async () => {
                  await operation("set_mark", { kind, id, mark: null });
                  invalidateStatus();
                  await load(true);
                })}
              />
            </Fold>
          </div>
        ) : <Panel><p className="text-muted">No individual choices yet.</p></Panel>}

        <h4>Orphans</h4>
        <p className="text-muted">Copies kept on the cloud although the file is gone from your library.</p>
        {state.orphans.length ? (
          <div className="setting-section cmb-panel">
            <Fold summary={summarizeOrphans(state.orphans)} label="the orphans">
              <Orphans
                orphans={state.orphans}
                disabled={blocked} onDelete={(paths) => run("Orphan removal", "delete_orphans", { paths })}
              />
            </Fold>
          </div>
        ) : <Panel><p className="text-muted">No orphans yet.</p></Panel>}

        {state.failures.length > 0 && (
          <>
            <h4>Recent failures</h4>
            <Panel><ul className="cmb-list">
              {state.failures.map((f) => <li key={f.path} className="setting"><span>{f.path}</span><span className="text-danger">{f.error}</span></li>)}
            </ul></Panel>
          </>
        )}
      </>}

      {settings}
      {saveBar}
    </div>
  );
};

export default Page;
