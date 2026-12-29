/**
 * Le cerveau du plugin : normalisation de la scène, étiquetage, et surtout la
 * boucle de remplissage de la liste d'URLs.
 */

const { helper, check, section } = require("./harness");

const {
  buildTarget,
  sceneLabel,
  planUrlStep,
  nextStep,
  sameStep,
  stepLabel,
} = helper("plan");

/** Un état visé vide, pour composer les cas sans tout réécrire. */
const EMPTY = {
  title: "",
  code: "",
  date: "",
  details: "",
  urls: [],
  studio: null,
  performers: [],
  tags: [],
};

/**
 * Rejoue une opération d'URL comme le ferait StringListInput.
 *
 * Reproduit `valueChanged` et `removeValue` (components/Shared/StringListInput.tsx) :
 * écrire à l'index de la ligne de queue allonge la liste, et supprimer décale
 * les suivantes. C'est le seul endroit du dépôt où du code de Stash est
 * réimplémenté, et c'est assumé — c'est précisément le contrat qu'on teste.
 */
function applyUrlStep(state, step) {
  if (step.kind === "url-remove") {
    return state.filter((_v, i) => i !== step.index);
  }
  const next = state.slice();
  next[step.index] = step.value;
  return next;
}

/** Fait tourner la boucle jusqu'à son terme, en comptant les tours. */
function converge(current, target) {
  let state = current.slice();
  let steps = 0;

  for (;;) {
    const step = planUrlStep(state, target);
    if (step === null) return { state, steps };

    steps += 1;
    // Une boucle qui ne converge pas est le pire défaut possible ici : on
    // s'arrête franchement plutôt que de faire tourner le test à l'infini.
    if (steps > 100) return { state, steps, runaway: true };

    state = applyUrlStep(state, step);
  }
}

