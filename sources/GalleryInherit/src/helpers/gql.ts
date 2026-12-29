/**
 * L'accès au serveur, réduit au strict nécessaire : une requête, sur clic.
 *
 * On interroge GraphQL directement plutôt que par les hooks de PluginApi : ces
 * hooks n'existent qu'à l'intérieur d'un composant React monté par Stash, et
 * surtout ils imposeraient de déclarer la requête au rendu alors qu'on ne veut
 * la lancer qu'au clic. Même approche que PanicButton et QuickFolders.
 */

/**
 * Référence au fetch natif, capturée à l'évaluation du module — donc avant
 * qu'un autre plugin n'ait pu remplacer window.fetch (PanicButton ne le fait
 * pas, QuickFolders si). Nos requêtes ne repassent pas par les intercepteurs
 * des voisins.
 */
const nativeFetch: typeof window.fetch = window.fetch.bind(window);

/** Reproduit getPlatformURL() de Stash, qui tient compte du <base href>. */
function graphqlURL(): string {
  const baseURL = document.querySelector("base")?.getAttribute("href") ?? "/";
  const url = new URL(window.location.origin + baseURL);
  url.pathname += "graphql";
  return url.toString();
}

/**
 * Envoie une requête et rend les données, ou null.
 *
 * Toute anomalie — réseau, statut HTTP, erreur GraphQL, corps illisible — se
 * réduit à null. L'appelant n'a qu'un seul cas d'échec à traiter, et il le
 * traite avant d'avoir rien écrit dans le formulaire.
 */
async function gql<T>(query: string, variables?: object): Promise<T | null> {
  try {
    const res = await nativeFetch(graphqlURL(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) return null;

    const json = await res.json();
    if (Array.isArray(json?.errors) && json.errors.length > 0) return null;

    return (json?.data as T) ?? null;
  } catch {
    return null;
  }
}

/**
 * La requête du plugin.
 *
 * Volontairement écrite à la main plutôt que reprise des fragments de Stash :
 * on dépend ainsi du schéma GraphQL, qui bouge peu et publiquement, et non de
 * l'organisation interne de son interface. Elle ne demande que les huit champs
 * recopiés, et de chaque objet lié que ce qu'une pastille affiche.
 */
const SCENE_QUERY = `query ($id: ID!) {
  findScene(id: $id) {
    id
    title
    code
    details
    date
    urls
    studio { id name }
    performers { id name disambiguation }
    tags { id name }
  }
}`;

/**
 * Va chercher la scène à recopier. Rend null si quoi que ce soit a échoué, y
 * compris si la scène n'existe plus.
 */
export async function fetchScene(id: string): Promise<GIRawScene | null> {
  const data = await gql<{ findScene: GIRawScene | null }>(SCENE_QUERY, { id });
  return data?.findScene ?? null;
}
