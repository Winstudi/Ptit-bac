(() => {
  "use strict";

  const adminState = {
    admin: false,
    infiniteCoins: false,
    infiniteLives: false
  };

  function walletToken() {
    return String(
      window.session?.walletToken ||
      localStorage.getItem("petitbac_walletToken") ||
      ""
    ).trim();
  }

  function applyAdminClasses() {
    const root = document.documentElement;

    root.classList.toggle(
      "ptb-admin-infinite-coins",
      !!adminState.admin && !!adminState.infiniteCoins
    );

    root.classList.toggle(
      "ptb-admin-infinite-lives",
      !!adminState.admin && !!adminState.infiniteLives
    );
  }

  function refreshAdminState() {
    if (
      document.hidden ||
      typeof socket === "undefined" ||
      !socket?.connected
    ) {
      return;
    }

    const token = walletToken();

    if (!token) {
      adminState.admin = false;
      adminState.infiniteCoins = false;
      adminState.infiniteLives = false;
      window.PtitBacAdminDisplayState = { ...adminState };
      applyAdminClasses();
      return;
    }

    socket.emit("admin:status", { walletToken: token }, res => {
      if (!res?.ok || !res.admin) {
        adminState.admin = false;
        adminState.infiniteCoins = false;
        adminState.infiniteLives = false;
      } else {
        adminState.admin = true;
        adminState.infiniteCoins = !!res.infiniteCoins;
        adminState.infiniteLives = !!res.infiniteLives;
      }

      window.PtitBacAdminDisplayState = { ...adminState };
      applyAdminClasses();
    });
  }

  /* =========================================================
     Salon privé (Classique et Bombe) : vocal et chat du composant commun
     private-lobby-v4.js. L'ancien habillage « Salon privé V3 » des anciens
     écrans de salon a été retiré.
     ========================================================= */

  const roomChatState = {
    open: false,
    roomCode: "",
    messages: [],
    unread: 0,
    loading: false,
    sending: false,
    pendingNew: 0,
    nearBottom: true
  };


  const roomVoiceState = {
    joined: false,
    joining: false,
    roomCode: "",
    micEnabled: false,
    deafened: false,
    stream: null,
    peers: new Map(),
    audios: new Map(),
    meters: new Map(),
    audioContext: null,
    meterTimer: null
  };


  function currentLobbyState() {
    try {
      return typeof session !== "undefined" ? session?.state : null;
    } catch {
      return null;
    }
  }

  /* =========================================================
     RECOVERY — ne pas restaurer un ancien lobby au démarrage
     ========================================================= */

  const ptbBootStoredRoom = {
    code: String(localStorage.getItem("petitbac_code") || "").trim(),
    playerId: String(localStorage.getItem("petitbac_playerId") || "").trim()
  };

  let ptbBootLobbyRecoveryDone = false;

  function ptbRecoverFromStoredLobby() {
    if (
      ptbBootLobbyRecoveryDone ||
      !ptbBootStoredRoom.code ||
      !ptbBootStoredRoom.playerId
    ) {
      return;
    }

    let state = null;
    let activeCode = "";
    let activePlayerId = "";

    try {
      state = typeof session !== "undefined" ? session?.state : null;
      activeCode = String(session?.code || "").trim();
      activePlayerId = String(session?.playerId || "").trim();
    } catch {}

    if (
      !state ||
      String(state.code || "").trim() !== ptbBootStoredRoom.code ||
      state.phase !== "lobby"
    ) {
      return;
    }

    ptbBootLobbyRecoveryDone = true;

    const code = activeCode || ptbBootStoredRoom.code;
    const playerId = activePlayerId || ptbBootStoredRoom.playerId;

    /* On efface d'abord la session locale pour empêcher tout nouveau rendu
       automatique de ce lobby. */
    try {
      if (typeof clearSession === "function") {
        clearSession();
      } else {
        localStorage.removeItem("petitbac_code");
        localStorage.removeItem("petitbac_playerId");
        if (typeof session !== "undefined") {
          session.code = "";
          session.playerId = "";
          session.state = null;
        }
      }
    } catch {}

    try {
      if (typeof renderHome === "function") renderHome();
    } catch {}

    /* Le serveur est prévenu en arrière-plan. Une coupure réseau ne doit
       jamais empêcher le retour à l'accueil. */
    try {
      if (
        typeof socket !== "undefined" &&
        socket?.connected &&
        code &&
        playerId
      ) {
        socket.timeout(2500).emit(
          "room:leave",
          { code, playerId },
          () => {}
        );
      }
    } catch {}
  }

  /* app.js reçoit room:state avant ce runtime. On repasse juste après lui
     pour nettoyer uniquement le lobby restauré au chargement. */
  try {
    if (typeof socket !== "undefined") {
      socket.on("room:state", () => {
        queueMicrotask(ptbRecoverFromStoredLobby);
      });
    }
  } catch {}

  queueMicrotask(ptbRecoverFromStoredLobby);
  setTimeout(ptbRecoverFromStoredLobby, 250);
  setTimeout(ptbRecoverFromStoredLobby, 900);

  function currentLobbyUser() {
    try {
      return typeof me === "function" ? me() : null;
    } catch {
      return null;
    }
  }

  /* Vocal et chat du salon : salon Classique (session.state) ou salon
     privé Bombe ouvert (fourni par bombe.js, même interface). */
  function bombCommsContext() {
    try {
      return window.PtitBacBomb?.commsContext?.() || null;
    } catch {
      return null;
    }
  }

  function commsLobbyState() {
    return bombCommsContext()?.state || currentLobbyState();
  }

  function commsLobbyUser() {
    return bombCommsContext()?.user || currentLobbyUser();
  }

  function commsPlayerId() {
    const bomb = bombCommsContext();
    if (bomb) return String(bomb.playerId || "");
    try {
      return String(session?.playerId || "");
    } catch {
      return "";
    }
  }

  function privateLobbyToast(message) {
    try {
      if (typeof toast === "function") {
        toast(message);
        return;
      }
    } catch {}
    console.info("[Salon privé]", message);
  }


  const ROOM_VOICE_RTC_CONFIG = {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" }
    ]
  };

  function roomVoicePayload(extra = {}) {
    const state = commsLobbyState();
    const user = commsLobbyUser();

    return {
      code: String(state?.code || session?.code || "").trim(),
      playerId: commsPlayerId().trim(),
      name: String(user?.name || "Joueur").trim(),
      ...extra
    };
  }

  function roomVoicePlayerCard(playerId) {
    const root = document.querySelector(
      'main.plv4'
    );
    if (!root) return null;

    return [...root.querySelectorAll(".pl-player")].find(
      card => String(card.dataset.voicePlayerId || "") === String(playerId || "")
    ) || null;
  }

  function roomVoiceSetSpeaking(playerId, speaking) {
    const card = roomVoicePlayerCard(playerId);
    card?.classList.toggle("is-voice-speaking", !!speaking);

    if (
      String(playerId || "") === commsPlayerId()
    ) {
      document.querySelector(".pl-v3-voice")
        ?.classList.toggle("is-speaking", !!speaking);
    }
  }

  function roomVoiceStopMeter(playerId) {
    const meter = roomVoiceState.meters.get(String(playerId || ""));
    if (!meter) return;

    try { meter.source?.disconnect?.(); } catch {}
    try { meter.analyser?.disconnect?.(); } catch {}

    roomVoiceState.meters.delete(String(playerId || ""));
    roomVoiceSetSpeaking(playerId, false);
  }

  async function roomVoiceAudioContext() {
    if (roomVoiceState.audioContext?.state !== "closed") {
      try {
        await roomVoiceState.audioContext?.resume?.();
      } catch {}
      return roomVoiceState.audioContext;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    roomVoiceState.audioContext = new AudioCtx();
    try { await roomVoiceState.audioContext.resume(); } catch {}
    return roomVoiceState.audioContext;
  }

  async function roomVoiceStartMeter(playerId, stream) {
    roomVoiceStopMeter(playerId);

    if (!stream?.getAudioTracks?.().length) return;

    const context = await roomVoiceAudioContext();
    if (!context) return;

    try {
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);

      roomVoiceState.meters.set(String(playerId), {
        source,
        analyser,
        data: new Uint8Array(analyser.fftSize)
      });

      if (!roomVoiceState.meterTimer) {
        roomVoiceState.meterTimer = setInterval(() => {
          for (const [id, meter] of roomVoiceState.meters.entries()) {
            meter.analyser.getByteTimeDomainData(meter.data);

            let total = 0;
            for (let i = 0; i < meter.data.length; i++) {
              const value = (meter.data[i] - 128) / 128;
              total += value * value;
            }

            const rms = Math.sqrt(total / meter.data.length);
            const isSelf =
              String(id) === commsPlayerId();
            const speaking =
              rms > 0.045 &&
              (!isSelf || roomVoiceState.micEnabled);

            roomVoiceSetSpeaking(id, speaking);
          }
        }, 120);
      }
    } catch {}
  }

  function updateRoomVoiceUi() {
    const voice = document.querySelector(".pl-v3-voice");
    const status = voice?.querySelector(".pl-voice-status span");
    const mic = document.getElementById("plVoiceMic");
    const headphones = document.getElementById("plVoiceHeadphones");

    voice?.classList.toggle("is-connected", roomVoiceState.joined);
    voice?.classList.toggle("is-joining", roomVoiceState.joining);
    voice?.classList.toggle("is-deafened", roomVoiceState.deafened);

    if (status) {
      if (roomVoiceState.joining) {
        status.textContent = "Connexion…";
      } else if (!roomVoiceState.joined) {
        status.textContent = "Appuie pour rejoindre";
      } else {
        const count = roomVoiceState.peers.size + 1;
        status.textContent = `${count} connecté${count > 1 ? "s" : ""}`;
      }
    }

    mic?.classList.toggle(
      "is-active",
      roomVoiceState.joined && roomVoiceState.micEnabled
    );
    mic?.classList.toggle(
      "is-muted",
      roomVoiceState.joined && !roomVoiceState.micEnabled
    );

    headphones?.classList.toggle(
      "is-active",
      roomVoiceState.joined && !roomVoiceState.deafened
    );
    headphones?.classList.toggle(
      "is-muted",
      roomVoiceState.joined && roomVoiceState.deafened
    );

    updateRoomVoiceSettingsUi();
  }

  function roomVoiceAudioElement(playerId) {
    const id = String(playerId || "");
    let audio = roomVoiceState.audios.get(id);

    if (!audio) {
      audio = document.createElement("audio");
      audio.autoplay = true;
      audio.playsInline = true;
      audio.dataset.voicePlayerId = id;
      audio.className = "pl-room-voice-audio";
      audio.style.display = "none";
      document.body.appendChild(audio);
      roomVoiceState.audios.set(id, audio);
    }

    audio.muted = roomVoiceState.deafened;
    return audio;
  }

  function roomVoiceRemovePeer(playerId) {
    const id = String(playerId || "");
    const peer = roomVoiceState.peers.get(id);

    if (peer) {
      try { peer.close(); } catch {}
      roomVoiceState.peers.delete(id);
    }

    roomVoiceStopMeter(id);

    const audio = roomVoiceState.audios.get(id);
    if (audio) {
      try { audio.pause(); } catch {}
      audio.srcObject = null;
      audio.remove();
      roomVoiceState.audios.delete(id);
    }

    updateRoomVoiceUi();
  }

  function roomVoiceSendSignal(targetPlayerId, signal) {
    if (!roomVoiceState.joined) return;

    socket.emit(
      "room:voice:signal",
      roomVoicePayload({
        targetPlayerId: String(targetPlayerId || ""),
        signal
      }),
      () => {}
    );
  }

  async function roomVoicePeer(playerId, createOffer = false) {
    const id = String(playerId || "");
    if (!id || id === commsPlayerId()) return null;

    let peer = roomVoiceState.peers.get(id);
    if (peer) return peer;

    peer = new RTCPeerConnection(ROOM_VOICE_RTC_CONFIG);
    roomVoiceState.peers.set(id, peer);

    for (const track of roomVoiceState.stream?.getAudioTracks?.() || []) {
      peer.addTrack(track, roomVoiceState.stream);
    }

    peer.onicecandidate = event => {
      if (!event.candidate) return;
      roomVoiceSendSignal(id, {
        candidate: event.candidate.toJSON
          ? event.candidate.toJSON()
          : event.candidate
      });
    };

    peer.ontrack = async event => {
      const stream =
        event.streams?.[0] ||
        new MediaStream([event.track]);

      const audio = roomVoiceAudioElement(id);
      audio.srcObject = stream;
      audio.muted = roomVoiceState.deafened;

      try { await audio.play(); } catch {}

      roomVoiceStartMeter(id, stream);
    };

    peer.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(peer.connectionState)) {
        roomVoiceRemovePeer(id);
      }
    };

    if (createOffer) {
      const offer = await peer.createOffer({
        offerToReceiveAudio: true
      });
      await peer.setLocalDescription(offer);
      roomVoiceSendSignal(id, {
        description: {
          type: peer.localDescription.type,
          sdp: peer.localDescription.sdp
        }
      });
    }

    updateRoomVoiceUi();
    return peer;
  }

  async function receiveRoomVoiceSignal(payload = {}) {
    if (!roomVoiceState.joined) return;

    const fromPlayerId = String(payload.fromPlayerId || "");
    const signal = payload.signal || {};
    if (!fromPlayerId) return;

    try {
      const peer = await roomVoicePeer(fromPlayerId, false);
      if (!peer) return;

      if (signal.description) {
        await peer.setRemoteDescription(
          new RTCSessionDescription(signal.description)
        );

        if (signal.description.type === "offer") {
          const answer = await peer.createAnswer();
          await peer.setLocalDescription(answer);
          roomVoiceSendSignal(fromPlayerId, {
            description: {
              type: peer.localDescription.type,
              sdp: peer.localDescription.sdp
            }
          });
        }
      } else if (signal.candidate) {
        await peer.addIceCandidate(
          new RTCIceCandidate(signal.candidate)
        );
      }
    } catch (error) {
      console.warn("[Vocal] signal:", error);
    }
  }

  async function joinRoomVoice() {
    if (roomVoiceState.joined || roomVoiceState.joining) return;

    const state = commsLobbyState();
    if (!state || !["private", "public", "quick"].includes(state.mode)) {
      return privateLobbyToast(
        "Le vocal est disponible dans les salons privé, public et Partie Rapide."
      );
    }

    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof RTCPeerConnection === "undefined"
    ) {
      return privateLobbyToast(
        "Le chat vocal n’est pas pris en charge sur cet appareil."
      );
    }

    roomVoiceState.joining = true;
    roomVoiceState.roomCode = String(state.code || "");
    updateRoomVoiceUi();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });

      roomVoiceState.stream = stream;
      roomVoiceState.micEnabled = true;
      stream.getAudioTracks().forEach(track => {
        track.enabled = true;
      });

      await roomVoiceStartMeter(
        commsPlayerId(),
        stream
      );
      await roomVoiceAudioContext();

      socket.emit("room:voice:join", roomVoicePayload(), async res => {
        roomVoiceState.joining = false;

        if (!res?.ok) {
          stream.getTracks().forEach(track => track.stop());
          roomVoiceState.stream = null;
          roomVoiceState.micEnabled = false;
          updateRoomVoiceUi();
          return privateLobbyToast(
            res?.error || "Impossible de rejoindre le vocal."
          );
        }

        roomVoiceState.joined = true;
        roomVoiceState.roomCode = String(res.roomCode || state.code || "");

        for (const remote of res.peers || []) {
          await roomVoicePeer(remote.playerId, true);
        }

        updateRoomVoiceUi();
      });
    } catch (error) {
      roomVoiceState.joining = false;
      roomVoiceState.stream = null;
      roomVoiceState.micEnabled = false;
      updateRoomVoiceUi();

      if (
        error?.name === "NotAllowedError" ||
        error?.name === "PermissionDeniedError"
      ) {
        return privateLobbyToast(
          "Autorise le micro pour utiliser le chat vocal."
        );
      }

      privateLobbyToast("Impossible d’activer le micro.");
    }
  }

  function toggleRoomVoiceMic() {
    if (!roomVoiceState.joined) {
      return joinRoomVoice();
    }

    roomVoiceState.micEnabled = !roomVoiceState.micEnabled;

    roomVoiceState.stream?.getAudioTracks?.().forEach(track => {
      track.enabled = roomVoiceState.micEnabled;
    });

    if (!roomVoiceState.micEnabled) {
      roomVoiceSetSpeaking(
        commsPlayerId(),
        false
      );
    }

    updateRoomVoiceUi();
  }

  function toggleRoomVoiceHeadphones() {
    if (!roomVoiceState.joined) {
      return privateLobbyToast(
        "Rejoins d’abord le vocal avec le bouton micro."
      );
    }

    roomVoiceState.deafened = !roomVoiceState.deafened;

    for (const audio of roomVoiceState.audios.values()) {
      audio.muted = roomVoiceState.deafened;
    }

    updateRoomVoiceUi();
  }

  function leaveRoomVoice({ silent = false } = {}) {
    if (!roomVoiceState.joined && !roomVoiceState.joining) return;

    try {
      socket.emit("room:voice:leave", roomVoicePayload(), () => {});
    } catch {}

    for (const playerId of [...roomVoiceState.peers.keys()]) {
      roomVoiceRemovePeer(playerId);
    }

    roomVoiceState.stream?.getTracks?.().forEach(track => {
      try { track.stop(); } catch {}
    });

    roomVoiceStopMeter(commsPlayerId());

    if (roomVoiceState.meterTimer) {
      clearInterval(roomVoiceState.meterTimer);
      roomVoiceState.meterTimer = null;
    }

    try {
      roomVoiceState.audioContext?.close?.();
    } catch {}

    roomVoiceState.audioContext = null;
    roomVoiceState.stream = null;
    roomVoiceState.joined = false;
    roomVoiceState.joining = false;
    roomVoiceState.roomCode = "";
    roomVoiceState.micEnabled = false;
    roomVoiceState.deafened = false;

    document.querySelectorAll(".pl-player.is-voice-speaking")
      .forEach(card => card.classList.remove("is-voice-speaking"));

    closeRoomVoiceSettings();
    updateRoomVoiceUi();

    if (!silent) {
      privateLobbyToast("Tu as quitté le vocal.");
    }
  }

  function syncRoomVoiceContext() {
    const state = commsLobbyState();
    const voiceLobby =
      ["private", "public", "quick"].includes(state?.mode) &&
      state?.phase === "lobby" &&
      String(state?.code || "");

    if (
      roomVoiceState.joined &&
      (
        !voiceLobby ||
        String(state.code) !== String(roomVoiceState.roomCode)
      )
    ) {
      leaveRoomVoice({ silent: true });
      return;
    }

    updateRoomVoiceUi();
  }

  function ensureRoomVoiceSettings() {
    let overlay = document.getElementById("plRoomVoiceSettingsOverlay");
    if (overlay) return overlay;

    overlay = document.createElement("div");
    overlay.id = "plRoomVoiceSettingsOverlay";
    overlay.className = "pl-room-voice-settings-overlay";
    overlay.hidden = true;

    overlay.innerHTML = `
      <section class="pl-room-voice-settings" role="dialog" aria-modal="true" aria-label="Réglages vocaux">
        <header>
          <strong>Réglages vocaux</strong>
          <button id="plRoomVoiceSettingsClose" type="button" aria-label="Fermer">×</button>
        </header>
        <button id="plRoomVoiceSettingsMic" type="button">
          <span>Micro</span><b>—</b>
        </button>
        <button id="plRoomVoiceSettingsSound" type="button">
          <span>Son reçu</span><b>—</b>
        </button>
        <button id="plRoomVoiceSettingsLeave" class="danger" type="button">
          Quitter le vocal
        </button>
      </section>
    `;

    document.body.appendChild(overlay);

    overlay.addEventListener("click", event => {
      if (event.target === overlay) closeRoomVoiceSettings();
    });

    overlay.querySelector("#plRoomVoiceSettingsClose")
      ?.addEventListener("click", closeRoomVoiceSettings);

    overlay.querySelector("#plRoomVoiceSettingsMic")
      ?.addEventListener("click", toggleRoomVoiceMic);

    overlay.querySelector("#plRoomVoiceSettingsSound")
      ?.addEventListener("click", toggleRoomVoiceHeadphones);

    overlay.querySelector("#plRoomVoiceSettingsLeave")
      ?.addEventListener("click", () => leaveRoomVoice());

    return overlay;
  }

  function updateRoomVoiceSettingsUi() {
    const overlay = document.getElementById("plRoomVoiceSettingsOverlay");
    if (!overlay) return;

    const mic = overlay.querySelector("#plRoomVoiceSettingsMic b");
    const sound = overlay.querySelector("#plRoomVoiceSettingsSound b");
    const leave = overlay.querySelector("#plRoomVoiceSettingsLeave");

    if (mic) {
      mic.textContent = roomVoiceState.joined
        ? (roomVoiceState.micEnabled ? "Activé" : "Coupé")
        : "Hors ligne";
    }

    if (sound) {
      sound.textContent = roomVoiceState.joined
        ? (roomVoiceState.deafened ? "Coupé" : "Activé")
        : "Hors ligne";
    }

    if (leave) leave.disabled = !roomVoiceState.joined;
  }

  function openRoomVoiceSettings() {
    const overlay = ensureRoomVoiceSettings();
    overlay.hidden = false;
    document.getElementById("plVoiceSettings")
      ?.classList.add("is-active");
    updateRoomVoiceSettingsUi();
  }

  function closeRoomVoiceSettings() {
    const overlay = document.getElementById("plRoomVoiceSettingsOverlay");
    if (overlay) overlay.hidden = true;
    document.getElementById("plVoiceSettings")
      ?.classList.remove("is-active");
  }

  function receiveRoomVoicePeerJoined(payload = {}) {
    if (!roomVoiceState.joined) return;
    // Le nouveau joueur crée l'offre vers les participants déjà présents.
    updateRoomVoiceUi();
  }

  function receiveRoomVoicePeerLeft(payload = {}) {
    roomVoiceRemovePeer(payload.playerId);
  }

  function roomChatPayload(extra = {}) {
    const state = commsLobbyState();
    const user = commsLobbyUser();

    return {
      code: String(state?.code || session?.code || "").trim(),
      playerId: commsPlayerId().trim(),
      name: String(user?.name || "Joueur").trim(),
      avatar: String(user?.avatar || "").trim(),
      ...extra
    };
  }

  function roomChatTime(value) {
    const date = new Date(value || Date.now());
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("fr-FR", {
      hour: "2-digit",
      minute: "2-digit"
    });
  }

  function roomChatIdentity(message) {
    const state = commsLobbyState();
    const player = state?.players?.find(
      item => String(item?.id || "") === String(message?.playerId || "")
    );

    return {
      name: String(player?.name || message?.name || "Joueur").slice(0, 24),
      avatar: String(player?.avatar || message?.avatar || "").trim()
    };
  }

  function roomChatAvatarElement(message) {
    const identity = roomChatIdentity(message);
    const avatar = identity.avatar;

    if (avatar.startsWith("/") && !avatar.startsWith("//")) {
      const image = document.createElement("img");
      image.src = avatar;
      image.alt = "";
      image.loading = "lazy";
      return image;
    }

    const span = document.createElement("span");
    span.textContent =
      avatar && avatar.length <= 6
        ? avatar
        : (identity.name.charAt(0).toUpperCase() || "?");
    return span;
  }

  function updateRoomChatBadge() {
    const badge = document.querySelector(
      "#plRoomChatOpen .pl-room-chat-badge"
    );
    if (!badge) return;

    const count = Math.max(0, Number(roomChatState.unread) || 0);
    badge.hidden = count <= 0;
    badge.textContent = count > 99 ? "99+" : String(count);
  }

  function roomChatNearBottom(list, threshold = 64) {
    if (!list) return true;
    return (
      list.scrollHeight -
      list.scrollTop -
      list.clientHeight
    ) <= threshold;
  }

  function resizeRoomChatInput(input) {
    if (!input) return;

    const minHeight = 38;
    const maxHeight = 74;

    input.style.height = "0px";
    const target = Math.max(
      minHeight,
      Math.min(maxHeight, input.scrollHeight)
    );
    input.style.height = `${target}px`;
    input.style.overflowY =
      input.scrollHeight > maxHeight ? "auto" : "hidden";
  }

  function syncRoomChatViewport() {
    const overlay = document.getElementById("plRoomChatOverlay");
    if (!overlay) return;

    const viewport = window.visualViewport;
    const height = Math.round(
      viewport?.height || window.innerHeight || 0
    );
    const top = Math.round(viewport?.offsetTop || 0);

    if (height > 0) {
      overlay.style.setProperty(
        "--pl-room-chat-viewport-height",
        `${height}px`
      );
    }
    overlay.style.setProperty(
      "--pl-room-chat-viewport-top",
      `${top}px`
    );
  }

  function updateRoomChatNewMessagesButton() {
    const button = document.getElementById(
      "plRoomChatNewMessages"
    );
    if (!button) return;

    const count = Math.max(
      0,
      Number(roomChatState.pendingNew) || 0
    );

    button.hidden = count <= 0;
    button.textContent =
      count <= 1
        ? "Nouveau message ↓"
        : `${count} nouveaux messages ↓`;
  }

  function scrollRoomChatToBottom(behavior = "auto") {
    const list = document.getElementById(
      "plRoomChatMessages"
    );
    if (!list) return;

    list.scrollTo({
      top: list.scrollHeight,
      behavior
    });

    roomChatState.nearBottom = true;
    roomChatState.pendingNew = 0;
    updateRoomChatNewMessagesButton();
  }

  function ensureRoomChatOverlay() {
    let overlay = document.getElementById("plRoomChatOverlay");
    if (overlay) return overlay;

    overlay = document.createElement("div");
    overlay.id = "plRoomChatOverlay";
    overlay.className = "pl-room-chat-overlay";
    overlay.hidden = true;
    overlay.setAttribute("aria-hidden", "true");

    overlay.innerHTML = `
      <section class="pl-room-chat-sheet" role="dialog" aria-modal="true" aria-label="Chat du salon">
        <header class="pl-room-chat-header">
          <div>
            <strong>Chat du salon</strong>
            <small id="plRoomChatSubtitle">Salon privé</small>
          </div>
          <button id="plRoomChatClose" type="button" aria-label="Fermer">×</button>
        </header>

        <div id="plRoomChatMessages" class="pl-room-chat-messages" aria-live="polite"></div>

        <button id="plRoomChatNewMessages" class="pl-room-chat-new" type="button" hidden>
          Nouveaux messages
        </button>

        <form id="plRoomChatForm" class="pl-room-chat-form">
          <div class="pl-room-chat-input-wrap">
            <textarea
              id="plRoomChatInput"
              maxlength="200"
              rows="1"
              placeholder="Écrire un message…"
              autocomplete="off"
              enterkeyhint="send"
              aria-label="Écrire un message"
            ></textarea>
            <small id="plRoomChatCount">0/200</small>
          </div>
          <button id="plRoomChatSend" type="submit" aria-label="Envoyer">
            <span aria-hidden="true">➤</span>
          </button>
        </form>
      </section>
    `;

    document.body.appendChild(overlay);

    overlay.addEventListener("click", event => {
      if (event.target === overlay) closeRoomChat();
    });

    overlay.querySelector("#plRoomChatClose")?.addEventListener(
      "click",
      closeRoomChat
    );

    const input = overlay.querySelector("#plRoomChatInput");
    const counter = overlay.querySelector("#plRoomChatCount");
    const list = overlay.querySelector("#plRoomChatMessages");
    const newMessagesButton = overlay.querySelector(
      "#plRoomChatNewMessages"
    );

    input?.addEventListener("input", () => {
      if (counter) {
        counter.textContent = `${input.value.length}/200`;
      }
      resizeRoomChatInput(input);
    });

    input?.addEventListener("focus", () => {
      syncRoomChatViewport();
      setTimeout(() => {
        if (roomChatState.nearBottom) {
          scrollRoomChatToBottom("auto");
        }
      }, 80);
    });

    input?.addEventListener("keydown", event => {
      if (
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.isComposing
      ) {
        event.preventDefault();
        overlay.querySelector("#plRoomChatForm")
          ?.requestSubmit?.();
      }
    });

    list?.addEventListener("scroll", () => {
      const nearBottom = roomChatNearBottom(list);
      roomChatState.nearBottom = nearBottom;

      if (nearBottom && roomChatState.pendingNew) {
        roomChatState.pendingNew = 0;
        updateRoomChatNewMessagesButton();
      }
    }, { passive: true });

    newMessagesButton?.addEventListener("click", () => {
      scrollRoomChatToBottom("smooth");
    });

    overlay.querySelector("#plRoomChatForm")?.addEventListener(
      "submit",
      event => {
        event.preventDefault();
        sendRoomChatMessage();
      }
    );

    if (!overlay.dataset.viewportBound) {
      overlay.dataset.viewportBound = "1";
      window.visualViewport?.addEventListener(
        "resize",
        syncRoomChatViewport
      );
      window.visualViewport?.addEventListener(
        "scroll",
        syncRoomChatViewport
      );
      window.addEventListener(
        "resize",
        syncRoomChatViewport
      );
    }

    resizeRoomChatInput(input);
    syncRoomChatViewport();

    return overlay;
  }

  function renderRoomChatMessages({
    forceBottom = false,
    preserveScroll = false
  } = {}) {
    const overlay = ensureRoomChatOverlay();
    const list = overlay.querySelector("#plRoomChatMessages");
    if (!list) return;

    const previousScrollTop = list.scrollTop;
    const wasNearBottom =
      forceBottom ||
      roomChatState.nearBottom ||
      roomChatNearBottom(list);

    list.replaceChildren();
    list.classList.remove("is-short");

    if (roomChatState.loading) {
      const loading = document.createElement("div");
      loading.className = "pl-room-chat-empty";
      loading.textContent = "Chargement…";
      list.appendChild(loading);
      return;
    }

    if (!roomChatState.messages.length) {
      const empty = document.createElement("div");
      empty.className = "pl-room-chat-empty";
      const strong = document.createElement("strong");
      strong.textContent = "Aucun message";
      const span = document.createElement("span");
      span.textContent =
        "Écris le premier message du salon.";
      empty.append(strong, span);
      list.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();

    roomChatState.messages.forEach((message, index) => {
      const mine =
        String(message?.playerId || "") ===
        commsPlayerId();
      const identity = roomChatIdentity(message);
      const previous = roomChatState.messages[index - 1];

      const samePreviousPlayer =
        !!previous &&
        String(previous?.playerId || "") ===
          String(message?.playerId || "");

      const previousTime = new Date(
        previous?.createdAt || 0
      ).getTime();
      const currentTime = new Date(
        message?.createdAt || 0
      ).getTime();

      const grouped =
        samePreviousPlayer &&
        Number.isFinite(previousTime) &&
        Number.isFinite(currentTime) &&
        currentTime - previousTime <= 2 * 60 * 1000;

      const row = document.createElement("article");
      row.className =
        "pl-room-chat-message " +
        (mine ? "is-mine" : "is-other") +
        (grouped ? " is-continuation" : "");

      const avatar = document.createElement("div");
      avatar.className = "pl-room-chat-avatar";
      avatar.appendChild(roomChatAvatarElement(message));

      const body = document.createElement("div");
      body.className = "pl-room-chat-message-body";

      if (!grouped) {
        const meta = document.createElement("div");
        meta.className = "pl-room-chat-meta";

        const author = document.createElement("strong");
        author.textContent = mine ? "Moi" : identity.name;

        const time = document.createElement("time");
        time.textContent = roomChatTime(
          message?.createdAt
        );

        meta.append(author, time);
        body.appendChild(meta);
      }

      const bubble = document.createElement("p");
      bubble.textContent = String(
        message?.content || ""
      );
      body.appendChild(bubble);

      if (mine) row.append(body, avatar);
      else row.append(avatar, body);

      fragment.appendChild(row);
    });

    list.appendChild(fragment);

    requestAnimationFrame(() => {
      list.classList.toggle(
        "is-short",
        list.scrollHeight <= list.clientHeight + 6
      );

      if (wasNearBottom) {
        list.scrollTop = list.scrollHeight;
        roomChatState.nearBottom = true;
        roomChatState.pendingNew = 0;
        updateRoomChatNewMessagesButton();
      } else if (preserveScroll) {
        list.scrollTop = previousScrollTop;
        roomChatState.nearBottom =
          roomChatNearBottom(list);
      }
    });
  }

  function syncRoomChatContext() {
    const state = commsLobbyState();
    const code = String(state?.code || "").trim();

    if (
      !state ||
      !["private", "public", "quick"].includes(state.mode) ||
      !code
    ) {
      if (roomChatState.open) closeRoomChat();
      roomChatState.roomCode = "";
      roomChatState.messages = [];
      roomChatState.unread = 0;
      updateRoomChatBadge();
      return;
    }

    if (roomChatState.roomCode !== code) {
      roomChatState.roomCode = code;
      roomChatState.messages = [];
      roomChatState.unread = 0;
      roomChatState.loading = false;
      roomChatState.sending = false;
      roomChatState.pendingNew = 0;
      roomChatState.nearBottom = true;
    }

    updateRoomChatBadge();
  }

  function openRoomChat() {
    const state = commsLobbyState();
    if (!state || !["private", "public", "quick"].includes(state.mode)) {
      return privateLobbyToast(
        "Le chat est disponible dans les salons privé, public et Partie Rapide."
      );
    }

    syncRoomChatContext();

    const overlay = ensureRoomChatOverlay();
    const subtitle = overlay.querySelector("#plRoomChatSubtitle");
    if (subtitle) {
      subtitle.textContent =
        state.mode === "quick"
          ? "Partie rapide"
          : state.mode === "public"
            ? "Salon public"
            : "Salon privé";
    }

    roomChatState.open = true;
    roomChatState.unread = 0;
    roomChatState.loading = true;
    updateRoomChatBadge();

    overlay.hidden = false;
    overlay.setAttribute("aria-hidden", "false");
    document.documentElement.classList.add("pl-room-chat-open");
    roomChatState.pendingNew = 0;
    roomChatState.nearBottom = true;
    updateRoomChatNewMessagesButton();
    syncRoomChatViewport();
    renderRoomChatMessages({ forceBottom: true });

    socket.emit("room:chat:history", roomChatPayload(), res => {
      roomChatState.loading = false;

      if (!res?.ok) {
        renderRoomChatMessages();
        return privateLobbyToast(res?.error || "Impossible de charger le chat.");
      }

      roomChatState.messages = Array.isArray(res.messages)
        ? res.messages.slice(-50)
        : [];
      renderRoomChatMessages({ forceBottom: true });

      setTimeout(() => {
        overlay.querySelector("#plRoomChatInput")?.focus?.({ preventScroll: true });
      }, 80);
    });
  }

  function closeRoomChat() {
    const overlay = document.getElementById("plRoomChatOverlay");
    roomChatState.open = false;
    roomChatState.pendingNew = 0;
    roomChatState.nearBottom = true;
    updateRoomChatNewMessagesButton();
    document.documentElement.classList.remove("pl-room-chat-open");

    if (!overlay) return;
    overlay.hidden = true;
    overlay.setAttribute("aria-hidden", "true");
  }

  function sendRoomChatMessage() {
    if (roomChatState.sending) return;

    const overlay = ensureRoomChatOverlay();
    const input = overlay.querySelector("#plRoomChatInput");
    const sendButton = overlay.querySelector("#plRoomChatSend");
    const counter = overlay.querySelector("#plRoomChatCount");
    const form = overlay.querySelector("#plRoomChatForm");
    const content = String(input?.value || "").trim();
    if (!content) return;

    roomChatState.sending = true;
    if (sendButton) sendButton.disabled = true;
    form?.classList.add("is-sending");

    socket.emit("room:chat:send", roomChatPayload({ content }), res => {
      roomChatState.sending = false;
      if (sendButton) sendButton.disabled = false;
      form?.classList.remove("is-sending");

      if (!res?.ok) {
        return privateLobbyToast(res?.error || "Impossible d’envoyer le message.");
      }

      if (input) {
        input.value = "";
        resizeRoomChatInput(input);
      }
      if (counter) counter.textContent = "0/200";
      roomChatState.nearBottom = true;
      scrollRoomChatToBottom("smooth");
      input?.focus?.({ preventScroll: true });
    });
  }

  function receiveRoomChatMessage(message) {
    const state = commsLobbyState();
    if (
      !state ||
      !["private", "public", "quick"].includes(state.mode) ||
      String(message?.roomCode || "") !== String(state.code || "")
    ) {
      return;
    }

    syncRoomChatContext();

    if (roomChatState.messages.some(existing => String(existing?.id || "") === String(message?.id || ""))) {
      return;
    }

    roomChatState.messages.push(message);
    if (roomChatState.messages.length > 50) {
      roomChatState.messages.splice(0, roomChatState.messages.length - 50);
    }

    if (roomChatState.open) {
      const list = document.getElementById(
        "plRoomChatMessages"
      );
      const nearBottom =
        roomChatNearBottom(list) ||
        String(message?.playerId || "") ===
          commsPlayerId();

      roomChatState.nearBottom = nearBottom;

      if (!nearBottom) {
        roomChatState.pendingNew += 1;
        updateRoomChatNewMessagesButton();
      }

      renderRoomChatMessages({
        forceBottom: nearBottom,
        preserveScroll: !nearBottom
      });
    } else {
      roomChatState.unread += 1;
      updateRoomChatBadge();
    }
  }

  // Vocal et chat du salon privé (composant commun private-lobby-v4.js).
  document.addEventListener("click", event => {
    if (event.target.closest?.("#plVoiceMic")) {
      event.preventDefault();
      event.stopPropagation();
      toggleRoomVoiceMic();
      return;
    }

    if (event.target.closest?.("#plVoiceHeadphones")) {
      event.preventDefault();
      event.stopPropagation();
      toggleRoomVoiceHeadphones();
      return;
    }

    if (event.target.closest?.("#plVoiceSettings")) {
      event.preventDefault();
      event.stopPropagation();
      openRoomVoiceSettings();
      return;
    }

    if (event.target.closest?.("#plRoomChatOpen")) {
      event.preventDefault();
      event.stopPropagation();
      openRoomChat();
      return;
    }
  }, true);

  document.addEventListener("click", event => {
    const legacyTrigger = event.target.closest?.(
      "#homePlaqueCrown, #betaAdminTrigger"
    );

    if (!legacyTrigger) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }, true);

  document.addEventListener("change", event => {
    if (!event.target.closest?.("#admCoins, #admLives")) return;
    setTimeout(refreshAdminState, 180);
  }, true);

  document.addEventListener("click", event => {
    if (!event.target.closest?.(
      "#adminActivationValidate, .admin-v1-crown-btn, #admValidate"
    )) return;

    setTimeout(refreshAdminState, 250);
  }, true);

  function cleanupCurrentScreen() {
    const hud = document.getElementById("economyHud");
    const reports = document.querySelector(".admin-v1-page");

    if (hud) {
      if (reports) {
        hud.setAttribute("aria-hidden", "true");
      } else {
        hud.removeAttribute("aria-hidden");
      }
    }

    syncRoomChatContext();
    syncRoomVoiceContext();
  }

  // Salon privé V4 (Classique et Bombe) : resynchronise vocal et chat sur
  // le nouveau DOM, et coupe le vocal quand on quitte un salon Bombe.
  window.PtitBacRoomComms = Object.freeze({
    sync() {
      syncRoomChatContext();
      syncRoomVoiceContext();
    }
  });

  document.addEventListener(
    "ptitbac:screen-rendered",
    cleanupCurrentScreen
  );
  document.addEventListener(
    "ptitbac:dom-updated",
    cleanupCurrentScreen
  );

  if (typeof socket !== "undefined") {
    socket.on("connect", () => setTimeout(refreshAdminState, 120));
    socket.on("room:chat:message", receiveRoomChatMessage);
    socket.on("room:voice:signal", receiveRoomVoiceSignal);
    socket.on("room:voice:peer-joined", receiveRoomVoicePeerJoined);
    socket.on("room:voice:peer-left", receiveRoomVoicePeerLeft);
    socket.on("disconnect", () => {
      if (roomVoiceState.joined || roomVoiceState.joining) {
        leaveRoomVoice({ silent: true });
      }
    });
  }

  window.addEventListener("online", () => setTimeout(refreshAdminState, 120));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) setTimeout(refreshAdminState, 120);
  });

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;

    const voiceSettings = document.getElementById(
      "plRoomVoiceSettingsOverlay"
    );

    if (voiceSettings && !voiceSettings.hidden) {
      closeRoomVoiceSettings();
      return;
    }

    if (roomChatState.open) closeRoomChat();
  });

  setTimeout(refreshAdminState, 250);
  setInterval(refreshAdminState, 30000);

  cleanupCurrentScreen();

  window.PtitBacUiRuntime = Object.freeze({
    refreshAdminState,
    cleanupCurrentScreen,
    openRoomChat,
    closeRoomChat
  });
})();
