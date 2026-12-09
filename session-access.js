"use strict";
const { hashSessionToken, validSessionToken } = require("./account-auth.js");
const { validWalletToken: validWallet } = require("./identity-validators.js");

const AUTH_ENTRY_EVENTS = new Set(["auth:register", "auth:login", "auth:resume", "auth:logout", "auth:guest", "auth:legacyGuest"]);
// Une vérification réussie reste valable 30 s pour ce socket : on évite une
// requête PostgreSQL par événement (frappe en Bombe, réponses…). Une
// révocation (déconnexion, suspension) invalide ce cache immédiatement.
const ACCESS_CACHE_MS = 30_000;

// Partagé par toutes les instances : portefeuille -> heure de la dernière révocation.
const revocations = new Map();

/** Invalide le cache d'accès de tous les sockets liés à ce portefeuille. */
function invalidateWallet(token, at = Date.now()) {
  const wallet = validWallet(token);
  if (wallet) revocations.set(wallet, at);
  if (revocations.size > 5000) {
    const limit = at - ACCESS_CACHE_MS * 2;
    for (const [key, time] of revocations) if (time < limit) revocations.delete(key);
  }
}

/**
 * Seul point qui rattache un compte à un socket (connexion, inscription,
 * reprise de session, poignée de main Socket.IO).
 */
function bindAccountSocket(socket, { userId, walletToken, sessionToken, isAdmin = false, email, kind = "account" } = {}) {
  socket.data.authInvalidated = false;
  socket.data.sessionKind = kind === "guest" ? "guest" : "account";
  socket.data.accountUserId = String(userId || "");
  socket.data.accountWalletToken = String(walletToken || "");
  socket.data.walletToken = String(walletToken || "");
  socket.data.accountSessionToken = String(sessionToken || "");
  socket.data.isAccountAdmin = isAdmin === true;
  if (email !== undefined) socket.data.accountEmail = email;
  socket.data.accessCache = sessionToken
    ? { key: `session:${sessionToken}`, wallet: String(walletToken || ""), at: Date.now() }
    : null;
}

function createSessionAccess({ getPool = () => require("./db.js").getPool(), now = Date.now, cacheMs = ACCESS_CACHE_MS } = {}) {
  async function sessionIdentity(raw) {
    const db = getPool();
    if (!db || !validSessionToken(raw)) return null;
    // Une session par appareil : invité (sans compte) ou compte.
    const result = await db.query(`
      SELECT u.id AS user_id, u.wallet_token, u.admin_banned, u.merged_into, u.deleted_at, s.kind AS session_kind,
             EXISTS(SELECT 1 FROM public.ptitbac_admin_owner o
                    WHERE o.singleton=true AND o.wallet_token=u.wallet_token) AS is_admin
        FROM public.ptitbac_auth_sessions s
        JOIN public.users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now()
       LIMIT 1`, [hashSessionToken(raw)]);
    const row = result.rows[0];
    return row && !row.admin_banned && !row.merged_into && !row.deleted_at ? row : null;
  }

  function bind(socket, row, raw) {
    bindAccountSocket(socket, { userId: row.user_id, walletToken: row.wallet_token, sessionToken: raw, isAdmin: row.is_admin === true && row.session_kind !== "guest", kind: row.session_kind });
  }

  function cached(socket, key) {
    const entry = socket.data.accessCache;
    if (!entry || entry.key !== key) return false;
    if (now() - entry.at >= cacheMs) return false;
    const wallet = socket.data.accountWalletToken || entry.wallet;
    const revokedAt = wallet ? revocations.get(wallet) : 0;
    return !(revokedAt && revokedAt >= entry.at);
  }

  function remember(socket, key, wallet) {
    socket.data.accessCache = { key, wallet, at: now() };
  }

  async function authenticate(socket, raw) {
    const row = await sessionIdentity(raw);
    if (!row) return false;
    bind(socket, row, raw);
    remember(socket, `session:${raw}`, row.wallet_token);
    return true;
  }

  async function authorize(socket, eventName, payload = {}) {
    if (AUTH_ENTRY_EVENTS.has(eventName)) return true;
    if (socket.data.authInvalidated) return false;
    const db = getPool();
    if (!db) return true;
    const raw = socket.data.accountSessionToken;
    if (raw) {
      const key = `session:${raw}`;
      if (!cached(socket, key)) {
        const row = await sessionIdentity(raw);
        if (!row || row.wallet_token !== socket.data.accountWalletToken) {
          socket.data.accessCache = null;
          return false;
        }
        bind(socket, row, raw);
        remember(socket, key, row.wallet_token);
      }
      if (eventName.startsWith("admin:") && !socket.data.isAccountAdmin) return false;
      return true;
    }
    // A wallet belonging to an account must never be usable as a guest credential.
    const token = validWallet(payload.walletToken || payload.token || socket.data.walletToken ||
      socket.data.ptitWalletToken || socket.data.ptitChatWalletToken);
    if (!token) return !socket.data.accountWalletToken;
    if (socket.data.accountWalletToken) return false;
    const key = `guest:${token}`;
    if (cached(socket, key)) return true;
    const result = await db.query(`
      SELECT u.admin_banned, u.merged_into, u.deleted_at,
             EXISTS(SELECT 1 FROM public.ptitbac_accounts a WHERE a.user_id=u.id) AS has_account
        FROM public.users u WHERE u.wallet_token=$1 LIMIT 1`, [token]);
    const row = result.rows[0];
    // Profil invité rattaché à un compte ou supprimé : son ancien jeton ne sert
    // plus (sinon les pièces archivées de l'invité resteraient dépensables).
    const allowed = !row?.admin_banned && !row?.has_account && !row?.merged_into && !row?.deleted_at;
    if (allowed) remember(socket, key, token);
    else socket.data.accessCache = null;
    return allowed;
  }
  return { authenticate, authorize };
}

module.exports = { createSessionAccess, bindAccountSocket, invalidateWallet, ACCESS_CACHE_MS };
