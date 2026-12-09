"use strict";

const crypto = require("crypto");
const { promisify } = require("util");
const { DEFAULT_COINS } = require("./economy-config.js");
const {
  PROFILE_AVATARS,
  normalizeEmail,
  validEmail,
  validSessionToken,
  profileNameProblem
} = require("./identity-validators.js");

const scryptAsync = promisify(crypto.scrypt);
const DAY_MS = 24 * 60 * 60 * 1000;
// Sessions glissantes : prolongées à l'usage (au plus une écriture par heure).
const ACCOUNT_SESSION_TTL_MS = 60 * DAY_MS;
const GUEST_SESSION_TTL_MS = 365 * DAY_MS;
const SESSION_RENEW_STEP_MS = 60 * 60 * 1000;
const SESSION_TTL_MS = ACCOUNT_SESSION_TTL_MS;
const MAX_ACTIVE_SESSIONS = 10;
const DUMMY_SALT = "00".repeat(16);
const DUMMY_HASH = "00".repeat(64);
const { validWalletToken, profileName } = require("./identity-validators.js");

/** Nom lisible d'un appareil (« iPhone · Safari ») à partir du User-Agent. */
function deviceLabelFromUserAgent(userAgent) {
  const ua = String(userAgent || "");
  const device = /iPhone/i.test(ua) ? "iPhone"
    : /iPad/i.test(ua) ? "iPad"
      : /Android/i.test(ua) ? "Android"
        : /Macintosh|Mac OS X/i.test(ua) ? "Mac"
          : /Windows/i.test(ua) ? "Windows"
            : /Linux/i.test(ua) ? "Linux" : "Appareil";
  const browser = /Edg\//i.test(ua) ? "Edge"
    : /Firefox|FxiOS/i.test(ua) ? "Firefox"
      : /Chrome|CriOS/i.test(ua) ? "Chrome"
        : /Safari/i.test(ua) ? "Safari" : "";
  return browser ? `${device} · ${browser}` : device;
}

function sessionTtl(kind) {
  return kind === "guest" ? GUEST_SESSION_TTL_MS : ACCOUNT_SESSION_TTL_MS;
}
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 128;
const USERNAME_MAX_LENGTH = 24;
const PROFILE_USERNAME_MAX_LENGTH = 16;

let sharedSchemaPromise = null;



function normalizeUsername(value) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, USERNAME_MAX_LENGTH);
}

function validatePassword(value) {
  const password = String(value || "");
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Le mot de passe doit contenir au moins ${PASSWORD_MIN_LENGTH} caractères.`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Le mot de passe ne peut pas dépasser ${PASSWORD_MAX_LENGTH} caractères.`;
  }
  return "";
}

async function hashPassword(password, saltHex = "") {
  const error = validatePassword(password);
  if (error) throw new Error(error);

  const salt = saltHex || crypto.randomBytes(16).toString("hex");
  const derived = await scryptAsync(String(password), Buffer.from(salt, "hex"), 64);

  return {
    salt,
    hash: Buffer.from(derived).toString("hex"),
    version: 1
  };
}

