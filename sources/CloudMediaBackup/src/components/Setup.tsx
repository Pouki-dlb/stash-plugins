import { gql } from "../helpers/gql";
import { currentStep, rcloneCommand, Setup, Step, STEPS } from "../helpers/setup";

const { PluginApi } = window;
const { React } = PluginApi;
const { Button, Card } = PluginApi.libraries.Bootstrap;
const { Link } = PluginApi.libraries.ReactRouterDOM;
const { FontAwesomeIcon } = PluginApi.libraries.ReactFontAwesome;
const { faCheck } = PluginApi.libraries.FontAwesomeSolid;

/** System Stash runs on, not the browser's. "" until it is known. */
export function useServerOS(): string {
  const [os, setOS] = React.useState("");
  React.useEffect(() => {
    gql<{ systemStatus: { os: string } }>("{ systemStatus { os } }").then((d) => setOS(d.systemStatus.os)).catch(() => {});
  }, []);
  return os;
}

const Out: React.FC<{ href: string; children: React.ReactNode }> = ({ href, children }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
);
/** One click selects the whole command: http pages are not allowed to use the clipboard. */
const Command: React.FC<{ children: string }> = ({ children }) => <pre className="cmb-command">{children}</pre>;

const FIND_PYTHON =
  '(Get-Item "$env:LOCALAPPDATA\\Programs\\Python\\*\\python.exe", "$env:ProgramFiles\\Python3*\\python.exe" -ErrorAction Ignore).FullName';

const PythonPath: React.FC = () => (
  <li>Paste it into <strong>Python executable path</strong>, in Stash <Link to="/settings?tab=system">Settings &gt; System</Link>.</li>
);

const PythonHelp: React.FC<{ os: string }> = ({ os }) => (
  <>
    <p>The part of the plugin that does the backup is written in Python. Version 3.9 or later is required, nothing else to add.</p>
    {os === "windows" ? (
      <ol>
        <li>Open PowerShell and install Python: <Command>winget install -e --id Python.Python.3.13</Command></li>
        <li>Ask where it is: <Command>{FIND_PYTHON}</Command></li>
        <PythonPath />
      </ol>
    ) : os === "darwin" ? (
      <ol>
        <li>With <Out href="https://brew.sh">Homebrew</Out>, open the Terminal and install Python: <Command>brew install python</Command></li>
        <li>Ask where it is: <Command>echo "$(brew --prefix)/bin/python3"</Command></li>
        <PythonPath />
      </ol>
    ) : (
      <>
        <p>On Debian, Ubuntu and Raspberry Pi OS:</p>
        <Command>sudo apt install python3</Command>
        <p>
          On another distribution, use its own package manager. With Docker, use the
          official <code>stashapp/stash</code> image, which includes Python.
        </p>
      </>
    )}
    {os === "windows" && (
      <p className="text-muted">
        The path is needed even if Python is already installed: Windows has a placeholder named python3, which Stash finds first.
      </p>
    )}
  </>
);

const RcloneHelp: React.FC<{ os: string; setup: Setup }> = ({ os, setup }) => (
  <>
    <p>
      <Out href="https://rclone.org">rclone</Out> is the free program that talks to Mega.
      Version {setup.min_rclone} or later is required{setup.rclone && <>, <strong>version {setup.rclone} was found</strong></>}.
    </p>
    {setup.docker ? (
      <ol>
        <li>
          Download the Linux version from <Out href="https://rclone.org/downloads/">rclone.org</Out>, for the processor of your server.
        </li>
        <li>
          Put the <code>rclone</code> program in a folder shared with the container, such as the Stash configuration
          folder, and make it executable. Elsewhere, it would be lost at the next Stash update.
        </li>
        <li>
          In the settings below, fill in <strong>Path to rclone</strong> and <strong>rclone configuration file</strong>,
          both in that folder, as seen from the container. For
          example <code>/root/.stash/rclone</code> and <code>/root/.stash/rclone.conf</code>.
        </li>
      </ol>
    ) : os === "windows" ? (
      <>
        <p>In PowerShell:</p>
        <Command>winget install -e --id Rclone.Rclone</Command>
      </>
    ) : os === "darwin" ? (
      <>
        <p>In the Terminal:</p>
        <Command>brew install rclone</Command>
      </>
    ) : (
      <>
        <p>With the official script. The version shipped by Linux distributions is often too old.</p>
        <Command>sudo -v ; curl https://rclone.org/install.sh | sudo bash</Command>
      </>
    )}
    {!setup.docker && (
      <p className="text-muted">
        Already installed somewhere else? Fill in <strong>Path to rclone</strong> in the settings below, under Advanced.
      </p>
    )}
  </>
);

