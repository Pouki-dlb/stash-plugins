/**
 * Écrire dans un champ contrôlé par React, depuis l'extérieur de React.
 */

/**
 * Pose une valeur dans un input ou un textarea, de façon que React s'en
 * aperçoive.
 *
 * Pourquoi ce détour plutôt qu'un simple `el.value = v` : React attache à
 * chaque champ contrôlé un `_valueTracker`, et remplace au passage le
 * descripteur de la propriété `value` de l'élément. Une affectation ordinaire
 * passe par ce descripteur, met le tracker à jour, et quand l'événement arrive
 * React compare la valeur au tracker, ne voit aucun écart, et jette
 * l'événement. Le champ reprend alors sa valeur d'avant au rendu suivant.
 *
 * En écrivant par le descripteur du *prototype*, on modifie le DOM sans
 * toucher au tracker, qui reste donc périmé — et c'est précisément la
 * condition à laquelle React reconnaît un changement réel.
 *
 * L'événement émis est `input` et non `change` : c'est celui que React écoute
 * pour les champs texte. Il doit bouillonner, l'écoute étant déléguée à la
 * racine de l'application.
 */
export function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string
): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;

  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (!setter) {
    // Ne devrait jamais arriver dans un navigateur. Le repli est inoffensif :
    // au pire l'écriture est ignorée, la boucle la replanifie, la garde
    // s'épuise et l'utilisateur est prévenu.
    el.value = value;
  } else {
    setter.call(el, value);
  }

  el.dispatchEvent(new Event("input", { bubbles: true }));
}
