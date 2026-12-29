const { PluginApi } = window;
const { React } = PluginApi;

/**
 * Names the browser tab like the Stash pages do: "Page | Stash", or the title chosen in the
 * Stash settings.
 *
 * Stash uses react-helmet, which it does not share with plugins. When leaving the previous
 * page, it puts its own title back right after we render: so we watch for it.
 */
export function usePageTitle(name: string) {
  const { data } = PluginApi.GQL.useConfigurationQuery();
  const site: string = data?.configuration.ui?.title || "Stash";
  // Before the next page renders, so as not to overwrite its title.
  React.useLayoutEffect(() => {
    const title = `${name} | ${site}`;
    const apply = () => {
      if (document.title !== title) document.title = title;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      document.title = site;
    };
  }, [name, site]);
}
