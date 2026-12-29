import SceneSelectWithInherit from "@components/SceneSelectWithInherit";
import SelectRegistrar from "@components/SelectRegistrar";
import "./styles.scss";

const { PluginApi } = window;
const { React } = PluginApi;

/**
 * Gallery Inherit — recopie les métadonnées d'une scène dans le formulaire
 * d'édition de sa galerie, sans enregistrer.
 *
 * Le panneau d'édition d'une galerie n'est pas patchable, et son objet formik
 * vit dans une fermeture qu'aucun contexte React n'expose. Le plugin ne peut
 * donc pas tenir le formulaire : il le pilote de l'extérieur, par les seuls
 * composants patchables qu'il contient, et par le DOM pour le reste.
 *
 * D'où ces quatre greffes, et elles seules. Chacune rend le composant d'origine
 * inchangé, dans un fragment : hors du panneau d'une galerie, la seule trace du
 * plugin dans toute l'interface de Stash est une ancre invisible.
 */

// Le sélecteur de scènes est le point d'accroche du bouton : c'est lui qui sait
// à quelles scènes la galerie est liée, et il est au bon endroit à l'écran.
// La greffe couvre aussi SceneIDSelect, qui rend un SceneSelect en interne.
PluginApi.patch.instead("SceneSelect", function (props, _, Original) {
  return [
    <SceneSelectWithInherit key="gi-scene-select" {...props} Original={Original} />,
  ];
});

// Les trois autres ne servent qu'à retenir leur rappel de sélection, seule voie
// correcte pour remplir un champ à double état. Voir helpers/registry.ts.
for (const name of ["StudioSelect", "PerformerSelect", "TagSelect"]) {
  PluginApi.patch.instead(name, function (props, _, Original) {
    return [<SelectRegistrar key="gi-registrar" {...props} Original={Original} />];
  });
}
