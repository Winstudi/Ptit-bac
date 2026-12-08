"use strict";

module.exports = function installQuickMatch({
  io,
  eligible,
  match,
  admit = () => {},
  leave = () => {},
  startDelayMs = 3200,
  participantCount = entries => entries.length,
  hasReplaceableFiller = () => false,
  // Durée minimale de recherche avant de pouvoir lancer (0 = immédiat).
  // Un groupe complet (maxGroupSize participants) n'attend pas.
  minSearchMs = 0,
  maxGroupSize = 6,
  // Salon public : les joueurs entrés dans la recherche sont prêts d'office
  // (pas de bouton Prêt dans l'écran de recherche).
  autoReady = false
}) {
  const entries = new Map();
  const tokenOwners = new Map();
  const groups = new Set();

  function remove(entry) {
    entries.delete(entry.socket.id);

    if (tokenOwners.get(entry.token) === entry.socket.id) {
      tokenOwners.delete(entry.token);
    }

    entry.group?.entries.delete(entry);
  }

  function safeParticipantCount(group) {
    try {
      const count = Number(participantCount([...group.entries]));
      if (Number.isFinite(count)) return Math.max(group.entries.size, Math.floor(count));
    } catch {}
    return group.entries.size;
  }

  function fillerCount(group) {
    return Math.max(0, safeParticipantCount(group) - group.entries.size);
  }

  function readySnapshot(group) {
    const players = [...group.entries]
      .filter(entry => entry.playerId)
      .map(entry => ({
        playerId: entry.playerId,
        ready: !!entry.ready
      }));

    const count = safeParticipantCount(group);
    const readyHumans = [...group.entries].filter(entry => entry.ready).length;
    const readyCount = Math.min(count, readyHumans + fillerCount(group));

    return {
      count,
      readyCount,
      allReady: count >= 2 && readyCount === count,
      starting: !!group.starting,
      deadline: group.starting ? group.deadline : null,
      searchStartedAt: group.createdAt || 0,
      searchEndsAt: (group.createdAt || 0) + minSearchMs,
      players
    };
  }

  function broadcast(group) {
    const snapshot = readySnapshot(group);

    for (const entry of group.entries) {
      entry.socket.emit("quick:queued", {
        count: snapshot.count,
        readyCount: snapshot.readyCount,
        deadline: snapshot.deadline
      });

      entry.socket.emit("quick:ready-state", snapshot);
    }
  }

  function searchDone(group) {
    if (minSearchMs <= 0) return true;
    if (safeParticipantCount(group) >= maxGroupSize) return true;
    return Date.now() - (group.createdAt || 0) >= minSearchMs;
  }

  function canStart(group) {
    return (
      !group.matching &&
      safeParticipantCount(group) >= 2 &&
      searchDone(group) &&
      [...group.entries].every(entry =>
        entry.ready &&
        entry.playerId &&
        entry.socket.connected
      )
    );
  }

  function groupHasReplaceableFiller(group) {
    try {
      return !!hasReplaceableFiller([...group.entries]);
    } catch {
      return false;
    }
  }

  function cancelPendingStart(group) {
    if (group.timer) clearTimeout(group.timer);
    group.timer = null;
    group.deadline = null;
    group.starting = false;
  }

  function clearSearchTimer(group) {
    if (group.searchTimer) clearTimeout(group.searchTimer);
    group.searchTimer = null;
  }

  function update(group) {
    const count = group.entries.size;

    if (!count) {
      cancelPendingStart(group);
      clearSearchTimer(group);
      groups.delete(group);
      return;
    }

    // Fin de la recherche minimale : on réévalue le groupe à ce moment-là.
    if (!searchDone(group) && !group.searchTimer) {
      const wait = Math.max(50, (group.createdAt || 0) + minSearchMs - Date.now());
      group.searchTimer = setTimeout(() => {
        group.searchTimer = null;
        if (groups.has(group)) update(group);
      }, wait);
      group.searchTimer.unref?.();
    }

    const shouldStart = canStart(group);

    if (!shouldStart && group.starting) {
      cancelPendingStart(group);
    }

    if (shouldStart && !group.starting && !group.matching) {
      group.starting = true;
      group.deadline = Date.now() + startDelayMs;

      group.timer = setTimeout(() => {
        flush(group);
      }, startDelayMs);

      group.timer.unref?.();
    }

    broadcast(group);
  }

  async function flush(group) {
    group.timer = null;

    if (!canStart(group)) {
      group.starting = false;
      group.deadline = null;
      update(group);
      return;
    }

    group.starting = false;
    group.deadline = null;
    group.matching = true;
    clearSearchTimer(group);

    const selected = [...group.entries];
    broadcast(group);

    try {
      await match(selected);
    } catch (err) {
      for (const entry of selected) {
        entry.socket.emit("quick:error", {
          error: err.message || "Recherche interrompue."
        });
      }
    } finally {
      for (const entry of selected) remove(entry);
      groups.delete(group);
    }
  }

  function cancel(socket) {
    const entry = entries.get(socket.id);
    if (!entry) return true;

    if (entry.group?.matching) return false;

    const group = entry.group;

    if (group?.starting) {
      cancelPendingStart(group);
    }

    remove(entry);

    if (group) {
      leave(entry);
      update(group);
    }

    return true;
  }

  function setReady(socket, value, cb = () => {}) {
    const entry = entries.get(socket.id);

    if (!entry || !entry.group) {
      return cb({
        ok: false,
        error: "Tu n’es plus dans la recherche rapide."
      });
    }

    if (entry.group.matching) {
      return cb({
        ok: false,
        error: "La partie est déjà en cours de lancement."
      });
    }

    entry.ready = value === true;
    update(entry.group);

    cb({
      ok: true,
      ready: entry.ready,
      ...readySnapshot(entry.group)
    });
  }

  /** Le groupe de ce salon est en compte à rebours ou en lancement. */
  function isStarting(code) {
    const safeCode = String(code || "").trim().toUpperCase();
    if (!safeCode) return false;
    for (const group of groups) {
      if ((group.starting || group.matching) && [...group.entries].some(entry =>
        String(entry.code || "").trim().toUpperCase() === safeCode
      )) return true;
    }
    return false;
  }

  /** Snapshot courant (recherche, compte à rebours) du groupe d'un salon. */
  function snapshotByCode(code) {
    const safeCode = String(code || "").trim().toUpperCase();
    for (const group of groups) {
      if ([...group.entries].some(entry => String(entry.code || "").trim().toUpperCase() === safeCode)) {
        return readySnapshot(group);
      }
    }
    return null;
  }

  function refreshByCode(code) {
    const safeCode = String(code || "").trim().toUpperCase();
    if (!safeCode) return;

    for (const group of groups) {
      if ([...group.entries].some(entry =>
        String(entry.code || "").trim().toUpperCase() === safeCode
      )) {
        update(group);
      }
    }
  }

  /**
   * Revanche : place d'un coup plusieurs joueurs dans un NOUVEAU groupe de
   * recherche. Même chemin qu'une recherche normale (eligible → admit →
   * quick:matched → update) : le premier crée un salon rapide neuf, les
   * suivants le rejoignent, puis la recherche continue pour compléter
   * (autres joueurs en recherche, bots après la recherche minimale).
   * `prepare(entry)` est appelé juste avant d'admettre chaque joueur
   * (sortie de l'ancien salon terminé).
   */
  async function startGroup(list = [], { prepare = async () => {} } = {}) {
    const refused = [];
    const pending = [];

    for (const item of list) {
      const socket = item?.socket;
      const token = String(item?.profile?.walletToken || "");
      if (!socket?.connected) {
        refused.push({ item, error: "Connexion perdue avant la revanche." });
        continue;
      }
      if (!/^[a-f0-9]{48}$/i.test(token)) {
        refused.push({ item, error: "Profil introuvable pour la revanche." });
        continue;
      }
      if (entries.has(socket.id) || tokenOwners.has(token)) {
        refused.push({ item, error: "Ce profil recherche déjà une partie." });
        continue;
      }

      const entry = { socket, profile: item.profile, token, ready: false, playerId: "", code: "", item };
      entries.set(socket.id, entry);
      tokenOwners.set(token, socket.id);

      try {
        entry.profile = await eligible(socket, item.profile);
        pending.push(entry);
      } catch (err) {
        remove(entry);
        refused.push({ item, error: err.message || "Revanche indisponible." });
      }
    }

    const group = {
      entries: new Set(),
      timer: null,
      searchTimer: null,
      createdAt: Date.now(),
      deadline: null,
      starting: false,
      matching: false
    };
    const joined = [];

    for (const entry of pending) {
      if (entries.get(entry.socket.id) !== entry || !entry.socket.connected) {
        remove(entry);
        refused.push({ item: entry.item, error: "Connexion perdue avant la revanche." });
        continue;
      }

      try {
        await prepare(entry);
        const result = admit(entry, [...group.entries], { newRoom: true });
        if (!result?.ok) throw new Error(result?.error || "Revanche interrompue.");
        entry.group = group;
        if (autoReady) entry.ready = true;
        group.entries.add(entry);
        groups.add(group);
        entry.socket.emit("quick:matched", result);
        joined.push(entry);
      } catch (err) {
        remove(entry);
        refused.push({ item: entry.item, error: err.message || "Revanche interrompue." });
      }
    }

    if (group.entries.size) update(group);
    return { joined, refused, code: joined[0]?.code || "" };
  }

  io.on("connection", socket => {
    socket.on("quick:join", async (profile = {}, cb = () => {}) => {
      if (entries.has(socket.id)) {
        const entry = entries.get(socket.id);
        return cb({
          ok: true,
          queued: true,
          ready: !!entry.ready
        });
      }

      const token = String(
        profile.walletToken || socket.data.walletToken || ""
      );

      if (!/^[a-f0-9]{48}$/i.test(token)) {
        return cb({
          ok: false,
          error: "Attends le chargement du profil puis réessaie."
        });
      }

      if (tokenOwners.has(token)) {
        return cb({
          ok: false,
          error: "Ce profil recherche déjà une partie sur une autre connexion."
        });
      }

      const entry = {
        socket,
        profile,
        token,
        ready: false,
        playerId: "",
        code: ""
      };

      entries.set(socket.id, entry);
      tokenOwners.set(token, socket.id);

      try {
        entry.profile = await eligible(socket, profile);

        if (entries.get(socket.id) !== entry || !socket.connected) {
          return cb({ ok: false, cancelled: true });
        }

        const group =
          [...groups].find(candidate =>
            !candidate.matching &&
            candidate.entries.size < 6 &&
            (!candidate.starting || groupHasReplaceableFiller(candidate))
          ) || {
            entries: new Set(),
            timer: null,
            searchTimer: null,
            createdAt: Date.now(),
            deadline: null,
            starting: false,
            matching: false
          };

        // Un vrai joueur arrivé pendant le compte à rebours d'un bot
        // reprend la place du bot avant que match() ne soit engagé.
        if (group.starting && groupHasReplaceableFiller(group)) {
          cancelPendingStart(group);
        }

        const result = admit(entry, [...group.entries]);

        if (result?.completed === true) {
          cb({
            ok: true,
            queued: false,
            matched: true,
            ready: false
          });

          socket.emit("quick:matched", result);
          remove(entry);
          return;
        }

        entry.group = group;
        if (autoReady) entry.ready = true;
        group.entries.add(entry);
        groups.add(group);

        cb({
          ok: true,
          queued: true,
          ready: false
        });

        if (result) {
          socket.emit("quick:matched", result);
        }

        update(group);
      } catch (err) {
        remove(entry);

        cb({
          ok: false,
          error: err.message || "Recherche indisponible."
        });
      }
    });

    socket.on("quick:ready", ({ ready } = {}, cb = () => {}) => {
      setReady(socket, ready === true, cb);
    });

    socket.on("quick:cancel", (_payload, cb = () => {}) => {
      cb({ ok: cancel(socket) });
    });

    socket.on("disconnect", () => {
      cancel(socket);
    });
  });

  return {
    cancel,
    setReady,
    startGroup,
    refreshByCode,
    isStarting,
    snapshotByCode,
    close() {
      for (const group of groups) {
        if (group.timer) clearTimeout(group.timer);
        if (group.searchTimer) clearTimeout(group.searchTimer);
      }

      groups.clear();
      entries.clear();
      tokenOwners.clear();
    }
  };
};