const MegaHelp: React.FC<{ os: string; setup: Setup; binary: string; config: string }> = ({ os, setup, binary, config }) => {
  const command = (args: string) => rcloneCommand(args, os, setup.docker, binary, config);
  // A connection to another service already uses this name.
  const taken = !!setup.remote_type;
  const name = !taken ? setup.remote : setup.remote === "mega" ? "mega-backup" : "mega";
  const answers: [string, React.ReactNode][] = [
    ["First menu", <><code>n</code>, new remote</>],
    ["Name", <code>{name}</code>],
    ["Storage", <code>mega</code>],
    ["User", "The email address of your Mega account"],
    ["Password", <><code>y</code>, then your Mega password, twice. Nothing shows while you type, this is normal</>],
    ["2FA code", "The code from your authenticator app. Just press Enter if you do not use one"],
    ["Advanced config", <code>n</code>],
    ["Keep this remote", <code>y</code>],
    ["Back to the menu", <><code>q</code>, quit</>],
  ];
  const others = setup.mega_remotes;
  return (
    <>
      {taken && (
        <p className="text-danger">
          <strong>{setup.remote}</strong> is not a Mega connection (type: {setup.remote_type}). Only Mega is supported,
          whatever the name. Create another connection as shown here, then write its name in <strong>rclone remote</strong>,
          in the settings below.
        </p>
      )}
      {others.length > 0 && (
        <p className="text-warning">
          rclone already has a Mega connection named <strong>{others.join(", ")}</strong>. To use it, write its name
          in <strong>rclone remote</strong>, in the settings below.
        </p>
      )}
      <p>
        No account yet? <Out href="https://mega.nz/register">Create one on Mega</Out>. Then give rclone access to it.
        Cloud Media Backup never sees your password.
      </p>
      <ol>
        <li>
          {setup.docker ? <>On your server, with the name of your container instead of <code>stash</code>:</>
            : <>Open {os === "windows" ? "a new PowerShell window" : "a terminal"} on the computer running Stash
              {setup.user && <>, as the user <strong>{setup.user}</strong></>}:</>}
          <Command>{command("config")}</Command>
        </li>
        <li>
          Answer its questions:
          <dl className="cmb-answers">
            {answers.map(([question, answer]) => <React.Fragment key={question}><dt>{question}</dt><dd>{answer}</dd></React.Fragment>)}
          </dl>
        </li>
        <li>
          Check the connection right away. It must show the space of your account:
          <Command>{command(`about ${name}:`)}</Command>
        </li>
      </ol>
      {setup.config && (
        <p className="text-muted">
          Done, but still not detected? Stash reads this file: <code>{setup.config}</code>. rclone must write to the same one.
        </p>
      )}
    </>
  );
};

const TITLES: Record<Step, string> = {
  python: "Install Python", rclone: "Install rclone", mega: "Connect your Mega account",
  test: "Test the connection", rule: "Choose what to back up",
};

/** Setup guide: only one step open, the first one left to do. */
const SetupGuide: React.FC<{
  os: string;
  /** The engine did not start: its message. */
  noPython?: string;
  setup: Setup | null;
  everRun: boolean;
  destination?: string;
  /** Current settings, to write exact commands. */
  binary?: string;
  config?: string;
  busy: boolean;
  /** Reason why the diagnostic cannot be launched, "" otherwise. */
  hint?: string;
  onCheck: () => void;
  onDiagnostic?: () => void;
}> = ({ os, noPython, setup, everRun, destination, binary = "", config = "", busy, hint, onCheck, onDiagnostic }) => {
  const current = noPython ? "python" : currentStep(setup, everRun);
  if (!current) return null;
  const at = STEPS.indexOf(current);
  const problem = noPython ?? (setup?.rclone_ok || setup?.rclone ? setup.error : null);
  const again = (
    <Button variant="primary" disabled={busy} onClick={onCheck}>Check again</Button>
  );
  const body: Record<Step, () => React.ReactNode> = {
    python: () => <><PythonHelp os={os} />{again}</>,
    rclone: () => <><RcloneHelp os={os} setup={setup!} />{again}</>,
    mega: () => <><MegaHelp os={os} setup={setup!} binary={binary} config={config} />{again}</>,
    test: () => (
      <>
        <p>
          The diagnostic checks everything and measures the speed with a small test file, deleted afterwards.
          The backup will go to <strong>{destination}</strong>. This folder is created for you.
        </p>
        <Button variant="primary" disabled={busy || !!hint} title={hint} onClick={onDiagnostic}>Run the diagnostic</Button>
      </>
    ),
    rule: () => (
      <ol>
        <li>Add a rule below, for example the scenes of your favorite performers, then save it.</li>
        <li>Click <strong>Dry run</strong>. It lists in the logs what would be uploaded, without sending anything.</li>
        <li>If the list is right, click <strong>Sync</strong>.</li>
      </ol>
    ),
  };
  return (
    <Card>
      <h5>Getting started</h5>
      <p className="text-muted">
        Cloud Media Backup keeps a copy of your favorite scenes and galleries in the cloud.
        It backs up your media files, not the Stash database or the generated files.
      </p>
      <p>
        <strong className="text-warning">Beta: Mega only for now.</strong> This is an early version, tested with Mega
        alone, so you need a Mega account to use it. Other cloud services may be added later.
      </p>
      {STEPS.map((step, i) => (
        <div key={step} className={`cmb-step${i > at ? " text-muted" : ""}`} aria-current={i === at ? "step" : undefined}>
          <span className={i < at ? "text-success" : undefined}>
            {i < at ? <FontAwesomeIcon icon={faCheck} fixedWidth title="Done" /> : `${i + 1}.`}
          </span>
          <div>
            {i === at ? <h6>{TITLES[step]}</h6> : TITLES[step]}
            {i === at && body[step]()}
            {i === at && problem && <p className="cmb-problem text-muted">Message received: {problem}</p>}
          </div>
        </div>
      ))}
    </Card>
  );
};

export default SetupGuide;
