/** Must stay identical to the name of the shipped .yml and to PLUGIN_ID on the Python side. */
export const PLUGIN_ID = "CloudMediaBackup";

// Captured before another plugin can replace window.fetch.
const nativeFetch: typeof window.fetch = window.fetch.bind(window);

/** Same as getPlatformURL() in Stash, which takes <base href> into account. */
function stashURL(path: string): string {
  const base = document.querySelector("base")?.getAttribute("href") ?? "/";
  const url = new URL(window.location.origin + base);
  url.pathname += path;
  return url.toString();
}

/** Sends a request. Anything unexpected becomes a readable error. */
export async function gql<T>(query: string, variables?: object): Promise<T> {
  const response = await nativeFetch(stashURL("graphql"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ query, variables }),
  });
  const json = await response.json().catch(() => null);
  if (json?.errors?.length) {
    throw new Error(json.errors.map((e: any) => e.message).join("; "));
  }
  if (!response.ok || !json?.data) {
    throw new Error(`Stash answered ${response.status}`);
  }
  return json.data as T;
}

/** Reads a JSON file from the plugin's assets folder, null if it does not exist. */
export async function pluginAsset<T>(name: string): Promise<T | null> {
  // "no-cache" revalidates with Stash, which answers 304 if nothing changed.
  const response = await nativeFetch(stashURL(`plugin/${PLUGIN_ID}/assets/${name}`), {
    credentials: "same-origin", cache: "no-cache",
  });
  return response.ok ? response.json().catch(() => null) : null;
}

/** Calls the Python engine right away, outside the task queue. */
export async function operation<T>(mode: string, args: object = {}): Promise<T> {
  const data = await gql<{ runPluginOperation: T }>(
    `mutation ($id: ID!, $args: Map) { runPluginOperation(plugin_id: $id, args: $args) }`,
    { id: PLUGIN_ID, args: { ...args, mode } },
  );
  return data.runPluginOperation;
}

/** Adds a task to the Stash queue. */
export async function queueTask(description: string, args: object): Promise<string> {
  const data = await gql<{ runPluginTask: string }>(
    `mutation ($id: ID!, $d: String, $args: Map) {
      runPluginTask(plugin_id: $id, description: $d, args_map: $args)
    }`,
    { id: PLUGIN_ID, d: `Cloud Media Backup: ${description}`, args },
  );
  return data.runPluginTask;
}

export interface Job { id: string; status: string; name: string; progress: number | null }

const OURS = /^Running plugin task: Cloud Media Backup: (.+)$/;

/** Our first waiting or running task, even if another tab started it. */
export async function activeJob(): Promise<Job | null> {
  const data = await gql<{ jobQueue: { id: string; status: string; description: string; progress: number | null }[] | null }>(
    "{ jobQueue { id status description progress } }",
  );
  for (const { description, ...job } of data.jobQueue ?? []) {
    const name = OURS.exec(description)?.[1];
    if (name && ["READY", "RUNNING", "STOPPING"].includes(job.status)) return { ...job, name };
  }
  return null;
}

export async function stopJob(id: string): Promise<void> {
  await gql("mutation ($id: ID!) { stopJob(job_id: $id) }", { id });
}

export async function readSettings(): Promise<Record<string, unknown>> {
  const data = await gql<{ configuration: { plugins: Record<string, Record<string, unknown>> | null } }>(
    "query ($ids: [ID!]) { configuration { plugins(include: $ids) } }", { ids: [PLUGIN_ID] },
  );
  return data.configuration.plugins?.[PLUGIN_ID] ?? {};
}

/** Replaces all the settings of the plugin: pass the complete list. */
export async function writeSettings(input: Record<string, unknown>): Promise<void> {
  await gql("mutation ($id: ID!, $input: Map!) { configurePlugin(plugin_id: $id, input: $input) }", { id: PLUGIN_ID, input });
}
