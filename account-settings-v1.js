"use strict";

/*
 * Réglages du compte (lots C et D) : e-mail, mot de passe, appareils,
 * données personnelles, suppression. S'appuie sur la fenêtre du compte
 * (account-v1.js, window.PtitBacAccount.ui).
 *
 * Les fonctions qui envoient un e-mail ne sont affichées que si le serveur
 * annonce un envoi disponible (auth:features → email). Aucun message
 * n'affirme qu'un e-mail est parti si le serveur ne l'a pas confirmé.
 */
(() => {
  const PASSWORD_MIN = 8;
  let pendingLink = null;

  const ui = () => window.PtitBacAccount?.ui;
  const esc = value => ui()?.esc(value) ?? String(value ?? "");

  function dateFr(value) {
    if (!value) return "";
    try { return new Date(value).toLocaleDateString("fr-FR", { day:"numeric", month:"long", year:"numeric" }); } catch { return ""; }
  }

  function sinceFr(value) {
    const ms = Date.now() - new Date(value).getTime();
    if (!Number.isFinite(ms)) return "";
    const min = Math.round(ms / 60000);
    if (min < 2) return "à l’instant";
    if (min < 60) return `il y a ${min} min`;
    const h = Math.round(min / 60);
    if (h < 24) return `il y a ${h} h`;
    const d = Math.round(h / 24);
    return d === 1 ? "hier" : d < 30 ? `il y a ${d} jours` : `le ${dateFr(value)}`;
  }

  function back(target = "account") {
    const state = ui()?.state();
    if (target === "account" && state?.kind === "guest") target = "register";
    ui()?.open(target, { required:false });
  }

  function screen(title, body, { backTo = "account" } = {}) {
    const layer = ui()?.show(`
      <div class="ptb-settings-head">
        ${backTo ? '<button class="ptb-settings-back" id="ptbSettingsBack" type="button" aria-label="Retour">←</button>' : ""}
        <h2>${esc(title)}</h2>
      </div>
      ${body}`);
    layer?.querySelector("#ptbSettingsBack")?.addEventListener("click", () => back(backTo));
    return layer;
  }

  /** Envoi avec protection contre le double clic. */
  async function submitOnce(button, event, payload, timeout = 15000) {
    if (button?.dataset.busy === "1") return null;
    if (button) { button.dataset.busy = "1"; button.disabled = true; }
    try {
      return await ui().emitAck(event, payload, timeout);
    } finally {
      if (button) { button.dataset.busy = ""; button.disabled = false; }
    }
  }

  function passwordsProblem(next, confirm) {
    if (String(next || "").length < PASSWORD_MIN) return `Le mot de passe doit contenir au moins ${PASSWORD_MIN} caractères.`;
    if (next !== confirm) return "Les deux mots de passe ne correspondent pas.";
    return "";
  }

  const field = (id, label, type, autocomplete, extra = "") =>
    `<label><span>${esc(label)}</span><input id="${id}" type="${type}" autocomplete="${autocomplete}" required ${extra}></label>`;

  // --- Contenu ajouté aux écrans du compte ------------------------------------

  function fillExtras(mode) {
    const slot = document.getElementById("ptbAccountExtras");
    if (!slot) return;
    const features = ui()?.features() || {};
    const state = ui()?.state();
    const view = slot.dataset.view;

    if (view === "login") {
      slot.innerHTML = features.email
        ? '<button class="ptb-account-link" id="ptbForgotPassword" type="button">Mot de passe oublié ?</button>'
        : "";
      slot.querySelector("#ptbForgotPassword")?.addEventListener("click", showForgot);
      return;
    }

    const deletion = state?.deletionScheduledFor
      ? `<div class="ptb-settings-alert" role="alert">
           <p>Suppression prévue le <strong>${esc(dateFr(state.deletionScheduledFor))}</strong>.</p>
           <button class="ptb-account-primary" id="ptbDeleteCancel" type="button">Annuler la suppression</button>
         </div>`
      : "";

    if (view === "guest") {
      slot.innerHTML = `
        ${deletion}
        ${features.deletion ? '<p class="ptb-settings-hint">Un profil invité inactif pendant 12 mois est supprimé, après 30 jours de délai. Crée un compte pour ne rien perdre.</p>' : ""}
        <div class="ptb-settings-links">
          <button class="ptb-account-link" id="ptbOpenDevices" type="button">Mes appareils</button>
          <button class="ptb-account-link" id="ptbOpenExport" type="button">Mes données</button>
          ${state?.deletionScheduledFor || !features.deletion ? "" : '<button class="ptb-account-link is-danger" id="ptbOpenDelete" type="button">Supprimer mon profil</button>'}
        </div>`;
    } else if (view === "account") {
      const verified = state?.emailVerified;
      slot.innerHTML = `
        ${deletion}
        <div class="ptb-settings-email ${verified ? "is-ok" : ""}">
          <span>${verified ? "✓ Adresse e-mail confirmée" : "Adresse e-mail non confirmée"}</span>
          ${!verified && features.email ? '<button class="ptb-account-link" id="ptbVerifyResend" type="button">Envoyer le lien de confirmation</button>' : ""}
        </div>
        <div class="ptb-settings-list">
          <button class="ptb-settings-item" id="ptbOpenPassword" type="button">Changer le mot de passe</button>
          ${features.email ? '<button class="ptb-settings-item" id="ptbOpenEmail" type="button">Changer l’adresse e-mail</button>' : ""}
          <button class="ptb-settings-item" id="ptbOpenDevices" type="button">Appareils connectés</button>
          <button class="ptb-settings-item" id="ptbOpenExport" type="button">Télécharger mes données</button>
          ${state?.deletionScheduledFor || !features.deletion ? "" : '<button class="ptb-settings-item is-danger" id="ptbOpenDelete" type="button">Supprimer mon compte</button>'}
        </div>`;
    } else {
      return;
    }

    slot.querySelector("#ptbDeleteCancel")?.addEventListener("click", cancelDeletion);
    slot.querySelector("#ptbVerifyResend")?.addEventListener("click", resendVerification);
    slot.querySelector("#ptbOpenPassword")?.addEventListener("click", showPasswordChange);
    slot.querySelector("#ptbOpenEmail")?.addEventListener("click", showEmailChange);
    slot.querySelector("#ptbOpenDevices")?.addEventListener("click", showDevices);
    slot.querySelector("#ptbOpenExport")?.addEventListener("click", showExport);
    slot.querySelector("#ptbOpenDelete")?.addEventListener("click", showDelete);
    void mode;
  }

  // --- E-mail -----------------------------------------------------------------

  async function resendVerification(event) {
    const result = await submitOnce(event.currentTarget, "auth:verifyEmailSend", {});
    ui().setMessage(result?.message || result?.error || "Envoi impossible.", result?.ok ? "success" : "error");
  }

  function showForgot() {
    const layer = screen("Mot de passe oublié", `
      <form id="ptbForgotForm" class="ptb-account-form">
        ${field("ptbForgotEmail", "E-mail du compte", "email", "email", 'maxlength="254" placeholder="ton@email.fr"')}
        <button class="ptb-account-primary" type="submit">Recevoir un lien</button>
      </form>`, { backTo:"login" });
    layer?.querySelector("#ptbForgotForm")?.addEventListener("submit", async event => {
      event.preventDefault();
      const result = await submitOnce(event.submitter, "auth:passwordForgot", { email: layer.querySelector("#ptbForgotEmail").value });
      ui().setMessage(result?.message || result?.error || "Demande impossible.", result?.ok ? "success" : "error");
    });
  }

  function showReset(token) {
    const layer = screen("Nouveau mot de passe", `
      <form id="ptbResetForm" class="ptb-account-form">
        ${field("ptbResetPassword", "Nouveau mot de passe", "password", "new-password", 'minlength="8" maxlength="128"')}
        ${field("ptbResetConfirm", "Confirmer", "password", "new-password", 'minlength="8" maxlength="128"')}
        <button class="ptb-account-primary" type="submit">Enregistrer</button>
      </form>`, { backTo:"login" });
    layer?.querySelector("#ptbResetForm")?.addEventListener("submit", async event => {
      event.preventDefault();
      const password = layer.querySelector("#ptbResetPassword").value;
      const problem = passwordsProblem(password, layer.querySelector("#ptbResetConfirm").value);
      if (problem) return ui().setMessage(problem, "error");
      const result = await submitOnce(event.submitter, "auth:passwordReset", { token, password });
      if (!result?.ok) return ui().setMessage(result?.error || "Modification impossible.", "error");
      // Toutes les sessions sont fermées par le serveur : retour à la connexion.
      try { localStorage.removeItem("ptitbac_account_session"); } catch {}
      ui().open("login", { required:false });
      ui().setMessage(result.message, "success");
    });
  }

  async function runLink(action, token) {
    if (action === "reinitialiser") return showReset(token);
    const event = action === "verifier" ? "auth:verifyEmail" : action === "email" ? "auth:emailChangeConfirm" : "";
    if (!event) return;
    const layer = screen(action === "verifier" ? "Confirmation de l’adresse" : "Nouvelle adresse e-mail", "", { backTo:"" });
    void layer;
    ui().setMessage("Vérification du lien…");
    const result = await ui().emitAck(event, { token }, 15000);
    ui().setMessage(result?.message || result?.error || "Lien invalide.", result?.ok ? "success" : "error");
  }

  function showPasswordChange() {
    const layer = screen("Changer le mot de passe", `
      <form id="ptbPwForm" class="ptb-account-form">
        ${field("ptbPwCurrent", "Mot de passe actuel", "password", "current-password", 'maxlength="128"')}
        ${field("ptbPwNew", "Nouveau mot de passe", "password", "new-password", 'minlength="8" maxlength="128"')}
        ${field("ptbPwConfirm", "Confirmer", "password", "new-password", 'minlength="8" maxlength="128"')}
        <button class="ptb-account-primary" type="submit">Enregistrer</button>
      </form>
      <p class="ptb-settings-hint">Tes autres appareils seront déconnectés.</p>`);
    layer?.querySelector("#ptbPwForm")?.addEventListener("submit", async event => {
      event.preventDefault();
      const newPassword = layer.querySelector("#ptbPwNew").value;
      const problem = passwordsProblem(newPassword, layer.querySelector("#ptbPwConfirm").value);
      if (problem) return ui().setMessage(problem, "error");
      const result = await submitOnce(event.submitter, "auth:passwordChange", {
        currentPassword: layer.querySelector("#ptbPwCurrent").value, newPassword
      });
      if (result?.ok) layer.querySelector("#ptbPwForm").reset();
      ui().setMessage(result?.message || result?.error || "Modification impossible.", result?.ok ? "success" : "error");
    });
  }

  function showEmailChange() {
    const layer = screen("Changer l’adresse e-mail", `
      <form id="ptbMailForm" class="ptb-account-form">
        ${field("ptbMailNew", "Nouvelle adresse", "email", "email", 'maxlength="254"')}
        ${field("ptbMailPassword", "Mot de passe", "password", "current-password", 'maxlength="128"')}
        <button class="ptb-account-primary" type="submit">Recevoir un lien de confirmation</button>
      </form>
      <p class="ptb-settings-hint">L’adresse change seulement après avoir ouvert le lien reçu.</p>`);
    layer?.querySelector("#ptbMailForm")?.addEventListener("submit", async event => {
      event.preventDefault();
      const result = await submitOnce(event.submitter, "auth:emailChange", {
        newEmail: layer.querySelector("#ptbMailNew").value, password: layer.querySelector("#ptbMailPassword").value
      });
      ui().setMessage(result?.message || result?.error || "Demande impossible.", result?.ok ? "success" : "error");
    });
  }

  // --- Appareils --------------------------------------------------------------

  async function showDevices() {
    const layer = screen("Appareils connectés", '<div id="ptbDeviceList" class="ptb-settings-list"><p class="ptb-settings-hint">Chargement…</p></div>');
    const result = await ui().emitAck("auth:devices", {}, 12000);
    const list = layer?.querySelector("#ptbDeviceList");
    if (!list) return;
    if (!result?.ok) { list.innerHTML = ""; return ui().setMessage(result?.error || "Liste indisponible.", "error"); }
    const others = result.devices.filter(device => !device.current);
    list.innerHTML = result.devices.map(device => `
      <div class="ptb-device ${device.current ? "is-current" : ""}">
        <div>
          <strong>${esc(device.label)}</strong>
          <small>${device.current ? "Cet appareil" : `Actif ${esc(sinceFr(device.lastSeenAt))}`} · connecté le ${esc(dateFr(device.createdAt))}</small>
        </div>
        ${device.current ? "" : `<button class="ptb-account-link is-danger" data-revoke="${esc(device.id)}" type="button">Déconnecter</button>`}
      </div>`).join("") + (others.length
      ? '<button class="ptb-account-secondary" id="ptbRevokeOthers" type="button">Déconnecter tous les autres appareils</button>'
      : '<p class="ptb-settings-hint">Aucun autre appareil connecté.</p>');
    list.querySelectorAll("[data-revoke]").forEach(button => button.addEventListener("click", async () => {
      const done = await submitOnce(button, "auth:revokeSession", { sessionId: button.dataset.revoke });
      if (done?.ok) { await showDevices(); ui().setMessage("Appareil déconnecté.", "success"); }
      else ui().setMessage(done?.error || "Impossible.", "error");
    }));
    list.querySelector("#ptbRevokeOthers")?.addEventListener("click", async event => {
      const done = await submitOnce(event.currentTarget, "auth:revokeOtherSessions", {});
      if (done?.ok) { await showDevices(); ui().setMessage(`${done.closed} appareil(s) déconnecté(s).`, "success"); }
      else ui().setMessage(done?.error || "Impossible.", "error");
    });
  }

  // --- Données ----------------------------------------------------------------

  function showExport() {
    const layer = screen("Mes données", `
      <p class="ptb-settings-text">Télécharge une copie de toutes les données de ton profil : profil, e-mail, progression, pièces et gemmes, objets, achats, récompenses, amis, messages, appareils et historique de sécurité.</p>
      <button class="ptb-account-primary" id="ptbExportRun" type="button">Télécharger (fichier JSON)</button>`);
    layer?.querySelector("#ptbExportRun")?.addEventListener("click", async event => {
      ui().setMessage("Préparation…");
      const result = await submitOnce(event.currentTarget, "auth:exportData", {}, 30000);
      if (!result?.ok) return ui().setMessage(result?.error || "Export impossible.", "error");
      const blob = new Blob([JSON.stringify(result.data, null, 2)], { type:"application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `ptitbac-mes-donnees-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
      ui().setMessage("Fichier téléchargé.", "success");
    });
  }

  function showDelete() {
    const guest = ui()?.isGuest();
    const layer = screen(guest ? "Supprimer mon profil" : "Supprimer mon compte", `
      <div class="ptb-settings-text">
        <p>La suppression a lieu <strong>30 jours</strong> après ta demande. Pendant ce délai, tu peux l’annuler depuis cet écran.</p>
        <p>Seront effacés : ${guest ? "" : "ton e-mail, ton mot de passe, "}tes appareils connectés, ton pseudo, ton code ami et ta liste d’amis.</p>
        <p>Restent conservés sans lien avec toi : l’historique des parties et des achats, les signalements de modération, et tes messages privés, qui restent visibles par tes amis sous le nom « Joueur supprimé ».</p>
      </div>
      <form id="ptbDeleteForm" class="ptb-account-form">
        ${guest ? "" : field("ptbDeletePassword", "Mot de passe", "password", "current-password", 'maxlength="128"')}
        <label class="ptb-settings-check"><input id="ptbDeleteConfirm" type="checkbox" required> <span>Je comprends que mes données seront supprimées.</span></label>
        <button class="ptb-account-secondary is-danger" type="submit">Programmer la suppression</button>
      </form>`);
    layer?.querySelector("#ptbDeleteForm")?.addEventListener("submit", async event => {
      event.preventDefault();
      if (!layer.querySelector("#ptbDeleteConfirm").checked) return ui().setMessage("Coche la case pour confirmer.", "error");
      const result = await submitOnce(event.submitter, "auth:deleteRequest", {
        confirm: true, password: layer.querySelector("#ptbDeletePassword")?.value || ""
      });
      if (!result?.ok) return ui().setMessage(result?.error || "Demande impossible.", "error");
      const state = ui().state();
      if (state) ui().saveAccount({ account: { ...state, deletionScheduledFor: result.scheduledFor } });
      back("account");
      ui().setMessage(`Suppression prévue le ${dateFr(result.scheduledFor)}.`, "success");
    });
  }

  async function cancelDeletion(event) {
    const result = await submitOnce(event.currentTarget, "auth:deleteCancel", {});
    if (!result?.ok) return ui().setMessage(result?.error || "Annulation impossible.", "error");
    const state = ui().state();
    if (state) ui().saveAccount({ account: { ...state, deletionScheduledFor: null } });
    back("account");
    ui().setMessage("Suppression annulée.", "success");
  }

  // --- Liens reçus par e-mail (#compte=…&jeton=…) -------------------------------

  function readLink() {
    const hash = String(location.hash || "");
    if (!hash.startsWith("#compte=")) return null;
    const params = new URLSearchParams(hash.slice(1));
    const action = params.get("compte"), token = params.get("jeton");
    // Le jeton ne reste pas dans la barre d'adresse ni l'historique.
    try { history.replaceState(null, "", location.pathname + location.search); } catch {}
    return /^[a-f0-9]{64}$/.test(String(token || "")) ? { action, token } : null;
  }

  function tryPendingLink() {
    if (!pendingLink || !ui() || typeof socket === "undefined" || !socket?.connected) return;
    const { action, token } = pendingLink;
    pendingLink = null;
    runLink(action, token);
  }

  pendingLink = readLink();
  document.addEventListener("ptitbac:account-gate", event => fillExtras(event.detail?.mode));
  document.addEventListener("ptitbac:account-features", () => {
    if (document.getElementById("ptbAccountExtras")) fillExtras();
  });
  // Le lien est traité après la reprise de session, pour ne pas être recouvert.
  document.addEventListener("ptitbac:account-resumed", () => setTimeout(tryPendingLink, 50));
  setTimeout(tryPendingLink, 4000);

  window.PtitBacAccountSettings = { showDevices, showExport, showDelete, showPasswordChange, showForgot };
})();
