/** What the setup guide needs to know. No dependencies, for the tests. */

/** Recorded by the engine as long as the cloud has never been reached. */
export interface Setup {
  docker: boolean;
  /** System account that runs Stash. */
  user: string | null;
  min_rclone: string;
  /** Version found, null if rclone is missing. */
  rclone: string | null;
  rclone_ok: boolean;
  remote: string;
  /** Type of the chosen connection, null if it does not exist. */
  remote_type: string | null;
  /** Existing Mega connections, whatever their name. */
  mega_remotes: string[];
  config: string | null;
  error: string | null;
}

export type Step = "python" | "rclone" | "mega" | "test" | "rule";
export const STEPS: Step[] = ["python", "rclone", "mega", "test", "rule"];

/** First step to do, null when everything is ready. */
export function currentStep(setup: Setup | null, everRun: boolean): Step | null {
  if (!setup) return everRun ? null : "rule";
  if (!setup.rclone_ok) return "rclone";
  return setup.remote_type === "mega" ? "test" : "mega";
}

/**
 * True if the engine could not start because Python is missing.
 * Windows has a fake "python3" that returns 9009, macOS a fake one that returns 1.
 */
export function pythonMissing(message: string, os: string): boolean {
  return /exit status (9009|0x2331)|Python 3\.9 or later/i.test(message)
    || (/error running plugin/i.test(message) && /python/i.test(message))
    || (os === "darwin" && /exit status 1$/.test(message));
}

/** The rclone command to type, with the program and configuration the plugin uses. */
export function rcloneCommand(args: string, os: string, docker: boolean, binary: string, config: string): string {
  const quote = (path: string) => (/^[\w./:\\~-]+$/.test(path) ? path : `"${path}"`);
  let program = quote(binary || "rclone");
  // PowerShell would treat a quoted path as plain text.
  if (os === "windows" && program.startsWith('"')) program = `& ${program}`;
  return (docker ? "docker exec -it stash " : "") + `${program} ${args}` + (config ? ` --config ${quote(config)}` : "");
}
