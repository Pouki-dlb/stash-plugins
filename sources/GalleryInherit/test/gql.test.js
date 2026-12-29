/**
 * L'accès au serveur.
 *
 * Ce qui compte ici n'est pas le cas nominal mais les échecs : chacun doit se
 * réduire à null, puisque c'est ce null qui garantit qu'on renonce avant
 * d'avoir écrit quoi que ce soit dans le formulaire.
 */

const { server, dom, helper, check, section } = require("./harness");

const { fetchScene } = helper("gql");
const { buildTarget } = helper("plan");

function reset() {
  server.scene = null;
  server.ok = true;
  server.errors = null;
  dom.base = null;
}

module.exports = async function gqlSuite() {
  section("fetchScene — le cas nominal");

  reset();
  server.scene = {
    id: "12",
    title: "Une scène",
    code: "ABC-123",
    details: "Des détails",
    date: "2024-03-02",
    urls: ["https://exemple.test/a"],
    studio: { id: "3", name: "Studio" },
    performers: [{ id: "4", name: "Perf", disambiguation: null }],
    tags: [{ id: "5", name: "Tag" }],
  };

  check("la scène est rendue telle quelle", await fetchScene("12"), server.scene);

  check("et se normalise sans perte", buildTarget(await fetchScene("12")), {
    title: "Une scène",
    code: "ABC-123",
    date: "2024-03-02",
    details: "Des détails",
    urls: ["https://exemple.test/a"],
    studio: { id: "3", name: "Studio" },
    performers: [{ id: "4", name: "Perf", disambiguation: null }],
    tags: [{ id: "5", name: "Tag" }],
  });

  section("fetchScene — tous les échecs se valent : null");

  reset();
  check("une scène introuvable", await fetchScene("999"), null);

  reset();
  server.ok = false;
  check("un statut HTTP d'erreur", await fetchScene("12"), null);

  reset();
  server.errors = [{ message: "boom" }];
  check("une erreur GraphQL", await fetchScene("12"), null);

  section("fetchScene — l'URL du serveur");

  reset();
  server.scene = { id: "1" };
  check("sans <base href>, la requête aboutit", await fetchScene("1"), { id: "1" });

  dom.base = "/stash/";
  check("avec un <base href>, elle aboutit aussi", await fetchScene("1"), { id: "1" });

  reset();
};
