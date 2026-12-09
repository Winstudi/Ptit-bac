"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = __dirname;
const { section, sections, OWNERS } = require("./source-sections.cjs");
// Lit un fichier, ou la section d’un ancien module regroupé (salons.js, partie.js…).
const read = name => section(name);
const exists = name => fs.existsSync(path.join(root, name));

test("le runtime mobile est chargé avant le noyau client", () => {
  const html = read("index.html");
  const runtime = html.indexOf('/mobile-runtime.js');
  const app = html.indexOf('/app.js');

  assert.ok(runtime >= 0, "mobile-runtime.js absent de index.html");
  assert.ok(app >= 0, "app.js absent de index.html");
  assert.ok(runtime < app, "mobile-runtime.js doit être chargé avant app.js");
});

test("le profil n'utilise plus deux scripts concurrents", () => {
  const html = read("index.html");

  assert.match(html, /\/profile-module-v1\.js/);
  assert.doesNotMatch(html, /\/profile-screen-v2\.js/);
  assert.doesNotMatch(html, /\/profile-redesign-v1\.js/);

  const publicFiles = JSON.parse(read("public-files.json"));
  assert.ok(publicFiles.includes("/profile-module-v1.js"));
  assert.ok(!publicFiles.includes("/profile-screen-v2.js"));
  assert.ok(!publicFiles.includes("/profile-redesign-v1.js"));

  assert.equal(exists("profile-screen-v2.js"), false);
  assert.equal(exists("profile-redesign-v1.js"), false);
});

test("le bundle cœur référence uniquement le profil canonique", () => {
  const { BUNDLES } = require("./frontend-assets.cjs");
  const jsFiles = BUNDLES
    .filter(bundle => bundle.type === "js")
    .flatMap(bundle => bundle.files);

  assert.equal(
    jsFiles.filter(file => file === "profile-module-v1.js").length,
    1
  );
  assert.ok(!jsFiles.includes("profile-screen-v2.js"));
  assert.ok(!jsFiles.includes("profile-redesign-v1.js"));
});

