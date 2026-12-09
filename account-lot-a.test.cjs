"use strict";

// Refonte du compte — lot A : sécurisation de l'existant.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const T = c => c.repeat(48);

/* ------------------------------------------------------------------ */
/* Validations centralisées                                              */

test("une seule définition des validations d'identité", () => {
  const v = require("./identity-validators.js");
  assert.equal(v.validWalletToken(" " + "A".repeat(48) + " "), "a".repeat(48));
  assert.equal(v.validWalletToken("x".repeat(48)), "");
  assert.equal(v.validSessionToken("f".repeat(64)), true);
  assert.equal(v.normalizeEmail("  Ju@Exemple.FR "), "ju@exemple.fr");
  assert.equal(v.validFriendCode("12345"), "12345");
  assert.equal(v.validFriendCode("1234"), "");
  for (const file of ["admin-hook.js", "auth-hook.js", "friends-hook.js", "inventory-service.js", "level-rewards-service.js",
    "player-report-hook.js", "progression-service.js", "quests-service.js", "shop-service.js", "socket-security.js", "session-access.js", "bomb-mode.js"]) {
    const source = read(file);
    assert.doesNotMatch(source, /function (?:validWalletToken|walletToken)\(value\)/, `${file} recopie encore la validation`);
    assert.match(source, /require\("\.\/identity-validators\.js"\)/, `${file} n'utilise pas le module commun`);
  }
  // "use strict" reste la première instruction de chaque fichier modifié.
  for (const file of ["friends-hook.js", "bomb-mode.js", "server.js", "socket-security.js"]) {
    const code = read(file).replace(/^\s*(?:\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)\s*/g, "");
    assert.match(code, /^"use strict";/, `${file} : "use strict" doit rester en tête`);
  }
});

test("pseudo de profil : 2 à 16 caractères, noms réservés refusés", () => {
  const { profileNameProblem, profileName } = require("./identity-validators.js");
  assert.equal(profileNameProblem("Ju"), "");
  assert.match(profileNameProblem("J"), /au moins 2/);
  assert.match(profileNameProblem("Admin"), /réservé/);
  assert.match(profileNameProblem("Modérateur"), /réservé/);
  assert.match(profileNameProblem("P'tit Bac"), /réservé/);
  assert.equal(profileNameProblem("Modou"), "");
  assert.equal(profileName("  Léa   la best  "), "Léa la best");
  assert.match(read("admin-hook.js"), /profileNameProblem\(name\)/, "le renommage applique la même règle");
  assert.match(read("account-auth.js"), /profileNameProblem\(cleanUsername\)/, "le profil de compte applique la même règle");
});

/* ------------------------------------------------------------------ */
/* Sessions : cache et révocation                                        */

test("la session est vérifiée une fois puis gardée 30 s en cache, sauf révocation", async () => {
  const { createSessionAccess, invalidateWallet } = require("./session-access.js");
  let clock = 1_000_000;
  let queries = 0;
  let rows = [{ user_id: "u1", wallet_token: T("c"), is_admin: false }];
  const access = createSessionAccess({ now: () => clock, getPool: () => ({ query: async () => { queries++; return { rows }; } }) });
  const socket = { data: {} };
  assert.equal(await access.authenticate(socket, "d".repeat(64)), true);
  assert.equal(queries, 1);
  for (let i = 0; i < 50; i++) assert.equal(await access.authorize(socket, "bomb:typing", {}), true);
  assert.equal(queries, 1, "aucune requête pendant 30 s");
  clock += 30_001;
  assert.equal(await access.authorize(socket, "bomb:typing", {}), true);
  assert.equal(queries, 2, "nouvelle vérification après 30 s");
  rows = [];
  invalidateWallet(T("c"), clock);
  assert.equal(await access.authorize(socket, "bomb:typing", {}), false, "révocation immédiate");
});

test("un invité ne peut jamais utiliser le portefeuille d'un compte, même en cache", async () => {
  const { createSessionAccess } = require("./session-access.js");
  const access = createSessionAccess({ getPool: () => ({ query: async () => ({ rows: [{ has_account: true }] }) }) });
  assert.equal(await access.authorize({ data: {} }, "inventory:get", { walletToken: T("e") }), false);
});

/* ------------------------------------------------------------------ */
/* Codes explicites : le client ne déconnecte que sur un vrai refus       */

test("la reprise de session renvoie un code explicite", async () => {
  const { createAccountAuthService } = require("./account-auth.js");
  let rows = [];
  const pool = { query: async () => ({ rows, rowCount: rows.length }) };
  const service = createAccountAuthService({ getPool: () => pool, ensureDatabaseSchema: async () => {} });
  assert.equal((await service.resume({ sessionToken: "bad" })).code, "session_expired");
  assert.equal((await service.resume({ sessionToken: "a".repeat(64) })).code, "session_expired");
  rows = [{ admin_banned: true }];
  assert.equal((await service.resume({ sessionToken: "a".repeat(64) })).code, "account_suspended");
  assert.match(read("auth-hook.js"), /code:"service_unavailable"/);
});

