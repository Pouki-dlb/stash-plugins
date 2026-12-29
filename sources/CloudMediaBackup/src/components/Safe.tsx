const { PluginApi } = window;
const { React } = PluginApi;

/**
 * Wraps what the plugin adds to the Stash pages: without it, an error here would replace
 * the whole page with an error message. The addition goes away, the page stays.
 */
export default class Safe extends React.Component<{ children?: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Cloud Media Backup:", error);
  }

  render() {
    return this.state.failed ? null : this.props.children ?? null;
  }
}
