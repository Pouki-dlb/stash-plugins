/**
 * Le cerveau du plugin, et sa seule partie testable hors navigateur.
 *
 * Deux responsabilités, toutes deux pures — ni DOM, ni window, ni réseau :
 *
 *   1. `buildTarget` : ramener la réponse du serveur à un état visé sûr.
 *   2. `nextStep`    : comparer l'état visé à l'état réel et décider de la
 *                      prochaine opération, une seule, applicable en un cycle.
 *
 * La boucle qui consomme `nextStep` relit le DOM à chaque tour et la rappelle.
 * Elle ne suppose jamais qu'une écriture a abouti : si l'écart persiste, la
 * même étape est replanifiée. C'est ce qui rend le remplissage auto-réparant,
 * et c'est pourquoi cette fonction ne garde aucun état.
 */

/* -------------------------------------------------------------------------- */
/*                              L'état visé                                   */
/* -------------------------------------------------------------------------- */

/** Une chaîne sûre : null, undefined et non-chaînes deviennent "". */
function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * Dédoublonne une liste d'objets sur leur id, en écartant ce qui n'en a pas.
 *
 * L'ordre du serveur est conservé : c'est celui dans lequel les pastilles
 * apparaîtront.
 */
function byId<T extends { id: string }>(
  raw: (Partial<T> | null)[] | null | undefined,
  make: (item: Partial<T>) => T
): T[] {
  if (!Array.isArray(raw)) return [];

  const seen = new Set<string>();
  const out: T[] = [];

  for (const item of raw) {
    const id = item?.id;
    if (typeof id !== "string" || id === "" || seen.has(id)) continue;
    seen.add(id);
    out.push(make(item as Partial<T>));
  }

  return out;
}

/**
 * Normalise la scène reçue en un état visé.
 *
 * Les champs absents ne sont pas « sautés » mais ramenés à vide : la politique
 * d'écrasement est uniforme, donc une scène sans studio doit effacer le studio
 * de la galerie. Traiter le vide comme « ne rien faire » rendrait le résultat
 * dépendant de l'état de départ, ce qu'on a justement voulu éviter.
 */
export function buildTarget(raw: GIRawScene | null | undefined): GITarget {
  const urls: string[] = [];
  const seenUrls = new Set<string>();

  if (Array.isArray(raw?.urls)) {
    for (const url of raw!.urls!) {
      // Une URL vide ferait échouer la validation du formulaire, et un doublon
      // aussi (yupUniqueStringList).
      if (typeof url !== "string" || url === "" || seenUrls.has(url)) continue;
      seenUrls.add(url);
      urls.push(url);
    }
  }

  const studioId = raw?.studio?.id;

  return {
    title: text(raw?.title),
    code: text(raw?.code),
    date: text(raw?.date),
    details: text(raw?.details),
    urls,
    studio:
      typeof studioId === "string" && studioId !== ""
        ? { id: studioId, name: text(raw?.studio?.name) }
        : null,
    performers: byId<GIPerformer>(raw?.performers, (p) => ({
      id: p.id as string,
      name: text(p.name),
      disambiguation: text(p.disambiguation) || null,
    })),
    tags: byId<GITag>(raw?.tags, (t) => ({
      id: t.id as string,
      name: text(t.name),
    })),
  };
}

/* -------------------------------------------------------------------------- */
/*                              Les étiquettes                                */
/* -------------------------------------------------------------------------- */

/** Dernier segment d'un chemin, séparateurs Windows et POSIX confondus. */
function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

/**
 * Comment nommer une scène dans le menu déroulant.
 *
 * Même cascade que le `objectTitle` de Stash : le titre s'il existe, sinon le
 * nom du fichier, sinon l'identifiant. Une scène sans titre est courante après
 * un simple scan, et c'est justement celle qu'on veut reconnaître.
 */
