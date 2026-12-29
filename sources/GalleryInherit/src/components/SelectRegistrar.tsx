import { fieldOf, panelOf } from "@helpers/panel";
import { register, release } from "@helpers/registry";

const { React } = window.PluginApi;

/** Les trois champs de select qu'on cherche à piloter. */
const WATCHED: string[] = ["studio_id", "performer_ids", "tag_ids"];

/**
 * Enveloppe posée sur StudioSelect, PerformerSelect et TagSelect, dont le seul
 * rôle est de retenir leur prop `onSelect` quand ils appartiennent au panneau
 * d'édition d'une galerie.
 *
 * Le composant d'origine est rendu tel quel, sans conteneur : un fragment, pour
 * que le DOM de tous les autres selects de Stash reste identique au caractère
 * près. Seule une ancre invisible s'ajoute — c'est le prix de savoir *où* on
 * est, faute de pouvoir poser une ref sur le composant d'origine.
 */
const SelectRegistrar: React.FC<SelectRegistrarProps> = (props) => {
  const { Original, ...selectProps } = props;
  const anchorRef = React.useRef<HTMLSpanElement>(null);

  // Volontairement sans tableau de dépendances. GalleryEditPanel recrée ses
  // fonctions fléchées à chaque rendu : n'enregistrer qu'au montage laisserait
  // le registre avec une fermeture périmée, et donc un état périmé.
  React.useLayoutEffect(() => {
    const node = anchorRef.current;
    if (!node) return;

    const root = panelOf(node);
    const field = fieldOf(node);
    if (!root || !field || !WATCHED.includes(field)) return;

    const onSelect = selectProps.onSelect;
    if (typeof onSelect !== "function") return;

    register(field as GISelectField, { onSelect, node, root });
    return () => release(field as GISelectField, node);
  });

  return (
    <>
      <Original {...selectProps} />
      <span className="gi-anchor" ref={anchorRef} hidden />
    </>
  );
};

type SelectRegistrarProps = ISelectProps & {
  /** Le select d'origine, fourni par PluginApi.patch.instead. */
  Original: React.FC<ISelectProps>;
};

export default SelectRegistrar;
