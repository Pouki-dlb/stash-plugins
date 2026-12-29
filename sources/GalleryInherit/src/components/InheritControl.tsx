import SceneMenu from "@components/SceneMenu";
import { fetchScene } from "@helpers/gql";
import { applyStep, readSnapshot } from "@helpers/panel";
import {
  buildTarget,
  nextStep,
  sameStep,
  sceneLabel,
  stepLabel,
} from "@helpers/plan";
import { allAvailable, lookup } from "@helpers/registry";

const { React } = window.PluginApi;
const { Button } = window.PluginApi.libraries.Bootstrap;
const { FontAwesomeIcon } = window.PluginApi.libraries.ReactFontAwesome;
const { faClone, faSpinner } = window.PluginApi.libraries.FontAwesomeSolid;

/**
 * Combien de fois de suite on tolère la même opération avant de conclure
 * qu'elle n'aboutira jamais. Deux répétitions peuvent s'expliquer par un rendu
 * intercalé ; trois, non.
 */
const MAX_REPEATS = 3;

/**
 * Le bouton, et la machine qui remplit le formulaire.
 *
 * Le remplissage avance d'une opération par cycle de rendu. Ce n'est pas une
 * précaution : StringListInput lit sa valeur dans la fermeture du rendu
 * courant, donc deux écritures d'URL dans le même cycle s'écraseraient. Le
 * reste suit la même cadence par cohérence, et parce que ça rend la boucle
 * observable — à chaque tour on relit le formulaire tel qu'il est réellement,
 * et on replanifie. Rien n'est supposé abouti.
 *
 * Même forme que la file d'attente de QuickFolders (FolderSelectWithShortcuts) :
 * des refs pour l'état de la marche, un compteur de garde pour ne jamais
 * boucler, et un `tick` dont le seul rôle est de relancer l'effet.
 */
