/**
 * Socle des tests : serveur Stash simulé et micro-vérificateur.
 *
 * Les tests s'exécutent sur le VRAI code du plugin, compilé depuis src/helpers
 * vers test/.build par `npm test`. Rien n'est réimplémenté ici, sauf le
 * comportement de StringListInput dans plan.test.js — et c'est justement le
 * propos de ce test.
 *
 * Ce module doit être chargé AVANT tout require du code compilé :
 * helpers/gql.ts capture window.fetch à l'évaluation du module.
 */

const path = require("path");
const Module = require("module");

/* -------------------------------------------------------------------------- */
/*                            Serveur Stash simulé                            */
/* -------------------------------------------------------------------------- */

/**
 * Ce que le serveur répondra. Les tests le remplacent à volonté :
 *   scene  — la scène rendue par findScene, ou null
 *   ok     — false pour simuler un statut HTTP d'erreur
 *   errors — un tableau non vide pour simuler une erreur GraphQL
 */
const server = { scene: null, ok: true, errors: null };

global.window = {
  fetch: async (_url, init) => {
    const body = JSON.parse(init.body);

    if (!server.ok) return { ok: false, json: async () => ({}) };

    if (server.errors) {
      return {
        ok: true,
        json: async () => ({ data: null, errors: server.errors }),
      };
    }

    if (body.query.includes("findScene")) {
      return { ok: true, json: async () => ({ data: { findScene: server.scene } }) };
    }

    return { ok: true, json: async () => ({ data: {} }) };
  },
  location: { origin: "http://localhost:9999", href: "http://localhost:9999/" },
};

/** Le <base href> que gql.ts consulte. Les tests le remplacent. */
const dom = { base: null };
global.document = {
  querySelector: (sel) =>
    sel === "base" && dom.base
      ? { getAttribute: () => dom.base }
      : null,
};

/* -------------------------------------------------------------------------- */
/*                          Chargement du code compilé                        */
/* -------------------------------------------------------------------------- */

const BUILD = path.join(__dirname, ".build");

// tsc ne réécrit pas les alias de chemins : on résout "@helpers/*" à la main.
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@helpers/")) {
    request = path.join(BUILD, request.slice("@helpers/".length));
  }
  return originalResolve.call(this, request, ...rest);
};

/** Charge un module compilé depuis src/helpers, par son nom de fichier. */
function helper(name) {
  return require(path.join(BUILD, name));
}

/* -------------------------------------------------------------------------- */
/*                              Micro-vérificateur                            */
/* -------------------------------------------------------------------------- */

let failures = 0;
let total = 0;

/** Compare par valeur, sérialisation JSON à l'appui. */
function check(label, got, expected) {
  total += 1;
  const ok = JSON.stringify(got) === JSON.stringify(expected);
  if (!ok) failures += 1;

  console.log(`${ok ? "OK  " : "FAIL"} | ${label}`);
  if (!ok) {
    console.log(`       obtenu  = ${JSON.stringify(got)}`);
    console.log(`       attendu = ${JSON.stringify(expected)}`);
  }
}

function section(title) {
  console.log(`\n--- ${title} ---`);
}

/** Affiche le bilan. Renvoie true si tout est passé. */
function summary() {
  console.log("");
  if (failures === 0) {
    console.log(`${total} cas, tous passent.`);
    return true;
  }
  console.log(`${total} cas, ${failures} echec(s).`);
  return false;
}

module.exports = { server, dom, helper, check, section, summary };
