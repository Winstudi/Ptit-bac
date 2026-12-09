"use strict";

/**
 * Source de vérité des bundles frontend générés en production par
 * cleanup-frontend-build.cjs. L'ordre de chaque tableau doit rester identique
 * à index.html et chaque groupe doit y être contigu (la cascade CSS et l'ordre
 * d'exécution des scripts en dépendent).
 *
 * mobile-runtime.js et app.js restent chargés à part : ils doivent s'exécuter
 * avant tout le reste.
 */
const BUNDLES = Object.freeze([
  Object.freeze({
    type: "css",
    output: "ptb-base.css",
    files: Object.freeze([
      "style.css",
      "design-v2.css",
      "amis.css",
      "economy.css",
      "home-mobile.css",
      "account-v1.css",
      "profil.css",
      "shop-screen-v2.css",
      "quests-screen-v1.css",
      "connection-status.css"
    ])
  }),
  Object.freeze({
    type: "css",
    output: "ptb-ecrans.css",
    files: Object.freeze([
      "salons.css",
      "shared-footer-v1.css",
      "avatar-system-v2.css",
      "admin-v1.css",
      "admin-extra-v1.css",
      "inbox-v1.css",
      "ui-runtime-v1.css"
    ])
  }),
  Object.freeze({
    type: "css",
    output: "ptb-partie.css",
    files: Object.freeze([
      "wallet.css",
      "partie.css",
      "private-lobby.css",
      "reward-chests.css",
      "bandeaux.css",
      "bombe.css",
      "private-lobby-v4.css",
      "public-search-v1.css",
      "category-pick-v3.css",
      "letter-wheel-v2.css",
      "round-intro-v2.css",
      "answer-screen-v2.css",
      "results-screen-v2.css",
      "final-screen-v2.css",
      "validation-screen-v2.css",
      "waiting-screen-v2.css",
      "game-exit-modal.css"
    ])
  }),
  Object.freeze({
    type: "js",
    output: "ptb-core.js",
    files: Object.freeze([
      "account-v1.js",
      "account-settings-v1.js",
      "avatar-system-v1.js",
      "inventory-client.js",
      "progression-client.js",
      "reward-chests-client.js",
      "icon-theme-v1.js",
      "home-screen-v1.js",
      "quests-client.js",
      "profile-module-v1.js",
      "amis.js",
      "economy-client.js",
      "shop-screen-v2.js"
    ])
  }),
  Object.freeze({
    type: "js",
    output: "ptb-interface.js",
    files: Object.freeze([
      "private-lobby-v4.js",
      "public-search-v1.js",
      "salons.js",
      "admin-v1.js",
      "admin-extra-v1.js",
      "inbox-v1.js",
      "ui-runtime-v1.js"
    ])
  }),
  Object.freeze({
    type: "js",
    output: "ptb-partie.js",
    files: Object.freeze([
      "partie.js",
      "wallet-client.js",
      "bombe.js"
    ])
  })
]);

const GENERATED_OUTPUTS = Object.freeze(BUNDLES.map(bundle => bundle.output));

const REQUIRED_SOURCE_ASSETS = Object.freeze([
  "mobile-runtime.js",
  "app.js",
  ...BUNDLES.flatMap(bundle => bundle.files)
]);

module.exports = { BUNDLES, GENERATED_OUTPUTS, REQUIRED_SOURCE_ASSETS };