export function sceneLabel(scene: GISceneRef): string {
  const title = text(scene?.title).trim();
  if (title !== "") return title;

  const path = text(scene?.files?.[0]?.path).trim();
  if (path !== "") return basename(path);

  return `Scene #${text(scene?.id)}`;
}

/* -------------------------------------------------------------------------- */
/*                              La liste d'URLs                               */
/* -------------------------------------------------------------------------- */

/**
 * L'opération suivante sur la liste d'URLs, ou null si elle est déjà conforme.
 *
 * StringListInput affiche toujours une ligne vide en queue, et n'a pas de
 * bouton « ajouter » : écrire dans cette ligne de queue fait apparaître la
 * suivante au rendu d'après. La liste ne peut donc grandir que d'un cran par
 * cycle, d'où une opération à la fois.
 *
 * On retire par la fin plutôt qu'à l'index de la divergence : supprimer une
 * ligne décale toutes les suivantes, et raisonner sur des index qui bougent est
 * le meilleur moyen d'écrire au mauvais endroit. Retirer par la queue puis
 * réécrire de gauche à droite est plus lent d'un cycle ou deux, et
 * incomparablement plus simple à tenir pour vrai.
 *
 * `current` est la liste réellement saisie, ligne de queue exclue — c'est
 * exactement ce que formik détient.
 */
export function planUrlStep(
  current: string[],
  target: string[]
): GIStep | null {
  if (current.length > target.length) {
    return { kind: "url-remove", index: current.length - 1 };
  }

  for (let i = 0; i < target.length; i += 1) {
    if (current[i] !== target[i]) {
      return { kind: "url-write", index: i, value: target[i] };
    }
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/*                          La prochaine opération                            */
/* -------------------------------------------------------------------------- */

/** L'ordre des champs texte. Sans importance fonctionnelle, mais déterministe. */
const TEXT_FIELDS: GITextField[] = ["title", "code", "date", "details"];

/** L'ordre des selects. Même remarque. */
const SELECT_FIELDS: GISelectField[] = [
  "studio_id",
  "performer_ids",
  "tag_ids",
];

/**
 * Décide de la prochaine opération, d'après l'écart entre le formulaire tel
 * qu'il est et tel qu'on le veut.
 *
 * Les champs texte et les URLs passent avant les selects parce qu'eux seuls se
 * relisent dans le DOM : tant qu'on les traite, on sait où on en est. Les trois
 * selects ne se relisent pas — react-select ne rend pas ses valeurs sous une
 * forme qu'on saurait comparer sans ambiguïté — donc leur avancement est
 * mémorisé par l'appelant dans `done`, et ils passent en dernier, une fois
 * qu'il n'y a plus rien à observer.
 */
export function nextStep(
  snapshot: GISnapshot,
  target: GITarget,
  done: GISelectField[]
): GIStep {
  for (const field of TEXT_FIELDS) {
    if (snapshot[field] !== target[field]) {
      return { kind: "text", field, value: target[field] };
    }
  }

  const urlStep = planUrlStep(snapshot.urls, target.urls);
  if (urlStep !== null) return urlStep;

  for (const field of SELECT_FIELDS) {
    if (!done.includes(field)) return { kind: "select", field };
  }

  return { kind: "done" };
}

/**
 * Deux étapes désignent-elles la même opération ?
 *
 * Sert à repérer un piétinement : si la même opération revient plusieurs fois
 * de suite, c'est que l'écriture n'aboutit pas, et il vaut mieux s'arrêter en
 * nommant le champ que d'épuiser la garde en silence.
 */
export function sameStep(a: GIStep | null, b: GIStep | null): boolean {
  if (a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Le champ concerné par une étape, pour les messages d'erreur. */
export function stepLabel(step: GIStep): string {
  switch (step.kind) {
    case "text":
      return step.field;
    case "url-write":
    case "url-remove":
      return "urls";
    case "select":
      return step.field;
    default:
      return "";
  }
}
