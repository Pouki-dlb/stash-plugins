/**
 * Tout ce que le plugin sait du DOM du formulaire.
 *
 * Le panneau d'édition d'une galerie n'est pas patchable : on ne peut pas
 * l'envelopper, ni lire son état, ni appeler ses fonctions. Ce module est donc
 * la seule prise sur les cinq champs qui ne passent pas par un select.
 *
 * Il repose sur deux détails d'implémentation de Stash :
 *
 *   - `<div id="gallery-edit-details">` (GalleryEditPanel.tsx), unique dans
 *     toute l'application ;
 *   - `data-field="<champ>"` posé sur chaque ligne de formulaire par
 *     renderField() (utils/form.tsx).
 *
 * Ni l'un ni l'autre n'est une API publique. S'ils disparaissent, tout ce
 * fichier rend null et le plugin s'efface : pas de bouton, aucune écriture. Cet
 * échec fermé est une propriété à préserver — ne jamais ajouter de repli qui
 * devine où sont les champs.
 */

import { setNativeValue } from "@helpers/nativeInput";

export const PANEL_ID = "gallery-edit-details";

/** Le panneau d'édition qui contient cet élément, s'il y en a un. */
export function panelOf(el: Element | null | undefined): HTMLElement | null {
  return (el?.closest(`#${PANEL_ID}`) as HTMLElement | null) ?? null;
}

/** Le nom du champ de formulaire qui contient cet élément, s'il y en a un. */
export function fieldOf(el: Element | null | undefined): string | null {
  return el?.closest("[data-field]")?.getAttribute("data-field") ?? null;
}

/* -------------------------------------------------------------------------- */
/*                              Les champs texte                              */
/* -------------------------------------------------------------------------- */

/**
 * Le contrôle d'un champ texte.
 *
 * `details` est un textarea ; `date` est un input ordinaire dans un groupe qui
 * contient aussi le bouton du calendrier — d'où le `input` en premier, jamais
 * ambigu, les autres éléments du groupe étant des boutons.
 */
const TEXT_SELECTORS: Record<GITextField, string> = {
  title: '[data-field="title"] input',
  code: '[data-field="code"] input',
  date: '[data-field="date"] input',
  details: '[data-field="details"] textarea',
};

function textControl(
  root: Element,
  field: GITextField
): HTMLInputElement | HTMLTextAreaElement | null {
  return root.querySelector(TEXT_SELECTORS[field]);
}

/* -------------------------------------------------------------------------- */
/*                              La liste d'URLs                               */
/* -------------------------------------------------------------------------- */

/**
 * Les lignes de la liste d'URLs, ligne vide de queue comprise.
 *
 * StringListInput rend `value.concat("")`, il y a donc toujours une ligne de
 * plus que d'URLs saisies.
 */
function urlRows(root: Element): HTMLElement[] {
  const list = root.querySelector('[data-field="urls"] .string-list-input');
  if (!list) return [];
  return Array.from(list.querySelectorAll<HTMLElement>(".input-group"));
}

function urlInput(row: Element): HTMLInputElement | null {
  return row.querySelector("input");
}

/**
 * Le bouton de suppression d'une ligne.
 *
 * `.btn-danger` le distingue sans ambiguïté des deux autres boutons possibles
 * du groupe — la poignée de déplacement et le bouton de scrape, tous deux en
 * `secondary`. Celui de la dernière ligne est désactivé par Stash, ce qui est
 * cohérent : cette ligne n'existe pas vraiment.
 */
function urlRemoveButton(row: Element): HTMLButtonElement | null {
  return row.querySelector("button.btn-danger");
}

/* -------------------------------------------------------------------------- */
/*                                  Lecture                                   */
/* -------------------------------------------------------------------------- */

/**
 * L'état réel du formulaire, ou null si un seul des cinq points d'ancrage
 * manque.
 *
 * Le tout ou rien est voulu : un formulaire à moitié reconnu est un formulaire
 * qu'on ne comprend plus, et mieux vaut ne rien écrire que d'en remplir la
 * moitié.
 */
export function readSnapshot(root: Element): GISnapshot | null {
  const title = textControl(root, "title");
  const code = textControl(root, "code");
  const date = textControl(root, "date");
  const details = textControl(root, "details");

  if (!title || !code || !date || !details) return null;

  const rows = urlRows(root);
  // Zéro ligne veut dire que la liste elle-même est introuvable : même sans
  // aucune URL, Stash rend toujours la ligne vide de queue.
  if (rows.length === 0) return null;

  const urls: string[] = [];
  // La dernière ligne est la ligne de queue, qui n'appartient pas à la valeur.
  for (const row of rows.slice(0, -1)) {
    urls.push(urlInput(row)?.value ?? "");
  }

  return {
    title: title.value,
    code: code.value,
    date: date.value,
    details: details.value,
    urls,
  };
}

/* -------------------------------------------------------------------------- */
/*                                 Écriture                                   */
/* -------------------------------------------------------------------------- */

/**
 * Applique une opération portant sur le DOM. Rend faux si la cible a disparu
 * entre la lecture et l'écriture.
 *
 * Les étapes `select` ne passent pas par ici : elles n'ont rien à voir avec le
 * DOM, c'est le registre qui les traite.
 */
export function applyStep(root: Element, step: GIStep): boolean {
  switch (step.kind) {
    case "text": {
      const el = textControl(root, step.field);
      if (!el) return false;
      setNativeValue(el, step.value);
      return true;
    }

    case "url-write": {
      const rows = urlRows(root);
      const input = rows[step.index] ? urlInput(rows[step.index]) : null;
      if (!input) return false;
      // Écrire dans la ligne de queue fait apparaître la suivante au prochain
      // rendu : c'est ainsi, et seulement ainsi, que la liste s'allonge.
      setNativeValue(input, step.value);
      return true;
    }

    case "url-remove": {
      const rows = urlRows(root);
      const button = rows[step.index]
        ? urlRemoveButton(rows[step.index])
        : null;
      if (!button || button.disabled) return false;
      // Un vrai clic : le gestionnaire est un onClick React ordinaire, il n'y a
      // aucune raison de ruser.
      button.click();
      return true;
    }

    default:
      return false;
  }
}
