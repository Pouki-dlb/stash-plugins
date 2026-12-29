/**
 * Le registre des rappels de select.
 *
 * Trois des huit champs — studio, performeurs, tags — ne peuvent pas être
 * remplis par le DOM : ce sont des react-select, et leur état vit à deux
 * endroits à la fois dans GalleryEditPanel (un useState qui pilote le widget,
 * et la valeur formik qui sera enregistrée). Écrire dans l'un sans l'autre
 * donne soit un widget qui ment, soit un enregistrement qui ne correspond pas
 * à l'écran.
 *
 * La seule façon correcte de les remplir est donc d'appeler les enveloppes du
 * panneau — onSetStudio, onSetPerformers, onSetTags — qui font les deux d'un
 * même geste. Le panneau les passe à chaque select dans sa prop `onSelect` :
 * il suffit de patcher ces selects pour les attraper au passage. C'est ce que
 * ce module conserve.
 *
 * ATTENTION — c'est le seul endroit du plugin qui pourrait écrire une mauvaise
 * valeur sans le dire. Tant que ces trois enveloppes sont des affectations
 * (« la sélection devient ceci »), tout va bien. Si l'une devenait un bascule
 * (« ajouter/retirer ceci »), l'appeler produirait silencieusement l'inverse de
 * ce qu'on veut. À revérifier si GalleryEditPanel change de forme.
 */

interface GIEntry {
  /** L'enveloppe du panneau, telle qu'elle était au dernier rendu. */
  onSelect: (items: unknown[]) => void;
  /** L'ancre DOM de ce select, pour vérifier qu'il est toujours vivant. */
  node: Element;
  /** Le panneau qui le contient, pour vérifier qu'il s'agit bien du nôtre. */
  root: Element;
}

const entries = new Map<GISelectField, GIEntry>();

/**
 * Enregistre le rappel d'un select.
 *
 * Appelé à chaque rendu et non une fois pour toutes : le panneau recrée ces
 * fonctions fléchées à chaque passage, et une fonction périmée capturerait un
 * état périmé.
 */
export function register(field: GISelectField, entry: GIEntry): void {
  entries.set(field, entry);
}

/**
 * Retire l'enregistrement au démontage — mais seulement s'il appartient encore
 * au select qui s'en va. Sans cette vérification, un select démonté après
 * qu'un autre a pris sa place effacerait l'enregistrement du vivant.
 */
export function release(field: GISelectField, node: Element): void {
  if (entries.get(field)?.node === node) entries.delete(field);
}

/**
 * Rend le rappel d'un champ, à condition qu'il soit utilisable : encore
 * présent dans le document, et rattaché au panneau qu'on croit piloter.
 *
 * La vérification a lieu ici, au moment de l'appel, et pas à l'enregistrement :
 * entre les deux, le panneau a pu être démonté, ou un dialogue a pu mettre un
 * autre select du même type à l'écran. Un enregistrement douteux ne donne rien
 * plutôt que d'écrire ailleurs.
 */
export function lookup(
  field: GISelectField,
  root: Element
): GIEntry["onSelect"] | null {
  const entry = entries.get(field);
  if (!entry) return null;
  if (!entry.node.isConnected) return null;
  if (entry.root !== root) return null;
  if (typeof entry.onSelect !== "function") return null;
  return entry.onSelect;
}

/** Les trois champs sont-ils tous joignables depuis ce panneau ? */
export function allAvailable(root: Element): GISelectField | null {
  const fields: GISelectField[] = ["studio_id", "performer_ids", "tag_ids"];
  for (const field of fields) {
    if (lookup(field, root) === null) return field;
  }
  return null;
}
