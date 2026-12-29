import Page from "./components/Page";
import { IconsBadge, ImageBadge, NavButton } from "./components/Badge";
import Safe from "./components/Safe";
import ToolbarCloud from "./components/ToolbarCloud";
import { Kind } from "./helpers/conditions";
import { PLUGIN_ID } from "./helpers/gql";
import "./styles.scss";

const { PluginApi } = window;
const { React } = PluginApi;
const { Link, NavLink } = PluginApi.libraries.ReactRouterDOM;
const { FontAwesomeIcon } = PluginApi.libraries.ReactFontAwesome;
const { faCloudArrowUp } = PluginApi.libraries.FontAwesomeSolid;

// "/plugins" in the plural: the server keeps "/plugin" for the files of the
// plugins, reloading the page there would give a 404 error.
const PATH = "/plugins/cloud-media-backup";

PluginApi.register.route(PATH, Page);

/**
 * Puts `item` right before the Logout button, which must stay at the end of the bar.
 * Null if there is none: Stash only shows it when a password is set.
 */
function beforeLogout(node: any, item: React.ReactElement): React.ReactElement | null {
  if (!React.isValidElement<any>(node)) return null;
  if (/\blogout-button\b/.test(node.props.className ?? "")) return <>{item}{node}</>;
  // Stash and the other plugins group their buttons in fragments.
  if (node.type !== React.Fragment) return null;
  const children = React.Children.toArray(node.props.children);
  for (let i = 0; i < children.length; i++) {
    const found = beforeLogout(children[i], item);
    if (found) return <>{children.slice(0, i)}{found}{children.slice(i + 1)}</>;
  }
  return null;
}

PluginApi.patch.before("MainNavBar.UtilityItems", (props: any) => {
  const link = <NavLink className="nav-utility" exact to={PATH}><Safe><NavButton /></Safe></NavLink>;
  const all = <>{props.children}</>;
  return [{ children: beforeLogout(all, link) ?? <>{all}{link}</> }];
});

// Settings > Plugins: our settings are on the page, so we link to it.
PluginApi.patch.after("PluginSettings", (props: any, ...rest: any[]) => (
  <>
    {rest[rest.length - 1]}
    {props.pluginID === PLUGIN_ID && (
      <div className="setting">
        <div>
          <h3>Settings, rules and tasks</h3>
          <div className="sub-heading">Everything is on the Cloud Media Backup page.</div>
        </div>
        <div>
          <Link className="btn btn-primary btn-sm" to={PATH}>
            <FontAwesomeIcon icon={faCloudArrowUp} /> Open Cloud Media Backup
          </Link>
        </div>
      </div>
    )}
  </>
));

/**
 * Adds the cloud to the cards. About the "?.": if Stash renames its data, the cloud is
 * missing but the page still shows. Stash passes the original render as the last argument.
 */
function addBadge(card: string, kind: Kind) {
  PluginApi.patch.after(`${card}.Overlays`, (props: any, ...rest: any[]) => (
    <>
      {rest[rest.length - 1]}
      <Safe>{props[kind]?.id && <ImageBadge kind={kind} id={props[kind].id} />}</Safe>
    </>
  ));
  PluginApi.patch.after(`${card}.Popovers`, (props: any, ...rest: any[]) => (
    <>
      {rest[rest.length - 1]}
      <Safe>{!props.compact && props[kind]?.id && <IconsBadge kind={kind} id={props[kind].id} />}</Safe>
    </>
  ));
}
addBadge("SceneCard", "scene");
addBadge("GalleryCard", "gallery");

PluginApi.patch.before("ScenePage.TabContent", (props: any) => [
  {
    ...props,
    children: <>{props.children}<Safe>{props.scene?.id && <ToolbarCloud kind="scene" id={props.scene.id} />}</Safe></>,
  },
]);

// Only one of these two panels is active at a time on a gallery page.
for (const panel of ["GalleryImagesPanel", "GalleryAddPanel"]) {
  PluginApi.patch.after(panel, (props: any, ...rest: any[]) => (
    <>
      {rest[rest.length - 1]}
      <Safe>{props.active && props.gallery?.id && <ToolbarCloud kind="gallery" id={props.gallery.id} />}</Safe>
    </>
  ));
}
