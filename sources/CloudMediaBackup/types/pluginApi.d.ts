import type ReactNamespace from "react";

declare global {
  interface Window {
    /** The Stash API: only React is typed, the rest is experimental on their side. */
    PluginApi: { React: typeof ReactNamespace; [key: string]: any };
  }
}

export {};
