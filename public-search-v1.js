/*
 * P'tit Bac — Recherche publique V1 (composant commun Classique / Bombe).
 *
 * Une seule interface, deux configurations :
 *   - salons.js → recherche publique Classique (room:state, quick:ready-state)
 *   - bombe.js  → recherche publique Bombe (bomb:state)
 *
 * Le rendu complet n'a lieu qu'une fois par salon. Ensuite update() modifie
 * seulement ce qui change (cartes, compteur, paramètres, compte à rebours) :
 * les animations en cours (bombe, emplacements en recherche) ne repartent
 * jamais de zéro quand un joueur arrive.
 *
 * Chat écrit : système de chat de salon existant (room:chat:history,
 * room:chat:send, room:chat:message). Aucun vocal en public.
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
    console.info("[Recherche]", message);
  };

  const icons = {
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H6m5-6-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.6" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2.4"/></svg>',
    gear: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Zm8.2 4.6-1.9.4a6.6 6.6 0 0 1-.7 1.7l1.1 1.6-1.6 1.6-1.6-1.1a6.6 6.6 0 0 1-1.7.7l-.4 1.9h-2.3l-.4-1.9a6.6 6.6 0 0 1-1.7-.7l-1.6 1.1-1.6-1.6 1.1-1.6a6.6 6.6 0 0 1-.7-1.7l-1.9-.4v-2.3l1.9-.4a6.6 6.6 0 0 1 .7-1.7L5 7.3l1.6-1.6 1.6 1.1a6.6 6.6 0 0 1 1.7-.7l.4-1.9h2.3l.4 1.9a6.6 6.6 0 0 1 1.7.7l1.6-1.1L18 7.3l-1.1 1.6a6.6 6.6 0 0 1 .7 1.7l1.9.4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5h14a2.5 2.5 0 0 1 2.5 2.5v8a2.5 2.5 0 0 1-2.5 2.5h-7.5L7 21v-3.5H5A2.5 2.5 0 0 1 2.5 15V7A2.5 2.5 0 0 1 5 4.5Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="8" cy="11" r="1.3" fill="currentColor"/><circle cx="12" cy="11" r="1.3" fill="currentColor"/><circle cx="16" cy="11" r="1.3" fill="currentColor"/></svg>',
    send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3 10 14M21 3l-7 18-4-7-7-4Z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    group: '<svg viewBox="0 0 64 40" aria-hidden="true"><circle cx="32" cy="12" r="9" fill="currentColor"/><path d="M15 40c1-10 8-16 17-16s16 6 17 16Z" fill="currentColor"/><circle cx="13" cy="17" r="6.5" fill="currentColor"/><path d="M0 40c.6-7 5.4-11 12-11 3 0 5.6.8 7.4 2.4C16.8 34 15.4 37 15 40Z" fill="currentColor"/><circle cx="51" cy="17" r="6.5" fill="currentColor"/><path d="M64 40c-.6-7-5.4-11-12-11-3 0-5.6.8-7.4 2.4 2.6 2.6 4 5.6 4.4 8.6Z" fill="currentColor"/></svg>'
  };

  /* ------------------------------------------------------------------ */
  /* Illustrations                                                       */

  // Bombe du gameplay : même image, même lueur et même mèche (bombe.css).
  function bombArt() {
    const sparks = Array.from({ length: 10 }, (_, i) =>
      `<i class="pbb-spark" style="--a:${i * 36 - 70}deg;--r:${14 + (i * 7) % 12}px;--t:${(0.55 + (i * 0.13) % 0.5).toFixed(2)}s;--w:${(-(i * 0.17) % 0.9).toFixed(2)}s"></i>`
    ).join("");
    return `
      <span class="pubq-bomb pbb-bomb-wrap is-lit">
        <img class="pbb-bomb" src="/bombe-bomb.png" alt="" draggable="false">
        <span class="pbb-fuse" aria-hidden="true">
          <i class="pbb-flame-outer"></i><i class="pbb-flame"></i><i class="pbb-flame-core"></i>
          ${sparks}
          <i class="pbb-ember e1"></i><i class="pbb-ember e2"></i><i class="pbb-ember e3"></i>
        </span>
      </span>`;
  }

  // Classique : cartes de lettres lumineuses (pas de bombe).
  function lettersArt() {
    return `
      <span class="pubq-letters" aria-hidden="true">
        <span class="pubq-letter is-left">A</span>
        <span class="pubq-letter is-center">B</span>
        <span class="pubq-letter is-right">C</span>
      </span>`;
  }

  /* ------------------------------------------------------------------ */
  /* Rendu                                                               */

  function playerSlotHtml(player) {
    if (!player) {
      return `
        <span class="pubq-spinner" aria-hidden="true"></span>
        <span class="pubq-slot-label">Recherche…</span>
        <span class="pubq-slot-group" aria-hidden="true">${icons.group}</span>`;
    }
    return `
      <span class="pubq-avatar pl-avatar" ${player.frameId ? `data-frame-id="${esc(player.frameId)}"` : ""}>${player.avatarHtml || ""}</span>
      <span class="pubq-name-row">
        <strong class="pubq-name">${esc(player.name || "Joueur")}</strong>
        ${player.isSelf ? '<em class="pubq-me">Toi</em>' : ""}
      </span>`;
  }

  function settingRow(item) {
    return `
      <div class="pubq-setting" data-setting="${esc(item.key)}">
        <span class="pubq-setting-icon">${item.icon && item.icon.startsWith("<") ? item.icon : `<img src="${esc(item.icon)}" alt="" draggable="false">`}</span>
        <span class="pubq-setting-label">${esc(item.label)}</span>
        <strong class="pubq-setting-value ${esc(item.valueClass || "")}">${esc(item.value)}</strong>
      </div>`;
  }

  function markup(cfg) {
    const max = Math.max(1, Number(cfg.maxPlayers) || 6);
    const slots = Array.from({ length: max }, (_, index) => `
      <div class="pubq-slot is-empty" data-slot="${index}" data-player-id=""></div>`).join("");

    return `
      <main class="screen pubq is-${esc(cfg.variant)} is-searching" data-variant="${esc(cfg.variant)}" data-code="${esc(cfg.code)}" aria-label="Recherche publique ${esc(cfg.modeLabel)}">
        <div class="pubq-decor" aria-hidden="true"><span>A</span><span>B</span><span>E</span></div>

        <header class="pubq-header">
          <button class="pubq-back" id="pubqBack" type="button" aria-label="Quitter la recherche">${icons.back}</button>
          <div class="pubq-brand">
            <img class="pubq-logo" src="/ptitbac.logo.png" alt="P’tit Bac" draggable="false">
            <span class="pubq-brand-tag">${esc(cfg.modeLabel)}${cfg.variant === "bomb" ? '<img src="/bombe-bomb.png" alt="" draggable="false">' : ""}</span>
          </div>
          <span class="pubq-public">${icons.group}<b>PUBLIC</b></span>
        </header>

        <section class="pubq-hero" aria-live="polite">
          <div class="pubq-art">
            <span class="pubq-rays" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
            <span class="pubq-halo" aria-hidden="true"></span>
            ${cfg.variant === "bomb" ? bombArt() : lettersArt()}
          </div>
          <h1 class="pubq-title">Recherche de joueurs…</h1>
          <p class="pubq-status"><span class="pubq-status-text">Recherche en cours</span><span class="pubq-sep"> · </span><b class="pubq-seconds">0</b> <span class="pubq-status-unit">secondes</span></p>
        </section>

        <section class="pubq-players" aria-labelledby="pubqPlayersTitle">
          <header class="pubq-players-head">
            <h2 id="pubqPlayersTitle">
              <img src="/friends.png" alt="" draggable="false">
              <span>Joueurs <span class="pubq-count">(0/${max})</span></span>
            </h2>
            <span class="pubq-online"><i aria-hidden="true"></i><span><b class="pubq-online-count">0</b> connecté<span class="pubq-online-plural">s</span></span></span>
          </header>
          <div class="pubq-grid">${slots}</div>
        </section>

        <div class="pubq-bottom">
          <section class="pubq-chat" aria-labelledby="pubqChatTitle">
            <header class="pubq-panel-head">
              <span class="pubq-panel-icon">${icons.chat}</span>
              <h2 id="pubqChatTitle">Chat écrit</h2>
              <span class="pubq-chip is-live"><i aria-hidden="true"></i><span class="pubq-chat-state">Disponible</span></span>
            </header>
            <ol class="pubq-messages" aria-live="polite" aria-label="Messages">
              <li class="pubq-empty-chat">Dis bonjour aux autres joueurs !</li>
            </ol>
            <form class="pubq-chat-form" autocomplete="off">
              <input class="pubq-chat-input" type="text" maxlength="160" placeholder="Écrire un message…" aria-label="Écrire un message" enterkeyhint="send">
              <button class="pubq-chat-send" type="submit" aria-label="Envoyer">${icons.send}</button>
            </form>
          </section>

          <section class="pubq-countdown" aria-live="assertive" hidden>
            <p class="pubq-countdown-label">La partie commence dans</p>
            <div class="pubq-countdown-ring">
              <strong class="pubq-countdown-number">3</strong>
            </div>
            <p class="pubq-countdown-note">Le chat est fermé, prépare-toi !</p>
          </section>

          <section class="pubq-settings" aria-labelledby="pubqSettingsTitle">
            <header class="pubq-panel-head">
              <span class="pubq-panel-icon">${icons.gear}</span>
              <h2 id="pubqSettingsTitle">Paramètres de la partie</h2>
              <span class="pubq-chip is-locked">${icons.lock}<span>Lecture seule</span></span>
            </header>
            <div class="pubq-setting-list">
              ${(cfg.settings || []).map(settingRow).join("")}
            </div>
          </section>
        </div>
      </main>`;
  }

  /* ------------------------------------------------------------------ */
  /* Contrôleur (un seul écran de recherche à la fois)                    */

  let active = null;

  function serverNow(cfg) {
    return Date.now() + (Number(cfg.serverOffsetMs) || 0);
  }

  function phaseOf(cfg) {
    return Number(cfg.countdownEndsAt) > serverNow(cfg) - 500 && Number(cfg.countdownEndsAt) > 0
      ? "countdown"
      : "searching";
  }

  function patchSlots(ctrl, cfg) {
    const players = cfg.players || [];
    const slots = [...ctrl.root.querySelectorAll(".pubq-slot")];
    slots.forEach((slot, index) => {
      const player = players[index] || null;
      const id = player ? String(player.id) : "";
      const signature = player ? `${id}|${player.name}|${player.avatarKey || ""}|${player.isSelf ? 1 : 0}|${player.frameId || ""}` : "";
      if (slot.dataset.signature === signature) return;
      const wasEmpty = !slot.dataset.playerId;
      slot.dataset.signature = signature;
      slot.dataset.playerId = id;
      slot.className = `pubq-slot ${player ? "is-player" : "is-empty"} ${player?.isSelf ? "is-self" : ""}`;
      if (player) slot.dataset.voicePlayerId = id;
      slot.innerHTML = playerSlotHtml(player);
      // Animation d'arrivée : une seule fois, quand une place se remplit.
      if (player && wasEmpty && ctrl.mountedAt && Date.now() - ctrl.mountedAt > 150) {
        slot.classList.add("is-new");
        setTimeout(() => slot.classList.remove("is-new"), 700);
      }
    });

    const max = slots.length;
    const count = ctrl.root.querySelector(".pubq-count");
    const countText = `(${players.length}/${max})`;
    if (count && count.textContent !== countText) {
      count.textContent = countText;
      count.classList.remove("is-bump");
      void count.offsetWidth;
      count.classList.add("is-bump");
    }
    const online = players.filter(player => player.connected !== false).length;
    const onlineNode = ctrl.root.querySelector(".pubq-online-count");
    if (onlineNode && onlineNode.textContent !== String(online)) onlineNode.textContent = String(online);
    const plural = ctrl.root.querySelector(".pubq-online-plural");
    if (plural) plural.hidden = online <= 1;
  }

  function patchSettings(ctrl, cfg) {
    for (const item of cfg.settings || []) {
      const value = ctrl.root.querySelector(`.pubq-setting[data-setting="${CSS.escape(item.key)}"] .pubq-setting-value`);
      if (value && value.textContent !== String(item.value)) value.textContent = String(item.value);
    }
  }

  function tick() {
    const ctrl = active;
    if (!ctrl?.root?.isConnected) return stopTicker();
    const cfg = ctrl.cfg;
    const phase = phaseOf(cfg);

    if (phase !== ctrl.phase) {
      ctrl.phase = phase;
      ctrl.root.classList.toggle("is-countdown", phase === "countdown");
      ctrl.root.classList.toggle("is-searching", phase !== "countdown");
      setChatOpen(ctrl, phase !== "countdown");
      ctrl.root.querySelector(".pubq-countdown").hidden = phase !== "countdown";
      ctrl.root.querySelector(".pubq-title").textContent =
        phase === "countdown" ? "Joueurs trouvés !" : "Recherche de joueurs…";
      if (phase === "countdown") playCountdownSound(ctrl);
    }

    if (phase === "countdown") {
      const left = Math.max(0, Math.ceil((Number(cfg.countdownEndsAt) - serverNow(cfg)) / 1000));
      const label = left > 0 ? String(left) : "Go !";
      const number = ctrl.root.querySelector(".pubq-countdown-number");
      if (number && number.textContent !== label) {
        number.textContent = label;
        number.classList.remove("is-pop");
        void number.offsetWidth;
        number.classList.add("is-pop");
      }
      setStatus(ctrl, "Lancement de la partie", null);
      return;
    }

    const started = Number(cfg.searchStartedAt) || ctrl.mountedServerAt;
    const elapsed = Math.max(0, Math.floor((serverNow(cfg) - started) / 1000));
    const minLeft = Math.ceil((started + (Number(cfg.searchMinMs) || 0) - serverNow(cfg)) / 1000);
    const full = (cfg.players || []).length >= (Number(cfg.maxPlayers) || 6);
    setStatus(ctrl, full ? "Groupe complet" : minLeft > 0 ? "Recherche en cours" : "Finalisation du groupe", elapsed);
  }

  function setStatus(ctrl, text, seconds) {
    const status = ctrl.root.querySelector(".pubq-status");
    const textNode = status?.querySelector(".pubq-status-text");
    if (textNode && textNode.textContent !== text) textNode.textContent = text;
    const secondsNode = status?.querySelector(".pubq-seconds");
    const unit = status?.querySelector(".pubq-status-unit");
    const showSeconds = seconds !== null && seconds !== undefined;
    status?.classList.toggle("is-plain", !showSeconds);
    if (showSeconds && secondsNode) {
      const value = String(seconds);
      if (secondsNode.textContent !== value) secondsNode.textContent = value;
      if (unit) unit.textContent = seconds > 1 ? "secondes" : "seconde";
    }
  }

  let tickerHandle = 0;
  function startTicker() {
    if (tickerHandle) return;
    tickerHandle = setInterval(tick, 200);
  }
  function stopTicker() {
    clearInterval(tickerHandle);
    tickerHandle = 0;
  }

  function playCountdownSound(ctrl) {
    if (ctrl.soundPlayed) return;
    ctrl.soundPlayed = true;
    try {
      const audio = new Audio("/ptitbac-countdown-neon.mp3");
      audio.volume = 0.78;
      audio.play()?.catch?.(() => {});
      ctrl.audio = audio;
    } catch {}
  }

  /* ------------------------------------------------------------------ */
  /* Chat écrit (système de chat de salon existant)                       */

  function chatPayload(ctrl, extra = {}) {
    const chat = ctrl.cfg.chat || {};
    return {
      code: String(chat.code || ctrl.cfg.code || ""),
      playerId: String(chat.playerId || ""),
      name: String(chat.name || "Joueur"),
      avatar: String(chat.avatar || ""),
      ...extra
    };
  }

  function setChatOpen(ctrl, open) {
    const input = ctrl.root.querySelector(".pubq-chat-input");
    const send = ctrl.root.querySelector(".pubq-chat-send");
    const state = ctrl.root.querySelector(".pubq-chat-state");
    const chip = ctrl.root.querySelector(".pubq-chat .pubq-chip");
    const panel = ctrl.root.querySelector(".pubq-chat");
    if (input) {
      input.disabled = !open;
      if (!open) input.blur();
    }
    if (send) send.disabled = !open;
    if (panel) {
      panel.setAttribute("aria-hidden", open ? "false" : "true");
      panel.inert = !open;
    }
    if (state) state.textContent = open ? (ctrl.messages.length ? "Actif" : "Disponible") : "Fermé";
    chip?.classList.toggle("is-live", open);
  }

  function messageAvatar(ctrl, message) {
    const player = (ctrl.cfg.players || []).find(item => String(item.id) === String(message.playerId));
    if (player?.avatarHtml) return player.avatarHtml;
    const raw = String(message.avatar || "");
    if (/^\/[a-z0-9._/-]+\.(webp|png|jpe?g)$/i.test(raw)) return `<img src="${esc(raw)}" alt="" draggable="false">`;
    return `<span>${esc(String(message.name || "?").charAt(0).toUpperCase())}</span>`;
  }

  function renderMessages(ctrl) {
    const list = ctrl.root.querySelector(".pubq-messages");
    if (!list) return;
    if (!ctrl.messages.length) {
      list.innerHTML = '<li class="pubq-empty-chat">Dis bonjour aux autres joueurs !</li>';
      return;
    }
    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.innerHTML = ctrl.messages.slice(-60).map(message => {
      const self = String(message.playerId) === String(ctrl.cfg.chat?.playerId);
      return `
        <li class="pubq-message ${self ? "is-self" : ""}" data-id="${esc(message.id)}">
          <span class="pubq-message-avatar">${messageAvatar(ctrl, message)}</span>
          <span class="pubq-message-body"><b>${esc(message.name || "Joueur")} :</b> ${esc(message.content)}</span>
        </li>`;
    }).join("");
    if (nearBottom || ctrl.forceScroll) list.scrollTop = list.scrollHeight;
    ctrl.forceScroll = false;
    const state = ctrl.root.querySelector(".pubq-chat-state");
    if (state && ctrl.phase !== "countdown") state.textContent = "Actif";
  }

  function addMessage(ctrl, message) {
    if (!message?.id || ctrl.messageIds.has(message.id)) return;
    ctrl.messageIds.add(message.id);
    ctrl.messages.push(message);
    renderMessages(ctrl);
  }

  function loadHistory(ctrl) {
    if (typeof socket === "undefined") return;
    const payload = chatPayload(ctrl);
    if (!payload.code || !payload.playerId) return;
    socket.emit("room:chat:history", payload, res => {
      if (active !== ctrl || !res?.ok) return;
      ctrl.forceScroll = true;
      for (const message of res.messages || []) addMessage(ctrl, message);
    });
  }

  function bindChat(ctrl) {
    const form = ctrl.root.querySelector(".pubq-chat-form");
    const input = ctrl.root.querySelector(".pubq-chat-input");
    form?.addEventListener("submit", event => {
      event.preventDefault();
      if (ctrl.phase === "countdown" || ctrl.sending) return;
      const content = String(input.value || "").trim();
      if (!content) return;
      ctrl.sending = true;
      socket.emit("room:chat:send", chatPayload(ctrl, { content }), res => {
        ctrl.sending = false;
        if (!res?.ok) return say(res?.error || "Message non envoyé.");
        input.value = "";
        ctrl.forceScroll = true;
        addMessage(ctrl, res.message);
      });
    });
  }

  function onChatMessage(message) {
    const ctrl = active;
    if (!ctrl?.root?.isConnected) return;
    if (String(message?.roomCode || "") !== String(chatPayload(ctrl).code)) return;
    if (String(message.playerId) === String(ctrl.cfg.chat?.playerId)) ctrl.forceScroll = true;
    addMessage(ctrl, message);
  }

  let chatListening = false;
  function listenChat() {
    if (chatListening || typeof socket === "undefined") return;
    chatListening = true;
    socket.on("room:chat:message", onChatMessage);
  }

  /* ------------------------------------------------------------------ */
  /* API                                                                  */

  function isMounted(variant, code) {
    return !!active?.root?.isConnected &&
      active.cfg.variant === variant &&
      String(active.cfg.code) === String(code);
  }

  function mount(root, cfg, handlers = {}) {
    destroy();
    if (!root) return null;
    const ctrl = {
      root,
      cfg,
      handlers,
      phase: "",
      messages: [],
      messageIds: new Set(),
      sending: false,
      mountedAt: Date.now(),
      mountedServerAt: serverNow(cfg),
      soundPlayed: false
    };
    active = ctrl;

    root.querySelector("#pubqBack")?.addEventListener("click", () => handlers.onBack?.());
    bindChat(ctrl);
    listenChat();
    patchSlots(ctrl, cfg);
    tick();
    startTicker();
    loadHistory(ctrl);
    return ctrl;
  }

  function update(cfg) {
    const ctrl = active;
    if (!ctrl?.root?.isConnected) return false;
    ctrl.cfg = cfg;
    patchSlots(ctrl, cfg);
    patchSettings(ctrl, cfg);
    tick();
    return true;
  }

  function destroy() {
    if (!active) return;
    try { active.audio?.pause?.(); } catch {}
    active = null;
    stopTicker();
  }

  window.PtitBacPublicSearch = Object.freeze({
    markup,
    mount,
    update,
    destroy,
    isMounted,
    icons
  });
})();