test("le client garde sa session sur une erreur réseau ou un service indisponible", () => {
  const client = read("account-v1.js");
  const resume = client.slice(client.indexOf("async function resumeAccount()"), client.indexOf("function enhanceHome()"));
  assert.match(client, /SESSION_END_CODES = new Set\(\["session_expired", "session_revoked", "account_suspended"\]\)/);
  // La session n'est retirée que dans la branche des refus explicites.
  const removals = [...resume.matchAll(/localStorage\.removeItem\(ACCOUNT_SESSION_KEY\)/g)].length;
  assert.equal(removals, 1);
  assert.match(resume, /SESSION_END_CODES\.has\(result\.code\)\) \{\s*resumeAttempts = 0;\s*localStorage\.removeItem\(ACCOUNT_SESSION_KEY\)/);
  assert.match(resume, /scheduleResumeRetry\(\);/);
  // Refus temporaire à la poignée de main : nouvelle tentative au lieu d'un blocage.
  assert.match(client, /socket\.active === false/);
});

/* ------------------------------------------------------------------ */
/* Connexion : limite par e-mail visé                                    */

test("8 échecs de connexion bloquent ce seul e-mail 15 min, un succès remet à zéro", () => {
  const { createLoginGuard } = require("./auth-hook.js");
  let clock = 0;
  const guard = createLoginGuard({ now: () => clock });
  for (let i = 0; i < 7; i++) guard.failure("a@b.fr");
  assert.equal(guard.blockedFor("a@b.fr"), 0);
  guard.failure("a@b.fr");
  assert.ok(guard.blockedFor("a@b.fr") > 0);
  assert.equal(guard.blockedFor("autre@b.fr"), 0, "les autres comptes ne sont pas touchés");
  clock += 15 * 60_000 + 1;
  assert.equal(guard.blockedFor("a@b.fr"), 0);
  guard.failure("c@b.fr"); guard.success("c@b.fr");
  assert.equal(guard.blockedFor("c@b.fr"), 0);
});

/* ------------------------------------------------------------------ */
/* Adresse IP derrière le proxy                                          */

