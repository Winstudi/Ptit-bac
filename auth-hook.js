"use strict";
const { validWalletToken, normalizeEmail } = require("./identity-validators.js");

const { createAccountAuthService, deviceLabelFromUserAgent } = require("./account-auth.js");
const { bindAccountSocket, invalidateWallet } = require("./session-access.js");




// Échecs de connexion par e-mail visé : 8 échecs en 15 min bloquent ce seul
// compte pendant 15 min (la limite par adresse IP reste dans socket-security).
function createLoginGuard({ now = Date.now, maxFailures = 8, windowMs = 15 * 60_000 } = {}) {
  const failures = new Map();
  function prune(at) {
    if (failures.size < 2000) return;
    for (const [key, entry] of failures) if (at - entry.first > windowMs) failures.delete(key);
  }
  return {
    blockedFor(email) {
      const entry = email && failures.get(email);
      if (!entry) return 0;
      const at = now();
      if (at - entry.first > windowMs) { failures.delete(email); return 0; }
      return entry.count >= maxFailures ? Math.max(1, entry.first + windowMs - at) : 0;
    },
    failure(email) {
      const at = now();
      prune(at);
      const entry = failures.get(email);
      if (!entry || at - entry.first > windowMs) failures.set(email, { first: at, count: 1 });
      else entry.count += 1;
    },
    success(email) { failures.delete(email); }
  };
}

