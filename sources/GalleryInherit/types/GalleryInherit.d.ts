/**
 * Le vocabulaire du plugin.
 *
 * Déclaré globalement, sans import ni export, pour rester utilisable aussi bien
 * depuis src/ que depuis les helpers compilés pour les tests.
 */

/* -------------------------------------------------------------------------- */
/*                          Ce qui vient de la scène                          */
/* -------------------------------------------------------------------------- */

/** Un studio, réduit à ce qu'une pastille de select a besoin d'afficher. */
interface GIStudio {
  id: string;
  name: string;
}

/** Un tag, même principe. */
interface GITag {
  id: string;
  name: string;
}

/**
 * Un performeur. `disambiguation` est repris parce que la pastille l'affiche
 * entre parenthèses — sans lui, deux homonymes sont indiscernables.
 */
interface GIPerformer {
  id: string;
  name: string;
  disambiguation?: string | null;
}

/**
 * La scène telle que le serveur la renvoie.
 *
 * Tout est optionnel et nullable : c'est du réseau, on ne lui fait aucune
 * confiance. buildTarget() se charge de ramener ça à quelque chose de sûr.
 */
interface GIRawScene {
  id?: string | null;
  title?: string | null;
  code?: string | null;
  details?: string | null;
  date?: string | null;
  urls?: (string | null)[] | null;
  studio?: Partial<GIStudio> | null;
  performers?: (Partial<GIPerformer> | null)[] | null;
  tags?: (Partial<GITag> | null)[] | null;
}

/**
 * Une scène telle que le select du formulaire la connaît, pour le seul besoin
 * de l'étiqueter dans le menu déroulant.
 *
 * Volontairement pauvre : selon que l'utilisateur a touché ou non au champ
 * Scenes, ces objets viennent de deux fragments différents de Stash, et seuls
 * l'id, le titre et le chemin du fichier sont présents dans les deux.
 */
interface GISceneRef {
  id: string;
  title?: string | null;
  files?: ({ path?: string | null } | null)[] | null;
}

/* -------------------------------------------------------------------------- */
/*                          Ce qu'on veut obtenir                             */
/* -------------------------------------------------------------------------- */

/**
 * L'état visé du formulaire, normalisé : plus aucun null, plus aucune surprise.
 *
 * Un champ vide côté scène reste présent ici, à vide — la politique
 * d'écrasement est uniforme, donc une scène sans studio efface le studio de la
 * galerie.
 */
interface GITarget {
  title: string;
  code: string;
  date: string;
  details: string;
  urls: string[];
  studio: GIStudio | null;
  performers: GIPerformer[];
  tags: GITag[];
}

/** Les champs texte qu'on pilote par le DOM. */
type GITextField = "title" | "code" | "date" | "details";

/** Les champs pilotés par un select, donc par un rappel capturé. */
type GISelectField = "studio_id" | "performer_ids" | "tag_ids";

/**
 * L'état réel du formulaire, relu dans le DOM à chaque cycle.
 *
 * C'est la source de vérité de la boucle : on ne suppose jamais qu'une écriture
 * a abouti, on va revoir.
 */
interface GISnapshot {
  title: string;
  code: string;
  date: string;
  details: string;
  urls: string[];
}

/**
 * Une opération élémentaire, applicable en un seul cycle de rendu.
 *
 * L'unité est le cycle et non le champ : StringListInput lit sa valeur dans la
 * fermeture du rendu courant, donc deux écritures d'URL dans le même cycle
 * s'écraseraient l'une l'autre.
 */
type GIStep =
  | { kind: "text"; field: GITextField; value: string }
  | { kind: "url-write"; index: number; value: string }
  | { kind: "url-remove"; index: number }
  | { kind: "select"; field: GISelectField }
  | { kind: "done" };
