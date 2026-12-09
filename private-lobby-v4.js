/*
 * P'tit Bac — Salon privé V4 (composant commun Classique / Bombe).
 *
 * Une seule interface, deux configurations :
 *   - salons.js  → salon privé Classique (session.state, events room:*)
 *   - bombe.js   → salon privé Bombe (état Bombe, events bomb:*)
 *
 * Le composant ne connaît aucune règle de jeu : il reçoit des données déjà
 * prêtes (paramètres, joueurs, droits) et appelle les actions fournies.
 * Le vocal et le chat reprennent les identifiants historiques
 * (#plVoiceMic, #plVoiceHeadphones, #plVoiceSettings, #plRoomChatOpen) :
 * ui-runtime-v1.js les pilote, comme dans l'ancien salon.
 */
(() => {
  "use strict";

  const esc = value => String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

  const say = message => {
    try {
      if (typeof toast === "function") return toast(message);
    } catch {}
    console.info("[Salon]", message);
  };

  /* ------------------------------------------------------------------ */
  /* Icônes (SVG en ligne, couleur héritée)                              */

  const svg = {
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H6m5-6-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="3" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>',
    lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.6" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Zm8.2 4.6-1.9.4a6.6 6.6 0 0 1-.7 1.7l1.1 1.6-1.6 1.6-1.6-1.1a6.6 6.6 0 0 1-1.7.7l-.4 1.9h-2.3l-.4-1.9a6.6 6.6 0 0 1-1.7-.7l-1.6 1.1-1.6-1.6 1.1-1.6a6.6 6.6 0 0 1-.7-1.7l-1.9-.4v-2.3l1.9-.4a6.6 6.6 0 0 1 .7-1.7L5 7.3l1.6-1.6 1.6 1.1a6.6 6.6 0 0 1 1.7-.7l.4-1.9h2.3l.4 1.9a6.6 6.6 0 0 1 1.7.7l1.6-1.1L18 7.3l-1.1 1.6a6.6 6.6 0 0 1 .7 1.7l1.9.4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="2.1"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21m-3.5 0h7" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>',
    headphones: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 16 0v3" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/><rect x="3.5" y="14" width="4.5" height="6.5" rx="2" fill="none" stroke="currentColor" stroke-width="2.1"/><rect x="16" y="14" width="4.5" height="6.5" rx="2" fill="none" stroke="currentColor" stroke-width="2.1"/></svg>',
    chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5h14a2.5 2.5 0 0 1 2.5 2.5v8a2.5 2.5 0 0 1-2.5 2.5h-7.5L7 21v-3.5H5A2.5 2.5 0 0 1 2.5 15V7A2.5 2.5 0 0 1 5 4.5Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="8" cy="11" r="1.3" fill="currentColor"/><circle cx="12" cy="11" r="1.3" fill="currentColor"/><circle cx="16" cy="11" r="1.3" fill="currentColor"/></svg>',
    chevron: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    left: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    right: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    share: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5.5" r="2.8" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="6" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="18" cy="18.5" r="2.8" fill="none" stroke="currentColor" stroke-width="2"/><path d="m8.5 10.7 7-3.9m-7 6.5 7 3.9" stroke="currentColor" stroke-width="2"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4.5 12.5 5 5 10-11" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5Z" fill="currentColor"/></svg>',
    group: '<svg viewBox="0 0 64 40" aria-hidden="true"><circle cx="32" cy="12" r="9" fill="currentColor"/><path d="M15 40c1-10 8-16 17-16s16 6 17 16Z" fill="currentColor"/><circle cx="13" cy="17" r="6.5" fill="currentColor"/><path d="M0 40c.6-7 5.4-11 12-11 3 0 5.6.8 7.4 2.4C16.8 34 15.4 37 15 40Z" fill="currentColor"/><circle cx="51" cy="17" r="6.5" fill="currentColor"/><path d="M64 40c-.6-7-5.4-11-12-11-3 0-5.6.8-7.4 2.4 2.6 2.6 4 5.6 4.4 8.6Z" fill="currentColor"/></svg>',
    eye: '<svg viewBox="0 0 48 48" aria-hidden="true"><defs><linearGradient id="plv4Eye" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7ef0ff"/><stop offset="1" stop-color="#b35cff"/></linearGradient></defs><path d="M4 24s7.5-13 20-13 20 13 20 13-7.5 13-20 13S4 24 4 24Z" fill="url(#plv4Eye)" opacity=".9"/><circle cx="24" cy="24" r="8" fill="#1a0b4a"/><circle cx="24" cy="24" r="4.2" fill="#fff"/><circle cx="26" cy="22" r="1.6" fill="#1a0b4a"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>'
  };

  const crownImg = '<img class="plv4-crown" src="/admin-crown.png" alt="Hôte" draggable="false">';

  /* ------------------------------------------------------------------ */
  /* Rendu                                                               */

  function iconMarkup(icon) {
    if (!icon) return "";
    if (icon.startsWith("<")) return icon;
    if (svg[icon]) return svg[icon];
    return `<img src="${esc(icon)}" alt="" draggable="false">`;
  }

  function settingRow(item) {
    const editable = !!item.editable;
    const control = item.kind === "toggle"
      ? `
        <button
          type="button"
          class="plv4-toggle ${item.on ? "is-on" : ""}"
          role="switch"
          aria-checked="${item.on ? "true" : "false"}"
          aria-label="${esc(item.label)} : ${item.on ? "oui" : "non"}"
          ${editable ? `data-plv4-toggle="${esc(item.key)}"` : "disabled"}
        >
          <span class="plv4-toggle-label is-no">NON</span>
          <span class="plv4-toggle-label is-yes">OUI</span>
          <i aria-hidden="true"></i>
        </button>`
      : `
        <div class="plv4-stepper ${editable ? "" : "is-readonly"}">
          <button type="button" class="plv4-step"
            ${editable ? `data-plv4-step="${esc(item.key)}" data-dir="-1"` : "disabled tabindex=\"-1\""}
            aria-label="${esc(item.label)} : valeur précédente">${svg.left}</button>
          <strong class="${esc(item.valueClass || "")}">${esc(item.value)}</strong>
          <button type="button" class="plv4-step"
            ${editable ? `data-plv4-step="${esc(item.key)}" data-dir="1"` : "disabled tabindex=\"-1\""}
            aria-label="${esc(item.label)} : valeur suivante">${svg.right}</button>
        </div>`;

    return `
      <div class="plv4-setting" data-setting="${esc(item.key)}">
        <span class="plv4-setting-icon">${iconMarkup(item.icon)}</span>
        <span class="plv4-setting-copy">
          <b>${esc(item.label)}</b>
          <small>${esc(item.desc || "")}</small>
        </span>
        ${control}
      </div>`;
  }

  function playerCard(player) {
    const status = player.offline ? "Hors ligne" : player.ready ? "Prêt" : "Pas prêt";
    const level = player.isBot
      ? '<span class="plv4-level is-bot">Bot</span>'
      : player.level > 0
        ? `<span class="plv4-level">Niv. ${esc(player.level)}</span>`
        : '<span class="plv4-level is-unknown">Niv. —</span>';

    return `
      <article
        class="plv4-card pl-player ${player.isHost ? "is-host" : ""} ${player.isSelf ? "is-self" : ""} ${player.ready ? "is-ready" : ""} ${player.offline ? "is-offline" : ""}"
        data-voice-player-id="${esc(player.id)}"
        ${player.profileAttr ? `${player.profileAttr}="${esc(player.id)}" role="button" tabindex="0"` : ""}
        aria-label="${esc(player.name)}${player.isHost ? ", hôte" : ""}, ${status}"
      >
        ${player.isHost ? crownImg : ""}
        <div class="plv4-avatar pl-avatar" ${player.frameId ? `data-frame-id="${esc(player.frameId)}"` : ""}>${player.avatarHtml || ""}</div>
        <strong class="plv4-name">${esc(player.name || "Joueur")}</strong>
        ${level}
        <small class="plv4-status"><i aria-hidden="true"></i>${status}</small>
        ${player.canKick
          ? `<button class="plv4-kick" type="button" ${player.kickAttr || "data-plv4-kick"}="${esc(player.id)}" aria-label="Retirer ${esc(player.name)}">${svg.close}</button>`
          : ""}
      </article>`;
  }

  function emptyCard() {
    return `
      <div class="plv4-card plv4-empty" aria-label="Place libre">
        <span class="plv4-empty-plus">${svg.plus}</span>
        <span class="plv4-empty-label">Place libre</span>
        <span class="plv4-empty-group">${svg.group}</span>
      </div>`;
  }

  /**
   * cfg = {
   *   variant: "classic" | "bomb", code, title, modeLabel,
   *   privacy: { label },  (badge d'information, non cliquable)
   *   settings: [{ key, label, desc, icon, value, valueClass, kind, on, editable }],
   *   infoLines: [texte],
   *   players: [{ id, name, avatarHtml, frameId, level, isHost, isSelf, isBot,
   *               ready, offline, canKick, profileAttr, kickAttr }],
   *   maxPlayers, ready, readyBusy, isHost, canStart, startHint,
   *   extraActions: html, extraHtml: html
   * }
   */
  function markup(cfg) {
    const players = cfg.players || [];
    const slots = Math.max(players.length, Number(cfg.maxPlayers) || players.length);
    const empty = Math.max(0, slots - players.length);
    const privacy = cfg.privacy || { label: "Privé" };

    return `
      <main class="screen plv4 is-${esc(cfg.variant)}" data-lobby-kind="private" data-variant="${esc(cfg.variant)}" style="--rows:${Math.max(1, Math.ceil(slots / 3))}">
        <div class="plv4-decor" aria-hidden="true"><span>A</span><span>B</span><span>C</span></div>

        <header class="plv4-header">
          <button id="lobbyV5Leave" class="plv4-back" type="button" aria-label="Quitter le salon">${svg.back}</button>
          <img class="plv4-logo" src="/ptitbac.logo.png" alt="P’tit Bac" draggable="false">
          <div class="plv4-title">
            <h1>${esc(cfg.title || "Salon Privé")}</h1>
            <div class="plv4-badges">
              <span class="plv4-mode-badge">${cfg.variant === "bomb" ? '<img src="/bombe-bomb.png" alt="" draggable="false">' : ""}${esc(cfg.modeLabel)}</span>
              <button
                class="plv4-privacy"
                type="button"
                disabled
                aria-label="Salon ${esc(String(privacy.label).toLowerCase())}"
                title="Accès par code ou invitation"
              >${svg.lock}<span>${esc(privacy.label)}</span></button>
            </div>
          </div>
          <button id="copyCode" class="plv4-code" type="button" aria-label="Copier le code du salon ${esc(cfg.code)}">
            <small>Code salon</small>
            <strong>${esc(cfg.code)}</strong>
            <span class="plv4-code-copy">${svg.copy}</span>
          </button>
        </header>

        <div class="plv4-top">
          <section class="plv4-settings" aria-labelledby="plv4SettingsTitle">
            <h2 id="plv4SettingsTitle">
              <span class="plv4-settings-gear">${svg.gear}</span>
              <span>Paramètres de la partie</span>
              <button class="plv4-info" id="plv4Info" type="button" aria-label="À propos des paramètres" aria-expanded="false">i</button>
            </h2>
            <div class="plv4-setting-list">
              ${(cfg.settings || []).map(settingRow).join("")}
            </div>
            ${cfg.isHost ? "" : '<p class="plv4-settings-note">Seul l’hôte peut modifier les paramètres.</p>'}
            <div class="plv4-info-pop" id="plv4InfoPop" hidden>
              ${(cfg.infoLines || []).map(line => `<p>${line}</p>`).join("")}
            </div>
          </section>

          <aside class="plv4-comms pl-v3-comms" aria-label="Communication du salon">
            <section class="plv4-voice pl-v3-voice">
              <div class="plv4-voice-head">
                <span class="plv4-voice-mic">${svg.mic}</span>
                <span class="plv4-voice-copy">
                  <strong>Vocal</strong>
                  <small class="pl-voice-status"><i aria-hidden="true"></i><span>Appuie pour rejoindre</span></small>
                </span>
                <span class="plv4-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
              </div>
              <div class="plv4-voice-actions">
                <button id="plVoiceMic" type="button" aria-label="Micro : rejoindre le vocal ou couper le micro">${svg.mic}</button>
                <button id="plVoiceHeadphones" type="button" aria-label="Casque : couper ou rétablir le son">${svg.headphones}</button>
                <button id="plVoiceSettings" type="button" aria-label="Réglages vocaux">${svg.gear}</button>
              </div>
            </section>

            <button id="plRoomChatOpen" class="plv4-chat pl-v3-textchat" type="button" aria-label="Ouvrir le chat du salon">
              <span class="plv4-chat-icon">${svg.chat}</span>
              <strong>Chat</strong>
              <em class="pl-room-chat-badge" hidden>0</em>
              <span class="plv4-chat-chevron">${svg.chevron}</span>
            </button>
          </aside>
        </div>

        <section class="plv4-players" aria-labelledby="plv4PlayersTitle">
          <header class="plv4-players-head">
            <h2 id="plv4PlayersTitle">
              <img src="/friends.png" alt="" draggable="false">
              <span>Joueurs <span class="plv4-count">(${players.length}/${slots})</span></span>
            </h2>
            <div class="plv4-social">
              <button id="inviteFriendsBtn" class="plv4-invite" type="button">
                <img src="/friends.png" alt="" draggable="false"><span>Inviter des amis</span>
              </button>
              <button id="plShare" class="plv4-share" type="button" aria-label="Partager le salon">${svg.share}</button>
            </div>
          </header>
          <div class="plv4-grid">
            ${players.map(playerCard).join("")}
            ${Array.from({ length: empty }, emptyCard).join("")}
          </div>
          ${cfg.extraActions || ""}
        </section>

        <footer class="plv4-actions">
          <button
            id="plReady"
            class="plv4-ready ${cfg.ready ? "is-ready selected" : ""}"
            type="button"
            aria-pressed="${cfg.ready ? "true" : "false"}"
            ${cfg.readyBusy ? "disabled" : ""}
          >
            ${svg.check}<span>${cfg.ready ? "Prêt !" : "Prêt"}</span>
            ${cfg.ready ? '<small>Appuie pour annuler</small>' : ""}
          </button>
          <button
            ${cfg.isHost ? 'id="startBtn"' : ""}
            class="plv4-start"
            type="button"
            ${cfg.isHost && cfg.canStart ? "" : "disabled"}
            aria-describedby="plv4StartHint"
          >${svg.play}<span>Lancer la partie</span></button>
          <p class="plv4-start-hint" id="plv4StartHint">${esc(cfg.startHint || "")}</p>
        </footer>

        ${cfg.extraHtml || ""}
      </main>`;
  }

  /**
   * Branche les interactions communes. Les actions propres au mode sont
   * passées par `handlers` ; un handler absent laisse le bouton à l'appelant
   * (salons.js garde ses écouteurs historiques par identifiant).
   */
  function bind(root, cfg, handlers = {}) {
    if (!root) return;

    const info = root.querySelector("#plv4Info");
    const pop = root.querySelector("#plv4InfoPop");
    info?.addEventListener("click", event => {
      event.stopPropagation();
      pop.hidden = !pop.hidden;
      info.setAttribute("aria-expanded", String(!pop.hidden));
    });
    root.addEventListener("click", event => {
      if (pop && !pop.hidden && !event.target.closest?.("#plv4InfoPop, #plv4Info")) {
        pop.hidden = true;
        info?.setAttribute("aria-expanded", "false");
      }
    });

    if (handlers.onStep) {
      root.querySelectorAll("[data-plv4-step]").forEach(button => {
        button.addEventListener("click", event => {
          event.preventDefault();
          handlers.onStep(button.dataset.plv4Step, Number(button.dataset.dir) || 1, button);
        });
      });
    }

    if (handlers.onToggle) {
      root.querySelectorAll("[data-plv4-toggle]").forEach(button => {
        button.addEventListener("click", event => {
          event.preventDefault();
          handlers.onToggle(button.dataset.plv4Toggle, button);
        });
      });
    }

    const on = (selector, handler) => {
      if (typeof handler !== "function") return;
      root.querySelector(selector)?.addEventListener("click", handler);
    };

    on("#lobbyV5Leave", handlers.onBack);
    // Une clé présente mais nulle signifie « géré ailleurs » (salons.js).
    const pickHandler = (key, fallback) => (key in handlers ? handlers[key] : fallback);
    on("#copyCode", pickHandler("onCopy", () => copyCode(cfg.code)));
    on("#plShare", pickHandler("onShare", () => shareCode(cfg.code, cfg.variant)));
    on("#plReady", handlers.onReady);
    on("#startBtn", handlers.onStart);
    on("#inviteFriendsBtn", pickHandler("onInvite", () => openInvite(cfg.code)));

    if (handlers.onKick) {
      root.querySelectorAll("[data-plv4-kick]").forEach(button => {
        button.addEventListener("click", event => {
          event.stopPropagation();
          handlers.onKick(button.dataset.plv4Kick);
        });
      });
    }

    if (cfg.variant === "classic") watchFloatingActions();

    // Vocal / chat : ui-runtime rafraîchit l'état sur le nouveau DOM.
    try { window.PtitBacRoomComms?.sync?.(); } catch {}
  }

  /* ------------------------------------------------------------------ */
  /* Barre d'action Classique collée en bas sur les petits écrans.        */
  /* Le CSS la rend « sticky » ; ici on signale seulement quand elle      */
  /* flotte au-dessus du contenu pour afficher son fond.                  */

  let floatingWatched = false;

  function updateFloatingActions() {
    const main = document.querySelector("main.plv4.is-classic");
    const bar = main?.querySelector(".plv4-actions");
    if (!bar) return;
    const viewport = window.visualViewport?.height || window.innerHeight || 0;
    // La barre flotte tant que le bas du salon est encore sous l'écran.
    const floating = main.getBoundingClientRect().bottom > viewport + 2;
    bar.classList.toggle("is-floating", floating);
  }

  function watchFloatingActions() {
    if (!floatingWatched) {
      floatingWatched = true;
      const update = () => requestAnimationFrame(updateFloatingActions);
      document.addEventListener("scroll", update, { passive: true, capture: true });
      window.addEventListener("resize", update, { passive: true });
      window.visualViewport?.addEventListener?.("resize", update, { passive: true });
    }
    updateFloatingActions();
    requestAnimationFrame(updateFloatingActions);
  }

  async function copyCode(code) {
    try {
      await navigator.clipboard.writeText(String(code || ""));
      say("Code copié !");
    } catch {
      say(`Code : ${code}`);
    }
  }

  async function shareCode(code, variant) {
    const text = `Rejoins mon salon P’tit Bac${variant === "bomb" ? " (mode Bombe)" : ""} avec le code ${code}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: "P’tit Bac", text });
      } else {
        await copyCode(code);
      }
    } catch (error) {
      if (error?.name !== "AbortError") say(`Code : ${code}`);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Invitation des amis (friends:list / friends:invite)                  */

  function inviteIdentity(extra = {}) {
    return {
      walletToken: localStorage.getItem("petitbac_walletToken") || "",
      username: localStorage.getItem("petitbac_profile_name") || "Joueur",
      avatar: localStorage.getItem("petitbac_profile_icon") || "🐼",
      ...extra
    };
  }

  function friendAvatar(friend) {
    const raw = String(friend?.avatar || "");
    if (/^\/[a-z0-9._/-]+\.(webp|png|jpe?g)$/i.test(raw) || /^data:image\//i.test(raw)) {
      return `<img src="${esc(raw)}" alt="" draggable="false">`;
    }
    return `<span>${esc(raw || String(friend?.username || "?").charAt(0).toUpperCase())}</span>`;
  }

  function closeInvite() {
    document.getElementById("plv4InviteOverlay")?.remove();
  }

  function renderInviteList(overlay, friends, loading) {
    const list = overlay.querySelector(".plv4-invite-list");
    if (!list) return;
    if (loading) {
      list.innerHTML = '<p class="plv4-invite-empty"><span class="plv4-spinner"></span>Chargement des amis…</p>';
      return;
    }
    if (!friends.length) {
      list.innerHTML = `
        <div class="plv4-invite-empty">
          <img src="/friends.png" alt="">
          <strong>Aucun ami disponible</strong>
          <small>Ajoute des amis depuis l’accueil pour les inviter ici.</small>
        </div>`;
      return;
    }
    list.innerHTML = friends.map(friend => `
      <article class="plv4-invite-friend">
        <span class="plv4-invite-avatar">${friendAvatar(friend)}</span>
        <span class="plv4-invite-copy">
          <strong>${esc(friend.username || "Joueur")}</strong>
          <small class="${friend.online ? "is-online" : ""}">${friend.online ? "En ligne" : "Hors ligne"}</small>
        </span>
        <button type="button" data-plv4-invite="${esc(friend.id)}">Inviter</button>
      </article>`).join("");
  }

  function openInvite(code) {
    if (typeof socket === "undefined") return say("Connexion indisponible.");
    closeInvite();

    const overlay = document.createElement("div");
    overlay.id = "plv4InviteOverlay";
    overlay.className = "plv4-invite-overlay";
    overlay.innerHTML = `
      <section class="plv4-invite-sheet" role="dialog" aria-modal="true" aria-labelledby="plv4InviteTitle">
        <header>
          <div>
            <small>SALON ${esc(code)}</small>
            <h2 id="plv4InviteTitle">Inviter des amis</h2>
          </div>
          <button type="button" class="plv4-invite-close" aria-label="Fermer">${svg.close}</button>
        </header>
        <div class="plv4-invite-list"></div>
      </section>`;
    document.body.appendChild(overlay);

    overlay.addEventListener("click", event => {
      if (event.target === overlay || event.target.closest(".plv4-invite-close")) closeInvite();
    });
    overlay.addEventListener("keydown", event => {
      if (event.key === "Escape") closeInvite();
    });
    overlay.querySelector(".plv4-invite-close")?.focus();

    renderInviteList(overlay, [], true);
    socket.emit("friends:list", inviteIdentity(), res => {
      if (!overlay.isConnected) return;
      if (!res?.ok) {
        say(res?.error || "Impossible de charger tes amis.");
        return renderInviteList(overlay, [], false);
      }
      renderInviteList(overlay, Array.isArray(res.friends) ? res.friends : [], false);
    });

    overlay.addEventListener("click", event => {
      const button = event.target.closest?.("[data-plv4-invite]");
      if (!button) return;
      button.disabled = true;
      socket.emit("friends:invite", inviteIdentity({ friendId: button.dataset.plv4Invite, roomCode: code }), res => {
        if (!res?.ok) {
          button.disabled = false;
          return say(res?.error || "Invitation impossible.");
        }
        button.classList.add("is-sent");
        button.textContent = res.delivered ? "Envoyé ✓" : "Hors ligne";
        say(res.delivered ? "Invitation envoyée !" : "Ami hors ligne pour le moment.");
      });
    });
  }

  window.PtitBacPrivateLobby = Object.freeze({
    markup,
    bind,
    openInvite,
    closeInvite,
    copyCode,
    shareCode,
    icons: svg
  });
})();
