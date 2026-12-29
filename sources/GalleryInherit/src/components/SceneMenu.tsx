import { sceneLabel } from "@helpers/plan";

const { React } = window.PluginApi;
const { Dropdown } = window.PluginApi.libraries.Bootstrap;

/**
 * Le choix de la scène, quand la galerie en a plusieurs.
 *
 * Purement présentationnel : il ne sait rien du remplissage, il rend un
 * identifiant.
 */
const SceneMenu: React.FC<SceneMenuProps> = ({
  scenes,
  disabled,
  children,
  onPick,
}) => (
  <Dropdown className="gi-menu">
    <Dropdown.Toggle
      className="gi-button"
      variant="secondary"
      size="sm"
      disabled={disabled}
      title="Fill this form in from one of the linked scenes"
    >
      {children}
    </Dropdown.Toggle>
    <Dropdown.Menu>
      {scenes.map((scene) => {
        const label = sceneLabel(scene);
        return (
          <Dropdown.Item
            key={scene.id}
            title={label}
            onClick={() => onPick(scene.id)}
          >
            {label}
          </Dropdown.Item>
        );
      })}
    </Dropdown.Menu>
  </Dropdown>
);

interface SceneMenuProps extends React.PropsWithChildren {
  scenes: GISceneRef[];
  disabled: boolean;
  onPick: (sceneId: string) => void;
}

export default SceneMenu;