function installAccountAuth(io, options = {}) {
  if (!io || typeof io.on !== "function") return null;
  if (io.__ptitBacAccountAuthInstalled) return io.__ptitBacAccountAuthInstalled;

  const service = options.service || createAccountAuthService(options);
  const crypto = require("node:crypto");
  const { createProfileMerge, mergeEnabled } = require("./identity-merge.js");
  const profileMerge = options.profileMerge || createProfileMerge({
    getPool: () => (options.getPool || (() => require("./db.js").getPool()))(),
    env: options.env || process.env,
    invalidate: invalidateWallet
  });
  const { createAccountEmailFlows } = require("./identity/email-flows.js");
  const { createAccountData } = require("./identity/account-data.js");
  const sharedPool = () => (options.getPool || (() => require("./db.js").getPool()))();
  const emailFlows = options.emailFlows || createAccountEmailFlows({ getPool: sharedPool, env: options.env || process.env, invalidateWallet });
  const accountData = options.accountData || createAccountData({ getPool: sharedPool, env: options.env || process.env, invalidateWallet });
  // Tickets de fusion : délivrés après authentification des DEUX profils,
  // valables 10 min, pour ce seul socket, utilisables une seule fois.
  const mergeTickets = new Map();
  const MERGE_TICKET_MS = 10 * 60_000;
  function pruneTickets(at = Date.now()) {
    for (const [key, ticket] of mergeTickets) if (ticket.expiresAt <= at) mergeTickets.delete(key);
  }
  const loginGuard = options.loginGuard || createLoginGuard();
  const database = options.getPool || (() => require("./db.js").getPool());

  // Lien de vérification envoyé à l'inscription, seulement si l'envoi existe.
  function sendWelcomeVerification(userId) {
    if (!userId || !emailFlows.enabled()) return;
    emailFlows.requestVerification({ userId }).catch(error => console.error("Vérification e-mail :", error?.message || error));
  }

  function reply(ack, payload) {
    if (typeof ack === "function") ack(payload);
  }

  async function run(ack, action) {
    try {
      reply(ack, await action());
    } catch (error) {
      console.error("Compte joueur:", error?.message || error);
      reply(ack, {
        ok:false,
        code:"service_unavailable",
        error:"Le service de compte est momentanément indisponible."
      });
    }
  }

  async function syncAdminOwner() {
    const db = database?.();
    const ownerUserId = String(process.env.PTITBAC_ADMIN_USER_ID || "").trim();
    if (!db || !ownerUserId) return;
    if (!/^[a-f0-9-]{36}$/i.test(ownerUserId)) throw new Error("PTITBAC_ADMIN_USER_ID invalide");
    await service.ensureSchema?.();
    await db.query(`INSERT INTO public.ptitbac_admin_owner(singleton,wallet_token)
      SELECT true,u.wallet_token FROM public.users u
      JOIN public.ptitbac_accounts a ON a.user_id=u.id WHERE u.id=$1
      ON CONFLICT(singleton) DO UPDATE SET wallet_token=EXCLUDED.wallet_token`, [ownerUserId]);
  }

  async function bindAccountToSocket(socket, account) {
    let isAdmin = false;
    const db = database?.();
    if (db) {
      const result = await db.query(
        "SELECT wallet_token FROM public.ptitbac_admin_owner WHERE singleton=true LIMIT 1"
      );
      isAdmin = account.kind !== "guest" && result.rows[0]?.wallet_token === account.walletToken;
    }
    bindAccountSocket(socket, {
      userId: account.userId,
      walletToken: account.walletToken,
      sessionToken: account.sessionToken || "",
      isAdmin,
      email: normalizeEmail(account.email),
      kind: account.kind
    });
  }

  Promise.resolve()
    .then(() => syncAdminOwner())
    .catch(error => {
      console.error("Initialisation admin:", error?.message || error);
    });

  const connectionHandler = socket => {
    const deviceLabel = () => deviceLabelFromUserAgent(socket.handshake?.headers?.["user-agent"]);

    // Nouvel invité : joueur permanent + session d'appareil.
    socket.on("auth:guest", (_payload = {}, ack) => {
      run(ack, async () => {
        const result = await service.createGuest({ deviceLabel: deviceLabel() });
        if (result?.ok && result.account) await bindAccountToSocket(socket, result.account);
        return result;
      });
    });

    // Ancien invité (jeton de portefeuille) : session d'appareil, sans perte.
    socket.on("auth:legacyGuest", (payload = {}, ack) => {
      run(ack, async () => {
        if (socket.data.accountWalletToken) {
          return { ok:false, code:"already_bound", error:"Une session est déjà ouverte sur cet appareil." };
        }
        const result = await service.legacyGuest({
          walletToken: payload.walletToken,
          username: payload.username,
          avatar: payload.avatar,
          deviceLabel: deviceLabel()
        });
        if (result?.ok && result.account) await bindAccountToSocket(socket, result.account);
        return result;
      });
    });

    // Conversion invité → compte : le joueur vient de la session du socket.
    socket.on("auth:upgrade", (payload = {}, ack) => {
      run(ack, async () => {
        if (socket.data.sessionKind !== "guest" || !socket.data.accountUserId || !socket.data.accountSessionToken) {
          return { ok:false, code:"session_required", error:"Reconnecte-toi à ton profil invité." };
        }
        const result = await service.upgradeGuest({
          userId: socket.data.accountUserId,
          sessionToken: socket.data.accountSessionToken,
          email: payload.email,
          password: payload.password
        });
        if (result?.ok && result.account) {
          await bindAccountToSocket(socket, result.account);
          sendWelcomeVerification(result.account.userId);
        }
        return result;
      });
    });

    // --- Lot C : e-mails du compte ---------------------------------------------
    const needAccount = () => (socket.data.sessionKind === "account" && socket.data.accountUserId && socket.data.accountSessionToken)
      ? null : { ok:false, code:"session_required", error:"Connecte-toi à ton compte." };
    const needSession = () => (socket.data.accountUserId && socket.data.accountSessionToken)
      ? null : { ok:false, code:"session_required", error:"Reconnecte-toi à ton profil." };

    socket.on("auth:verifyEmailSend", (_payload, ack) => run(ack, async () =>
      needAccount() || emailFlows.requestVerification({ userId: socket.data.accountUserId })));
    socket.on("auth:verifyEmail", (payload = {}, ack) => run(ack, () => emailFlows.verifyEmail({ token: payload.token })));
    socket.on("auth:passwordForgot", (payload = {}, ack) => run(ack, () => emailFlows.forgotPassword({ email: payload.email })));
    socket.on("auth:passwordReset", (payload = {}, ack) => run(ack, () =>
      emailFlows.resetPassword({ token: payload.token, password: payload.password })));
    socket.on("auth:passwordChange", (payload = {}, ack) => run(ack, async () => {
      const missing = needAccount();
      if (missing) return missing;
      const key = `user:${socket.data.accountUserId}`;
      if (loginGuard.blockedFor(key)) return { ok:false, code:"too_many_attempts", error:"Trop d’essais. Réessaie plus tard." };
      const result = await emailFlows.changePassword({
        userId: socket.data.accountUserId,
        sessionToken: socket.data.accountSessionToken,
        currentPassword: payload.currentPassword,
        newPassword: payload.newPassword
      });
      if (result.code === "wrong_password") loginGuard.failure(key); else if (result.ok) loginGuard.success(key);
      return result;
    }));
    socket.on("auth:emailChange", (payload = {}, ack) => run(ack, async () => {
      const missing = needAccount();
      if (missing) return missing;
      const key = `user:${socket.data.accountUserId}`;
      if (loginGuard.blockedFor(key)) return { ok:false, code:"too_many_attempts", error:"Trop d’essais. Réessaie plus tard." };
      const result = await emailFlows.requestEmailChange({ userId: socket.data.accountUserId, password: payload.password, newEmail: payload.newEmail });
      if (result.code === "wrong_password") loginGuard.failure(key);
      return result;
    }));
    socket.on("auth:emailChangeConfirm", (payload = {}, ack) => run(ack, () => emailFlows.confirmEmailChange({ token: payload.token })));

    // --- Lot D : appareils et données ------------------------------------------
    socket.on("auth:devices", (_payload, ack) => run(ack, async () =>
      needSession() || accountData.listDevices({ userId: socket.data.accountUserId, sessionToken: socket.data.accountSessionToken })));
    socket.on("auth:revokeSession", (payload = {}, ack) => run(ack, async () =>
      needSession() || accountData.revokeSession({ userId: socket.data.accountUserId, sessionId: payload.sessionId, sessionToken: socket.data.accountSessionToken })));
    socket.on("auth:revokeOtherSessions", (_payload, ack) => run(ack, async () =>
      needSession() || accountData.revokeOtherSessions({ userId: socket.data.accountUserId, sessionToken: socket.data.accountSessionToken })));
    socket.on("auth:exportData", (_payload, ack) => run(ack, async () =>
      needSession() || accountData.exportData({ userId: socket.data.accountUserId })));
    socket.on("auth:deleteRequest", (payload = {}, ack) => run(ack, async () => {
      const missing = needSession();
      if (missing) return missing;
      const key = `user:${socket.data.accountUserId}`;
      if (loginGuard.blockedFor(key)) return { ok:false, code:"too_many_attempts", error:"Trop d’essais. Réessaie plus tard." };
      if (!require("./identity/account-data.js").purgeEnabled(options.env || process.env)) {
        return { ok:false, code:"deletion_unavailable", error:"La suppression de compte n’est pas encore disponible. Contacte-nous depuis le jeu." };
      }
      if (payload.confirm !== true) return { ok:false, code:"confirmation_required", error:"Confirme la suppression." };
      const result = await accountData.requestDeletion({
        userId: socket.data.accountUserId,
        sessionToken: socket.data.accountSessionToken,
        password: payload.password,
        kind: socket.data.sessionKind
      });
      if (result.code === "wrong_password") loginGuard.failure(key);
      return result;
    }));
    socket.on("auth:deleteCancel", (_payload, ack) => run(ack, async () =>
      needSession() || accountData.cancelDeletion({ userId: socket.data.accountUserId })));

    // Fonctions de compte disponibles sur ce serveur (le client n'affiche que celles-ci).
    socket.on("auth:features", (_payload, ack) => {
      const mail = (() => { try { return require("./identity/mailer.js").mailerStatus(options.env || process.env); } catch { return { enabled:false }; } })();
      const { purgeEnabled } = require("./identity/account-data.js");
      reply(ack, {
        ok:true,
        merge: mergeEnabled(options.env || process.env),
        email: !!mail.enabled,
        // Suppression proposée seulement si la tâche qui l'exécute est active.
        deletion: purgeEnabled(options.env || process.env)
      });
    });

    // Fusion invité → compte existant, étape 1 : les deux profils s'authentifient.
    socket.on("auth:mergePreview", (payload = {}, ack) => {
      run(ack, async () => {
        if (!mergeEnabled(options.env || process.env)) {
          return { ok:false, code:"merge_disabled", error:"La fusion de profils n’est pas encore disponible." };
        }
        if (socket.data.sessionKind !== "guest" || !socket.data.accountUserId) {
          return { ok:false, code:"session_required", error:"Reconnecte-toi à ton profil invité." };
        }
        const email = normalizeEmail(payload.email);
        const blocked = loginGuard.blockedFor(email);
        if (blocked) return { ok:false, code:"too_many_attempts", error:"Trop d’essais. Réessaie plus tard." };
        const target = await service.verifyCredentials({ email, password: payload.password });
        if (!target.ok) {
          if (!target.code) loginGuard.failure(email);
          return target;
        }
        loginGuard.success(email);
        const preview = await profileMerge.preview({ sourceUserId: socket.data.accountUserId, targetUserId: target.userId });
        if (!preview.ok) return preview;
        if (preview.source.kind !== "guest" || preview.target.kind !== "account" || preview.source.merged) {
          return { ok:false, code:"not_mergeable", error:"Ces profils ne peuvent pas être réunis." };
        }
        pruneTickets();
        const ticket = crypto.randomBytes(24).toString("hex");
        mergeTickets.set(ticket, {
          socketId: socket.id,
          sourceUserId: socket.data.accountUserId,
          targetUserId: target.userId,
          expiresAt: Date.now() + MERGE_TICKET_MS
        });
        return { ok:true, ticket, source: preview.source, target: preview.target, result: preview.result };
      });
    });

    // Étape 2 : confirmation explicite du joueur, ticket à usage unique.
    socket.on("auth:mergeConfirm", (payload = {}, ack) => {
      run(ack, async () => {
        const ticketId = String(payload.ticket || "");
        const ticket = mergeTickets.get(ticketId);
        if (payload.confirm !== true || !ticket || ticket.socketId !== socket.id || ticket.expiresAt <= Date.now()
          || ticket.sourceUserId !== socket.data.accountUserId || socket.data.sessionKind !== "guest") {
          return { ok:false, code:"confirmation_required", error:"Confirme à nouveau la fusion." };
        }
        mergeTickets.delete(ticketId); // double clic : le second appel n'a plus de ticket
        const presence = io.__ptitBacPresence;
        if (presence?.inGame?.(socket.data.accountWalletToken)) {
          return { ok:false, code:"game_active", error:"Termine ta partie en cours avant de réunir tes profils." };
        }
        const merged = await profileMerge.merge({ sourceUserId: ticket.sourceUserId, targetUserId: ticket.targetUserId });
        if (!merged.ok) return merged;
        const session = await service.openSessionForUser(ticket.targetUserId, { deviceLabel: deviceLabel(), reason: "login_after_merge" });
        if (session?.ok && session.account) await bindAccountToSocket(socket, session.account);
        return { ...session, merged: merged.summary };
      });
    });

    socket.on("auth:register", (payload = {}, ack) => {
      run(ack, async () => {
        const result = await service.register({ ...payload, deviceLabel: deviceLabel() });
        if (result?.ok && result.account) {
          await bindAccountToSocket(socket, result.account);
          sendWelcomeVerification(result.account.userId);
        }
        return result;
      });
    });

    socket.on("auth:login", (payload = {}, ack) => {
      run(ack, async () => {
        const email = normalizeEmail(payload.email);
        const blocked = loginGuard.blockedFor(email);
        if (blocked) {
          return {
            ok:false,
            code:"login_throttled",
            retryAfterMs:blocked,
            error:`Trop de tentatives pour ce compte. Réessaie dans ${Math.ceil(blocked / 60000)} min.`
          };
        }
        const result = await service.login({ ...payload, deviceLabel: deviceLabel() });
        if (result?.ok && result.account) {
          loginGuard.success(email);
          await bindAccountToSocket(socket, result.account);
        } else if (email) {
          loginGuard.failure(email);
        }
        return result;
      });
    });

    socket.on("auth:resume", (payload = {}, ack) => {
      run(ack, async () => {
        const result = await service.resume(payload);
        if (result?.ok && result.account) {
          await bindAccountToSocket(socket, result.account);
        }
        return result;
      });
    });

    socket.on("auth:completeProfile", (payload = {}, ack) => {
      run(ack, async () => {
        const userId = String(socket.data.accountUserId || "").trim();
        const walletToken = String(socket.data.accountWalletToken || "").trim();
        if (!userId || !/^[a-f0-9]{48}$/i.test(walletToken)) {
          return { ok:false, error:"Compte non connecté." };
        }

        const result = await service.completeProfile({
          userId,
          walletToken,
          username:payload.username,
          avatar:payload.avatar
        });

        if (result?.ok && result.account) {
          socket.data.accountUserId = result.account.userId || userId;
          socket.data.accountWalletToken = result.account.walletToken || walletToken;
        }
        return result;
      });
    });

    socket.on("auth:logout", (payload = {}, ack) => {
      run(ack, async () => {
        const result = await service.logout(payload);
        invalidateWallet(socket.data.accountWalletToken);
        socket.data.authInvalidated = true;
        socket.data.accountUserId = "";
        socket.data.accountWalletToken = "";
        socket.data.accountEmail = "";
        socket.data.accountSessionToken = "";
        socket.data.isAccountAdmin = false;
        socket.data.walletToken = "";
        socket.data.ptitWalletToken = "";
        socket.data.ptitChatWalletToken = "";
        return result;
      });
    });

    socket.on("auth:profileStats", (_payload = {}, ack) => {
      run(ack, async () => {
        const userId = String(socket.data.accountUserId || "").trim();
        const walletToken = String(socket.data.accountWalletToken || "").trim();
        if (!userId || !/^[a-f0-9]{48}$/i.test(walletToken)) {
          return { ok:false, error:"Compte non connecté." };
        }

        const db = database?.();
        if (!db) return { ok:false, error:"Statistiques indisponibles." };

        const result = await db.query(
          `SELECT a.created_at,
                  COALESCE(p.completed_games,0) AS completed_games,
                  COALESCE(p.wins,0) AS wins,
                  COALESCE((
                    SELECT SUM(e.valid_answers)
                      FROM public.ptitbac_progression_events e
                     WHERE e.wallet_token=$2
                  ),0) AS correct_answers,
                  COALESCE((
                    SELECT COUNT(*)
                      FROM public.friendships f
                     WHERE f.user_id=$1
                  ),0) AS friends
             FROM public.ptitbac_accounts a
             JOIN public.users u
               ON u.id=a.user_id AND u.wallet_token=$2
        LEFT JOIN public.ptitbac_progression p
               ON p.wallet_token=$2
            WHERE a.user_id=$1
            LIMIT 1`,
          [userId, walletToken]
        );

        if (!result.rowCount) {
          return { ok:false, error:"Compte introuvable." };
        }

        const row = result.rows[0];
        return {
          ok:true,
          stats:{
            games:Math.max(0, Number(row.completed_games) || 0),
            wins:Math.max(0, Number(row.wins) || 0),
            correct:Math.max(0, Number(row.correct_answers) || 0),
            friends:Math.max(0, Number(row.friends) || 0),
            memberSince:row.created_at ? new Date(row.created_at).toISOString() : ""
          }
        };
      });
    });
  };

  io.on("connection", connectionHandler);

  const installed = {
    service,
    emailFlows,
    accountData,
    connectionHandler
  };
  io.__ptitBacAccountAuthInstalled = installed;
  return installed;
}

module.exports = installAccountAuth;
module.exports.createLoginGuard = createLoginGuard;