test("source d'adresse IP configurable, faux en-tête impossible à imposer en mode socket", () => {
  const { clientIp, truncateIp } = require("./identity-client-ip.js");
  const req = { address: "10.0.0.9", headers: { "x-forwarded-for": "6.6.6.6, 82.64.1.10", "cf-connecting-ip": "82.64.1.10" } };
  assert.equal(clientIp(req, {}), "10.0.0.9", "sans réglage : adresse de la connexion");
  assert.equal(clientIp(req, { PTITBAC_TRUST_PROXY_HOPS: "1" }), "82.64.1.10", "ancien réglage conservé");
  assert.equal(clientIp(req, { PTITBAC_CLIENT_IP_SOURCE: "xff-last" }), "82.64.1.10");
  assert.equal(clientIp(req, { PTITBAC_CLIENT_IP_SOURCE: "xff-first" }), "6.6.6.6");
  assert.equal(clientIp(req, { PTITBAC_CLIENT_IP_SOURCE: "cf-connecting-ip" }), "82.64.1.10");
  assert.equal(clientIp({ address: "10.0.0.9", headers: {} }, { PTITBAC_CLIENT_IP_SOURCE: "cf-connecting-ip" }), "10.0.0.9", "en-tête absent : repli");
  assert.equal(truncateIp("82.64.1.10"), "82.64.1.x");
  // Sur Render (variable RENDER), CF-Connecting-IP est la source par défaut :
  // un faux X-Forwarded-For envoyé par le client ne change rien.
  assert.equal(clientIp(req, { RENDER: "true" }), "82.64.1.10");
  assert.equal(clientIp({ address: "10.0.0.9", headers: { "x-forwarded-for": "6.6.6.6, 82.64.1.10" } }, { RENDER: "true" }), "10.0.0.9");
  const security = read("socket-security.js");
  assert.match(security, /function clientNetworkKey\(socket\) \{\s*const ip = clientIp\(/);
});

/* ------------------------------------------------------------------ */
/* Bombe : reconnexion, présence, pseudo officiel                        */

function bombHarness(options = {}) {
  const { createBombMode } = require("./bomb-mode.js");
  const io = new EventEmitter();
  io.to = () => ({ emit: () => {} });
  io.sockets = { sockets: new Map() };
  createBombMode(io, { validateAnswer: async () => ({ valid: true }), setTimer: () => 0, clearTimer: () => {}, ...options });
  let n = 0;
  return function connect() {
    const socket = new EventEmitter();
    socket.id = `s${++n}`;
    socket.data = {};
    socket.connected = true;
    socket.join = () => {};
    socket.leave = () => {};
    socket.to = () => ({ emit: () => {} });
    const sent = [];
    const emitLocal = socket.emit.bind(socket);
    socket.emit = (event, ...args) => { if (typeof args.at(-1) === "function" || io.listenerCount(event) === 0 && socket.listenerCount(event)) return emitLocal(event, ...args); sent.push(event); return true; };
    socket.sent = sent;
    io.sockets.sockets.set(socket.id, socket);
    io.emit("connection", socket);
    socket.call = (event, payload) => new Promise(resolve => emitLocal(event, payload, resolve));
    return socket;
  };
}

test("bomb:reconnect exige le portefeuille du siège ; l'ancien appareil est prévenu", async () => {
  const connect = bombHarness();
  const alice = connect(), mallory = connect(), aliceTwo = connect();
  const a = await alice.call("bomb:create", { name: "Alice", walletToken: T("a") });
  assert.equal((await mallory.call("bomb:reconnect", { code: a.code, playerId: a.playerId })).ok, false, "sans portefeuille");
  assert.equal((await mallory.call("bomb:reconnect", { code: a.code, playerId: a.playerId, walletToken: T("b") })).code, "not_owner");
  const resumed = await aliceTwo.call("bomb:reconnect", { code: a.code, playerId: a.playerId, walletToken: T("a") });
  assert.equal(resumed.ok, true, "reprise depuis un autre appareil du même joueur");
  assert.ok(alice.sent.includes("game:takenOver"), "l'ancien appareil est prévenu");
});

test("un portefeuille n'a qu'un siège Bombe : pas de double siège, pas de deuxième salon", async () => {
  const connect = bombHarness();
  const host = connect(), phone = connect(), laptop = connect();
  const room = await host.call("bomb:create", { name: "Hôte", walletToken: T("1") });
  const first = await phone.call("bomb:join", { code: room.code, name: "Ju", walletToken: T("2") });
  assert.equal(first.ok, true);
  const second = await laptop.call("bomb:join", { code: room.code, name: "Ju", walletToken: T("2") });
  assert.equal(second.ok, false, "même joueur, deuxième appareil, même salon");
  assert.equal(second.code, "game_active");
  const other = await laptop.call("bomb:create", { name: "Ju", walletToken: T("2") });
  assert.equal(other.ok, false, "même joueur, deuxième salon");
  // Appareil fermé dans le salon d'attente : le siège orphelin est libéré.
  phone.connected = false;
  phone.emit("disconnect");
  const again = await laptop.call("bomb:create", { name: "Ju", walletToken: T("2") });
  assert.equal(again.ok, true, "siège orphelin en salon d'attente libéré");
});

test("Bombe : le pseudo officiel remplace celui du client, la présence Classique est consultée", async () => {
  const guarded = [];
  const connect = bombHarness({
    officialName: async token => (token === T("3") ? "Officiel" : ""),
    enterGuard: async (socket, token) => { guarded.push(token); return token === T("4") ? { ok: false, code: "game_active", error: "Partie Classique en cours." } : { ok: true }; }
  });
  const s = connect();
  const res = await s.call("bomb:create", { name: "Imposteur", walletToken: T("3") });
  assert.equal(res.ok, true);
  assert.equal(res.state.players[0].name, "Officiel");
  const blocked = await connect().call("bomb:quick", { name: "X", walletToken: T("4") });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "game_active");
  assert.deepEqual(guarded, [T("3"), T("4")]);
});

/* ------------------------------------------------------------------ */
/* Classique : identité officielle, présence, reprise                    */

test("Classique : pseudo et code ami officiels, présence unique, reprise et avis à l'ancien appareil", () => {
  const server = read("server.js");
  assert.match(server, /createGameRoom\(socket, await withOfficialProfile\(socket, payload\), cb\)/);
  assert.match(server, /joinGameRoom\(socket, await withOfficialProfile\(socket, payload\), cb\)/);
  assert.match(server, /return await withOfficialProfile\(socket, \{\.\.\.profile,walletToken:result\.token\}\)/, "recherche publique");
  assert.match(server, /SELECT username, friend_code FROM public\.users WHERE wallet_token=\$1/);
  assert.match(server, /bombPresenceBlock\(socket, token\)/);
  assert.match(server, /bombPresenceBlock\(socket, item\.profile\.walletToken\)/, "revanche");
  assert.match(server, /socket\.on\("game:active"/);
  assert.match(server, /previousSocket\.emit\("game:takenOver", \{ mode:"classic"/);
  assert.doesNotMatch(server, /if \(bombBlock\) socket\.emit\([^;]*\); return/, "pas de retour sans accolades");
  const app = read("app.js");
  assert.match(app, /socket\.on\("game:takenOver"/);
  assert.match(app, /emit\("game:active"/);
  assert.match(read("bombe.js"), /emit\("bomb:reconnect", \{ \.\.\.saved, walletToken: walletToken\(\) \}/);
});

test("le module amis ne réécrit plus le profil avec les données du client", async () => {
  const source = read("friends-hook.js");
  const ensure = source.slice(source.indexOf("async function ensureProfile("), source.indexOf("function safeProfile("));
  assert.match(ensure, /\} else if \(profileSetup && profileName\(payload\.username\)\) \{/);
  assert.match(ensure, /UPDATE public\.users SET last_seen = now\(\) WHERE wallet_token = \$1/);
  assert.match(source, /profileSetup: payload\?\.profileSetup === true/);
  assert.match(read("account-v1.js"), /profileSetup:true/);
  assert.match(read("amis.js"), /src="\$\{escapeHtml\(avatar\)\}"/);
});
