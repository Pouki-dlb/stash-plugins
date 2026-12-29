import InheritControl from "@components/InheritControl";
import { fieldOf, panelOf } from "@helpers/panel";

const { React } = window.PluginApi;

/**
 * Enveloppe posée sur SceneSelect. C'est elle qui décide si le bouton a lieu
 * d'être, et le monte le cas échéant.
 *
 * Deux conditions cumulatives, toutes deux lues depuis l'ancre après commit :
 * être à l'intérieur du panneau d'édition d'une galerie, et être le champ
 * `scene_ids` de ce panneau. La première écarte les pages de scènes, d'images
 * et de groupes, ainsi que les dialogues — filtres, modification en masse,
 * scrape — qui sont tous portalisés sur <body> et ne sont donc jamais
 * descendants du panneau. La seconde écarte un éventuel second sélecteur de
 * scènes qui apparaîtrait un jour dans ce même formulaire.
 *
 * L'effet est un useLayoutEffect : il court après le commit mais avant la
 * peinture, donc le bouton n'apparaît pas en deux temps.
 */
const SceneSelectWithInherit: React.FC<SceneSelectWithInheritProps> = (
  props
) => {
  const { Original, ...selectProps } = props;
  const anchorRef = React.useRef<HTMLSpanElement>(null);

  /** Le panneau qui nous contient, ou null si nous n'y sommes pas. */
  const [root, setRoot] = React.useState<HTMLElement | null>(null);

  React.useLayoutEffect(() => {
    const node = anchorRef.current;
    const panel = panelOf(node);
    const next = panel && fieldOf(node) === "scene_ids" ? panel : null;

    // La comparaison évite une boucle de rendu : sans elle, chaque rendu
    // déclencherait un setState, qui déclencherait un rendu.
    setRoot((prev) => (prev === next ? prev : next));
  });

  return (
    <>
      <Original {...selectProps} />
      <span className="gi-anchor" ref={anchorRef} hidden />
      {root !== null && (
        <InheritControl
          root={root}
          scenes={(selectProps.values ?? []) as GISceneRef[]}
        />
      )}
    </>
  );
};

type SceneSelectWithInheritProps = ISelectProps & {
  /** Le select d'origine, fourni par PluginApi.patch.instead. */
  Original: React.FC<ISelectProps>;
};

export default SceneSelectWithInherit;