async function verifyPassword(password, saltHex, expectedHashHex) {
  try {
    const derived = await scryptAsync(
      String(password || ""),
      Buffer.from(String(saltHex || ""), "hex"),
      64
    );
    const actual = Buffer.from(derived);
    const expected = Buffer.from(String(expectedHashHex || ""), "hex");
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function newWalletToken() {
  return crypto.randomBytes(24).toString("hex");
}

function newSessionToken() {
  return crypto.randomBytes(32).toString("hex");
}

function hashSessionToken(token) {
  return crypto.createHash("sha256").update(String(token || ""), "utf8").digest("hex");
}


async function ensureAuthSchema(pool, ensureSharedSchema) {
  if (sharedSchemaPromise) return sharedSchemaPromise;

  sharedSchemaPromise = (async () => {
    if (typeof ensureSharedSchema !== "function") {
      throw new Error("Migration PostgreSQL centrale indisponible.");
    }
    await ensureSharedSchema();
    return pool;
  })().catch(error => {
    sharedSchemaPromise = null;
    throw error;
  });

  return sharedSchemaPromise;
}

function accountPayload(row, sessionToken = "") {
  const kind = row.kind === "guest" || row.user_kind === "guest" ? "guest" : "account";
  return {
    kind,
    userId: String(row.user_id || row.userId || ""),
    email: String(row.email_display || row.email || ""),
    username: String(row.username || "Joueur"),
    avatar: String(row.avatar || "/a1.webp"),
    friendCode: String(row.friend_code || row.friendCode || ""),
    walletToken: String(row.wallet_token || row.walletToken || ""),
    balance: Math.max(0, Number(row.coins ?? DEFAULT_COINS) || 0),
    gems: Math.max(0, Number(row.gems || 0) || 0),
    profileCompleted: Boolean(row.profile_completed ?? row.profileCompleted),
    emailVerified: Boolean(row.email_verified_at),
    sessionToken
  };
}

function invalidateSessionCache(walletToken) {
  // Chargement tardif : session-access.js dépend lui-même de ce module.
  try { require("./session-access.js").invalidateWallet(walletToken); } catch {}
}

function createAccountAuthService(options = {}) {
  const shared = options.db || require("./db.js");
  const getPool = options.getPool || shared.getPool;
  const ensureSharedSchema = options.ensureDatabaseSchema || shared.ensureDatabaseSchema;
  const sessionTtlMs = Math.max(60_000, Number(options.sessionTtlMs) || SESSION_TTL_MS);

  function pool() {
    const value = getPool?.();
    if (!value) throw new Error("Base de données indisponible.");
    return value;
  }

  async function schema() {
    const db = pool();
    await ensureAuthSchema(db, ensureSharedSchema);
    return db;
  }

  /** Une session = un appareil, pour un invité comme pour un compte. */
  async function createSession(client, { userId, accountId = null, kind = "account", deviceLabel = "" }) {
    const raw = newSessionToken();
    const tokenHash = hashSessionToken(raw);
    const ttl = options.sessionTtlMs ? sessionTtlMs : sessionTtl(kind);
    const expiresAt = new Date(Date.now() + ttl);

    await client.query(
      `INSERT INTO public.ptitbac_auth_sessions(account_id,user_id,kind,device_label,token_hash,expires_at)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [accountId, userId, kind, String(deviceLabel || "").slice(0, 60), tokenHash, expiresAt]
    );

    return { raw, expiresAt };
  }

  async function cleanupSessions(db, userId = null) {
    await db.query(
      `DELETE FROM public.ptitbac_auth_sessions
        WHERE expires_at <= now()
           OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')`
    );

    if (userId) {
      await db.query(
        `DELETE FROM public.ptitbac_auth_sessions
          WHERE id IN (
            SELECT id
              FROM public.ptitbac_auth_sessions
             WHERE user_id=$1
               AND revoked_at IS NULL
             ORDER BY COALESCE(last_seen_at, created_at) DESC
             OFFSET ${MAX_ACTIVE_SESSIONS}
          )`,
        [userId]
      );
    }
  }

  /** Journal de sécurité : best effort, ne bloque jamais l'action. */
  async function logSecurity(client, userId, kind, details = {}) {
    try {
      await client.query(
        `INSERT INTO public.ptitbac_security_events(user_id,kind,details,ip_prefix)
         VALUES($1,$2,$3::jsonb,$4)`,
        [userId || null, kind, JSON.stringify(details || {}), String(details.ipPrefix || "").slice(0, 40)]
      );
    } catch {}
  }

  /** Portefeuille neuf avec le bonus de bienvenue. */
  async function insertWallet(client, walletToken) {
    const nowMs = Date.now();
    await client.query(
      `INSERT INTO public.ptitbac_wallets(token,coins,gems,created_at,updated_at,history)
       VALUES($1,$2,0,$3,$3,$4::jsonb)
       ON CONFLICT(token) DO NOTHING`,
      [walletToken, DEFAULT_COINS, nowMs, JSON.stringify([{
        id: crypto.randomBytes(8).toString("hex"),
        type: "WELCOME",
        delta: DEFAULT_COINS,
        before: 0,
        after: DEFAULT_COINS,
        at: nowMs,
        roomCode: "",
        note: "Bienvenue dans P’tit Bac",
        idempotencyKey: `welcome:${walletToken}`
      }])]
    );
  }

  /** Joueur + portefeuille + session, en une fois. */
  async function payloadFor(client, userId, sessionRaw = "") {
    const result = await client.query(
      `SELECT u.id AS user_id, u.kind, u.username, u.avatar, u.friend_code, u.wallet_token,
              COALESCE(a.profile_completed, u.profile_completed) AS profile_completed,
              a.email_display, a.email_verified_at, w.coins, w.gems
         FROM public.users u
    LEFT JOIN public.ptitbac_accounts a ON a.user_id=u.id
    LEFT JOIN public.ptitbac_wallets w ON w.token=u.wallet_token
        WHERE u.id=$1
        LIMIT 1`,
      [userId]
    );
    return result.rows[0] ? accountPayload(result.rows[0], sessionRaw) : null;
  }

  async function register({ email, password, username, deviceLabel = "" }) {
    const emailNormalized = normalizeEmail(email);
    const displayEmail = String(email || "").trim().slice(0, 254);
    const cleanUsername = normalizeUsername(username);

    if (!validEmail(emailNormalized)) {
      return { ok:false, error:"Adresse e-mail invalide." };
    }
    if (cleanUsername.length < 2) {
      return { ok:false, error:"Choisis un pseudo d’au moins 2 caractères." };
    }
    const passwordError = validatePassword(password);
    if (passwordError) return { ok:false, error:passwordError };

    const db = await schema();
    const credentials = await hashPassword(password);
    const walletToken = newWalletToken();
    const nowMs = Date.now();
    const welcomeHistory = [{
      id: crypto.randomBytes(8).toString("hex"),
      type: "WELCOME",
      delta: DEFAULT_COINS,
      before: 0,
      after: DEFAULT_COINS,
      at: nowMs,
      roomCode: "",
      note: "Bienvenue dans P’tit Bac",
      idempotencyKey: `welcome:${walletToken}`
    }];

    const client = await db.connect();
    try {
      await client.query("BEGIN");

      const existing = await client.query(
        "SELECT 1 FROM public.ptitbac_accounts WHERE email_normalized=$1 LIMIT 1",
        [emailNormalized]
      );
      if (existing.rowCount) {
        await client.query("ROLLBACK");
        return { ok:false, error:"Un compte utilise déjà cette adresse e-mail." };
      }

      await client.query(
        `INSERT INTO public.ptitbac_wallets(token,coins,gems,created_at,updated_at,history)
         VALUES($1,$2,0,$3,$3,$4::jsonb)`,
        [walletToken, DEFAULT_COINS, nowMs, JSON.stringify(welcomeHistory)]
      );

      const userResult = await client.query(
        `INSERT INTO public.users(friend_code,username,avatar,wallet_token,lives,life_updated_at,last_seen,updated_at,kind)
         VALUES('AUTO',$1,'/a1.webp',$2,5,now(),now(),now(),'account')
         RETURNING id,friend_code,username,avatar,wallet_token`,
        [cleanUsername, walletToken]
      );
      const user = userResult.rows[0];

      const accountResult = await client.query(
        `INSERT INTO public.ptitbac_accounts
          (user_id,email_normalized,email_display,password_hash,password_salt,password_version,profile_completed,last_login_at)
         VALUES($1,$2,$3,$4,$5,$6,false,now())
         RETURNING id`,
        [
          user.id,
          emailNormalized,
          displayEmail || emailNormalized,
          credentials.hash,
          credentials.salt,
          credentials.version
        ]
      );

      const accountId = accountResult.rows[0].id;
      const session = await createSession(client, { userId:user.id, accountId, kind:"account", deviceLabel });
      await logSecurity(client, user.id, "account_created", {});

      await client.query("COMMIT");
      await cleanupSessions(db, user.id);

      return {
        ok:true,
        account: accountPayload({
          ...user,
          user_id:user.id,
          email_display: displayEmail || emailNormalized,
          coins: DEFAULT_COINS,
          gems: 0,
          profile_completed: false
        }, session.raw),
        expiresAt: session.expiresAt.getTime()
      };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      if (error?.code === "23505") {
        return { ok:false, error:"Un compte utilise déjà cette adresse e-mail." };
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /** Vérifie e-mail + mot de passe ; { ok, row } ou une erreur neutre. */
  async function checkCredentials({ email, password }) {
    const emailNormalized = normalizeEmail(email);
    if (!validEmail(emailNormalized) || !String(password || "")) {
      return { ok:false, error:"E-mail ou mot de passe incorrect." };
    }

    const db = await schema();
    const result = await db.query(
      `SELECT a.id AS account_id,
              a.user_id,
              a.email_display,
              a.password_hash,
              a.password_salt,
              a.profile_completed,
              u.username,
              u.avatar,
              u.friend_code,
              u.wallet_token,
              u.admin_banned,
              w.coins,
              w.gems
         FROM public.ptitbac_accounts a
         JOIN public.users u ON u.id=a.user_id
         LEFT JOIN public.ptitbac_wallets w ON w.token=u.wallet_token
        WHERE a.email_normalized=$1
        LIMIT 1`,
      [emailNormalized]
    );

    if (!result.rowCount) {
      // Même coût qu'un vrai essai : le temps de réponse ne révèle pas si l'e-mail existe.
      await verifyPassword(password, DUMMY_SALT, DUMMY_HASH);
      return { ok:false, error:"E-mail ou mot de passe incorrect." };
    }

    const row = result.rows[0];
    const valid = await verifyPassword(password, row.password_salt, row.password_hash);
    if (!valid) {
      return { ok:false, error:"E-mail ou mot de passe incorrect." };
    }
    // La suspension n'est révélée qu'au titulaire du mot de passe.
    if (row.admin_banned) {
      return { ok:false, code:"account_suspended", error:"Ce compte est actuellement suspendu." };
    }
    return { ok:true, row };
  }

  /** Authentifie un compte sans ouvrir de session (ex. aperçu de fusion). */
  async function verifyCredentials({ email, password }) {
    const checked = await checkCredentials({ email, password });
    if (!checked.ok) return checked;
    return { ok:true, userId:String(checked.row.user_id), accountId:String(checked.row.account_id) };
  }

  async function login({ email, password, deviceLabel = "" }) {
    const checked = await checkCredentials({ email, password });
    if (!checked.ok) return checked;
    return openAccountSession(checked.row, deviceLabel, "login");
  }

  /** Session de compte pour cet appareil, après une authentification réussie. */
  async function openSessionForUser(userId, { deviceLabel = "", reason = "login" } = {}) {
    const db = await schema();
    const result = await db.query(
      `SELECT a.id AS account_id, a.user_id, a.email_display, a.profile_completed,
              u.username, u.avatar, u.friend_code, u.wallet_token, u.admin_banned
         FROM public.ptitbac_accounts a JOIN public.users u ON u.id=a.user_id
        WHERE a.user_id=$1 LIMIT 1`,
      [String(userId || "")]
    );
    if (!result.rowCount) return { ok:false, error:"Compte introuvable." };
    if (result.rows[0].admin_banned) return { ok:false, code:"account_suspended", error:"Ce compte est actuellement suspendu." };
    return openAccountSession(result.rows[0], deviceLabel, reason);
  }

  async function openAccountSession(row, deviceLabel, reason) {
    const db = await schema();
    const client = await db.connect();
    try {
      await client.query("BEGIN");

      await client.query(
        `INSERT INTO public.ptitbac_wallets(token,coins,gems,created_at,updated_at,history)
         VALUES($1,$2,0,$3,$3,'[]'::jsonb)
         ON CONFLICT(token) DO NOTHING`,
        [row.wallet_token, DEFAULT_COINS, Date.now()]
      );

      const session = await createSession(client, { userId:row.user_id, accountId:row.account_id, kind:"account", deviceLabel });
      await logSecurity(client, row.user_id, reason, { device:deviceLabel });
      await client.query(
        `UPDATE public.ptitbac_accounts
            SET last_login_at=now(), updated_at=now()
          WHERE id=$1`,
        [row.account_id]
      );
      await client.query(
        `UPDATE public.users SET last_seen=now(), updated_at=now() WHERE id=$1`,
        [row.user_id]
      );
      await client.query("COMMIT");

      await cleanupSessions(db, row.user_id);
      const wallet = await db.query(
        "SELECT coins,gems FROM public.ptitbac_wallets WHERE token=$1 LIMIT 1",
        [row.wallet_token]
      );

      return {
        ok:true,
        account: accountPayload({
          ...row,
          ...(wallet.rows[0] || {})
        }, session.raw),
        expiresAt: session.expiresAt.getTime()
      };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  async function resume({ sessionToken }) {
    const raw = String(sessionToken || "").trim();
    if (!validSessionToken(raw)) {
      return { ok:false, code:"session_expired", error:"Session expirée." };
    }

    const db = await schema();
    const tokenHash = hashSessionToken(raw);
    const result = await db.query(
      `SELECT s.id AS session_id,
              s.kind AS session_kind,
              s.expires_at,
              s.account_id,
              u.id AS user_id,
              u.kind AS user_kind,
              a.email_display,
              a.email_verified_at,
              COALESCE(a.profile_completed, u.profile_completed) AS profile_completed,
              u.username,
              u.avatar,
              u.friend_code,
              u.wallet_token,
              u.admin_banned,
              u.merged_into,
              u.deleted_at,
              u.inactive_marked_at,
              u.deletion_scheduled_for,
              w.coins,
              w.gems
         FROM public.ptitbac_auth_sessions s
         JOIN public.users u ON u.id=s.user_id
    LEFT JOIN public.ptitbac_accounts a ON a.user_id=u.id
    LEFT JOIN public.ptitbac_wallets w ON w.token=u.wallet_token
        WHERE s.token_hash=$1
          AND s.revoked_at IS NULL
          AND s.expires_at > now()
        LIMIT 1`,
      [tokenHash]
    );

    if (!result.rowCount) {
      return { ok:false, code:"session_expired", error:"Session expirée." };
    }
    const row = result.rows[0];
    if (row.admin_banned) {
      return { ok:false, code:"account_suspended", error:"Ce compte est actuellement suspendu." };
    }
    if (row.merged_into) {
      return { ok:false, code:"session_revoked", error:"Ce profil a été rattaché à un compte. Connecte-toi à ce compte." };
    }
    if (row.deleted_at) {
      return { ok:false, code:"session_revoked", error:"Ce profil a été supprimé." };
    }

    // Session glissante : prolongée à l'usage, au plus une écriture par heure.
    const ttl = options.sessionTtlMs ? sessionTtlMs : sessionTtl(row.session_kind);
    const renew = new Date(row.expires_at).getTime() < Date.now() + ttl - SESSION_RENEW_STEP_MS;
    await db.query(
      renew
        ? `UPDATE public.ptitbac_auth_sessions SET last_seen_at=now(), expires_at=$2 WHERE id=$1`
        : `UPDATE public.ptitbac_auth_sessions SET last_seen_at=now() WHERE id=$1`,
      renew ? [row.session_id, new Date(Date.now() + ttl)] : [row.session_id]
    );
    // Activité : un invité marqué inactif qui revient est conservé.
    await db.query(
      `UPDATE public.users SET last_seen=now(), last_active_at=now(), inactive_marked_at=NULL WHERE id=$1`,
      [row.user_id]
    );

    return {
      ok:true,
      account: {
        ...accountPayload({ ...row, kind: row.user_kind }, raw),
        deletionScheduledFor: row.deletion_scheduled_for ? new Date(row.deletion_scheduled_for).toISOString() : null,
        keptAfterInactivity: !!row.inactive_marked_at
      }
    };
  }

  /**
   * Nouvel invité : joueur permanent (users.id) + portefeuille + session
   * d'appareil, en une transaction. Le client ne reçoit qu'un jeton de session.
   */
  async function createGuest({ deviceLabel = "" } = {}) {
    const db = await schema();
    const walletToken = newWalletToken();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await insertWallet(client, walletToken);
      const user = await client.query(
        `INSERT INTO public.users(friend_code,username,avatar,wallet_token,lives,life_updated_at,last_seen,updated_at,kind,profile_completed,last_active_at)
         VALUES('AUTO','Joueur','/a1.webp',$1,5,now(),now(),now(),'guest',false,now())
         RETURNING id`,
        [walletToken]
      );
      const userId = user.rows[0].id;
      const session = await createSession(client, { userId, kind:"guest", deviceLabel });
      await logSecurity(client, userId, "guest_created", {});
      const account = await payloadFor(client, userId, session.raw);
      await client.query("COMMIT");
      return { ok:true, account, expiresAt:session.expiresAt.getTime() };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Ancien invité (jeton de portefeuille dans le navigateur) : obtient une
   * session d'appareil sans perdre sa progression. Refusé pour un portefeuille
   * de compte (il faut alors se connecter) ou suspendu.
   */
  async function legacyGuest({ walletToken, username = "", avatar = "", deviceLabel = "" } = {}) {
    const wallet = validWalletToken(walletToken);
    if (!wallet) return { ok:false, code:"invalid_wallet", error:"Profil invité introuvable." };
    const db = await schema();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      let found = await client.query(
        `SELECT u.id, u.admin_banned, u.merged_into, u.deleted_at,
                EXISTS(SELECT 1 FROM public.ptitbac_accounts a WHERE a.user_id=u.id) AS has_account
           FROM public.users u WHERE u.wallet_token=$1 LIMIT 1 FOR UPDATE`,
        [wallet]
      );
      let row = found.rows[0];
      if (row?.has_account) {
        await client.query("ROLLBACK");
        return { ok:false, code:"account_wallet", error:"Ce profil appartient à un compte. Connecte-toi." };
      }
      if (row?.admin_banned) {
        await client.query("ROLLBACK");
        return { ok:false, code:"account_suspended", error:"Ce compte est actuellement suspendu." };
      }
      if (row?.deleted_at) {
        await client.query("ROLLBACK");
        return { ok:false, code:"session_revoked", error:"Ce profil a été supprimé." };
      }
      if (row?.merged_into) {
        await client.query("ROLLBACK");
        return { ok:false, code:"session_revoked", error:"Ce profil a été rattaché à un compte. Connecte-toi à ce compte." };
      }
      if (!row) {
        // Invité qui n'avait encore jamais créé son profil social : ligne joueur créée maintenant.
        await insertWallet(client, wallet);
        const name = profileName(username);
        const cleanAvatar = PROFILE_AVATARS.includes(String(avatar || "")) ? String(avatar) : "/a1.webp";
        found = await client.query(
          `INSERT INTO public.users(friend_code,username,avatar,wallet_token,lives,life_updated_at,last_seen,updated_at,kind,profile_completed,last_active_at)
           VALUES('AUTO',$1,$2,$3,5,now(),now(),now(),'guest',$4,now())
           ON CONFLICT(wallet_token) DO UPDATE SET last_seen=now()
           RETURNING id`,
          [name || "Joueur", cleanAvatar, wallet, !!name]
        );
        row = found.rows[0];
      }
      await client.query(`UPDATE public.users SET kind='guest', last_active_at=now(), inactive_marked_at=NULL WHERE id=$1 AND kind<>'account'`, [row.id]);
      const session = await createSession(client, { userId:row.id, kind:"guest", deviceLabel });
      await logSecurity(client, row.id, "guest_session_from_wallet", {});
      const account = await payloadFor(client, row.id, session.raw);
      await client.query("COMMIT");
      await cleanupSessions(db, row.id);
      return { ok:true, account, expiresAt:session.expiresAt.getTime() };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Conversion invité → compte : on ajoute une méthode de connexion au joueur
   * existant. Aucune donnée n'est déplacée. Atomique, une seule fois (unicité
   * de ptitbac_accounts.user_id), joueur lu depuis la session, jamais du client.
   */
  async function upgradeGuest({ userId, sessionToken, email, password }) {
    const safeUserId = String(userId || "").trim();
    const raw = String(sessionToken || "").trim();
    if (!safeUserId || !validSessionToken(raw)) {
      return { ok:false, code:"session_required", error:"Reconnecte-toi à ton profil invité." };
    }
    const emailNormalized = normalizeEmail(email);
    if (!validEmail(emailNormalized)) return { ok:false, error:"Adresse e-mail invalide." };
    const passwordError = validatePassword(password);
    if (passwordError) return { ok:false, error:passwordError };

    const db = await schema();
    const credentials = await hashPassword(password);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const user = await client.query(
        `SELECT id, kind, admin_banned, merged_into, deleted_at, profile_completed
           FROM public.users WHERE id=$1 FOR UPDATE`,
        [safeUserId]
      );
      const row = user.rows[0];
      if (!row || row.merged_into || row.deleted_at) {
        await client.query("ROLLBACK");
        return { ok:false, code:"session_required", error:"Profil invité introuvable." };
      }
      if (row.admin_banned) {
        await client.query("ROLLBACK");
        return { ok:false, code:"account_suspended", error:"Ce compte est actuellement suspendu." };
      }
      const session = await client.query(
        `SELECT id FROM public.ptitbac_auth_sessions
          WHERE token_hash=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at > now()
          LIMIT 1`,
        [hashSessionToken(raw), safeUserId]
      );
      if (!session.rowCount) {
        await client.query("ROLLBACK");
        return { ok:false, code:"session_required", error:"Reconnecte-toi à ton profil invité." };
      }
      if (row.kind === "account") {
        await client.query("ROLLBACK");
        return { ok:false, code:"already_account", error:"Ce profil a déjà un compte." };
      }
      const account = await client.query(
        `INSERT INTO public.ptitbac_accounts
          (user_id,email_normalized,email_display,password_hash,password_salt,password_version,profile_completed,last_login_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,now())
         RETURNING id`,
        [safeUserId, emailNormalized, String(email || "").trim().slice(0, 254) || emailNormalized,
          credentials.hash, credentials.salt, credentials.version, row.profile_completed !== false]
      );
      await client.query(`UPDATE public.users SET kind='account', updated_at=now() WHERE id=$1`, [safeUserId]);
      await client.query(
        `UPDATE public.ptitbac_auth_sessions
            SET kind='account', account_id=$2, expires_at=$3, last_seen_at=now()
          WHERE id=$1`,
        [session.rows[0].id, account.rows[0].id, new Date(Date.now() + (options.sessionTtlMs ? sessionTtlMs : ACCOUNT_SESSION_TTL_MS))]
      );
      await logSecurity(client, safeUserId, "guest_upgraded", {});
      const payload = await payloadFor(client, safeUserId, raw);
      await client.query("COMMIT");
      invalidateSessionCache(payload?.walletToken);
      return { ok:true, account:payload };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      if (error?.code === "23505") {
        return /user_id/.test(String(error.constraint || error.detail || ""))
          ? { ok:false, code:"already_account", error:"Ce profil a déjà un compte." }
          : { ok:false, code:"email_taken", error:"Un compte utilise déjà cette adresse e-mail." };
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function completeProfile({ userId, walletToken, username, avatar }) {
    const safeUserId = String(userId || "").trim();
    const safeWalletToken = String(walletToken || "").trim().toLowerCase();
    const cleanUsername = normalizeUsername(username).slice(0, PROFILE_USERNAME_MAX_LENGTH);
    const cleanAvatar = String(avatar || "").trim();

    if (!safeUserId || !/^[a-f0-9]{48}$/i.test(safeWalletToken)) {
      return { ok:false, error:"Compte non connecté." };
    }
    const nameProblem = profileNameProblem(cleanUsername);
    if (nameProblem) {
      return { ok:false, error:nameProblem };
    }
    if (!PROFILE_AVATARS.includes(cleanAvatar)) {
      return { ok:false, error:"Choisis un avatar valide." };
    }

    const db = await schema();
    const client = await db.connect();
    try {
      await client.query("BEGIN");

      const userResult = await client.query(
        `UPDATE public.users
            SET username=$3, avatar=$4, updated_at=now(), last_seen=now()
          WHERE id=$1 AND wallet_token=$2
          RETURNING id,friend_code,username,avatar,wallet_token`,
        [safeUserId, safeWalletToken, cleanUsername, cleanAvatar]
      );

      if (!userResult.rowCount) {
        await client.query("ROLLBACK");
        return { ok:false, error:"Compte introuvable." };
      }

      for (const profileAvatar of PROFILE_AVATARS) {
        await client.query(
          `INSERT INTO public.ptitbac_inventory_items(wallet_token,item_type,item_id,source)
           VALUES($1,'avatar',$2,'default')
           ON CONFLICT(wallet_token,item_type,item_id) DO NOTHING`,
          [safeWalletToken, profileAvatar]
        );
      }

      await client.query(
        `INSERT INTO public.ptitbac_inventory_items(wallet_token,item_type,item_id,source)
         VALUES($1,'tag','tag_debutant','default')
         ON CONFLICT(wallet_token,item_type,item_id) DO NOTHING`,
        [safeWalletToken]
      );

      await client.query(
        `INSERT INTO public.ptitbac_inventory_equipped(wallet_token,avatar_id,frame_id,tag_id)
         VALUES($1,$2,'','tag_debutant')
         ON CONFLICT(wallet_token) DO UPDATE
           SET avatar_id=EXCLUDED.avatar_id,
               updated_at=now()`,
        [safeWalletToken, cleanAvatar]
      );

      await client.query(
        `UPDATE public.ptitbac_accounts
            SET profile_completed=true, updated_at=now()
          WHERE user_id=$1`,
        [safeUserId]
      );
      // Invité comme compte : le profil est choisi.
      await client.query(
        `UPDATE public.users SET profile_completed=true WHERE id=$1`,
        [safeUserId]
      );

      const walletResult = await client.query(
        `SELECT coins,gems
           FROM public.ptitbac_wallets
          WHERE token=$1
          LIMIT 1`,
        [safeWalletToken]
      );

      await client.query("COMMIT");

      const completed = await payloadFor(db, safeUserId);
      return {
        ok:true,
        account: completed || accountPayload({
          ...userResult.rows[0],
          user_id:safeUserId,
          ...(walletResult.rows[0] || {}),
          profile_completed:true
        })
      };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  async function logout({ sessionToken }) {
    const raw = String(sessionToken || "").trim();
    if (!validSessionToken(raw)) return { ok:true };

    const db = await schema();
    const revoked = await db.query(
      `UPDATE public.ptitbac_auth_sessions s
          SET revoked_at=COALESCE(s.revoked_at,now()), last_seen_at=now()
         FROM public.users u
        WHERE s.token_hash=$1 AND u.id=s.user_id
        RETURNING u.wallet_token`,
      [hashSessionToken(raw)]
    );
    // Tout chemin de déconnexion vide le cache de vérification des sockets.
    invalidateSessionCache(revoked.rows?.[0]?.wallet_token);
    return { ok:true };
  }

  return {
    ensureSchema:schema,
    register,
    login,
    resume,
    verifyCredentials,
    openSessionForUser,
    createGuest,
    legacyGuest,
    upgradeGuest,
    completeProfile,
    logout,
    logSecurity
  };
}

module.exports = {
  SESSION_TTL_MS,
  ACCOUNT_SESSION_TTL_MS,
  GUEST_SESSION_TTL_MS,
  deviceLabelFromUserAgent,
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  PROFILE_AVATARS,
  normalizeEmail,
  validEmail,
  normalizeUsername,
  validatePassword,
  hashPassword,
  verifyPassword,
  newWalletToken,
  newSessionToken,
  hashSessionToken,
  validSessionToken,
  createAccountAuthService
};