test("le module profil expose les points d'entrée attendus", () => {
  const source = read("profile-module-v1.js");

  assert.match(source, /window\.renderProfile\s*=\s*renderProfileModule/);
  assert.match(source, /window\.renderProfileEdit\s*=\s*openProfileAvatarPicker/);
  assert.match(source, /window\.openProfileAvatarPicker\s*=\s*openProfileAvatarPicker/);
  assert.doesNotMatch(source, /new MutationObserver\s*\(/);
});

test("les anciens patchs lobby, UI et avatar ont disparu du dépôt", () => {
  const html = read("index.html");
  const publicFiles = JSON.parse(read("public-files.json"));
  const { BUNDLES } = require("./frontend-assets.cjs");
  const assets = BUNDLES.flatMap(bundle => bundle.files);

  for (const legacy of [
    "ui-fixes-v3.js",
    "ui-fixes-v3.css",
    "lobby-polish-v1.js",
    "lobby-polish-v1.css",
    "avatar-fix-v2.css",
    "avatar-system-v1.css"
  ]) {
    assert.doesNotMatch(html, new RegExp(legacy.replace(".", "\\.")));
    assert.ok(!publicFiles.includes(`/${legacy}`));
    assert.ok(!assets.includes(legacy));
    assert.equal(exists(legacy), false, `${legacy} doit être supprimé du dépôt`);
  }
});

test("les anciens scripts de transformation ont disparu du dépôt", () => {
  for (const legacy of [
    "apply-e1-source-cleanup.cjs",
    "e2-shared-db-build.cjs",
    "e3-functional-fixes-build.cjs",
    "e4-render-events-build.cjs",
    "e5-socket-security-build.cjs"
  ]) {
    assert.equal(exists(legacy), false, `${legacy} doit être supprimé du dépôt`);
  }
});


test("le correctif de position des catégories est absorbé dans le CSS canonique", () => {
  const html = read("index.html");
  const publicFiles = JSON.parse(read("public-files.json"));
  const { BUNDLES } = require("./frontend-assets.cjs");
  const assets = BUNDLES.flatMap(bundle => bundle.files);
  const css = read("category-selection-v2.css");

  assert.equal(exists("category-position-fix-v1.css"), false);
  assert.doesNotMatch(html, /category-position-fix-v1\.css/);
  assert.ok(!publicFiles.includes("/category-position-fix-v1.css"));
  assert.ok(!assets.includes("category-position-fix-v1.css"));
  assert.match(css, /Sélection catégories V7/);
  assert.match(css, /Ancien correctif de position absorbé dans ce fichier canonique/);
});



test("les relances Quick ne dépendent plus de avatar-pages-fix-v1.js", () => {
  const html = read("index.html");
  const publicFiles = JSON.parse(read("public-files.json"));
  const { BUNDLES } = require("./frontend-assets.cjs");
  const jsFiles = BUNDLES.filter(bundle => bundle.type === "js").flatMap(bundle => bundle.files);
  const quick = read("quick-lobby-v1.js");

  assert.equal(exists("avatar-pages-fix-v1.js"), false);
  assert.doesNotMatch(html, /avatar-pages-fix-v1\.js/);
  assert.ok(!publicFiles.includes("/avatar-pages-fix-v1.js"));
  assert.ok(!jsFiles.includes("avatar-pages-fix-v1.js"));

  // Relances et validation de la partie rapide : rendues par les écrans
  // communs (plus de patch après rendu dans quick-lobby-v1.js).
  assert.doesNotMatch(quick, /game:rerollLetter|game:rerollCategories|game:confirmCategories|ptb-quick-reroll-restored/);
  assert.match(read("partie.js"), /class="pbw1-reroll"/);
  assert.doesNotMatch(read("partie.js"), /state\.mode !== "quick"\s*\?\s*`\s*<button\s*class="pbw1-reroll"/);
});


test("le salon Quick utilise les événements partagés au lieu d'un MutationObserver", () => {
  const source = read("quick-lobby-v1.js");

  assert.doesNotMatch(source, /new MutationObserver\s*\(/);
  assert.match(source, /ptitbac:screen-rendered/);
  assert.match(source, /socket\?\.on\?\.\("room:state", scheduleEnhance\)/);
});

test("les assets canoniques restants sont chargés une seule fois", () => {
  const html = read("index.html");
  const { BUNDLES } = require("./frontend-assets.cjs");
  const assets = BUNDLES.flatMap(bundle => bundle.files);

  for (const canonical of [
    "ui-runtime-v1.js",
    "ui-runtime-v1.css",
    "avatar-system-v2.css"
  ]) {
    assert.equal(
      assets.filter(file => file === canonical).length,
      1,
      `${canonical} doit apparaître exactement une fois dans les bundles`
    );
    assert.match(html, new RegExp(`/${canonical.replace(".", "\\.")}`));
  }
});

test("le lobby possède directement le compte à rebours ; plus de passage privé → public", () => {
  const html = read("index.html");
  const publicFiles = JSON.parse(read("public-files.json"));
  const { BUNDLES } = require("./frontend-assets.cjs");
  const assets = BUNDLES.flatMap(bundle => bundle.files);
  const source = read("lobby-screen-v4.js");
  const css = read("private-lobby.css");

  for (const legacy of ["lobby-runtime-v1.js", "lobby-runtime-v1.css"]) {
    assert.equal(exists(legacy), false, `${legacy} doit être supprimé du dépôt`);
    assert.doesNotMatch(html, new RegExp(legacy.replace(".", "\\.")));
    assert.ok(!publicFiles.includes(`/${legacy}`));
    assert.ok(!assets.includes(legacy));
  }

  assert.match(source, /typeof serverNowMs === "function"/);
  assert.match(source, /const remaining = deadline - lobbyNow\(\)/);
  assert.match(source, /"lobby:startCountdown"/);
  assert.doesNotMatch(source, /room:setMode|plModeToggle|changeRoomMode|roomModeToggleMarkup/);
  assert.doesNotMatch(read("private-lobby-v4.js"), /plModeToggle|toggleable/);
  assert.doesNotMatch(source, /stopImmediatePropagation/);
  assert.doesNotMatch(css, /plModeToggle|pl-mode-toggle|pl-public-mode/);
});

test("le runtime UI tolère une socket absente ou déconnectée", () => {
  const source = read("ui-runtime-v1.js");

  assert.match(source, /typeof socket === "undefined"/);
  assert.match(source, /!socket\?\.connected/);
  assert.match(source, /window\.PtitBacUiRuntime/);
});

test("le salon Quick référence une icône de difficulté réellement publiée", () => {
  const source = read("quick-lobby-v1.js");
  const publicFiles = JSON.parse(read("public-files.json"));

  assert.doesNotMatch(source, /\/difficulty-normal\.png/);
  // L'icône sert au salon commun (lobby V3 / lobby V4).
  assert.match(read("salons.js") + read("private-lobby-v4.js"), /difficulty\.png/);
  assert.ok(
    publicFiles.includes("/difficulty.png"),
    "difficulty.png doit rester publié dans public-files.json"
  );
  assert.equal(
    exists("difficulty.png"),
    true,
    "difficulty.png doit exister dans le dépôt"
  );
});

test("tous les fichiers frontend déclarés existent réellement", () => {
  const publicFiles = JSON.parse(read("public-files.json"));
  const { BUNDLES, REQUIRED_SOURCE_ASSETS } = require("./frontend-assets.cjs");

  for (const route of publicFiles) {
    assert.equal(
      typeof route === "string" && route.startsWith("/"),
      true,
      `route publique invalide: ${String(route)}`
    );

    const file = route.slice(1);
    if (!file) continue;

    assert.equal(
      exists(file),
      true,
      `${file} est déclaré dans public-files.json mais absent du dépôt`
    );
  }

  const bundleSources = BUNDLES.flatMap(bundle => bundle.files);
  const required = new Set([
    ...bundleSources,
    ...(Array.isArray(REQUIRED_SOURCE_ASSETS) ? REQUIRED_SOURCE_ASSETS : [])
  ]);

  for (const file of required) {
    assert.equal(
      exists(file),
      true,
      `${file} est requis par le build frontend mais absent du dépôt`
    );
  }

  assert.equal(
    exists("profile-module-v1.js"),
    true,
    "profile-module-v1.js doit rester présent sur main"
  );
});


test("un navigateur neuf ne crée pas de portefeuille avant le choix du joueur", () => {
  const app = read("app.js");
  const account = read("account-v1.js");

  assert.match(app, /const explicitGuest = localStorage\.getItem\("ptitbac_guest_mode"\) === "1"/);
  assert.match(app, /if \(!session\.walletToken && !explicitGuest\)/);
  assert.match(app, /ptitbac:wallet-ready/);
  assert.match(account, /initWallet\(finishGuest\)/);
  assert.match(account, /if \(socket\?\.connected\)/);
});

test("les données joueur sont isolées lors d'un changement de compte", () => {
  const account = read("account-v1.js");
  const inventory = read("inventory-client.js");
  const friends = read("friends-client.js");
  const profile = read("profile-module-v1.js");

  assert.match(account, /ptitbac:identity-changed/);
  assert.match(inventory, /ptitbac:identity-changed/);
  assert.match(inventory, /serverStateWalletToken/);
  assert.match(friends, /ptitbac:identity-changed/);
  assert.match(friends, /identityPayload\(\)\.walletToken !== token/);
  assert.match(profile, /auth:profileStats/);
  assert.match(profile, /inventory:equip/);
});


test("la sélection des catégories possède directement sa carte de joueur", () => {
  const html = read("index.html");
  const publicFiles = JSON.parse(read("public-files.json"));
  const { BUNDLES } = require("./frontend-assets.cjs");
  const jsFiles = BUNDLES.filter(bundle => bundle.type === "js").flatMap(bundle => bundle.files);
  const source = read("category-selection-v2.js");

  assert.doesNotMatch(html, /category-chooser-card-v1\.js/);
  assert.ok(!publicFiles.includes("/category-chooser-card-v1.js"));
  assert.ok(!jsFiles.includes("category-chooser-card-v1.js"));

  assert.match(source, /cat-existing-chooser/);
  assert.match(source, /PtitBacAvatars\?\.normalize/);
  assert.doesNotMatch(source, /originalRenderCategorySelection/);
  assert.doesNotMatch(source, /window\.avatarMarkup\s*=/);
  assert.doesNotMatch(source, /new MutationObserver\s*\(/);
});

test("le thème d'icônes ne patche plus le DOM après rendu", () => {
  const source = read("icon-theme-v1.js");
  const publicFiles = JSON.parse(read("public-files.json"));

  assert.doesNotMatch(source, /new MutationObserver\s*\(/);
  assert.doesNotMatch(source, /difficulty-easy\.png|difficulty-normal\.png|difficulty-hard\.png/);
  assert.match(source, /window\.PtitBacDifficultyIcon = DIFFICULTY_ICON/);
  assert.ok(publicFiles.includes("/difficulty.png"));

  for (const missing of ["home.png", "crown.png", "arrow-right.png"]) {
    assert.doesNotMatch(source, new RegExp(`\\"${missing.replace(".", "\\.")}\\"`));
  }
});

test("aucun nouveau script fix ou patch n'est chargé en production", () => {
  const { BUNDLES } = require("./frontend-assets.cjs");
  const jsFiles = BUNDLES.filter(bundle => bundle.type === "js").flatMap(bundle => bundle.files);
  const patchScripts = jsFiles.filter(file => /(?:^|[-_.])(fix|patch)(?:[-_.]|$)/i.test(file));

  assert.deepEqual(
    patchScripts,
    [],
    `les correctifs doivent être absorbés dans leur fichier propriétaire: ${patchScripts.join(", ")}`
  );
});

test("le runtime UI est le seul runtime frontend dédié restant", () => {
  const { BUNDLES } = require("./frontend-assets.cjs");
  const jsFiles = BUNDLES.filter(bundle => bundle.type === "js").flatMap(bundle => bundle.files);
  const runtimes = jsFiles.filter(file => /runtime/i.test(file)).sort();

  assert.deepEqual(runtimes, ["ui-runtime-v1.js"]);
});


test("le mode Quick n'est plus injecté par wallet-client", () => {
  const wallet = read("wallet-client.js");
  const quick = read("quick-lobby-v1.js");
  const css = read("wallet.css");

  assert.doesNotMatch(wallet, /const originalScreen\s*=\s*setScreen/);
  assert.doesNotMatch(wallet, /setScreen\s*=\s*function/);
  assert.doesNotMatch(wallet, /quickStatus/);
  assert.doesNotMatch(wallet, /socket\.on\("economy:update"/);
  assert.doesNotMatch(wallet, /socket\.on\("wallet:update"/);
  assert.doesNotMatch(wallet, /socket\.on\("quick:error"/);

  assert.match(quick, /function syncQuickModeClass\(\)/);
  assert.match(quick, /classList\.toggle\("ptb-quick-game", stateNow\(\)\?\.mode === "quick"\)/);

  assert.doesNotMatch(css, /#rerollCategoriesBtn/);
  assert.doesNotMatch(css, /#rerollLetterBtn/);
  assert.doesNotMatch(css, /#pbw1Reroll/);
  assert.doesNotMatch(css, /#quickStatus/);
});



test("les choix du lobby privé restent limités à 6, 8, 10 catégories et 120 secondes", () => {
  const source = read("lobby-screen-v4.js");

  assert.match(source, /const categoryCounts = \[6, 8, 10\]/);
  assert.match(source, /const durations = \[30, 60, 90, 120\]/);
  assert.doesNotMatch(source, /Math\.max\(6,\s*Math\.min\(10,\s*nextCategoryCount \+ dir\)\)/);
});


test("la phase round a un seul propriétaire et l'écran réponses n'écrase plus le renderer", () => {
  const order = sections("partie.js").map(item => item.name);
  const answer = read("answer-screen-v1.js");
  const intro = read("round-intro-v1.js");

  const answerOrder = order.indexOf("answer-screen-v1.js");
  const introOrder = order.indexOf("round-intro-v1.js");
  assert.ok(answerOrder >= 0 && introOrder >= 0 && answerOrder < introOrder,
    "answer-screen-v1.js doit précéder round-intro-v1.js dans partie.js");

  assert.match(answer, /window\.PtitBacAnswerScreen\s*=\s*Object\.freeze/);
  assert.doesNotMatch(answer, /originalRenderRound/);
  assert.doesNotMatch(answer, /window\.renderRound\s*=/);
  assert.doesNotMatch(answer, /renderRound\s*=\s*renderAnswerScreenV1/);

  assert.match(intro, /window\.PtitBacAnswerScreen\?\.render/);
  assert.match(intro, /window\.renderRound\s*=\s*renderRoundPhase/);
  assert.doesNotMatch(intro, /originalRenderRound/);
});


test("validation et scoreboard ne rappellent plus un ancien renderer de secours", () => {
  const validation = read("validation-screen-v1.js");
  const scoreboard = read("scoreboard-screen-v1.js");

  assert.doesNotMatch(validation, /originalRenderValidation/);
  assert.doesNotMatch(validation, /return\s+originalRenderValidation/);
  assert.match(validation, /window\.renderValidation\s*=/);

  assert.doesNotMatch(scoreboard, /const\s+fallback\s*=\s*window\.renderScoreboard/);
  assert.doesNotMatch(scoreboard, /return\s+fallback\?\.\(\)/);
  assert.match(scoreboard, /window\.renderScoreboard\s*=\s*render/);
});

test("ancien écran de salon (lobby-v5 / pl-private-v3) retiré : code et styles", () => {
  // Salon privé = composant commun (private-lobby-v4.js) ; partie publique =
  // public-search-v1.js. L'ancien rendu, son habillage et ses styles ont été retirés.
  const lobby = read("lobby-screen-v4.js");
  const runtime = fs.readFileSync(path.join(root, "ui-runtime-v1.js"), "utf8");
  const salonsAll = fs.readFileSync(path.join(root, "salons.js"), "utf8");
  for (const legacy of ["ensurePrivateLobbyV2Styles", "lobbySettingsOverlay", "lobbyInviteOverlay", "data-lobby-inline-step"]) {
    assert.doesNotMatch(lobby, new RegExp(legacy), legacy);
  }
  assert.doesNotMatch(salonsAll, /salon privé : habillage|salon rapide : compte à rebours/);
  assert.doesNotMatch(runtime, /lobby-v5|pl-private-v3|pl-quick-v3|pl-public-mode|decoratePrivateLobbyV3|ensurePublicMatchesPrivateStyles/);
  for (const file of ["private-lobby.css", "salons.css", "bandeaux.css", "style.css", "partie.css"]) {
    const css = read(file);
    assert.doesNotMatch(css, /main\.lobby-v5\b|\.lobby-v5[\s.{:\[]|pl-private-v3|pl-quick-v3|pl-public-mode|\.lobby-screen\b/, file);
  }
  // Ce qui reste utilisé par le salon actuel : fiche joueur et 3-2-1.
  assert.match(lobby, /lobby-v5-profile-backdrop pl-profile-v2-backdrop/);
  assert.match(read("private-lobby.css"), /\.lobby-start-countdown-card/);
  // Vocal et chat du salon actuel toujours branchés.
  for (const id of ["plVoiceMic", "plVoiceHeadphones", "plVoiceSettings", "plRoomChatOpen"]) {
    assert.match(runtime, new RegExp(`closest\\?\\.\\("#${id}"\\)`), id);
  }
});

test("le patch CSS avatar-pages a été absorbé par ses propriétaires", () => {
  const html = read("index.html");
  const publicFiles = JSON.parse(read("public-files.json"));
  const { BUNDLES } = require("./frontend-assets.cjs");
  const cssFiles = BUNDLES
    .filter(bundle => bundle.type === "css")
    .flatMap(bundle => bundle.files);
  const cosmetics = read("avatar-system-v2.css");
  const quick = read("quick-lobby-v1.css");

  assert.doesNotMatch(html, /avatar-pages-fix-v1\.css/);
  assert.ok(!publicFiles.includes("/avatar-pages-fix-v1.css"));
  assert.ok(!cssFiles.includes("avatar-pages-fix-v1.css"));
  assert.equal(exists("avatar-pages-fix-v1.css"), false,
    "avatar-pages-fix-v1.css doit être supprimé du dépôt après migration");

  for (const selector of [
    "ptb-base-avatar",
    "inventory-v2-page",
    "inventory-v2-avatar-grid",
    "inventory-v2-frame-grid",
    "ptb-equipped-frame-overlay"
  ]) {
    assert.match(cosmetics, new RegExp(selector));
  }

  assert.doesNotMatch(quick, /\.ptb-quick-reroll-restored|\.quick-lobby-v1 /);
});

test("aucun CSS de correctif tardif nommé fix ou patch n'est chargé en production", () => {
  const { BUNDLES } = require("./frontend-assets.cjs");
  const cssFiles = BUNDLES
    .filter(bundle => bundle.type === "css")
    .flatMap(bundle => bundle.files);
  const lateFixes = cssFiles.filter(file =>
    /(?:^|[-_.])(fix|patch)(?:[-_.]|$)/i.test(file)
  );

  assert.deepEqual(lateFixes, [],
    `les styles correctifs doivent être absorbés: ${lateFixes.join(", ")}`);
});


test("les modules regroupés remplacent les anciens fichiers séparés", () => {
  const html = read("index.html");
  const publicFiles = JSON.parse(read("public-files.json"));
  const { BUNDLES } = require("./frontend-assets.cjs");
  const assets = BUNDLES.flatMap(bundle => bundle.files);

  for (const file of ["salons.js", "partie.js", "amis.js", "salons.css", "partie.css", "amis.css", "profil.css", "bandeaux.css"]) {
    assert.equal(exists(file), true, `${file} doit exister`);
    assert.match(html, new RegExp(`/${file.replace(".", "\\.")}\\?v=`), `${file} absent de index.html`);
    assert.ok(publicFiles.includes(`/${file}`), `${file} absent de public-files.json`);
    assert.equal(assets.filter(asset => asset === file).length, 1, `${file} doit être dans un seul bundle`);
  }

  for (const [legacy, owner] of Object.entries(OWNERS)) {
    assert.equal(exists(legacy), false, `${legacy} est regroupé dans ${owner} et doit être supprimé`);
    assert.doesNotMatch(html, new RegExp(`/${legacy.replace(".", "\\.")}`));
    assert.ok(!publicFiles.includes(`/${legacy}`));
    assert.doesNotThrow(() => section(legacy), `${legacy} introuvable dans ${owner}`);
  }
});

test("index.html ne contient plus de script ni de style en ligne", () => {
  const html = read("index.html");
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  assert.doesNotMatch(html, /<style\b/);
  assert.ok(Buffer.byteLength(html) < 8 * 1024, "index.html doit rester léger");
});

test("les en-têtes de partie n'ont plus d'observateur individuel", () => {
  const headers = sections("partie.js").find(item => item.name === "en-têtes des écrans de partie");
  assert.ok(headers, "module des en-têtes absent de partie.js");
  assert.doesNotMatch(headers.content, /new MutationObserver\s*\(/);
  assert.match(headers.content, /ptitbac:dom-updated/);
  assert.match(headers.content, /ptitbac:screen-rendered/);
  assert.equal((read("partie.js").match(/new MutationObserver\s*\(/g) || []).length, 1,
    "seul l'écran réponses garde un observateur (nettoyage du clavier mobile)");
});

test("une phase inconnue n'entraîne pas de boucle render() ↔ renderHome()", () => {
  const app = read("app.js");
  const body = app.match(/function render\(\) \{([\s\S]*?)\n\}/)?.[1] || "";
  assert.match(body, /switch \(session\.state\.phase\)/);
  assert.doesNotMatch(body, /default:\s*return renderHome\(\)/);
});

test("mode Bombe : pas de couronne sur les cartes, bombe stable, mèche animée, flèche liée aux joueurs", () => {
  const js = read("bombe.js");
  const css = read("bombe.css");
  assert.doesNotMatch(js, /pbb-crown/);
  assert.doesNotMatch(css, /pbb-wobble/);
  assert.match(css, /\.pbb-bomb \{[\s\S]*?animation: pbb-glow/);
  assert.match(js, /class="pbb-fuse"/);
  assert.match(css, /@keyframes pbb-spark/);
  // La flèche tourne vers l'angle réel du siège du porteur.
  assert.match(js, /nextArrowTurn\(seatAngle\(holderIndex, count\)\)/);
  assert.match(js, /data-pbb-coins/);
  assert.match(js, /data-pbb-gems/);
});

test("mode Bombe : anneau sur le vrai chronomètre et explosion jouée une seule fois", () => {
  const js = read("bombe.js");
  const server = read("bomb-mode.js");
  // Heure réelle d'explosion transmise, sauf si l'hôte a masqué le timer.
  assert.match(server, /fuseEndsAt: room\.phase === "playing" && room\.holderId && room\.settings\.showTimer \? room\.fuseEndsAt : 0/);
  assert.match(server, /fuseLit: room\.phase === "playing"/);
  assert.match(js, /state\.fuseEndsAt - \(Date\.now\(\) \+ clockOffset\)/);
  assert.match(js, /blastKey !== lastBlastKey/);
  assert.match(js, /pbb-out-tag/);
  assert.doesNotMatch(read("bombe.css"), /pbb-wobble|\.pbb-bomb[^{]*\{[^}]*rotate/);
});

test("mode Bombe : décor continu entre les tours, fumée d'explosion, flèche près de la bombe", () => {
  const js = read("bombe.js");
  const css = read("bombe.css");
  // Les animations décoratives sont calées sur une horloge commune.
  assert.match(js, /--deco-t:\$\{decoClock\(\)\}/);
  for (const rule of [".pbb-deco-spin {", ".pbb-deco-inner {", ".pbb-deco-dots circle {"]) {
    const block = css.slice(css.indexOf(rule), css.indexOf("}", css.indexOf(rule)));
    assert.match(block, /animation-delay: calc\(/, `${rule} doit suivre l'horloge commune`);
  }
  assert.match(js, /class="pbb-smoke"/);
  assert.match(css, /@keyframes pbb-smoke/);
  assert.match(css, /\.pbb-arrow \{[\s\S]*?top: 21\.5%;[\s\S]*?width: 15%;/);
});

test("accueil V4 : vies uniques, niveau dans le profil, progression des niveaux", () => {
  const home = fs.readFileSync(path.join(root, "home-screen-v1.js"), "utf8");
  const css = fs.readFileSync(path.join(root, "home-mobile.css"), "utf8");

  // Le compteur de vies de l'en-tête est la seule référence : pas de doublon
  // sous les cartes de modes, ni de réserve propre au mode Bombe.
  assert.match(home, /id="homePlaqueLives"/);
  assert.doesNotMatch(home, /vie\(s\) restante\(s\)/);

  // Niveau + barre XP regroupés dans le bouton profil, sans calque invisible.
  assert.match(home, /class="hm-profile-copy">[\s\S]*?class="hm-level"[\s\S]*?class="ptb-home-xp-bar"/);
  assert.doesNotMatch(home, /homeLevelsOpen/);

  // La voie des trophées est remplacée par la progression des niveaux,
  // alimentée par la même source que le badge / la barre XP de l'en-tête.
  assert.doesNotMatch(home, /hm-trophies|La voie des trophées/);
  assert.match(home, /Progression des niveaux/);
  assert.match(home, /function levelsCardMarkup\(progress\)/);
  assert.match(home, /levelsCardMarkup\(progress\)[\s\S]*PtitBacProgression\?\.state/);

  // La carte Bombe réutilise la bombe du gameplay (image + mèche de bombe.css).
  assert.match(home, /class="pbb-bomb" src="\/bombe-bomb\.png"/);
  assert.match(home, /class="pbb-fuse"/);
  assert.doesNotMatch(home, /hmBombBody|hm-bomb-icon/);

  // Actions réelles conservées.
  for (const id of ["homePlaqueQuick", "homeBomb", "homePlaqueCreate", "homePlaqueCode", "homePlaqueJoin",
    "homeQuests", "homePlaqueShop", "homeInfo", "homeFriends", "homeInventory", "homeMenuButton", "homeLevelsCard"]) {
    assert.match(home, new RegExp(`(id=|side\\()"${id}"`), id);
  }
  assert.match(home, /class="hm-mode hm-coming" type="button" disabled/);

  // Feuille propre : plus d'empilement de correctifs !important.
  assert.ok((css.match(/!important/g) || []).length < 20, "trop de !important dans home-mobile.css");
});


test("salon privé V4 : composant commun Classique / Bombe", () => {
  const lobby = fs.readFileSync(path.join(root, "private-lobby-v4.js"), "utf8");
  const salons = read("lobby-screen-v4.js");
  const bomb = read("bombe.js");

  // Un seul composant, deux configurations.
  assert.match(lobby, /window\.PtitBacPrivateLobby = Object\.freeze/);
  assert.match(salons, /PtitBacPrivateLobby\.markup\(classicPrivateConfig\(state, user\)\)/);
  assert.match(bomb, /lobby\.markup\(cfg\)/);
  // Salon privé : toujours le composant commun ; partie publique : écran de recherche.
  assert.match(salons, /function privateMarkup\(state, user\) \{\s*return window\.PtitBacPrivateLobby\.markup\(classicPrivateConfig\(state, user\)\);/);
  assert.match(salons, /if \(state\.mode === "quick"\) return renderClassicPublicSearch\(state, user\);/);

  // Paramètres propres à chaque mode, jamais mélangés.
  for (const key of ["rounds", "categoryCount", "duration", "categoryDifficulty"]) assert.match(salons, new RegExp(`key: "${key}"`));
  for (const key of ["lives", "fuseSeconds", "showTimer", "difficulty"]) assert.match(bomb, new RegExp(`key: "${key}"`));
  assert.doesNotMatch(bomb, /key: "rounds"/);
  assert.doesNotMatch(salons, /key: "lives"/);

  // Vocal / chat : mêmes identifiants pilotés par ui-runtime-v1.js.
  for (const id of ["plVoiceMic", "plVoiceHeadphones", "plVoiceSettings", "plRoomChatOpen"]) {
    assert.match(lobby, new RegExp(`id="${id}"`));
  }
  assert.match(lobby, /class="pl-voice-status"/);
  assert.match(bomb, /commsContext/);
});

test("recherche publique V1 : composant commun, chat écrit sans vocal, paramètres en lecture seule", () => {
  const search = fs.readFileSync(path.join(root, "public-search-v1.js"), "utf8");
  const salons = read("lobby-screen-v4.js");
  const bomb = read("bombe.js");

  assert.match(search, /window\.PtitBacPublicSearch = Object\.freeze/);
  assert.match(salons, /if \(state\.mode === "quick"\) return renderClassicPublicSearch\(state, user\);/);
  assert.match(bomb, /search\.markup\(cfg\)/);

  // Mise à jour en place (pas de rendu complet à chaque arrivée).
  assert.match(salons, /search\.isMounted\("classic", state\.code\)/);
  assert.match(bomb, /search\.isMounted\("bomb", state\.code\)/);

  // Chat écrit réel, aucun vocal.
  assert.match(search, /room:chat:send/);
  assert.match(search, /room:chat:history/);
  assert.doesNotMatch(search, /plVoiceMic|plVoiceHeadphones|room:voice/);

  // Lecture seule : aucun bouton de modification.
  assert.doesNotMatch(search, /data-plv4-step|data-plv4-toggle/);
  for (const key of ["rounds", "categoryCount", "duration", "categoryDifficulty"]) assert.match(salons, new RegExp(`key: "${key}", label`));
  for (const key of ["lives", "fuse", "showTimer", "difficulty"]) assert.match(bomb, new RegExp(`key: "${key}", label`));

  // Classique : lettres, pas de bombe.
  assert.match(search, /cfg\.variant === "bomb" \? bombArt\(\) : lettersArt\(\)/);
});

test("choix des catégories V3 : même logique (événements serveur), nouveau rendu", () => {
  const salons = read("category-selection-v2.js");
  // Actions réservées au joueur désigné, validées côté serveur.
  assert.match(salons, /const host = !!user && user\.id === state\.categoryChooserPlayerId/);
  assert.match(salons, /"game:rerollCategories"/);
  assert.match(salons, /"game:confirmCategories"/);
  assert.match(salons, /requestId/, "clé anti double débit");
  // Nouveau rendu : étapes, joueur désigné, relance à prix réel.
  assert.match(salons, /class="screen catv3/);
  assert.match(salons, /<b>1<\/b><span>Catégories<\/span>[\s\S]*<b>2<\/b><span>Lettre<\/span>[\s\S]*<b>3<\/b><span>Manche<\/span>/);
  assert.match(salons, /de décider !/);
  assert.match(salons, /Il te manque \$\{missingCoins\} pièce/);
  assert.match(salons, /\$\{categoryRerollCost\}/);
  // Points d'accroche conservés.
  assert.match(salons, /cat-existing-chooser-avatar/);
  assert.match(fs.readFileSync(path.join(root, "app.js"), "utf8"), /matches\("\.catv3,/);
});

test("tirage de la lettre V2 : habillage seul, roue et relance payante conservées", () => {
  const partie = read("partie.js");
  // Même roue : identifiants, événements serveur et clé anti double débit.
  for (const id of ["pbw1Wheel", "pbw1Center", "pbw1CenterLetter", "pbw1Launch", "pbw1Reroll", "pbw1Confirm", "pbw1Actions"]) {
    assert.match(partie, new RegExp(`id="${id}"`));
  }
  assert.match(partie, /"game:spinLetter"/);
  assert.match(partie, /"game:rerollLetter"/);
  assert.match(partie, /"game:confirmLetter"/);
  // Nouveau rendu.
  assert.match(partie, /pbw1-screen letter-prototype lw2/);
  assert.match(partie, /Tirage de la lettre/);
  assert.match(partie, /<li class="is-done"><b>1<i[^>]*>✓<\/i><\/b><span>Catégories<\/span>/);
  assert.match(partie, /lw2-cost-note/);
  assert.match(partie, /pour relancer la roue/);
  // Feuille chargée et publiée.
  assert.match(read("index.html"), /letter-wheel-v2\.css\?v=/);
  assert.match(read("frontend-assets.cjs"), /"letter-wheel-v2\.css"/);
  assert.match(read("public-files.json"), /"\/letter-wheel-v2\.css"/);
  const css = read("letter-wheel-v2.css");
  assert.match(css, /main\.pbw1-screen\.lw2/);
  assert.doesNotMatch(css, /pointer-events:\s*none[^}]*pbw1-(reroll|confirm)/);
});

test("préparation de manche V2 : habillage seul, données et compte à rebours conservés", () => {
  const intro = read("round-intro-v1.js");
  // Même compte à rebours et même passage à l'écran des réponses.
  assert.match(intro, /const INTRO_MS = 5000;/);
  assert.match(intro, /id="priCountdown"/);
  assert.match(intro, /class="pri-countdown-ring/);
  assert.match(intro, /--pri-progress/);
  assert.match(intro, /id="priExit"/);
  assert.match(intro, /gameExitModal\(state, me\(\), "pri-exit"\)/);
  // Données dynamiques, aucune valeur figée.
  assert.match(intro, /Manche \$\{roundNumber\}\/\$\{totalRounds\}/);
  assert.match(intro, /\$\{escape\(letter\)\}/);
  assert.match(intro, /\$\{categories\.length\}/);
  assert.match(intro, /\$\{duration\}/);
  assert.match(intro, /categories\.map\(\(category, index\)/);
  // Nouveau rendu.
  assert.match(intro, /class="pri-screen recap-screen rp2"/);
  assert.match(intro, /<span>À vous de jouer<\/span>/);
  assert.match(intro, /Prépare-toi !/);
  assert.match(intro, /Les catégories de cette manche/);
  assert.match(read("index.html"), /round-intro-v2\.css\?v=/);
  assert.match(read("frontend-assets.cjs"), /"round-intro-v2\.css"/);
  assert.match(read("public-files.json"), /"\/round-intro-v2\.css"/);
});

test("nettoyage phase 1 : le code mort retiré ne revient pas, ses voisins restent", () => {
  const source = name => fs.readFileSync(path.join(root, name), "utf8");
  // Déclaration de fonction ou de constante, quels que soient les espaces.
  const declares = (code, name) =>
    new RegExp(`\\bfunction\\s+${name}\\s*\\(|\\b(?:const|let|var)\\s+${name}\\s*=`).test(code);

  const app = source("app.js");
  const removed = [
    "GAME_COST", "PROFILE_ICONS", "LETTER_WHEEL", "canAffordGame",
    "renderCoins", "renderCategoriesInfo", "renderHowTo", "renderNameForm", "renderJoinForm",
    "walletBadge", "gameCoin", "formatDuration", "openLobbySettingPopover", "rankedPlayers"
  ];
  for (const name of removed) {
    assert.equal(declares(app, name), false, `app.js déclare encore ${name}`);
  }
  // Fonctions voisines conservées : toujours déclarées dans app.js.
  for (const name of ["renderShop", "renderHome", "render", "renderLobby", "renderScoreboard", "difficultyLabel", "statIcon"]) {
    assert.equal(declares(app, name), true, `app.js ne déclare plus ${name}`);
  }

  assert.equal(declares(source("reward-chests-service.js"), "itemBucket"), false);

  const authHook = require("./auth-hook.js");
  assert.equal(typeof authHook, "function", "auth-hook.js doit toujours exporter son installateur");
  assert.equal(authHook.normalizeAccountEmail, undefined);
  // La normalisation des e-mails est désormais centralisée (identity-validators.js).
  assert.equal(declares(source("auth-hook.js"), "normalizeAccountEmail"), false);
  assert.match(source("auth-hook.js"), /normalizeEmail[^\n]*require\("\.\/identity-validators\.js"\)/);
});
