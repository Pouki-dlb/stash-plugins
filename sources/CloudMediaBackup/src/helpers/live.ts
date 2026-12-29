/** Tracking of the current sync, written by the engine to progress.json. */
import { formatSize } from "./rules";
import { formatMinutes } from "./settings";

/** A file being uploaded. */
export interface Upload {
  /** Path on the cloud. */
  path: string;
  sent: number;
  size: number;
  /** Null while it is too early. */
  speed: number | null;
}

export interface Live {
  /** Bytes sent since the start of this sync, and bytes remaining. */
  sent: number;
  left: number;
  files: number;
  total_files: number;
  /** Bytes per second over the last minute, all uploads together. Null while it is too early. */
  speed: number | null;
  /** Null at the start, or if nothing is being sent anymore. */
  seconds_left: number | null;
  /** Before the time limit. Null = no limit. */
  stops_in: number | null;
  /** True when the sync is only finishing the current files. */
  ending: boolean;
  uploads: Upload[];
}

const formatSpeed = (speed: number) => `${(speed / 1024 ** 2).toFixed(1)} MiB/s`;

export function describeUpload({ path, sent, size, speed }: Upload): { name: string; percent: number; amounts: string } {
  const percent = size ? Math.floor((sent / size) * 100) : 100;
  return {
    name: path.slice(path.lastIndexOf("/") + 1), percent,
    amounts: [`${percent}% of ${formatSize(size)}`, speed !== null && formatSpeed(speed)].filter(Boolean).join(" · "),
  };
}

/** An estimate: no need to give the minutes of a twenty-hour duration. */
export function roughly(seconds: number): string {
  if (seconds < 60) return "less than a minute";
  const minutes = seconds / 60;
  const step = minutes >= 600 ? 60 : minutes >= 60 ? 10 : 1;
  return `about ${formatMinutes(Math.round(minutes / step) * step)}`;
}

export function describeLive(live: Live): { amounts: string; time: string } {
  const amounts = [
    `${formatSize(live.sent)} of ${formatSize(live.sent + live.left)}`,
    `${live.files.toLocaleString("en")} of ${live.total_files.toLocaleString("en")} file${live.total_files > 1 ? "s" : ""}`,
  ];
  if (live.speed !== null) amounts.push(formatSpeed(live.speed));

  let time: string;
  const { seconds_left: left, stops_in: stop } = live;
  if (live.ending) time = "Finishing the files being sent, then the sync stops.";
  else if (left !== null && (stop === null || left <= stop)) time = `Time left: ${roughly(left)}.`;
  else {
    time = left !== null ? `Total time left: ${roughly(left)}.`
      : live.speed === 0 ? "Nothing was sent in the last minute." : "Estimating the time left...";
    if (stop !== null) time = `This sync stops in ${formatMinutes(Math.ceil(stop / 60))}. ${time}`;
  }
  return { amounts: amounts.join(" · "), time };
}