const InheritControl: React.FC<InheritControlProps> = ({ root, scenes }) => {
  const Toast = window.PluginApi.hooks.useToast();

  const [busy, setBusy] = React.useState(false);
  const [tick, setTick] = React.useState(0);

  /** L'état visé, et le témoin qu'une marche est en cours. */
  const targetRef = React.useRef<GITarget | null>(null);
  /** Les selects déjà appelés : eux seuls ne se relisent pas dans le DOM. */
  const doneRef = React.useRef<GISelectField[]>([]);
  /** Nombre de cycles restants avant abandon. */
  const guardRef = React.useRef(0);
  /** La dernière opération, pour détecter un piétinement. */
  const lastStepRef = React.useRef<GIStep | null>(null);
  const repeatsRef = React.useRef(0);
  /** Le nom de la scène en cours, pour le message de fin. */
  const labelRef = React.useRef("");
  /** Doublon de `busy`, lisible depuis une fermeture asynchrone. */
  const busyRef = React.useRef(false);
  /** Faux dès que le panneau disparaît, par exemple quand on enregistre. */
  const aliveRef = React.useRef(true);

  React.useEffect(
    () => () => {
      aliveRef.current = false;
    },
    []
  );

  function stop() {
    targetRef.current = null;
    doneRef.current = [];
    guardRef.current = 0;
    lastStepRef.current = null;
    repeatsRef.current = 0;
    busyRef.current = false;
    setBusy(false);
  }

  function fail(message: string) {
    stop();
    Toast.error(new Error(`Gallery Inherit: ${message}.`));
  }

  /* ------------------------------- Le départ ------------------------------- */

  async function run(sceneId: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);

    labelRef.current =
      sceneLabel(scenes.find((s) => s.id === sceneId) ?? { id: sceneId }) ||
      sceneId;

    // Seule étape faillible en entrée/sortie, et elle passe en premier : un
    // échec réseau doit laisser le formulaire absolument intact.
    const raw = await fetchScene(sceneId);
    if (!aliveRef.current) return;
    if (raw === null) {
      fail("the scene could not be read from the server");
      return;
    }

    // Pré-vol. Tout ce qui pourra être nécessaire est vérifié maintenant,
    // pendant qu'il est encore temps de renoncer sans avoir rien écrit.
    const snapshot = readSnapshot(root);
    if (snapshot === null) {
      fail("the form's fields could not be found");
      return;
    }

    const missing = allAvailable(root);
    if (missing !== null) {
      fail(`the ${missing} field cannot be reached`);
      return;
    }

    const target = buildTarget(raw);

    targetRef.current = target;
    doneRef.current = [];
    lastStepRef.current = null;
    repeatsRef.current = 0;
    // Deux cycles par URL retirée puis réécrite, plus les quatre champs texte,
    // les trois selects, et une marge franche.
    guardRef.current =
      2 * (snapshot.urls.length + target.urls.length) + 4 + 3 + 12;

    setTick((t) => t + 1);
  }

  /* ------------------------------- La boucle ------------------------------- */

  React.useEffect(() => {
    const target = targetRef.current;
    if (target === null || !aliveRef.current) return;

    if (guardRef.current <= 0) {
      fail("gave up before the form was completely filled in");
      return;
    }
    guardRef.current -= 1;

    // On ne suppose jamais que l'écriture précédente a abouti : on regarde.
    const snapshot = readSnapshot(root);
    if (snapshot === null) {
      fail("the form went away while it was being filled in");
      return;
    }

    const step = nextStep(snapshot, target, doneRef.current);

    if (step.kind === "done") {
      stop();
      Toast.success(
        `Filled in from “${labelRef.current}”. Check it over, then save.`
      );
      return;
    }

    // La même opération qui revient, c'est une écriture qui n'entre pas.
    // Mieux vaut s'arrêter en nommant le champ que d'épuiser la garde sans
    // rien dire de plus utile.
    if (sameStep(step, lastStepRef.current)) {
      repeatsRef.current += 1;
      if (repeatsRef.current >= MAX_REPEATS) {
        fail(`the “${stepLabel(step)}” field would not take its new value`);
        return;
      }
    } else {
      lastStepRef.current = step;
      repeatsRef.current = 0;
    }

    if (step.kind === "select") {
      // Le rappel est relu maintenant, jamais mis en cache : le panneau le
      // recrée à chaque rendu, et le registre vérifie au passage qu'il s'agit
      // toujours du nôtre.
      const onSelect = lookup(step.field, root);
      if (onSelect === null) {
        fail(`the ${step.field} field cannot be reached any more`);
        return;
      }

      onSelect(valuesFor(step.field, target));
      doneRef.current = [...doneRef.current, step.field];
    } else if (!applyStep(root, step)) {
      fail(`the “${stepLabel(step)}” field could not be written to`);
      return;
    }

    setTick((t) => t + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  /* -------------------------------- Le rendu ------------------------------- */

  const icon = (
    <FontAwesomeIcon icon={busy ? faSpinner : faClone} spin={busy} />
  );

  if (scenes.length === 0) {
    return (
      <Button
        className="gi-button"
        variant="secondary"
        size="sm"
        disabled
        title="This gallery has no linked scene to inherit from"
      >
        {icon}
      </Button>
    );
  }

  if (scenes.length === 1) {
    return (
      <Button
        className="gi-button"
        variant="secondary"
        size="sm"
        disabled={busy}
        title={`Fill this form in from “${sceneLabel(scenes[0])}”`}
        onClick={() => void run(scenes[0].id)}
      >
        {icon}
      </Button>
    );
  }

  return (
    <SceneMenu scenes={scenes} disabled={busy} onPick={(id) => void run(id)}>
      {icon}
    </SceneMenu>
  );
};

/**
 * Ce qu'on passe au rappel d'un select.
 *
 * Ces rappels reçoivent des objets entiers et se chargent eux-mêmes d'en tirer
 * les identifiants. Une liste vide efface le champ, ce qui est exactement ce
 * qu'on veut quand la scène n'a ni studio, ni tags, ni performeurs : la
 * politique d'écrasement ne connaît pas d'exception.
 */
function valuesFor(field: GISelectField, target: GITarget): unknown[] {
  switch (field) {
    case "studio_id":
      return target.studio ? [target.studio] : [];
    case "performer_ids":
      return target.performers;
    case "tag_ids":
      return target.tags;
  }
}

interface InheritControlProps {
  /** Le panneau d'édition qui nous contient. Sert d'ancrage à tout le reste. */
  root: HTMLElement;
  /** Les scènes actuellement liées à la galerie, telles que le select les voit. */
  scenes: GISceneRef[];
}

export default InheritControl;
