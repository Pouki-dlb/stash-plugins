import { Job, stopJob } from "../helpers/gql";
import { describeLive, describeUpload, Live } from "../helpers/live";
import { formatMinutes } from "../helpers/settings";

const { PluginApi } = window;
const { React } = PluginApi;
const { Button, ProgressBar } = PluginApi.libraries.Bootstrap;

export interface LastTask {
  mode: string;
  at: number;
  done: boolean;
  error?: string | null;
  checks?: { label: string; ok: boolean; detail: string }[];
}

const NAMES: Record<string, string> = {
  diagnostic: "Diagnostic", dry_run: "Dry run", sync: "Sync", sync_confirmed: "Sync with confirmed removals",
  delete_orphans: "Orphan removal",
};

/** `minutes`: maximum duration of a sync, 0 = no limit. */
export const Progress: React.FC<{ job: Job; minutes: number; live: Live | null }> = ({ job, minutes, live }) => {
  const Toast = PluginApi.hooks.useToast();
  const [stopping, setStopping] = React.useState("");
  const ending = job.status === "STOPPING" || stopping === job.id;
  // Stash gives a zero or negative value as long as nothing can be measured.
  const percent = job.progress && job.progress > 0 ? Math.floor(job.progress * 100) : null;
  const stop = async () => {
    setStopping(job.id);
    try {
      await stopJob(job.id);
    } catch (e) {
      setStopping("");
      Toast.error(e);
    }
  };
  const details = live && percent !== null && !ending ? describeLive(live) : null;
  return (
    <div className="card cmb-progress">
      <div className="cmb-row">
        <strong>{job.name}</strong>
        <span className="text-muted">
          {ending ? "Stopping..." : job.status === "READY" ? "Waiting for the other Stash tasks"
            : percent === null ? "Preparing..." : `${percent}%`}
        </span>
        <Button className="cmb-push" size="sm" variant="danger" disabled={ending} onClick={stop}>Stop</Button>
      </div>
      {details && live!.uploads.map((upload) => {
        const { name, percent: done, amounts } = describeUpload(upload);
        return (
          <div key={upload.path} className="cmb-upload">
            <div className="cmb-live"><span title={upload.path}>{name}</span><span className="text-muted">{amounts}</span></div>
            <ProgressBar now={done} aria-label={name} />
          </div>
        );
      })}
      {percent !== null && <ProgressBar now={percent} aria-label="Whole sync" />}
      {details && <div className="cmb-live"><strong>Total: {details.amounts}</strong><span>{details.time}</span></div>}
      <small className="text-muted">
        Scans, generation and other Stash tasks wait until this ends.
        {!details && job.name.startsWith("Sync") && minutes > 0
          && ` After ${formatMinutes(minutes)}, the sync finishes the files being sent, then stops.`}
        {" "}The results below are from the previous run.
      </small>
    </div>
  );
};

/** Result recorded by the engine: for Stash, a plugin task never fails. */
export const Outcome: React.FC<{ task?: LastTask | null }> = ({ task }) => {
  if (!task?.mode) return null;
  const name = NAMES[task.mode] ?? task.mode;
  if (!task.done) {
    const kept = task.mode.startsWith("sync") ? " Finished uploads are kept, run it again to continue." : "";
    return <p className="text-warning">{name} was interrupted.{kept}</p>;
  }
  if (task.checks?.length) {
    return (
      <div className="card">
        <h5>{task.error ? "Diagnostic: something needs fixing" : "Diagnostic: everything is ready"}</h5>
        {task.checks.map((c) => (
          <div key={c.label} className="cmb-check">
            <span className={c.ok ? "text-success" : "text-danger"}>{c.ok ? "OK" : "Failed"}</span> {c.label}: {c.detail}
          </div>
        ))}
      </div>
    );
  }
  return task.error ? <p className="text-danger">{name} failed: {task.error}</p> : null;
};

/** Warning for a sync without a time limit. */
const Unlimited: React.FC = () => (
  <p>
    <strong className="text-warning">No time limit is set</strong>: the sync runs until everything is sent. This can
    take hours or days, depending on the size of the files to send and your upload speed. Meanwhile, scans, generation
    and other Stash tasks will wait. To split it, set a maximum duration in the settings below.
  </p>
);

export const ConfirmSync: React.FC<{ onConfirm: () => void; onCancel: () => void }> = ({ onConfirm, onCancel }) => (
  <div className="card">
    <h5>Start the sync?</h5>
    <Unlimited />
    <div className="cmb-row">
      <Button variant="primary" size="sm" onClick={onConfirm}>Start the sync</Button>
      <Button variant="secondary" size="sm" onClick={onCancel}>Cancel</Button>
      <small className="text-muted">You can stop it at any time: finished uploads are kept.</small>
    </div>
  </div>
);

export const Held: React.FC<{
  count: number; reason: string | null; canConfirm: boolean; minutes: number; disabled: boolean; onConfirm: () => void;
}> = ({
  count, reason, canConfirm, minutes, disabled, onConfirm,
}) => {
  const [asking, setAsking] = React.useState(false);
  const removals = `${count} removal${count > 1 ? "s" : ""}`;
  return (
    <div className="card">
      <p className="text-warning">{removals} on hold: {reason}</p>
      {/* A failed rule or a missing disk cannot be confirmed: it has to be fixed. */}
      {canConfirm && asking && !minutes && <Unlimited />}
      {canConfirm && (
        <div className="cmb-row">
          {asking ? (
            <>
              <span className="text-warning">Sync now and remove everything that is no longer selected?</span>
              <Button variant="danger" size="sm" disabled={disabled} onClick={() => { setAsking(false); onConfirm(); }}>
                Sync and remove
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setAsking(false)}>Cancel</Button>
            </>
          ) : (
            <Button variant="secondary" size="sm" disabled={disabled} onClick={() => setAsking(true)}>
              Confirm the removals...
            </Button>
          )}
        </div>
      )}
    </div>
  );
};