module.exports = async function planSuite() {
  /* ------------------------------ buildTarget ----------------------------- */

  section("buildTarget — les absences deviennent du vide, jamais du « ne rien faire »");

  check("une scène nulle donne un état visé entièrement vide", buildTarget(null), EMPTY);
  check("une scène vide aussi", buildTarget({}), EMPTY);

  check(
    "les champs texte nuls deviennent des chaînes vides",
    buildTarget({ title: null, code: null, date: null, details: null }),
    EMPTY
  );

  check(
    "les champs texte sont repris tels quels, sans rognage",
    buildTarget({ title: "  Titre  ", details: "deux\nlignes" }),
    { ...EMPTY, title: "  Titre  ", details: "deux\nlignes" }
  );

  check(
    "un champ qui n'est pas une chaîne est ignoré",
    buildTarget({ title: 42, code: {}, date: [] }),
    EMPTY
  );

  section("buildTarget — les URLs");

  check(
    "les URLs vides et les doublons sont écartés, l'ordre est gardé",
    buildTarget({ urls: ["b", "", "a", "b", null, "c"] }).urls,
    ["b", "a", "c"]
  );

  check("une liste d'URLs absente donne un tableau vide", buildTarget({}).urls, []);
  check("une liste d'URLs nulle aussi", buildTarget({ urls: null }).urls, []);

  section("buildTarget — les objets liés");

  check(
    "un studio complet est réduit à son id et son nom",
    buildTarget({ studio: { id: "7", name: "Studio", image_path: "/x" } }).studio,
    { id: "7", name: "Studio" }
  );

  check(
    "une scène sans studio efface le studio",
    buildTarget({ studio: null }).studio,
    null
  );

  check(
    "un studio sans id est traité comme absent",
    buildTarget({ studio: { name: "Anonyme" } }).studio,
    null
  );

  check(
    "les performeurs gardent leur désambiguïsation",
    buildTarget({
      performers: [{ id: "1", name: "A", disambiguation: "II" }, { id: "2", name: "B" }],
    }).performers,
    [
      { id: "1", name: "A", disambiguation: "II" },
      { id: "2", name: "B", disambiguation: null },
    ]
  );

  check(
    "les doublons d'id et les entrées sans id sont écartés",
    buildTarget({
      tags: [{ id: "1", name: "a" }, { id: "1", name: "a" }, { name: "b" }, null],
    }).tags,
    [{ id: "1", name: "a" }]
  );

  check(
    "une liste de tags vide efface les tags",
    buildTarget({ tags: [] }).tags,
    []
  );

  check(
    "les champs de la scène qu'on ne recopie pas n'apparaissent pas",
    Object.keys(
      buildTarget({ rating100: 80, organized: true, director: "X", custom_fields: { a: 1 } })
    ).sort(),
    ["code", "date", "details", "performers", "studio", "tags", "title", "urls"]
  );

  /* ------------------------------ sceneLabel ------------------------------ */

  section("sceneLabel");

  check("le titre gagne", sceneLabel({ id: "1", title: "Un titre" }), "Un titre");

  check(
    "sans titre, le nom du fichier — séparateurs POSIX",
    sceneLabel({ id: "1", files: [{ path: "/media/films/scene.mp4" }] }),
    "scene.mp4"
  );

  check(
    "sans titre, le nom du fichier — séparateurs Windows",
    sceneLabel({ id: "1", files: [{ path: "D:\\media\\films\\scene.mp4" }] }),
    "scene.mp4"
  );

  check(
    "un titre vide ne l'emporte pas sur le fichier",
    sceneLabel({ id: "1", title: "   ", files: [{ path: "/a/b.mp4" }] }),
    "b.mp4"
  );

  check("sans rien, l'identifiant", sceneLabel({ id: "42" }), "Scene #42");

  /* ------------------------------ planUrlStep ----------------------------- */

  section("planUrlStep — une opération à la fois");

  check("deux listes identiques ne demandent rien", planUrlStep(["a"], ["a"]), null);
  check("deux listes vides non plus", planUrlStep([], []), null);

  check(
    "sur une liste vide, on écrit dans la ligne de queue",
    planUrlStep([], ["a"]),
    { kind: "url-write", index: 0, value: "a" }
  );

  check(
    "on n'ajoute qu'une URL par tour",
    planUrlStep(["a"], ["a", "b", "c"]),
    { kind: "url-write", index: 1, value: "b" }
  );

  check(
    "le surplus est retiré par la fin",
    planUrlStep(["a", "b", "c"], ["a"]),
    { kind: "url-remove", index: 2 }
  );

  check(
    "on retire avant de réécrire, même si le début diffère",
    planUrlStep(["x", "y"], ["a"]),
    { kind: "url-remove", index: 1 }
  );

  check(
    "à longueur égale, on corrige la première divergence",
    planUrlStep(["a", "x", "c"], ["a", "b", "c"]),
    { kind: "url-write", index: 1, value: "b" }
  );

  section("planUrlStep — convergence (le test le plus important du plugin)");

  const cases = [
    [[], []],
    [[], ["a"]],
    [[], ["a", "b", "c", "d", "e"]],
    [["a"], []],
    [["a", "b", "c"], []],
    [["a"], ["a"]],
    [["a"], ["b"]],
    [["a", "b"], ["b", "a"]],
    [["a", "b", "c"], ["c", "b", "a"]],
    [["a"], ["a", "b", "c", "d", "e"]],
    [["a", "b", "c", "d", "e"], ["z"]],
    [["a", "b", "c"], ["a", "b", "c"]],
    [["x", "y", "z"], ["a", "b", "c", "d"]],
  ];

  for (const [current, target] of cases) {
    const label = `[${current}] -> [${target}]`;
    const { state, steps, runaway } = converge(current, target);

    check(`${label} : aboutit à la cible`, state, target);
    check(`${label} : converge (pas d'emballement)`, runaway !== true, true);
    check(
      `${label} : en au plus |avant| + |après| tours`,
      steps <= current.length + target.length,
      true
    );
  }

  /* -------------------------------- nextStep ------------------------------ */

  section("nextStep — l'ordre et les sauts");

  const snapshot = { title: "", code: "", date: "", details: "", urls: [] };
  const full = {
    title: "T",
    code: "C",
    date: "2024-01-01",
    details: "D",
    urls: ["u"],
    studio: { id: "1", name: "S" },
    performers: [{ id: "2", name: "P" }],
    tags: [{ id: "3", name: "G" }],
  };

  check(
    "le titre passe en premier",
    nextStep(snapshot, full, []),
    { kind: "text", field: "title", value: "T" }
  );

  check(
    "un champ déjà conforme est sauté",
    nextStep({ ...snapshot, title: "T" }, full, []),
    { kind: "text", field: "code", value: "C" }
  );

  const texted = { title: "T", code: "C", date: "2024-01-01", details: "D", urls: [] };

  check(
    "les URLs viennent après les champs texte",
    nextStep(texted, full, []),
    { kind: "url-write", index: 0, value: "u" }
  );

  const filled = { ...texted, urls: ["u"] };

  check(
    "les selects viennent en dernier, dans l'ordre",
    nextStep(filled, full, []),
    { kind: "select", field: "studio_id" }
  );

  check(
    "un select déjà appelé n'est pas rappelé",
    nextStep(filled, full, ["studio_id"]),
    { kind: "select", field: "performer_ids" }
  );

  check(
    "tout est fait",
    nextStep(filled, full, ["studio_id", "performer_ids", "tag_ids"]),
    { kind: "done" }
  );

  check(
    "un formulaire déjà identique à la scène ne demande aucune écriture texte",
    nextStep(filled, full, ["studio_id", "performer_ids", "tag_ids"]).kind,
    "done"
  );

  section("nextStep — l'effacement est une écriture comme une autre");

  check(
    "un champ rempli face à une scène vide est vidé",
    nextStep({ ...snapshot, title: "restant" }, EMPTY, []),
    { kind: "text", field: "title", value: "" }
  );

  check(
    "des URLs restantes face à une scène sans URL sont retirées",
    nextStep({ ...snapshot, urls: ["restant"] }, EMPTY, []),
    { kind: "url-remove", index: 0 }
  );

  /* -------------------------- sameStep et stepLabel ----------------------- */

  section("sameStep / stepLabel");

  check(
    "deux étapes identiques se reconnaissent",
    sameStep({ kind: "text", field: "title", value: "a" }, { kind: "text", field: "title", value: "a" }),
    true
  );

  check(
    "une valeur différente est une autre étape",
    sameStep({ kind: "text", field: "title", value: "a" }, { kind: "text", field: "title", value: "b" }),
    false
  );

  check("null n'est jamais égal", sameStep(null, null), false);

  check("une étape texte se nomme par son champ", stepLabel({ kind: "text", field: "code", value: "" }), "code");
  check("une étape d'URL se nomme urls", stepLabel({ kind: "url-remove", index: 0 }), "urls");
  check("une étape de select se nomme par son champ", stepLabel({ kind: "select", field: "tag_ids" }), "tag_ids");
};
