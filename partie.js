/*
 * P'tit Bac — déroulement d'une partie (roue, réponses, attente, validation, résultats)
 * Fichier source unique (les anciens modules séparés y sont regroupés,
 * dans leur ordre de chargement d'origine). Les sections restent repérables
 * par leur en-tête « ==== nom ==== ».
 */

/* ==== letter-wheel-v1.js ==== */
(() => {
  "use strict";

  const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const SEGMENT = 360 / LETTERS.length;

  const runtime = {
    rotation: 0,
    animating: false,
    animationFrame: 0,
    lastVersion: null,
    activeCode: "",
    spinKey: "",
    dragged: false,
  };
  let pendingLetterReroll = null;

  function letterRequestId(prefix = "letter") {
    try {
      if (globalThis.crypto?.randomUUID) {
        return `${prefix}:${globalThis.crypto.randomUUID()}`;
      }
    } catch {}
    return `${prefix}:${Date.now()}:${Math.random().toString(16).slice(2)}`;
  }

  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

  function adminCoins() {
    const st = window.PtitBacAdminDisplayState;
    if (st?.admin && st?.infiniteCoins) return "∞";
    if (document.documentElement.classList.contains("ptb-admin-infinite-coins")) return "∞";
    return typeof getCoins === "function" ? String(getCoins()) : "0";
  }

  /* =========================================================
     Effets visuels de la roue
     - étoiles multicolores pendant la rotation
     - burst + rayons + pop de la lettre à l'arrêt
     - animations limitées à transform/opacity pour rester fluides
     ========================================================= */

  const SPIN_STARS = [
    ["8%","23%","14px","0s","1.12s","#b45cff","-10px","-8px"],
    ["19%","9%","11px",".18s","1.34s","#55d8ff","-4px","-11px"],
    ["36%","4%","15px",".42s","1.22s","#ffd95e","3px","-10px"],
    ["58%","5%","12px",".08s","1.45s","#6cf5bb","6px","-11px"],
    ["79%","12%","16px",".31s","1.18s","#ff72ca","10px","-7px"],
    ["92%","30%","11px",".55s","1.32s","#7c78ff","11px","-3px"],
    ["95%","52%","15px",".15s","1.26s","#ffd45c","12px","3px"],
    ["87%","75%","12px",".49s","1.41s","#54dfff","10px","8px"],
    ["69%","89%","16px",".25s","1.20s","#ff72cb","6px","11px"],
    ["47%","94%","11px",".62s","1.30s","#78f1ad","0px","12px"],
    ["27%","89%","14px",".11s","1.38s","#ffd95e","-6px","11px"],
    ["10%","75%","11px",".38s","1.16s","#9d69ff","-11px","7px"],
    ["5%","52%","16px",".68s","1.28s","#59dfff","-12px","2px"],
    ["14%","40%","10px",".23s","1.47s","#ff7bc8","-10px","0px"],
    ["84%","42%","10px",".74s","1.36s","#6cf5bb","10px","0px"],
    ["52%","11%","9px",".35s","1.55s","#ffffff","3px","-10px"]
  ];

  const BURST_STARS = [
    ["50%","1%","22px","0s","#ffd858","0px","-38px"],
    ["71%","7%","18px",".04s","#5ee6ff","25px","-31px"],
    ["89%","22%","21px",".09s","#ff72c9","36px","-22px"],
    ["98%","48%","17px",".13s","#8b69ff","42px","0px"],
    ["89%","74%","20px",".07s","#65efb3","35px","27px"],
    ["69%","91%","18px",".15s","#ffd95e","24px","37px"],
    ["47%","98%","22px",".02s","#ff78c8","0px","43px"],
    ["24%","91%","17px",".11s","#5fddff","-27px","35px"],
    ["8%","76%","21px",".06s","#a76cff","-37px","27px"],
    ["2%","51%","17px",".16s","#ffd95e","-43px","1px"],
    ["10%","26%","20px",".03s","#68f0b6","-36px","-25px"],
    ["28%","8%","17px",".12s","#ff72c9","-24px","-34px"]
  ];

  function wheelFxMarkup() {
    const spinStars =
      SPIN_STARS.map(
        ([x,y,size,delay,duration,color,dx,dy], index) => `
          <i
            class="pbw1-fx-star pbw1-fx-spin-star"
            style="
              --fx-x:${x};
              --fx-y:${y};
              --fx-size:${size};
              --fx-delay:${delay};
              --fx-duration:${duration};
              --fx-color:${color};
              --fx-dx:${dx};
              --fx-dy:${dy};
              --fx-rot:${index % 2 ? "38deg" : "-34deg"};
            "
          ></i>
        `
      ).join("");

    const burstStars =
      BURST_STARS.map(
        ([x,y,size,delay,color,dx,dy], index) => `
          <i
            class="pbw1-fx-star pbw1-fx-burst-star"
            style="
              --fx-x:${x};
              --fx-y:${y};
              --fx-size:${size};
              --fx-delay:${delay};
              --fx-color:${color};
              --fx-dx:${dx};
              --fx-dy:${dy};
              --fx-rot:${index % 2 ? "78deg" : "-72deg"};
            "
          ></i>
        `
      ).join("");

    return `
      <div class="pbw1-fx-layer" aria-hidden="true">
        <div class="pbw1-fx-spin">
          ${spinStars}
        </div>

        <div class="pbw1-fx-land">
          <div class="pbw1-fx-rays"></div>
          <div class="pbw1-fx-glow"></div>
          ${burstStars}
        </div>
      </div>
    `;
  }

  /* =========================================================
     Son de la roue, calé sur le mouvement réel.
     Au démarrage, on calcule l'instant où chaque séparation de lettre passe
     sous le pointeur (même courbe que l'animation) et on y programme un tic
     (Web Audio) ; le « clac » d'arrêt tombe à l'instant exact où la roue
     s'immobilise. Tic et clac sont extraits du fichier d'origine.
     L'animation démarre à la même heure que le premier son (latence de
     sortie comprise). Sans Web Audio : lecture du fichier comme avant.
     ========================================================= */

  const WHEEL_SPIN_AUDIO = "/letter-wheel-spin.wav";
  const WHEEL_SPIN_VOLUME = 0.68;
  const WHEEL_TICK = [2.95, 3.0];    // un tic du fichier (s)
  const WHEEL_STOP = [3.44, 3.505];  // le clac d'arrêt du fichier (s)
  const WHEEL_MIN_TICK_GAP = 0.018;  // au-delà de ~55 tics/s, on n'en garde qu'un
  gameSound(WHEEL_SPIN_AUDIO, WHEEL_SPIN_VOLUME);

  const wheelAudio = { tick:null, stop:null };
  registerGameAudioBuffer(WHEEL_SPIN_AUDIO, buffer => {
    if (!buffer) return;
    wheelAudio.tick = sliceAudio(buffer, WHEEL_TICK);
    wheelAudio.stop = sliceAudio(buffer, WHEEL_STOP);
  });

  function sliceAudio(buffer, [from, to]) {
    const ctx = gameAudioContext;
    const start = Math.floor(from * buffer.sampleRate);
    const end = Math.min(buffer.length, Math.floor(to * buffer.sampleRate));
    const out = ctx.createBuffer(buffer.numberOfChannels, Math.max(1, end - start), buffer.sampleRate);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      out.getChannelData(c).set(buffer.getChannelData(c).subarray(start, end));
    }
    return out;
  }

  function wheelAudioClips() {
    return wheelAudio.tick && wheelAudio.stop ? wheelAudio : null;
  }

  /*
   * Programme tous les sons d'une rotation de `from` à `to` degrés en
   * `durationMs` (courbe 1 - (1 - t)^3, comme l'animation). Renvoie le délai
   * (ms) à appliquer au départ visuel, ou null si Web Audio n'est pas prêt.
   */
  function scheduleWheelSound(from, to, durationMs) {
    const ctx = gameAudioContext;
    if (ctx && ctx.state !== "running") ctx.resume?.();
    const clips = wheelAudioClips();
    if (!ctx || ctx.state !== "running" || !clips || durationMs < 200) return null;
    stopScheduledGameAudio();

    const lead = 0.05;
    const begin = ctx.currentTime + lead;
    const seconds = durationMs / 1000;
    const distance = to - from;
    let last = -1;
    // Séparations entre deux lettres : à SEGMENT/2 de chaque centre.
    let edge = Math.floor((from - SEGMENT / 2) / SEGMENT + 1) * SEGMENT + SEGMENT / 2;
    for (; edge < to; edge += SEGMENT) {
      const progress = (edge - from) / distance;
      const at = (1 - Math.cbrt(1 - progress)) * seconds;
      if (at - last < WHEEL_MIN_TICK_GAP) continue;
      last = at;
      scheduleGameAudio(clips.tick, begin + at, WHEEL_SPIN_VOLUME);
    }
    scheduleGameAudio(clips.stop, begin + seconds, WHEEL_SPIN_VOLUME);

    const latency = Number(ctx.outputLatency || ctx.baseLatency || 0);
    return (lead + latency) * 1000;
  }

  function stopSpinSound() {
    stopScheduledGameAudio();
    stopGameSound(WHEEL_SPIN_AUDIO);
  }

  function playSpinSound(duration, elapsedMs = 0) {
    if (duration < 0.2) return;
    playGameSound(WHEEL_SPIN_AUDIO, { volume:WHEEL_SPIN_VOLUME, offsetMs:elapsedMs });
  }

  function stopAnimation(stopSound = true) {
    if (runtime.animationFrame) {
      cancelAnimationFrame(
        runtime.animationFrame
      );
    }

    runtime.animationFrame = 0;
    runtime.animating = false;

    if (stopSound) {
      stopSpinSound();
    }
  }

  function setRotation(value) {
    runtime.rotation = value;

    const wheel =
      document.getElementById("pbw1Wheel");

    if (!wheel) return;

    wheel.style.setProperty(
      "--pbw1-rotation",
      `${value}deg`
    );

    wheel.style.transform =
      `rotate(${value}deg)`;
  }

  function exactTarget(
    letter,
    start,
    direction = 1
  ) {
    const index =
      Math.max(
        0,
        LETTERS.indexOf(letter)
      );

    // Pointer is at 12 o'clock. Sector centers start at 0deg.
    const desired =
      -index * SEGMENT;

    if (direction >= 0) {
      let target = desired;

      while (
        target <= start + 1440
      ) {
        target += 360;
      }

      return target;
    }

    let target = desired;

    while (
      target >= start - 1440
    ) {
      target -= 360;
    }

    return target;
  }

  function animateToLetter(
    letter,
    version
  ) {
    const wheel =
      document.getElementById("pbw1Wheel");

    const zone =
      document.getElementById("pbw1WheelZone");

    const actions =
      document.getElementById("pbw1Actions");

    if (!wheel) return;

    stopAnimation(false);

    runtime.animating = true;

    zone?.classList.remove(
      "is-landed"
    );

    zone?.classList.add(
      "is-spinning"
    );

    const currentCenter =
      document.getElementById(
        "pbw1CenterLetter"
      );

    currentCenter?.classList.remove(
      "pbw1-letter-reveal"
    );

    actions?.classList.remove(
      "is-visible"
    );

    const start =
      runtime.rotation || 0;

    const direction = 1;

    const base =
      exactTarget(
        letter,
        start,
        direction
      );

    const target =
      base + 360 * 3;

    const duration =
      window.matchMedia?.(
        "(prefers-reduced-motion: reduce)"
      ).matches
        ? 1
        : 3500;

    // Sons programmés sur le mouvement ; le départ visuel attend le
    // premier son (sinon : lecture du fichier dès maintenant).
    const audioDelay = scheduleWheelSound(start, target, duration);
    if (audioDelay === null) playSpinSound(duration / 1000);

    const started =
      performance.now() + (audioDelay || 0);

    const tick = now => {
      if (
        session.state?.phase !==
          "letter_selection" ||
        !document.getElementById(
          "pbw1Wheel"
        )
      ) {
        stopAnimation();
        return;
      }

      const t =
        clamp(
          (now - started) / duration,
          0,
          1
        );

      // Garde une rotation visible jusqu'à la toute fin.
      const eased =
        1 - Math.pow(1 - t, 3);

      // Très léger rebond seulement sur les 3% finaux.
      let value =
        start +
        (target - start) * eased;

      if (t > 0.97) {
        const local =
          (t - 0.97) / 0.03;

        value +=
          Math.sin(
            local * Math.PI
          ) * 0.65;
      }

      setRotation(value);

      if (t < 1) {
        runtime.animationFrame =
          requestAnimationFrame(tick);

        return;
      }

      setRotation(target);

      // Affiche la lettre sur la même frame que l'arrêt exact de la roue.
      const center =
        document.getElementById(
          "pbw1CenterLetter"
        );

      const landedZone =
        document.getElementById(
          "pbw1WheelZone"
        );

      if (center) {
        center.textContent = letter;
        center.classList.remove(
          "pbw1-letter-reveal"
        );

        // Force un nouveau départ de l'animation même après une relance.
        void center.offsetWidth;

        center.classList.add(
          "pbw1-letter-reveal"
        );
      }

      runtime.animating = false;
      runtime.lastVersion = version;
      revealLetter(letter);

      landedZone?.classList.remove(
        "is-spinning"
      );

      landedZone?.classList.remove(
        "is-landed"
      );

      if (landedZone) {
        // Même principe : permet de rejouer le burst après un reroll.
        void landedZone.offsetWidth;
        landedZone.classList.add(
          "is-landed"
        );
      }

      const revealDelay =
        window.matchMedia?.(
          "(prefers-reduced-motion: reduce)"
        ).matches
          ? 0
          : 740;

      window.setTimeout(
        () => {
          if (
            session.state?.phase !==
            "letter_selection"
          ) {
            return;
          }

          document
            .getElementById(
              "pbw1Actions"
            )
            ?.classList.add(
              "is-visible"
            );
        },
        revealDelay
      );
    };

    runtime.animationFrame =
      requestAnimationFrame(tick);
  }

  function wheelCopy(letter, revealed, isChooser, chooserName) {
    if (letter && revealed) {
      return `<strong>Lettre tirée : ${escapeHtml(letter)} !</strong>
        <span>${isChooser ? "Valide-la ou relance la roue." : `${escapeHtml(chooserName)} valide la lettre…`}</span>`;
    }
    if (letter) {
      return `<strong>La roue tourne…</strong>`;
    }
    return isChooser
      ? `<strong>C’est l’heure de la roue !</strong>
         <span>On tire une lettre au hasard…</span>`
      : `<strong>C’est à ${escapeHtml(chooserName)}</strong>
         <span>de lancer la roue…</span>`;
  }

  // Immobilisation : la lettre est annoncée partout au même moment.
  function revealLetter(letter) {
    const state = session.state;
    document.getElementById("pbw1WheelZone")?.classList.add("is-revealed");
    const copy = document.getElementById("pbw1ChooserCopy");
    if (copy && state) {
      const chooser = state.players.find(p => p.id === state.letterChooserPlayerId);
      copy.innerHTML = wheelCopy(letter, true, me()?.id === state.letterChooserPlayerId, chooser?.name || "Un joueur");
    }
    const wait = document.querySelector("main.pbw1-screen .pbw1-wait");
    if (wait) wait.textContent = "La lettre va être validée…";
  }

  function renderLetterWheelV1() {
    clearInterval(
      session.timerHandle
    );

    const state =
      session.state;

    const user =
      me();

    if (
      !state ||
      state.phase !==
        "letter_selection"
    ) {
      return render();
    }

    const contextKey =
      JSON.stringify([
        state.code,
        state.gameSessionId,
        state.roundIndex
      ]);

    if (
      runtime.activeCode !==
        contextKey ||
      !state.pendingLetter
    ) {
      stopAnimation();

      runtime.lastVersion = null;
      runtime.spinKey = "";
      runtime.rotation = 0;
    }

    runtime.activeCode =
      contextKey;

    const chooser =
      state.players.find(
        p =>
          p.id ===
          state.letterChooserPlayerId
      );

    const isChooser =
      user?.id ===
      state.letterChooserPlayerId;

    const selectedLetter =
      String(
        state.pendingLetter || ""
      ).slice(0, 1);

    const version =
      Number(
        state.letterSpinVersion || 0
      );

    const rerollCost =
      Number(
        state.letterRerollCost || 20
      );

    const letterRerollContextKey = JSON.stringify([
      state.code,
      state.gameSessionId,
      state.roundIndex,
      version,
      selectedLetter
    ]);

    if (pendingLetterReroll?.contextKey !== letterRerollContextKey) {
      pendingLetterReroll = null;
    }

    const canReroll =
      typeof getCoins !== "function" ||
      getCoins() >= rerollCost;

    const sectors =
      LETTERS.map((_, i) => {
        const start =
          i * SEGMENT;

        const end =
          (i + 1) * SEGMENT;

        // Teintes de la maquette : violet vif / bleu nuit.
        const color =
          i % 2
            ? "#22176a"
            : "#8a3cf0";

        return (
          `${color} ${start}deg ${end}deg`
        );
      }).join(",");

    const labels =
      LETTERS.map(
        (letter, i) => {
          const angle =
            i * SEGMENT;

          return `
            <span
              class="pbw1-letter"
              style="--pbw1-angle:${angle}deg"
            >
              <b>${letter}</b>
            </span>
          `;
        }
      ).join("");

    const chooserName =
      chooser?.name ||
      "Un joueur";

    // La lettre n'est annoncée qu'une fois la roue arrêtée sur cet écran
    // (runtime.lastVersion est posé à l'immobilisation, voir animateToLetter).
    const revealed =
      !!selectedLetter &&
      runtime.lastVersion === version;

    setScreen(`
      <main class="pbw1-screen letter-prototype lw2">
        <div class="lw2-decor" aria-hidden="true">
          <span class="lw2-halo is-violet"></span><span class="lw2-halo is-magenta"></span>
          <span class="lw2-tile is-a">A</span><span class="lw2-tile is-b">B</span><span class="lw2-tile is-c">C</span>
          <i class="lw2-ray is-1"></i><i class="lw2-ray is-2"></i><i class="lw2-ray is-3"></i><i class="lw2-ray is-4"></i>
          <span class="lw2-sparkles"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
        </div>

        <header class="pbw1-top lw2-header">
          <button
            class="pbw1-exit"
            id="pbw1Exit"
            type="button"
            aria-label="Quitter"
          >
            <img
              src="/lobby-exit.png"
              alt=""
            >
          </button>

          <div class="lw2-brand">
            <img
              class="pbw1-brand"
              src="/ptitbac.logo.png"
              alt="P’tit Bac"
            >
            <span class="lw2-mode">CLASSIQUE</span>
          </div>

          <div class="pbw1-wallet">
            <img
              src="/coin.png"
              alt=""
            >
            <strong>${adminCoins()}</strong>
          </div>
        </header>

        <ol class="lw2-steps" aria-label="Étapes de la manche">
          <li class="is-done"><b>1<i aria-hidden="true">✓</i></b><span>Catégories</span></li>
          <li class="is-current" aria-current="step"><b>2</b><span>Lettre</span></li>
          <li><b>3</b><span>Manche</span></li>
        </ol>

        <h1 class="lw2-title">Tirage de la lettre</h1>

        <section class="pbw1-chooser lw2-chooser">
          <div class="pbw1-lightning">
            <img
              src="/lightning.png"
              alt=""
            >
          </div>

          <div class="pbw1-chooser-copy lw2-chooser-copy" id="pbw1ChooserCopy">
            ${wheelCopy(selectedLetter, revealed, isChooser, chooserName)}
          </div>
        </section>

        <section
          class="pbw1-wheel-zone ${
            isChooser &&
            !selectedLetter
              ? "is-ready"
              : ""
          } ${revealed ? "is-revealed" : ""}"
          id="pbw1WheelZone"
          ${
            isChooser &&
            !selectedLetter
              ? 'role="button" tabindex="0" aria-label="Lancer la roue"'
              : ""
          }
        >
          ${wheelFxMarkup()}

          <div
            class="pbw1-pointer"
            aria-hidden="true"
          ></div>

          <div class="pbw1-wheel-shell">
            <div
              class="pbw1-wheel"
              id="pbw1Wheel"
              style="
                --pbw1-sectors:
                  conic-gradient(
                    from -${SEGMENT / 2}deg,
                    ${sectors}
                  );
                --pbw1-rotation:
                  ${runtime.rotation}deg
              "
            >
              ${labels}
            </div>

            <div
              class="pbw1-center"
              id="pbw1Center"
            >
              <strong
                id="pbw1CenterLetter"
                aria-live="polite"
              >
                ↻
              </strong>
            </div>
          </div>
        </section>

        <div class="lw2-bottom">
        ${
          isChooser &&
          selectedLetter
            ? `
              <section
                class="pbw1-actions ${
                  runtime.lastVersion ===
                  version
                    ? "is-visible"
                    : ""
                }"
                id="pbw1Actions"
              >

                      <button
                        class="pbw1-reroll"
                        id="pbw1Reroll"
                        type="button"
                        ${
                          canReroll
                            ? ""
                            : "disabled"
                        }
                      >
                        <span>
                          ↻ Relancer
                        </span>

                        <b>
                          <img
                            src="/coin.png"
                            alt=""
                          >
                          ${rerollCost}
                        </b>
                      </button>


                <button
                  class="pbw1-confirm"
                  id="pbw1Confirm"
                  type="button"
                >
                  Valider la lettre
                  ${escapeHtml(
                    selectedLetter
                  )}
                  <span>→</span>
                </button>
                ${
                  !canReroll
                    ? `<p class="lw2-cost-note" role="status">Il te manque ${Math.max(0, rerollCost - (typeof getCoins === "function" ? getCoins() : 0))} pièce${rerollCost - (typeof getCoins === "function" ? getCoins() : 0) > 1 ? "s" : ""} pour relancer la roue.</p>`
                    : ""
                }
              </section>
            `
            : isChooser
              ? `
                <section
                  class="pbw1-actions is-visible"
                >
                  <button
                    class="pbw1-confirm"
                    id="pbw1Launch"
                    type="button"
                  >
                    Lancer la roue
                    <span>↻</span>
                  </button>
                </section>
              `
              : `
                <p
                  class="pbw1-wait"
                  role="status"
                >
                  ${
                    selectedLetter
                      ? (revealed ? "La lettre va être validée…" : "La roue tourne…")
                      : `En attente de ${escapeHtml(
                          chooserName
                        )}…`
                  }
                </p>
              `
        }
        </div>
      </main>
    `);

    setRotation(
      runtime.rotation
    );

    document
      .getElementById(
        "pbw1Exit"
      )
      ?.addEventListener(
        "click",
        () =>
          gameExitModal(
            state,
            user,
            "pbw1"
          )
      );

    if (selectedLetter) {
      if (
        runtime.lastVersion !==
        version
      ) {
        const spinKey =
          version +
          ":" +
          selectedLetter;

        if (
          !runtime.animating ||
          runtime.spinKey !==
            spinKey
        ) {
          runtime.spinKey =
            spinKey;

          animateToLetter(
            selectedLetter,
            version
          );
        }
      } else {
        document
          .getElementById(
            "pbw1Actions"
          )
          ?.classList.add(
            "is-visible"
          );

        const center =
          document.getElementById(
            "pbw1CenterLetter"
          );

        if (center) {
          center.textContent =
            selectedLetter;
        }
      }
    }

    if (
      isChooser &&
      !selectedLetter
    ) {
      const zone =
        document.getElementById(
          "pbw1WheelZone"
        );

      const wheel =
        document.getElementById(
          "pbw1Wheel"
        );

      let dragging = false;
      let moved = false;
      let previousAngle = 0;
      let localRotation =
        runtime.rotation;

      const pointerAngle = e => {
        const rect =
          zone.getBoundingClientRect();

        const cx =
          rect.left +
          rect.width / 2;

        const cy =
          rect.top +
          rect.height / 2;

        return (
          Math.atan2(
            e.clientY - cy,
            e.clientX - cx
          ) *
          180 /
          Math.PI
        );
      };

      const shortestDelta =
        (a, b) => {
          let d = a - b;

          while (d > 180) {
            d -= 360;
          }

          while (d < -180) {
            d += 360;
          }

          return d;
        };

      const launch = () => {
        if (
          zone.classList.contains(
            "is-requesting"
          )
        ) {
          return;
        }

        if (!socket.connected) {
          return toast(
            "Connexion interrompue. Attends la reconnexion."
          );
        }

        unlockGameSounds();

        zone.classList.add(
          "is-requesting"
        );

        const button =
          document.getElementById(
            "pbw1Launch"
          );

        if (button) {
          button.disabled = true;
          button.textContent =
            "Lancement…";
        }

        emitGameStep("game:spinLetter", { code:state.code, playerId:session.playerId }, {
          onFail: message => {
            const current = session.state;
            if (current?.phase !== "letter_selection" || current?.pendingLetter) return;
            if (zone.isConnected) zone.classList.remove("is-requesting");
            const again = document.getElementById("pbw1Launch");
            if (again) {
              again.disabled = false;
              again.innerHTML = 'Lancer la roue <span>↻</span>';
            }
            toast(message);
          }
        });
      };

      document
        .getElementById(
          "pbw1Launch"
        )
        ?.addEventListener(
          "click",
          launch
        );

      zone.addEventListener(
        "pointerdown",
        e => {
          if (
            runtime.animating
          ) {
            return;
          }


          dragging = true;
          moved = false;

          previousAngle =
            pointerAngle(e);

          localRotation =
            runtime.rotation;

          zone.setPointerCapture?.(
            e.pointerId
          );

          e.preventDefault();
        }
      );

      zone.addEventListener(
        "pointermove",
        e => {
          if (!dragging) return;

          const angle =
            pointerAngle(e);

          const delta =
            shortestDelta(
              angle,
              previousAngle
            );

          if (
            Math.abs(delta) >
            0.8
          ) {
            moved = true;
          }

          localRotation +=
            delta;

          previousAngle =
            angle;

          setRotation(
            localRotation
          );

          e.preventDefault();
        }
      );

      const finish = e => {
        if (!dragging) return;

        dragging = false;

        zone.releasePointerCapture?.(
          e.pointerId
        );

        launch();
      };

      zone.addEventListener(
        "pointerup",
        finish
      );

      zone.addEventListener(
        "pointercancel",
        () => {
          dragging = false;
          moved = true;
        }
      );

      zone.addEventListener(
        "click",
        () => {
          if (!moved) {
            launch();
          }
        }
      );

      zone.addEventListener(
        "keydown",
        e => {
          if (
            e.key !== "Enter" &&
            e.key !== " "
          ) {
            return;
          }

          e.preventDefault();
          launch();
        }
      );

      if (wheel) {
        wheel.style.touchAction =
          "none";
      }
    }

    document
      .getElementById(
        "pbw1Reroll"
      )
      ?.addEventListener(
        "click",
        () => {
          if (
            runtime.animating ||
            runtime.lastVersion !==
              version
          ) {
            return;
          }

          if (!canReroll) {
            return toast(
              `Il te faut ${rerollCost} pièces pour relancer.`
            );
          }

          unlockGameSounds();

          const reroll =
            document.getElementById(
              "pbw1Reroll"
            );

          const confirm =
            document.getElementById(
              "pbw1Confirm"
            );

          if (reroll) {
            reroll.disabled = true;
          }

          if (confirm) {
            confirm.disabled = true;
          }

          if (!socket.connected) {
            if (reroll) {
              reroll.disabled = !canReroll;
            }
            if (confirm) {
              confirm.disabled = false;
            }
            stopSpinSound();
            return toast(
              "Connexion interrompue. Attends la reconnexion."
            );
          }

          const requestedVersion =
            version;

          const requestedLetter =
            selectedLetter;

          const requestId =
            pendingLetterReroll?.contextKey === letterRerollContextKey
              ? pendingLetterReroll.requestId
              : letterRequestId("letter-reroll");
          pendingLetterReroll = {
            contextKey: letterRerollContextKey,
            requestId
          };

          socket.emit(
            "game:rerollLetter",
            {
              code:state.code,
              playerId:
                session.playerId,
              requestId
            }
          );

          setTimeout(() => {
            const current =
              session.state;

            const stillSameLetter =
              current?.phase ===
                "letter_selection" &&
              String(
                current?.letterChooserPlayerId ||
                ""
              ) === String(
                session.playerId ||
                ""
              ) &&
              Number(
                current?.letterSpinVersion ||
                0
              ) === requestedVersion &&
              String(
                current?.pendingLetter ||
                ""
              ).slice(0,1) ===
                requestedLetter;

            if (socket.connected && stillSameLetter) {
              stopSpinSound();

              if (reroll?.isConnected) {
                reroll.disabled =
                  typeof getCoins ===
                    "function" &&
                  getCoins() <
                    rerollCost;
              }

              if (confirm?.isConnected) {
                confirm.disabled = false;
              }

              toast(
                "La relance de la lettre n’a pas été confirmée. Réessaie."
              );
            }
          }, 8000);
        }
      );

    document
      .getElementById(
        "pbw1Confirm"
      )
      ?.addEventListener(
        "click",
        () => {
          if (
            runtime.animating ||
            runtime.lastVersion !==
              version
          ) {
            return;
          }

          const reroll =
            document.getElementById(
              "pbw1Reroll"
            );

          const confirm =
            document.getElementById(
              "pbw1Confirm"
            );

          if (reroll) {
            reroll.disabled = true;
          }

          if (confirm) {
            confirm.disabled = true;
          }

          if (!socket.connected) {
            if (reroll) {
              reroll.disabled = !canReroll;
            }
            if (confirm) {
              confirm.disabled = false;
            }
            return toast(
              "Connexion interrompue. Attends la reconnexion."
            );
          }

          emitGameStep("game:confirmLetter", { code:state.code, playerId:session.playerId }, {
            onFail: message => {
              const current = session.state;
              if (current?.phase !== "letter_selection") return;
              if (reroll?.isConnected) {
                reroll.disabled = typeof getCoins === "function" && getCoins() < rerollCost;
              }
              if (confirm?.isConnected) confirm.disabled = false;
              toast(message);
            }
          });
        }
      );
  }

  // Nouveau point d'entrée unique pour la phase letter_selection.
  window.renderLetterSelection =
    renderLetterWheelV1;

  try {
    renderLetterSelection =
      renderLetterWheelV1;
  } catch {}
})();

/* ==== answer-screen-v1.js ==== */
(() => {
  "use strict";

  let cleanupViewportBinding = null;

  function esc(value = "") {
    try {
      return escapeHtml(value);
    } catch {
      return String(value).replace(
        /[&<>"']/g,
        char => ({
          "&":"&amp;",
          "<":"&lt;",
          ">":"&gt;",
          '"':"&quot;",
          "'":"&#039;"
        }[char])
      );
    }
  }

  function icon(category) {
    try {
      return categoryIcon(category);
    } catch {
      return "✨";
    }
  }

  // Temps restant au format m:ss (1:30, 0:09), comme sur la maquette.
  function formatClock(ms) {
    const total = Math.max(0, Math.ceil(Number(ms || 0) / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  function bindViewport(screen) {
    cleanupViewportBinding?.();

    const viewport = window.visualViewport;
    let baselineHeight =
      viewport?.height ||
      window.innerHeight ||
      document.documentElement.clientHeight;

    let raf = 0;
    let observer = null;
    let cleaned = false;

    const activeAnswerInput = () =>
      document.activeElement?.classList?.contains("asv1-input");

    const sync = () => {
      cancelAnimationFrame(raf);

      raf = requestAnimationFrame(() => {
        if (!screen.isConnected) {
          cleanup();
          return;
        }

        const height =
          viewport?.height ||
          window.innerHeight ||
          document.documentElement.clientHeight;

        if (!activeAnswerInput()) {
          baselineHeight = Math.max(
            baselineHeight,
            height
          );
        }

        const keyboardOpen =
          activeAnswerInput() &&
          baselineHeight - height > 100;

        const offsetTop =
          keyboardOpen
            ? Math.max(
                0,
                Math.round(
                  viewport?.offsetTop || 0
                )
              )
            : 0;

        screen.style.setProperty(
          "--asv1-vh",
          `${Math.max(320, Math.round(height))}px`
        );

        screen.style.setProperty(
          "--asv1-vv-top",
          `${offsetTop}px`
        );

        screen.classList.toggle(
          "is-keyboard-open",
          keyboardOpen
        );

        if (window.scrollY !== 0) {
          window.scrollTo(0,0);
        }

        if (document.documentElement.scrollTop) {
          document.documentElement.scrollTop = 0;
        }

        if (document.body.scrollTop) {
          document.body.scrollTop = 0;
        }
      });
    };

    const delayedSync = () => {
      sync();
      setTimeout(sync, 80);
      setTimeout(sync, 260);
    };

    function cleanup() {
      if (cleaned) return;
      cleaned = true;

      cancelAnimationFrame(raf);

      viewport?.removeEventListener("resize", sync);
      viewport?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      window.removeEventListener(
        "orientationchange",
        delayedSync
      );

      observer?.disconnect();

      if (cleanupViewportBinding === cleanup) {
        cleanupViewportBinding = null;
      }
    }

    viewport?.addEventListener("resize", sync);
    viewport?.addEventListener("scroll", sync);
    window.addEventListener("resize", sync);
    window.addEventListener(
      "orientationchange",
      delayedSync
    );

    observer = new MutationObserver(() => {
      if (!screen.isConnected) cleanup();
    });

    observer.observe(
      document.getElementById("app") || document.body,
      {
        childList:true,
        subtree:true
      }
    );

    cleanupViewportBinding = cleanup;

    sync();

    return {
      sync,
      delayedSync,
      cleanup
    };
  }

  function renderAnswerScreenV1() {
    clearInterval(session.timerHandle);
    cleanupViewportBinding?.();

    const state = session.state;

    if (!state || state.phase !== "round") {
      return;
    }

    const categories =
      Array.isArray(state.categories)
        ? state.categories
        : [];

    const letter =
      String(state.currentLetter || "?")
        .slice(0,1)
        .toUpperCase();

    const player = me();
    const avatar =
      typeof window.PtitBacAvatars?.markup === "function"
        ? window.PtitBacAvatars.markup(player?.avatar, "as2-avatar-img", "", player?.id || player?.name || "")
        : '<img class="as2-avatar-img" src="/lightning.png" alt="">';

    const coins = (() => {
      const display = window.PtitBacAdminDisplayState;
      if (display?.admin && display?.infiniteCoins) return "∞";
      return typeof getCoins === "function" ? String(getCoins()) : "0";
    })();

    // Six teintes qui se suivent, pour distinguer les catégories voisines.
    const TINTS = ["violet", "blue", "cyan", "magenta", "orange", "green"];

    const fields = categories
      .map((category, index) => {
        const key = answerKey(category);
        const value =
          session.localAnswers[key] || "";

        const isLast =
          index === categories.length - 1;

        return `
          <div
            class="as2-row ${value ? "has-value" : ""}"
            data-answer-row="${index}"
          >
            <span class="as2-icon is-${TINTS[index % TINTS.length]}" aria-hidden="true">${icon(category)}</span>
            <strong class="as2-name" title="${esc(category)}">${esc(category)}</strong>

            <div class="as2-field">
              <input
                class="answer-input asv1-input"
                data-category="${esc(category)}"
                data-answer-index="${index}"
                maxlength="60"
                autocomplete="off"
                autocorrect="off"
                autocapitalize="words"
                spellcheck="false"
                inputmode="text"
                enterkeyhint="${isLast ? "done" : "next"}"
                aria-label="${esc(category)}"
                placeholder="Ta réponse…"
                value="${esc(value)}"
              >

              <button
                type="button"
                class="as2-clear"
                data-clear-index="${index}"
                aria-label="Effacer la réponse"
              >×</button>
            </div>
          </div>`;
      })
      .join("");

    setScreen(`
      <main class="asv1-screen as2">
        <div class="as2-backdrop" aria-hidden="true"></div>
        <div class="lw2-decor as2-decor" aria-hidden="true">
          <span class="lw2-halo is-violet"></span><span class="lw2-halo is-magenta"></span>
          <span class="lw2-tile is-a">A</span><span class="lw2-tile is-b">B</span><span class="lw2-tile is-c">C</span>
          <i class="lw2-ray is-1"></i><i class="lw2-ray is-2"></i><i class="lw2-ray is-3"></i><i class="lw2-ray is-4"></i>
          <span class="lw2-sparkles"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
        </div>

        <header class="as2-header">
          <button
            class="as2-back"
            id="leaveGameBtn"
            type="button"
            aria-label="Quitter la partie"
          >
            <img src="/back-arrow.png" alt="">
          </button>

          <div class="as2-brand">
            <img src="/ptitbac.logo.png" alt="P’tit Bac" width="62" height="52">
            <span class="lw2-mode">CLASSIQUE</span>
          </div>

          <div class="as2-wallet" aria-label="Pièces">
            <img src="/coin.png" alt="">
            <strong>${esc(coins)}</strong>
          </div>
        </header>

        <h1 class="as2-title">Tes réponses !</h1>

        <section class="as2-brief" aria-label="Consigne">
          <span class="as2-avatar">${avatar}</span>
          <p>Trouve un mot pour chaque catégorie qui commence par la lettre :</p>
          <strong class="as2-letter" aria-label="Lettre ${esc(letter)}">${esc(letter)}</strong>
        </section>

        <div class="as2-timer-zone">
        <div
          class="as2-timer"
          id="timerRing"
          role="timer"
          aria-label="Temps restant"
          style="--progress:100%"
        >
          <span class="as2-timer-letter" aria-hidden="true">${esc(letter)}</span>
          <svg class="as2-clock" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="13.5" r="8" fill="none" stroke="currentColor" stroke-width="2.4"/>
            <path d="M12 9.5v4.3l2.6 1.6M9.5 2.8h5M12 2.8v2.7M18.6 6.2l1.6-1.6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
          </svg>
          <strong id="timer">${formatClock(Number(state.duration || 0) * 1000)}</strong>
          <i class="as2-timer-bar" aria-hidden="true"></i>
        </div>
        </div>

        <section class="as2-panel" aria-label="Réponses">
          <div class="asv1-list" id="answerList">
            ${fields}
          </div>
        </section>

        <button
          class="as2-submit"
          id="submitRound"
          type="button"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M21.5 2.6 2.9 10.2c-.8.3-.8 1.4 0 1.7l6.3 2.4 2.4 6.3c.3.8 1.4.8 1.7 0l7.6-18.6c.3-.8-.5-1.6-1.4-1.4ZM9.4 14.3l11-11.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
          </svg>
          Valider mes réponses
        </button>
      </main>
    `);

    const screen =
      document.querySelector(".asv1-screen");

    const list =
      document.getElementById("answerList");

    const inputs =
      [...document.querySelectorAll(".asv1-input")];

    const viewportBinding =
      screen
        ? bindViewport(screen)
        : null;

    const keepInputVisible = input => {
      setTimeout(() => {
        if (
          !input?.isConnected ||
          !list?.isConnected
        ) {
          return;
        }

        const row =
          input.closest(".as2-row");

        if (!row) return;

        const rowTop =
          row.offsetTop;

        const rowBottom =
          rowTop + row.offsetHeight;

        const viewTop =
          list.scrollTop;

        const viewBottom =
          viewTop + list.clientHeight;

        const margin = 8;

        if (rowTop < viewTop + margin) {
          list.scrollTo({
            top:Math.max(
              0,
              rowTop - margin
            ),
            behavior:"auto"
          });
        } else if (
          rowBottom >
          viewBottom - margin
        ) {
          list.scrollTo({
            top:Math.max(
              0,
              rowBottom -
              list.clientHeight +
              margin
            ),
            behavior:"auto"
          });
        }

        if (window.scrollY !== 0) {
          window.scrollTo(0,0);
        }
      }, 280);
    };

    inputs.forEach((input, index) => {
      const row =
        input.closest(".as2-row");

      input.addEventListener("focus", () => {
        row?.classList.add("is-active");
        viewportBinding?.delayedSync();
        keepInputVisible(input);
      });

      input.addEventListener("blur", () => {
        row?.classList.remove("is-active");
        viewportBinding?.delayedSync();
      });

      input.addEventListener("input", event => {
        const category =
          event.target.dataset.category;

        const value =
          event.target.value;

        session.localAnswers[
          answerKey(category)
        ] = value;

        row?.classList.toggle(
          "has-value",
          Boolean(value.trim())
        );

        socket.emit(
          "answer:update",
          {
            code:state.code,
            playerId:session.playerId,
            category,
            value
          }
        );
      });

      input.addEventListener("keydown", event => {
        if (event.key !== "Enter") return;

        event.preventDefault();

        const next =
          inputs[index + 1];

        if (next) {
          next.focus();
          keepInputVisible(next);
        } else {
          input.blur();
        }
      });
    });

    document
      .querySelectorAll("[data-clear-index]")
      .forEach(button => {
        button.addEventListener("click", () => {
          const index =
            Number(button.dataset.clearIndex);

          const input =
            inputs[index];

          if (!input) return;

          const category =
            input.dataset.category;

          input.value = "";

          session.localAnswers[
            answerKey(category)
          ] = "";

          input
            .closest(".as2-row")
            ?.classList.remove("has-value");

          socket.emit(
            "answer:update",
            {
              code:state.code,
              playerId:session.playerId,
              category,
              value:""
            }
          );

          input.focus();
          keepInputVisible(input);
        });
      });

    document
      .getElementById("leaveGameBtn")
      ?.addEventListener("click", () => {
        gameExitModal(
          state,
          me(),
          "asv1-exit"
        );
      });

    document
      .getElementById("submitRound")
      ?.addEventListener("click", event => {
        if (!socket.connected) {
          return toast(
            "Connexion interrompue. Attends la reconnexion."
          );
        }

        const button = event.currentTarget;
        button.disabled = true;

        socket.emit(
          "round:submit",
          {
            code:state.code,
            playerId:session.playerId
          }
        );

        setTimeout(() => {
          const current = session.state;
          const stillWaitingForSubmit =
            current?.phase === "round" &&
            !me()?.submitted;

          if (
            socket.connected &&
            button.isConnected &&
            stillWaitingForSubmit
          ) {
            button.disabled = false;
            toast(
              "La validation n’a pas été confirmée. Réessaie."
            );
          }
        }, 8000);
      });

    const tick = () => {
      const timer =
        document.getElementById("timer");

      const ring =
        document.getElementById("timerRing");

      if (!timer) return;

      const remaining =
        Math.max(
          0,
          Number(state.roundEndsAt || 0) -
          (
            typeof serverNowMs === "function"
              ? serverNowMs()
              : Date.now()
          )
        );

      const seconds =
        Math.ceil(remaining / 1000);

      const clock = formatClock(remaining);
      if (timer.textContent !== clock) timer.textContent = clock;

      const progress =
        Number(state.duration) > 0
          ? Math.max(
              0,
              Math.min(
                100,
                (
                  remaining /
                  (Number(state.duration) * 1000)
                ) * 100
              )
            )
          : 0;

      if (ring) {
        ring.style.setProperty(
          "--progress",
          `${progress}%`
        );

        ring.classList.toggle(
          "danger",
          seconds <= 10
        );
      }

      if (seconds <= 0) {
        document
          .querySelectorAll(
            ".asv1-input,.as2-clear,#submitRound"
          )
          .forEach(element => {
            element.disabled = true;
          });
      }
    };

    tick();

    session.timerHandle =
      setInterval(tick, 100);
  }

  window.PtitBacAnswerScreen = Object.freeze({
    render: renderAnswerScreenV1
  });
})();

/* ==== round-intro-v1.js ==== */
(() => {
"use strict";

const INTRO_MS = 5000;
const introByRound = new Map();

function nowServer() {
  return typeof serverNowMs === "function"
    ? serverNowMs()
    : Date.now();
}

function renderAnswerScreen() {
  const renderer = window.PtitBacAnswerScreen?.render;
  if (typeof renderer !== "function") {
    console.error("P'tit Bac: écran de réponses indisponible.");
    return;
  }
  return renderer();
}

function roundKey(state) {
  return `${state?.code || "room"}:${state?.roundEndsAt || ""}:${Number(state?.roundIndex ?? -1)}`;
}

function getIntroState(state) {
  const key = roundKey(state);
  let entry = introByRound.get(key);
  if (!entry) {
    for (const old of introByRound.values()) clearTimeout(old.timeoutId);
    introByRound.clear();
    const endsAt = Number(state.roundStartsAt) || (Number(state.roundEndsAt) - Number(state.duration) * 1000);
    entry = { startedAt: nowServer(), endsAt: Number.isFinite(endsAt) ? endsAt : nowServer(), finished:false, timeoutId:null };
    entry.timeoutId = window.setTimeout(() => {
      if (entry.finished) return;
      entry.finished = true;
      const live = session?.state;
      if (!live || live.phase !== "round" || roundKey(live) !== key) return;
      renderAnswerScreen();
    }, Math.max(0, entry.endsAt - nowServer()));
    introByRound.set(key, entry);
  }
  return entry;
}

function categoryEmoji(category) {
  try {
    if (typeof window.categoryIcon === "function") return window.categoryIcon(category);
    if (typeof categoryIcon === "function") return categoryIcon(category);
  } catch {}
  return "✨";
}

function escape(value) {
  try {
    if (typeof window.escapeHtml === "function") return window.escapeHtml(value);
    if (typeof escapeHtml === "function") return escapeHtml(value);
  } catch {}
  return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]));
}

function leaveRound(state) { gameExitModal(state, me(), "pri-exit"); }

function renderRoundIntro(state, entry) {
  clearInterval(session.timerHandle);
  const letter = String(state.currentLetter || state.letters?.[state.roundIndex] || "?").slice(0,1).toUpperCase();
  const roundNumber = Math.max(1, Number(state.roundIndex || 0) + 1);
  const categories = Array.isArray(state.categories) ? state.categories : [];
  const duration = Math.max(0, Number(state.duration || 0));
  const totalRounds = Math.max(roundNumber, Number(state.rounds) || 1);
  const categoryCards = categories.map((category, index) => `
    <div class="rp2-card" style="--i:${index}">
      <span class="rp2-card-icon" aria-hidden="true">${categoryEmoji(category)}</span>
      <strong>${escape(category)}</strong>
    </div>`).join("");
  const laurel = side => `
    <svg class="rp2-laurel is-${side}" viewBox="0 0 40 80" aria-hidden="true">
      <path d="M30 76 C14 62 10 40 18 6" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>
      <ellipse cx="11" cy="64" rx="8" ry="4" transform="rotate(35 11 64)"/>
      <ellipse cx="8" cy="50" rx="8" ry="4" transform="rotate(15 8 50)"/>
      <ellipse cx="8" cy="36" rx="8" ry="4" transform="rotate(-5 8 36)"/>
      <ellipse cx="11" cy="22" rx="7" ry="3.6" transform="rotate(-25 11 22)"/>
      <ellipse cx="25" cy="58" rx="7" ry="3.4" transform="rotate(-50 25 58)"/>
      <ellipse cx="22" cy="44" rx="7" ry="3.4" transform="rotate(-65 22 44)"/>
      <ellipse cx="22" cy="30" rx="6" ry="3" transform="rotate(-80 22 30)"/>
    </svg>`;

  // Même écran, mêmes données et même compte à rebours : seul l'habillage change.
  setScreen(`
    <main class="pri-screen recap-screen rp2">
      <div class="lw2-decor rp2-decor" aria-hidden="true">
        <span class="lw2-halo is-violet"></span><span class="lw2-halo is-magenta"></span>
        <span class="lw2-tile is-a">A</span><span class="lw2-tile is-b">B</span><span class="lw2-tile is-c">C</span>
        <i class="lw2-ray is-1"></i><i class="lw2-ray is-2"></i><i class="lw2-ray is-3"></i><i class="lw2-ray is-4"></i>
        <span class="lw2-sparkles"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
      </div>

      <header class="rp2-header">
        <button class="rp2-exit" id="priExit" type="button" aria-label="Quitter la partie"><img src="/lobby-exit.png" alt=""></button>
        <div class="rp2-brand">
          <img src="/ptitbac.logo.png" alt="P’tit Bac" width="62" height="52">
          <span class="lw2-mode">CLASSIQUE</span>
        </div>
        <span class="rp2-round">Manche ${roundNumber}/${totalRounds}</span>
      </header>

      <ol class="lw2-steps rp2-steps" aria-label="Étapes de la manche">
        <li class="is-done"><b><i aria-hidden="true">✓</i></b><span>Catégories</span></li>
        <li class="is-done"><b><i aria-hidden="true">✓</i></b><span>Lettre</span></li>
        <li class="is-current" aria-current="step"><b><i aria-hidden="true"></i></b><span>À vous de jouer</span></li>
      </ol>

      <section class="rp2-hero">
        ${laurel("left")}
        <div class="rp2-hero-main">
          <h1><img class="rp2-flag" src="/round-flag.png" alt="">Manche <span>${roundNumber}</span></h1>
          <p>Prépare-toi !</p>
        </div>
        ${laurel("right")}
      </section>

      <section class="rp2-countdown">
        <p>La manche commence dans</p>
        <div class="rp2-ring-zone">
          <i class="rp2-burst" aria-hidden="true"></i>
          <div class="pri-countdown-ring rp2-ring"><strong id="priCountdown">5</strong></div>
        </div>
      </section>

      <section class="rp2-stats" aria-label="Récapitulatif de la manche">
        <article class="rp2-letter-card">
          <small>Lettre</small>
          <div class="rp2-letter">${escape(letter)}</div>
        </article>
        <div class="rp2-facts">
          <div><img src="/lobby-categories.png" alt=""><strong>${categories.length}</strong><span>catégorie${categories.length > 1 ? "s" : ""}</span></div>
          <div><img src="/lobby-clock.png" alt=""><strong>${duration}</strong><span>secondes</span></div>
        </div>
      </section>

      <section class="rp2-categories" aria-labelledby="recapCategoriesTitle">
        <h2 class="rp2-section-title" id="recapCategoriesTitle">Les catégories de cette manche</h2>
        <div class="rp2-grid${categories.length > 6 ? " is-dense" : ""}">${categoryCards}</div>
      </section>
    </main>`);

  document.getElementById("priExit")?.addEventListener("click", () => leaveRound(state));
  const countdown = document.getElementById("priCountdown");
  countdown?.closest(".pri-countdown-ring")?.style.setProperty("--pri-progress","1");

  const finishIntro = () => {
    if (entry.finished) return;
    entry.finished = true;
    if (entry.timeoutId) { clearTimeout(entry.timeoutId); entry.timeoutId = null; }
    const live = session?.state;
    if (!live || live.phase !== "round" || roundKey(live) !== roundKey(state)) return;
    renderAnswerScreen();
  };

  const tick = () => {
    if (!countdown || !countdown.isConnected || entry.finished) return;
    const remaining = entry.endsAt - nowServer();
    if (remaining <= 0) { finishIntro(); return; }
    countdown.textContent = String(Math.ceil(remaining / 1000));
    const ring = countdown.closest(".pri-countdown-ring");
    if (ring) ring.style.setProperty("--pri-progress", String(Math.max(0, Math.min(1, remaining / INTRO_MS))));
    window.requestAnimationFrame(tick);
  };
  tick();
}

function renderRoundPhase() {
  const state = session?.state;
  if (!state || state.phase !== "round") return;
  const entry = getIntroState(state);
  if (entry.finished || nowServer() >= entry.endsAt) {
    entry.finished = true;
    return renderAnswerScreen();
  }
  renderRoundIntro(state, entry);
}

window.renderRound = renderRoundPhase;
try { renderRound = renderRoundPhase; } catch {}

if (typeof socket !== "undefined") {
  socket.on("room:state", state => {
    if (!state) return;
    const currentIndex = Number(state.roundIndex ?? -1);
    for (const key of introByRound.keys()) {
      const index = Number(key.split(":").pop());
      if (index < currentIndex - 1) {
        const old = introByRound.get(key);
        if (old?.timeoutId) clearTimeout(old.timeoutId);
        introByRound.delete(key);
      }
    }
  });
}
})();

/* ==== waiting-screen-v1.js ==== */
(() => {
  "use strict";

  /*
   * Écran « En attente des autres joueurs » (manche en cours, mes réponses
   * envoyées). Tout vient du serveur (room:state) : joueurs, avatars,
   * p.submitted, roundEndsAt. Rien n'est décidé ici ; le passage à la
   * vérification arrive avec la phase suivante.
   * Même manche : la liste est mise à jour sur place, l'illustration et le
   * compte à rebours continuent sans redémarrer.
   */
  const view = { key:"" };

  const esc = value => {
    try { return escapeHtml(value); } catch {
      return String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;" }[c]));
    }
  };

  const ART =
    '<svg class="ws2-group" viewBox="0 0 200 140" aria-hidden="true">' +
      '<defs>' +
        '<linearGradient id="ws2Back" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d39bff"/><stop offset="1" stop-color="#9a45f2"/></linearGradient>' +
        '<linearGradient id="ws2Front" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0d4ff"/><stop offset=".55" stop-color="#c47bff"/><stop offset="1" stop-color="#a24cff"/></linearGradient>' +
      '</defs>' +
      '<g class="ws2-side is-left"><circle cx="42" cy="44" r="19" fill="url(#ws2Back)"/><path d="M8 112c0-26 15-42 34-42s34 16 34 42v4H8Z" fill="url(#ws2Back)"/></g>' +
      '<g class="ws2-side is-right"><circle cx="158" cy="44" r="19" fill="url(#ws2Back)"/><path d="M124 112c0-26 15-42 34-42s34 16 34 42v4h-68Z" fill="url(#ws2Back)"/></g>' +
      '<g class="ws2-front"><circle cx="100" cy="36" r="27" fill="url(#ws2Front)"/><path d="M50 124c0-35 22-56 50-56s50 21 50 56v6H50Z" fill="url(#ws2Front)"/>' +
        '<path d="M86 22a18 18 0 0 1 16-8" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="5" stroke-linecap="round"/></g>' +
    '</svg>';

  const CROWN = '<svg class="ws2-crown" viewBox="0 0 24 18" aria-label="Hôte" role="img"><path d="M2 5l5 4 5-7 5 7 5-4-2 11H4Z" fill="#ffc83a" stroke="#ffe9a6" stroke-width="1"/><rect x="4" y="15" width="16" height="2.4" rx="1" fill="#f0a51a"/></svg>';

  function avatarMarkup(player) {
    if (typeof window.PtitBacAvatars?.markup === "function") {
      return window.PtitBacAvatars.markup(player?.avatar, "ws2-avatar-img", "", player?.id || player?.name || "");
    }
    return '<img class="ws2-avatar-img" src="/a1.webp" alt="">';
  }

  function rowsMarkup(players, myId) {
    return players.map(p => {
      const ready = !!p.submitted;
      const mine = p.id === myId;
      return '<li class="ws2-row' + (ready ? " is-ready" : " is-writing") + (mine ? " is-me" : "") + '">' +
        '<span class="ws2-avatar">' + avatarMarkup(p) + '</span>' +
        '<span class="ws2-name">' + (p.isHost ? CROWN : "") + '<b>' + esc(p.name || "Joueur") + '</b>' + (mine ? '<small>toi</small>' : "") + '</span>' +
        (ready
          ? '<span class="ws2-status is-ready"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>Réponses envoyées</span>'
          : '<span class="ws2-status is-writing"><i aria-hidden="true"></i>En cours…</span>') +
      '</li>';
    }).join("");
  }

  function summary(players) {
    const total = players.length;
    const ready = players.filter(p => p.submitted).length;
    return { total, ready, all: total > 0 && ready === total };
  }

  function update(state) {
    const main = document.querySelector("main.ws2");
    const players = Array.isArray(state.players) ? state.players : [];
    const s = summary(players);
    main.classList.toggle("is-all-ready", s.all);
    main.classList.toggle("is-crowded", s.total >= 6);
    main.querySelector(".ws2-title").textContent = s.all ? "Tout le monde est prêt !" : "En attente des autres joueurs";
    main.querySelector(".ws2-count").textContent = s.ready + "/" + s.total + (s.ready > 1 ? " prêts" : " prêt");
    const list = main.querySelector(".ws2-list");
    const html = rowsMarkup(players, session.playerId);
    if (list.dataset.html !== html) {
      list.innerHTML = html;
      list.dataset.html = html;
    }
  }

  function renderWaitingV2() {
    clearInterval(session.timerHandle);
    const state = session.state;
    if (!state || state.phase !== "round") return;

    const key = [state.code, state.gameSessionId, state.roundIndex].join(":");
    if (view.key === key && document.querySelector("main.ws2")) {
      update(state);
    } else {
      view.key = key;
      setScreen(
        '<main class="wsv1-screen ws2">' +
          '<div class="ws2-backdrop" aria-hidden="true"><i class="ws2-wave"></i></div>' +
          '<header class="ws2-header">' +
            '<button class="ws2-exit" id="wsv1Exit" type="button" aria-label="Quitter la partie"><img src="/back-arrow.png" alt=""></button>' +
            '<img class="ws2-logo" src="/ptitbac.logo.png" alt="P’tit Bac" width="62" height="52">' +
          '</header>' +
          '<section class="ws2-intro">' +
            '<h1 class="ws2-title">En attente des autres joueurs</h1>' +
            '<p class="ws2-text">Tous les joueurs doivent avoir validé leurs réponses…</p>' +
          '</section>' +
          '<section class="ws2-art" aria-hidden="true">' +
            '<span class="ws2-rays is-left"><i></i><i></i><i></i></span>' +
            '<span class="ws2-ring">' +
              '<svg class="ws2-arc" viewBox="0 0 100 100"><circle class="ws2-track" cx="50" cy="50" r="46"/><circle class="ws2-progress" id="wsv1TimerRing" cx="50" cy="50" r="46" pathLength="100"/></svg>' +
              ART +
            '</span>' +
            '<span class="ws2-rays is-right"><i></i><i></i><i></i></span>' +
          '</section>' +
          '<p class="ws2-timer" id="wsv1TimerChip" role="timer" aria-label="Temps restant"><span class="ws2-clock" aria-hidden="true"></span><b id="wsv1Timer">' + Math.max(0, Number(state.duration || 0)) + '</b> s<em class="ws2-count"></em></p>' +
          '<section class="ws2-card" aria-label="Joueurs"><ul class="ws2-list" aria-live="polite"></ul></section>' +
          '<p class="ws2-note"><svg viewBox="0 0 24 30" aria-hidden="true"><path d="M3 2h18M3 28h18M5 2c0 8 7 9 7 13S5 20 5 28M19 2c0 8-7 9-7 13s7 5 7 13" fill="none" stroke="#ffc83a" stroke-width="2.6" stroke-linecap="round"/><path class="ws2-sand" d="M8 25c1-3 3-4 4-6 1 2 3 3 4 6Z" fill="#ff9a3d"/></svg><span>La partie continue automatiquement dès que tout le monde est prêt.</span></p>' +
        '</main>'
      );
      update(state);
      document.getElementById("wsv1Exit")?.addEventListener("click", () => gameExitModal(session.state || state, me(), "wsv1-exit", {
        text:"Tu es sur le point de quitter la partie en cours.",
        stay:"Rester dans la partie",
        leave:"Quitter la partie"
      }));
    }

    // Compte à rebours de la manche (heure serveur), comme avant.
    const tick = () => {
      const current = session.state;
      const timer = document.getElementById("wsv1Timer");
      const ring = document.getElementById("wsv1TimerRing");
      if (!timer || !ring || !current) return;
      const remainingMs = Math.max(0, Number(current.roundEndsAt || 0) - (typeof serverNowMs === "function" ? serverNowMs() : Date.now()));
      const seconds = Math.ceil(remainingMs / 1000);
      if (timer.textContent !== String(seconds)) timer.textContent = String(seconds);
      const durationMs = Math.max(1, Number(current.duration || 0) * 1000);
      const progress = Math.max(0, Math.min(100, (remainingMs / durationMs) * 100));
      ring.style.strokeDasharray = progress.toFixed(2) + " 100";
      const chip = document.getElementById("wsv1TimerChip");
      chip?.classList.toggle("is-danger", seconds <= 10);
      chip?.classList.toggle("is-finished", seconds <= 0);
    };
    tick();
    session.timerHandle = setInterval(tick, 100);
  }

  window.renderRoundWaiting = renderWaitingV2;
  try { renderRoundWaiting = renderWaitingV2; } catch {}
})();

/* ==== validation-screen-v1.js ==== */
(() => {
  "use strict";

  /*
   * Écran « Vérification des réponses » (entre la fin de manche et les
   * résultats). Rien n'est décidé ici : la phase, la progression
   * (validation.checked / validation.total) et la fin viennent du serveur
   * (room:state). L'hôte garde « Réessayer » (validation:retry) si la
   * vérification est en pause. Pas de bouton retour sur cet écran.
   */
  const view = { key:"" };

  const ART =
    '<svg class="vs2-art" viewBox="0 0 240 240" aria-hidden="true">' +
      '<defs>' +
        '<linearGradient id="vs2Board" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#b78cff"/><stop offset=".55" stop-color="#7c3bf0"/><stop offset="1" stop-color="#5420c4"/></linearGradient>' +
        '<linearGradient id="vs2Paper" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4ecff"/><stop offset="1" stop-color="#d9c8ff"/></linearGradient>' +
        '<linearGradient id="vs2Clip" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe08a"/><stop offset="1" stop-color="#f6a41c"/></linearGradient>' +
        '<linearGradient id="vs2Box" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6b3fe0"/><stop offset="1" stop-color="#3b1c9c"/></linearGradient>' +
        '<radialGradient id="vs2Lens" cx=".4" cy=".35" r=".7"><stop offset="0" stop-color="#4f7dff"/><stop offset=".7" stop-color="#2741c8"/><stop offset="1" stop-color="#1a2a8f"/></radialGradient>' +
        '<linearGradient id="vs2Ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f1e6ff"/><stop offset="1" stop-color="#b89bf0"/></linearGradient>' +
        '<linearGradient id="vs2Handle" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c2a6ff"/><stop offset="1" stop-color="#7f5ae0"/></linearGradient>' +
      '</defs>' +
      '<g class="vs2-board" transform="rotate(-6 110 130)">' +
        '<rect x="44" y="52" width="140" height="170" rx="22" fill="#3b1696" opacity=".55" transform="translate(8 8)"/>' +
        '<rect x="44" y="52" width="140" height="170" rx="22" fill="url(#vs2Board)"/>' +
        '<rect x="58" y="70" width="112" height="140" rx="12" fill="url(#vs2Paper)"/>' +
        '<path d="M92 50h44a8 8 0 0 1 8 8v12H84V58a8 8 0 0 1 8-8Z" fill="url(#vs2Clip)"/>' +
        '<rect x="84" y="66" width="60" height="10" rx="5" fill="#f08c12"/>' +
        '<circle cx="114" cy="50" r="11" fill="url(#vs2Clip)"/><circle cx="114" cy="50" r="5" fill="#5a2bc4"/>' +
        [94, 128, 162].map((y, i) =>
          '<g class="vs2-row" style="--i:' + i + '">' +
            '<rect x="68" y="' + y + '" width="24" height="24" rx="6" fill="url(#vs2Box)"/>' +
            '<path class="vs2-tick" d="M73 ' + (y + 12) + 'l5 5 10-11" fill="none" stroke="#2fe08a" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' +
            '<rect x="100" y="' + (y + 4) + '" width="58" height="6" rx="3" fill="#a98be6"/>' +
            '<rect x="100" y="' + (y + 14) + '" width="40" height="6" rx="3" fill="#c3adf2"/>' +
          '</g>').join("") +
      '</g>' +
      '<g class="vs2-lens">' +
        '<path d="M185 185l26 26" stroke="url(#vs2Handle)" stroke-width="16" stroke-linecap="round"/>' +
        '<circle cx="162" cy="160" r="38" fill="url(#vs2Lens)" stroke="url(#vs2Ring)" stroke-width="11"/>' +
        '<path d="M146 161l11 11 21-23" fill="none" stroke="#35e08a" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<path d="M140 141a26 26 0 0 1 16-10" fill="none" stroke="#fff" stroke-opacity=".55" stroke-width="5" stroke-linecap="round"/>' +
      '</g>' +
    '</svg>';

  function content(state) {
    const validation = state.validation || {};
    const status = validation.status === "complete" ? "complete"
      : validation.status === "unavailable" ? "paused" : "checking";
    const total = Math.max(0, Number(validation.total) || 0);
    const checked = Math.max(0, Math.min(total, Number(validation.checked) || 0));
    // Vraie progression seulement quand le serveur en fournit une ; sinon
    // barre indéterminée (jamais de pourcentage inventé).
    const percent = status === "complete" ? 100
      : total > 0 && checked > 0 ? Math.floor((checked / total) * 100) : null;
    const copy = status === "complete"
      ? { title:"Vérification terminée !", text:"Affichage des résultats…" }
      : status === "paused"
        ? { title:"Vérification en pause", text:"La vérification prend plus de temps que prévu." }
        : { title:"Vérification des réponses…", text:"Les réponses de tous les joueurs sont en cours de vérification." };
    return { status, percent, ...copy };
  }

  function update(state) {
    const c = content(state);
    const main = document.querySelector("main.vs2");
    main.dataset.status = c.status;
    main.querySelector(".vs2-title").textContent = c.title;
    main.querySelector(".vs2-text").textContent = c.text;
    const bar = main.querySelector(".vs2-bar");
    bar.classList.toggle("is-indeterminate", c.percent === null);
    bar.setAttribute("aria-valuenow", c.percent === null ? "" : String(c.percent));
    if (c.percent === null) bar.removeAttribute("aria-valuenow");
    main.querySelector(".vs2-fill").style.width = c.percent === null ? "" : c.percent + "%";
    main.querySelector(".vs2-percent").textContent = c.percent === null ? "" : c.percent + " %";
  }

  function renderValidationV2() {
    clearInterval(session.timerHandle);

    const state = session.state;
    const user = me();
    if (!state || state.phase !== "validation") return;

    const c = content(state);
    const canRetry = c.status === "paused" && !!user?.isHost;
    // Même manche, même état d'affichage : mise à jour sur place (la barre et
    // les animations continuent sans recommencer à chaque progression).
    const key = [state.code, state.roundIndex, c.status === "paused", canRetry].join(":");
    if (view.key === key && document.querySelector("main.vs2")) return update(state);
    view.key = key;

    setScreen(
      '<main class="vsv1-screen vs2" data-status="' + c.status + '">' +
        '<div class="vs2-backdrop" aria-hidden="true"></div>' +
        '<div class="lw2-decor vs2-decor" aria-hidden="true"><span class="lw2-halo is-violet"></span><span class="lw2-halo is-magenta"></span><span class="lw2-tile is-a">A</span><span class="lw2-tile is-b">B</span><span class="lw2-tile is-c">C</span><span class="lw2-sparkles"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span></div>' +
        '<header class="vs2-header"><div class="vs2-brand"><img src="/ptitbac.logo.png" alt="P’tit Bac" width="62" height="52"><span class="lw2-mode">CLASSIQUE</span></div></header>' +
        '<section class="vs2-body" role="status" aria-live="polite">' +
          '<div class="vs2-art-wrap">' + ART + '</div>' +
          '<h1 class="vs2-heading"><span class="vs2-title">' + c.title + '</span></h1>' +
          '<p class="vs2-text">' + c.text + '</p>' +
          '<div class="vs2-bar' + (c.percent === null ? " is-indeterminate" : "") + '" role="progressbar" aria-label="Progression de la vérification" aria-valuemin="0" aria-valuemax="100"' +
            (c.percent === null ? "" : ' aria-valuenow="' + c.percent + '"') + '>' +
            '<span class="vs2-track"><i class="vs2-fill"' + (c.percent === null ? "" : ' style="width:' + c.percent + '%"') + '></i></span>' +
            '<b class="vs2-percent">' + (c.percent === null ? "" : c.percent + " %") + '</b>' +
          '</div>' +
          (c.status === "paused"
            ? (canRetry
              ? '<button class="vs2-retry" id="vsv1Retry" type="button">↻ Réessayer</button>'
              : '<p class="vs2-wait">L’hôte peut relancer la vérification.</p>')
            : "") +
        '</section>' +
      '</main>'
    );

    document.getElementById("vsv1Retry")?.addEventListener("click", () => {
      const button = document.getElementById("vsv1Retry");
      if (!socket.connected) return toast("Connexion interrompue. Attends la reconnexion.");
      if (button) button.disabled = true;
      socket.emit("validation:retry", { code:state.code, playerId:session.playerId });
      setTimeout(() => {
        const current = session.state;
        const stillUnavailable = current?.phase === "validation" && current?.validation?.status === "unavailable";
        if (socket.connected && button?.isConnected && stillUnavailable) {
          button.disabled = false;
          toast("La relance n’a pas été confirmée. Réessaie.");
        }
      }, 8000);
    });
  }

  window.renderValidation = renderValidationV2;

  try {
    renderValidation = renderValidationV2;
  } catch {}
})();

/* ==== scoreboard-screen-v1.js ==== */
(() => {
"use strict";

// Résultats de la manche (mode Classique).
// La catégorie affichée (selected) reste propre à chaque joueur. Seul le
// bouton « Prochaine manche » agit sur toute la partie (game:nextRound, règles
// du serveur inchangées : l'hôte en salon privé, tout joueur en partie rapide).
// L'écran tient dans la hauteur du téléphone, sans défilement : voir
// results-screen-v2.css (tailles calculées sur la hauteur disponible).
let viewKey = "", selected = 0;
const reports = new Map();

const STATUS = Object.freeze({
  valid:      { symbol:"✓", label:"Valide",       points:"+1 pt" },
  empty:      { symbol:"—", label:"Sans réponse", points:"0 pt" },
  unverified: { symbol:"?", label:"Non vérifiée", points:"0 pt" },
  invalid:    { symbol:"×", label:"Refusée",      points:"0 pt" },
  duplicate:  { symbol:"=", label:"Doublon",      points:"0 pt" }
});

function categoryIconSafe(category) {
 try { return categoryIcon(category); } catch { return "✨"; }
}

const esc = value => String(value ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

function avatar(p, cls = "rs2-avatar-img") {
 if (typeof window.PtitBacAvatars?.markup === "function") {
   return window.PtitBacAvatars.markup(p?.avatar, cls, "", p?.id || p?.name || "");
 }
 return '<img class="'+cls+'" src="/a1.webp" alt="">';
}

function coins() {
 const display = window.PtitBacAdminDisplayState;
 if (display?.admin && display?.infiniteCoins) return "∞";
 return typeof getCoins === "function" ? String(getCoins()) : "0";
}

function statusOf(r) {
 if (!String(r?.answer || "").trim()) return "empty";
 return ["valid","duplicate","unverified"].includes(r.status) ? r.status : "invalid";
}

// « Ju », « Ju & Chloé », « Ju, Chloé +2 » (les avatars montrent tous les gagnants)
function winnerNames(list) {
 const names = list.map(p => {
   const name = String(p.name || "Joueur");
   return name.length > 14 ? name.slice(0, 13).trimEnd() + "…" : name;
 });
 if (names.length <= 2) return names.join(" & ");
 return names.slice(0, 2).join(", ") + " +" + (names.length - 2);
}

const ICONS = {
 clipboard:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="4" width="14" height="17" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 4.5h6v2.5H9zM8.5 12.5l2.2 2.2 4.8-4.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
 flag:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4M5 4.5c4-2.2 7 2.2 11 0 1.1-.6 2-.8 3-.8v9.6c-1 0-1.9.2-3 .8-4 2.2-7-2.2-11 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>',
 star:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2.8 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 16.8l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" fill="currentColor"/></svg>',
 laurel:'<svg viewBox="0 0 40 80" aria-hidden="true"><path d="M30 76C14 62 10 40 18 6" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><g fill="currentColor"><ellipse cx="11" cy="64" rx="8" ry="4" transform="rotate(35 11 64)"/><ellipse cx="8" cy="50" rx="8" ry="4" transform="rotate(15 8 50)"/><ellipse cx="8" cy="36" rx="8" ry="4" transform="rotate(-5 8 36)"/><ellipse cx="11" cy="22" rx="7" ry="3.6" transform="rotate(-25 11 22)"/><ellipse cx="25" cy="58" rx="7" ry="3.4" transform="rotate(-50 25 58)"/><ellipse cx="22" cy="44" rx="7" ry="3.4" transform="rotate(-65 22 44)"/></g></svg>'
};

function render(){
 const state=session.state, user=me();
 if(!state||state.phase!=="scoreboard") return;
 const results=state.lastRoundResults||{}, categories=results.categories?.length?results.categories:(state.categories||[]);
 const round=Number(results.roundIndex??state.roundIndex??0);
 const totalRounds=Number(state.rounds||1);
 const key=JSON.stringify([state.code,state.gameSessionId,round]);
 if(key!==viewKey){viewKey=key;selected=0;reports.clear();}
 selected=Math.min(selected,Math.max(0,categories.length-1));
 const category=categories[selected], players=state.players||[], scores=state.lastRoundScores||{};
 const best=Math.max(0,...players.map(p=>Number(scores[p.id]||0)));
 const winners=best>0?players.filter(p=>Number(scores[p.id]||0)===best):[];
 const winnerIds=new Set(winners.map(p=>p.id));
 const letter=String(results.letter||state.currentLetter||"?").slice(0,1).toUpperCase();
 const mine=results.byPlayer?.[session.playerId]?.[category];
 const reportKey=JSON.stringify([key,session.playerId,category]);
 const reportState=reports.get(reportKey);
 const eligible=!!(mine?.answer && mine.status==="invalid" && mine.reportable);
 const reported=mine?.reported||reportState==="sent";
 const pending=reportState==="pending";
 const last=round+1>=totalRounds;
 const canAdvance=!!(user?.isHost||state.mode==="quick");

 const rows=players.map(p=>{
   const r=results.byPlayer?.[p.id]?.[category]||{};
   const status=statusOf(r);
   const info=STATUS[status];
   const reason=status==="invalid"?(r.correction||"Réponse refusée"):status==="duplicate"?(r.correction||"Réponse partagée"):status==="unverified"?(r.correction||"Non vérifiée — aucun point"):"";
   const isMe=p.id===session.playerId;
   return '<article class="rs2-row is-'+status+(isMe?' is-me':'')+'"><div class="rs2-row-in">'+
     '<span class="rs2-row-avatar">'+avatar(p)+(winnerIds.has(p.id)?'<i class="rs2-crown" aria-label="Gagnant de la manche">♛</i>':'')+'</span>'+
     '<div class="rs2-row-name"><strong>'+esc(p.name||"Joueur")+'</strong>'+(isMe?'<small>Toi</small>':'')+'</div>'+
     '<div class="rs2-row-answer"><strong>'+esc(status==="empty"?"Sans réponse":r.answer)+'</strong>'+(reason?'<small>'+esc(reason)+'</small>':'')+'</div>'+
     '<b class="rs2-status" role="img" aria-label="'+info.label+'">'+info.symbol+'</b>'+
     '<span class="rs2-points">'+info.points.replace(" pt",'<small> pt</small>')+'</span>'+
   '</div></article>';
 }).join("");

 const winnerBlock = winners.length
   ? '<div class="rs2-winner-copy"><small>'+(winners.length>1?"Égalité sur la manche !":"Vainqueur de la manche")+'</small>'+
       '<strong><i class="rs2-laurel is-left">'+ICONS.laurel+'</i><span>'+esc(winnerNames(winners))+'</span><i class="rs2-laurel is-right">'+ICONS.laurel+'</i></strong>'+
       '<span class="rs2-winner-meta"><span class="rs2-winner-avatars">'+winners.slice(0,4).map(p=>'<span>'+avatar(p)+'</span>').join("")+'</span>'+
       '<b class="rs2-points-badge">+'+best+' pt'+(best>1?"s":"")+'<i>'+ICONS.star+'</i></b></span></div>'
   : '<div class="rs2-winner-copy"><small>Résultat de la manche</small><strong><span>Personne n’a marqué</span></strong>'+
     '<span class="rs2-winner-meta"><b class="rs2-points-badge is-zero">0 pt</b></span></div>';

 // Dernière manche : même bouton, il mène aux résultats finaux (game:nextRound).
 const actions = canAdvance
   ? '<div class="rs2-actions"><button type="button" id="resContinue" class="rs2-continue">'+(last?'Résultats finaux':'Prochaine manche')+' →</button></div>'
   : '<div class="rs2-actions"><p class="rs2-wait" role="status">En attente de l’hôte pour continuer'+(last?' vers les résultats finaux':'')+'…</p></div>';

 setScreen('<main class="ssv1-screen results-screen rs2">'+
  '<div class="rs2-backdrop" aria-hidden="true"></div>'+
  '<div class="lw2-decor rs2-decor" aria-hidden="true"><span class="lw2-halo is-violet"></span><span class="lw2-halo is-magenta"></span><span class="lw2-tile is-a">A</span><span class="lw2-tile is-b">B</span><span class="lw2-tile is-c">C</span><span class="lw2-sparkles"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span></div>'+
  '<header class="rs2-header">'+
    '<button type="button" id="resExit" class="rs2-back" aria-label="Quitter la partie"><img src="/back-arrow.png" alt=""></button>'+
    '<div class="rs2-brand"><img src="/ptitbac.logo.png" alt="P’tit Bac" width="62" height="52"><span class="lw2-mode">CLASSIQUE</span></div>'+
    '<div class="rs2-side"><span class="rs2-wallet" aria-label="Pièces"><img src="/coin.png" alt=""><strong>'+esc(coins())+'</strong></span><span class="rs2-round">Manche '+(round+1)+'/'+totalRounds+'</span></div>'+
  '</header>'+
  '<div class="rs2-body">'+
   '<h1 class="rs2-title"><span>Résultats de la manche</span></h1>'+
   '<div class="rs2-summary">'+
    '<section class="rs2-winner'+(winners.length?'':' is-empty')+'"><img class="rs2-trophy" src="/scoreboard-trophy.png" alt="">'+winnerBlock+'</section>'+
    '<div class="rs2-letter"><span>Lettre de la manche</span><b>'+esc(letter)+'</b></div>'+
   '</div>'+
   '<section class="rs2-panel" aria-label="Correction des réponses">'+
    '<div class="rs2-panel-title"><span class="rs2-panel-icon">'+ICONS.clipboard+'</span><h2>Correction des réponses</h2><span id="resPosition">'+(categories.length?selected+1:0)+' / '+categories.length+'</span></div>'+
    '<div class="rs2-nav" id="resSwipe" tabindex="0" aria-label="Choisir une catégorie, glisse ou utilise les flèches">'+
     '<button type="button" id="resPrev" aria-label="Catégorie précédente" '+(selected===0?'disabled':'')+'>‹</button>'+
     '<div class="rs2-category" aria-live="polite"><span aria-hidden="true">'+(category?categoryIconSafe(category):"")+'</span><strong>'+esc(category||"Aucune catégorie")+'</strong></div>'+
     '<button type="button" id="resNext" aria-label="Catégorie suivante" '+(selected>=categories.length-1?'disabled':'')+'>›</button>'+
    '</div>'+
    '<div class="rs2-dots">'+categories.map((c,i)=>'<button type="button" data-res-index="'+i+'" aria-label="'+esc(c)+'" '+(i===selected?'aria-current="true"':'')+'></button>').join("")+'</div>'+
    '<div class="rs2-rows-wrap"><div class="rs2-rows n-'+Math.min(players.length,8)+'">'+rows+'</div></div>'+
    '<button type="button" class="rs2-report" id="resReport" '+(!eligible||reported||pending?'disabled':'')+'>'+ICONS.flag+'<span>'+(reported?'Signalé ✓':pending?'Envoi…':'Signaler une correction')+'</span></button>'+
    '<p class="rs2-legend">'+Object.entries(STATUS).map(([k,v])=>'<span class="is-'+k+'"><b>'+v.symbol+'</b> '+v.label+'</span>').join("")+'</p>'+
   '</section>'+
  '</div>'+
  actions+
 '</main>');

 const navigate=index=>{
  selected=Math.max(0,Math.min(categories.length-1,index));
  render();
  document.getElementById("resSwipe")?.focus({preventScroll:true});
 };
 // Fenêtre « quitter » commune aux écrans de partie (déjà stylée et ajustée).
 document.getElementById("resExit").onclick=()=>gameExitModal(state,user,"asv1-exit");
 document.getElementById("resPrev").onclick=()=>navigate(selected-1);
 document.getElementById("resNext").onclick=()=>navigate(selected+1);
 document.querySelectorAll("[data-res-index]").forEach(b=>b.onclick=()=>navigate(Number(b.dataset.resIndex)));
 const swipe=document.getElementById("resSwipe");
 let start=null;
 swipe.addEventListener("pointerdown",e=>{if(e.isPrimary!==false)start={x:e.clientX,y:e.clientY};});
 swipe.addEventListener("pointerup",e=>{if(!start)return;const dx=e.clientX-start.x,dy=e.clientY-start.y;start=null;if(Math.abs(dx)>40&&Math.abs(dx)>Math.abs(dy)*1.5)navigate(selected+(dx<0?1:-1));});
 swipe.addEventListener("pointercancel",()=>{start=null;});
 swipe.addEventListener("keydown",e=>{if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();navigate(selected+(e.key==="ArrowRight"?1:-1));}});
 const next=document.getElementById("resContinue");
 if(next)next.onclick=()=>{
  if(next.disabled)return;
  if(!socket.connected)return toast("Connexion interrompue. Attends la reconnexion.");
  next.disabled=true;
  socket.emit(
    "game:nextRound",
    {code:state.code,playerId:session.playerId}
  );
  setTimeout(()=>{
    const current=session.state;
    const stillSameScoreboard=
      current?.phase==="scoreboard" &&
      JSON.stringify([
        current.code,
        current.gameSessionId,
        Number(current.lastRoundResults?.roundIndex??current.roundIndex??0)
      ])===key;
    if(socket.connected&&next.isConnected&&stillSameScoreboard){
      next.disabled=false;
      toast("Le passage à la suite n’a pas été confirmé. Réessaie.");
    }
  },12000);
 };
 document.getElementById("resReport").onclick=()=>{
  if(!eligible||reported||reports.get(reportKey)==="pending")return;
  reports.set(reportKey,"pending");
  const playerId=session.playerId;
  render();
  socket.emit("answer:report",{code:state.code,playerId,roundIndex:round,category},res=>{
    if(viewKey!==key)return;
    reports.set(reportKey,res?.ok?"sent":"error");
    if(session.state?.phase==="scoreboard")render();
    toast(res?.ok?"Signalement envoyé.":res?.error||"Impossible d’envoyer le signalement.");
  });
 };
}
window.renderScoreboard=render;
try{renderScoreboard=render;}catch{}
})();

/* ==== final-screen-v1.js ==== */
(() => {
  "use strict";

  const esc = value =>
    String(value ?? "").replace(
      /[&<>"']/g,
      char => ({
        "&":"&amp;",
        "<":"&lt;",
        ">":"&gt;",
        '"':"&quot;",
        "'":"&#39;"
      })[char]
    );

  const points = player =>
    Number(player?.score) || 0;

  const pts = player =>
    points(player) +
    " pt" +
    (points(player) > 1 ? "s" : "");


  const finalFxRuntime = {
    confettiKey:"",
    confettiTimer:0,
    soundKey:""
  };

  const FINAL_VICTORY_SOUND =
    "data:audio/mpeg;base64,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ZPgB8ZQUy/g7GXgAAA0gAAABBUhVM+BmA+AAADSAAAAEkyPFWCtBo1OiwtmTLuzvey36gGCbxbAoNC1MQU1FMy4xMDBVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVUxBTUUzLjEwMFVVVVVVVf/7IGT4gfFyFUv4GpD4AAANIAAAAQXUVS3g7eToAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVTEFNRTMuMTAwVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+yBk+QHxaxVLeBlo+AAADSAAAAEGJFct4GoD4AAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//sgZPiB8UwVTHgZEXgAAA0gAAABBexXLeHhpagAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVf/7QGT7A/SCKUl7L2Q4AAANIAAAAQD0AxSggAAgAAA0gAAABFVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVV//sQZN2P8AAAaQAAAAgAAA0gAAABAAABpAAAACAAADSAAAAEVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVX/+xBk3Y/wAABpAAAACAAADSAAAAEAAAGkAAAAIAAANIAAAARVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVVQ==";

  // Préchargé et déverrouillé en silence au premier geste (gameSound, app.js).
  const FINAL_VICTORY_VOLUME = 0.82;
  gameSound(FINAL_VICTORY_SOUND, FINAL_VICTORY_VOLUME);

  function launchFinalSound(
    state,
    ranked
  ) {
    const key =
      [
        state.code || "",
        state.gameSessionId ||
          state.matchId ||
          "",
        ranked
          .map(
            player =>
              String(player.id) +
              ":" +
              String(points(player))
          )
          .join("|")
      ].join("::");

    if (
      finalFxRuntime.soundKey ===
      key
    ) {
      return;
    }

    finalFxRuntime.soundKey = key;
    playGameSound(FINAL_VICTORY_SOUND, { volume:FINAL_VICTORY_VOLUME });
  }

  function stopFinalSound() {
    stopGameSound(FINAL_VICTORY_SOUND);
  }

  function confettiMarkup() {
    const colors = [
      "#b84cff",
      "#ff58bd",
      "#54d8ff",
      "#ffd45d",
      "#6df0b5",
      "#ffffff"
    ];

    const lanes = 12;

    return Array.from(
      { length:60 },
      (_, index) => {
        const lane =
          index % lanes;

        const wave =
          Math.floor(
            index / lanes
          );

        /*
          12 couloirs répartissent les confettis sur toute
          la largeur. Un petit décalage évite l'effet grille.
        */
        const laneCenter =
          (
            lane + 0.5
          ) *
          (
            100 / lanes
          );

        const jitter =
          (
            (
              index * 17
            ) % 7
          ) - 3;

        const left =
          Math.max(
            2,
            Math.min(
              98,
              laneCenter +
              jitter * 0.72
            )
          );

        /*
          Les groupes arrivent progressivement au lieu
          de tomber en gros paquets simultanés.
        */
        const delay =
          wave * 0.70 +
          (
            (
              lane * 7
            ) % lanes
          ) * 0.018;

        const duration =
          2.55 +
          (
            (
              index * 19
            ) % 58
          ) / 100;

        const drift =
          -26 +
          (
            (
              index * 23
            ) % 53
          );

        const sway =
          10 +
          (
            (
              index * 11
            ) % 17
          );

        const spin =
          220 +
          (
            (
              index * 67
            ) % 420
          );

        const width =
          4 +
          (
            (
              index * 7
            ) % 4
          );

        const height =
          7 +
          (
            (
              index * 13
            ) % 5
          );

        const color =
          colors[
            index % colors.length
          ];

        const round =
          index % 6 === 0
            ? "50%"
            : index % 4 === 0
              ? "2px"
              : "1px";

        return (
          '<i class="fin-confetti-piece" style="' +
            '--fin-left:' + left + '%;' +
            '--fin-delay:' + delay + 's;' +
            '--fin-duration:' + duration + 's;' +
            '--fin-drift:' + drift + 'px;' +
            '--fin-sway:' + sway + 'px;' +
            '--fin-spin:' + spin + 'deg;' +
            '--fin-width:' + width + 'px;' +
            '--fin-height:' + height + 'px;' +
            '--fin-color:' + color + ';' +
            '--fin-round:' + round + ';' +
          '"></i>'
        );
      }
    ).join("");
  }

  function launchFinalConfetti(
    state,
    ranked
  ) {
    if (
      window.matchMedia?.(
        "(prefers-reduced-motion: reduce)"
      ).matches
    ) {
      return;
    }

    const key =
      [
        state.code || "",
        state.gameSessionId ||
          state.matchId ||
          "",
        ranked
          .map(
            player =>
              String(player.id) +
              ":" +
              String(points(player))
          )
          .join("|")
      ].join("::");

    if (
      finalFxRuntime.confettiKey ===
      key
    ) {
      return;
    }

    finalFxRuntime.confettiKey = key;

    document
      .getElementById(
        "finConfetti"
      )
      ?.remove();

    if (
      finalFxRuntime.confettiTimer
    ) {
      clearTimeout(
        finalFxRuntime.confettiTimer
      );
    }

    const layer =
      document.createElement("div");

    layer.id =
      "finConfetti";

    layer.className =
      "fin-confetti-layer";

    layer.setAttribute(
      "aria-hidden",
      "true"
    );

    layer.innerHTML =
      confettiMarkup();

    document.body.appendChild(
      layer
    );

    finalFxRuntime.confettiTimer =
      window.setTimeout(
        () => {
          layer.remove();

          if (
            finalFxRuntime.confettiTimer
          ) {
            finalFxRuntime.confettiTimer =
              0;
          }
        },
        6500
      );
  }

  /* ---------- Écran « Résultats finaux » (v2) ----------
   * Rendu complet ici, aucune retouche après coup : podium, classement
   * final, gains (données de PtitBacProgression.finalRewards) et revanche.
   * La revanche est entièrement gérée par le serveur (rematch:join,
   * état diffusé dans room:state → rematch) ; l'écran n'affiche que cet état.
   */
  const finalView = { ticker:0, rematchError:"", joining:false, introKey:"" };

  const ICON = {
    replay:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16m0 4v-4h-4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    home:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11.5 12 5l8 6.5M6.5 9.8V19h4v-5h3v5h4V9.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    chart:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="12" width="4.5" height="9" rx="1.5" fill="currentColor"/><rect x="9.75" y="5" width="4.5" height="16" rx="1.5" fill="currentColor"/><rect x="16.5" y="9" width="4.5" height="12" rx="1.5" fill="currentColor"/></svg>',
    gift:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="9" width="17" height="4" rx="1.2" fill="currentColor"/><rect x="5" y="13" width="14" height="8" rx="1.5" fill="currentColor" opacity=".85"/><path d="M12 9v12" stroke="#1d0d55" stroke-width="2"/><path d="M12 9c-1.5-3.5-5.5-4-5.5-1.5S10 9 12 9Zm0 0c1.5-3.5 5.5-4 5.5-1.5S14 9 12 9Z" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>',
    laurel:'<svg viewBox="0 0 40 80" aria-hidden="true"><path d="M30 76C14 62 10 40 18 6" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><g fill="currentColor"><ellipse cx="11" cy="64" rx="8" ry="4" transform="rotate(35 11 64)"/><ellipse cx="8" cy="50" rx="8" ry="4" transform="rotate(15 8 50)"/><ellipse cx="8" cy="36" rx="8" ry="4" transform="rotate(-5 8 36)"/><ellipse cx="11" cy="22" rx="7" ry="3.6" transform="rotate(-25 11 22)"/><ellipse cx="25" cy="58" rx="7" ry="3.4" transform="rotate(-50 25 58)"/><ellipse cx="22" cy="44" rx="7" ry="3.4" transform="rotate(-65 22 44)"/></g></svg>'
  };

  // Même règle de classement qu'avant (et que le serveur) : score décroissant,
  // les joueurs à égalité partagent le même rang ; ordre d'affichage par nom.
  function rankPlayers(players) {
    const ranked = [...players].sort((a, b) =>
      points(b) - points(a) || String(a.name || "").localeCompare(String(b.name || "")));
    return ranked.map(player => ({
      player,
      rank: ranked.findIndex(item => points(item) === points(player)) + 1
    }));
  }

  function joinNames(names) {
    if (names.length <= 1) return names.join("");
    return names.slice(0, -1).join(", ") + " et " + names[names.length - 1];
  }

  function rematchView(state) {
    const vote = state.rematch || { status:"idle", accepted:[] };
    const privateRoom = state.mode === "private";
    const accepted = Array.isArray(vote.accepted) ? vote.accepted : [];
    const mine = accepted.includes(session.playerId) && ["open", "launching"].includes(vote.status);
    const count = Number(vote.acceptedCount) || accepted.length;
    const total = Math.max(1, Number(vote.total) || 0);
    const ready = count + "/" + total + (count > 1 ? " joueurs prêts" : " joueur prêt") + " à rejouer";
    // Un nouveau vote efface l'ancien message d'erreur.
    if (vote.status === "open") finalView.rematchError = "";

    if (vote.status === "launching") {
      return mine
        ? { cls:"is-launching", disabled:true, title:"Préparation de la nouvelle partie…", sub:privateRoom ? "Création du nouveau salon privé" : "Création du salon et recherche de joueurs", spin:true }
        : { cls:"is-busy", disabled:true, title:"Rejouer", sub:"Revanche en préparation…", spin:true };
    }
    if (vote.status === "open") {
      return mine
        ? { cls:"is-joined", disabled:true, pressed:true, title:"Tu participes à la revanche !", sub:ready, timer:true, spin:true }
        : { cls:"is-open", title:"Rejouer", sub:ready + " · rejoins-les !", timer:true };
    }
    if (finalView.rematchError) {
      return { cls:"is-error", title:"Rejouer", sub:finalView.rematchError };
    }
    if (vote.status === "done") {
      const joined = Number(vote.lastResult?.joined) || 0;
      return { cls:"is-idle", title:"Rejouer", sub:"Revanche lancée avec " + joined + " joueur" + (joined > 1 ? "s" : "") + ". Tu peux en lancer une autre." };
    }
    if (vote.status === "failed") {
      return { cls:"is-error", title:"Rejouer", sub:vote.lastResult?.error || "La revanche n’a pas pu être lancée." };
    }
    return { cls:"is-idle", title:"Rejouer", sub:privateRoom ? "Nouveau salon privé avec ces joueurs" : "Nouvelle partie publique avec ces joueurs" };
  }

  function rematchButtonMarkup(state) {
    const view = rematchView(state);
    return '<button type="button" id="finReplay" class="fs2-replay ' + view.cls + '"' +
      (view.disabled ? ' aria-disabled="true"' : '') +
      (view.pressed ? ' aria-pressed="true"' : '') + '>' +
      '<span class="fs2-replay-title">' + (view.spin && view.cls === "is-launching" ? "" : ICON.replay) + esc(view.title) + '</span>' +
      '<span class="fs2-replay-sub" role="status">' +
        (view.spin ? '<i class="fs2-spinner" aria-hidden="true"></i>' : '') +
        '<span>' + esc(view.sub) + '</span>' +
        (view.timer ? ' <b id="finRematchTime" class="fs2-replay-time"></b>' : '') +
      '</span>' +
    '</button>';
  }

  function gainsMarkup(state) {
    const info = window.PtitBacProgression?.finalRewards?.(state) || { enabled:false };
    if (!info.enabled) {
      return '<p class="fs2-gains-note">' + (state.mode === "private"
        ? "Salon privé : aucun gain de progression pour cette partie."
        : "Aucun gain de progression pour cette partie.") + '</p>';
    }
    if (info.loading) return '<p class="fs2-gains-note">Chargement de ta progression…</p>';
    const xpText = info.maxLevel ? "Niveau maximum" : info.xpIntoLevel + " / " + info.xpForNext + " XP";
    const remaining = info.maxLevel
      ? "Niveau maximum atteint."
      : info.remaining === 0
        ? "Prochain niveau atteint !"
        : "Encore " + info.remaining + " XP avant le niveau " + info.nextLevel;
    const level = info.levelUp && info.level > info.fromLevel
      ? "Niveau " + info.fromLevel + " → " + info.level
      : "Niveau " + info.level;
    return '<div class="fs2-gains-grid">' +
      '<article class="fs2-xp-card"><b class="fs2-xp-icon">XP</b><div><strong>' +
        (info.pending ? "…" : "+" + info.gainedXp + " XP") + '</strong><small>Expérience gagnée</small></div></article>' +
      '<article class="fs2-level-card' + (info.levelUp ? " is-level-up" : "") + '">' +
        '<div class="fs2-level-head"><strong>' + level + '</strong><span>' + xpText + '</span></div>' +
        '<div class="fs2-level-track" role="progressbar" aria-label="Progression du niveau ' + info.level + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(info.progressPercent) + '">' +
          '<i class="fs2-level-fill" id="finXpFill" style="width:' + info.progressPercent + '%"></i></div>' +
        '<div class="fs2-level-foot"><small>' + remaining + '</small></div>' +
      '</article>' +
    '</div>';
  }

  function refreshGains() {
    const state = session.state;
    const box = document.getElementById("finGains");
    if (!box || state?.phase !== "finished") return;
    box.innerHTML = gainsMarkup(state);
    const info = window.PtitBacProgression?.finalRewards?.(state);
    if (info?.enabled && !info.loading && !info.pending) {
      window.PtitBacProgression?.animateFinalBar?.(document.getElementById("finXpFill"), info);
    }
  }
  document.addEventListener("ptitbac:progression-updated", refreshGains);

  function startRematchTicker(state) {
    clearInterval(finalView.ticker);
    const deadline = Number(state.rematch?.deadline) || 0;
    if (!deadline || state.rematch?.status !== "open") return;
    // Heure du serveur : le compte à rebours est le même sur tous les téléphones.
    const offset = (Number(state.serverNow) || Date.now()) - Date.now();
    const tick = () => {
      const node = document.getElementById("finRematchTime");
      if (!node) return clearInterval(finalView.ticker);
      const left = Math.max(0, Math.ceil((deadline - (Date.now() + offset)) / 1000));
      node.textContent = left + " s";
    };
    tick();
    finalView.ticker = setInterval(tick, 250);
  }

  function renderFinishedV2() {
    clearInterval(session.timerHandle);

    const state = session.state;
    if (!state || state.phase !== "finished") return;

    const ranked = rankPlayers(state.players || []);
    const winners = ranked.filter(entry => entry.rank === 1).map(entry => entry.player);
    const me = session.playerId;
    const you = player => (player.id === me ? '<small class="fs2-you">Toi</small>' : "");

    const winnerNames = winners.map(player => '<span class="fs2-winner-name">' + esc(player.name || "Joueur") + '</span>');
    const headline = winners.length > 1
      ? "Égalité ! " + joinNames(winnerNames) + " remportent la partie !"
      : winners.length
        ? winnerNames[0] + " remporte la partie !"
        : "Partie terminée";

    // Podium : 2e à gauche, 1er au centre, 3e à droite. Jamais de place vide inventée.
    const top = ranked.slice(0, 3);
    const slots = top.length >= 3 ? [[top[1], "left"], [top[0], "center"], [top[2], "right"]]
      : top.length === 2 ? [[top[1], "left"], [top[0], "center"]]
        : top.map(entry => [entry, "center"]);
    const podium = slots.map(([entry, slot]) => {
      const place = Math.min(entry.rank, 3);
      return '<article class="fs2-place place-' + place + ' slot-' + slot + (entry.player.id === me ? " is-me" : "") + '">' +
        '<div class="fs2-place-avatar">' +
          (entry.rank === 1 ? '<img class="fs2-crown" src="/admin-crown.png" alt="" aria-hidden="true">' : '') +
          '<span class="fs2-avatar">' + avatarImg(entry.player) + '</span>' +
          '<b class="fs2-medal" aria-label="' + entry.rank + (entry.rank === 1 ? "re" : "e") + ' place">' + entry.rank + '</b>' +
        '</div>' +
        '<div class="fs2-pedestal">' +
          '<strong class="fs2-place-name">' + esc(entry.player.name || "Joueur") + '</strong>' + you(entry.player) +
          '<span class="fs2-place-score">' + pts(entry.player) + '</span>' +
        '</div>' +
      '</article>';
    }).join("");

    // Classement final : à partir de la 4e place. Avec 3 joueurs ou moins,
    // récapitulatif complet (maquette), masqué sur les écrans bas.
    const listed = ranked.length > 3 ? ranked.slice(3) : ranked;
    const recap = ranked.length <= 3;
    const rows = listed.map(entry =>
      '<li class="fs2-row place-' + Math.min(entry.rank, 4) + (entry.player.id === me ? " is-me" : "") + '">' +
        '<b class="fs2-row-rank">' + (entry.rank === 1 ? '<img src="/admin-crown.png" alt="">' : '') + entry.rank + '</b>' +
        '<span class="fs2-avatar is-small">' + avatarImg(entry.player) + '</span>' +
        '<span class="fs2-row-name"><strong>' + esc(entry.player.name || "Joueur") + '</strong>' + you(entry.player) + '</span>' +
        '<span class="fs2-row-score">' + pts(entry.player) + '</span>' +
      '</li>').join("");
    const ranking = listed.length
      ? '<section class="fs2-ranking' + (recap ? " is-recap" : "") + '" aria-labelledby="finRankingTitle">' +
          '<header><span class="fs2-section-icon">' + ICON.chart + '</span><h2 id="finRankingTitle">Classement final</h2>' +
          '<small>' + ranked.length + ' joueur' + (ranked.length > 1 ? "s" : "") + '</small></header>' +
          '<div class="fs2-rows-wrap"><ol class="fs2-rows r-' + Math.min(listed.length, 6) + '">' + rows + '</ol></div>' +
        '</section>'
      : "";

    // Animations d'arrivée une seule fois par partie (pas à chaque mise à jour du vote).
    const introKey = state.code + ":" + ranked.map(entry => entry.player.id + "=" + points(entry.player)).join(",");
    const intro = finalView.introKey !== introKey;
    finalView.introKey = introKey;

    setScreen(
      '<main class="fsv1-screen final-screen fs2' + (winners.length > 1 ? " is-tie" : "") + (ranked.length > 3 ? " has-ranking" : "") + (intro ? " is-intro" : "") + '">' +
        '<div class="fs2-backdrop" aria-hidden="true"></div>' +
        '<div class="lw2-decor fs2-decor" aria-hidden="true"><span class="lw2-halo is-violet"></span><span class="lw2-halo is-magenta"></span><span class="lw2-tile is-a">A</span><span class="lw2-tile is-b">B</span><span class="lw2-tile is-c">C</span><span class="lw2-sparkles"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span></div>' +
        '<header class="fs2-header">' +
          '<button type="button" id="finBack" class="fs2-back" aria-label="Retour à l’accueil"><img src="/back-arrow.png" alt=""></button>' +
          '<div class="fs2-brand"><img src="/ptitbac.logo.png" alt="P’tit Bac" width="62" height="52"><span class="lw2-mode">CLASSIQUE</span></div>' +
          '<span class="fs2-header-side"></span>' +
        '</header>' +
        '<div class="fs2-body">' +
          '<section class="fs2-heading">' +
            '<small>PARTIE TERMINÉE</small>' +
            '<h1><i class="fs2-laurel is-left">' + ICON.laurel + '</i><span class="fs2-headline">' + headline + '</span><i class="fs2-laurel is-right">' + ICON.laurel + '</i></h1>' +
          '</section>' +
          '<section class="fs2-podium count-' + slots.length + '" aria-label="Podium">' +
            '<span class="fs2-rays" aria-hidden="true"></span>' + podium +
            '<span class="fs2-podium-floor" aria-hidden="true"></span>' +
          '</section>' +
          ranking +
          '<section class="fs2-gains" aria-labelledby="finGainsTitle">' +
            '<header><span class="fs2-section-icon is-gift">' + ICON.gift + '</span><h2 id="finGainsTitle">Tes gains</h2></header>' +
            '<div id="finGains">' + gainsMarkup(state) + '</div>' +
          '</section>' +
        '</div>' +
        '<div class="fs2-actions">' +
          rematchButtonMarkup(state) +
          '<button type="button" id="finHome" class="fs2-home">' + ICON.home + '<span>Retour à l’accueil</span></button>' +
        '</div>' +
      '</main>'
    );

    refreshGains();
    startRematchTicker(state);

    launchFinalConfetti(state, ranked.map(entry => entry.player));
    launchFinalSound(state, ranked.map(entry => entry.player));

    const leave = () => {
      clearInterval(finalView.ticker);
      stopFinalSound();
      document.getElementById("finConfetti")?.remove();
      if (finalFxRuntime.confettiTimer) {
        clearTimeout(finalFxRuntime.confettiTimer);
        finalFxRuntime.confettiTimer = 0;
      }
      // Quitter le salon terminé retire aussi le joueur de la revanche (serveur).
      socket.timeout(8000).emit("room:leave", { code:state.code, playerId:session.playerId }, (err, res) => {
        if (err || !res?.ok) {
          return toast(res?.error || "Impossible de quitter le classement pour le moment.");
        }
        clearSession();
        if (typeof initWallet === "function") initWallet(() => renderHome());
        else renderHome();
      });
    };

    document.getElementById("finHome").onclick = leave;
    document.getElementById("finBack").onclick = leave;

    const replay = document.getElementById("finReplay");
    replay.onclick = () => {
      if (replay.getAttribute("aria-disabled") === "true" || finalView.joining) return;
      if (!socket.connected) return toast("Connexion interrompue. Attends la reconnexion.");
      finalView.joining = true;
      finalView.rematchError = "";
      replay.setAttribute("aria-disabled", "true");
      socket.timeout(8000).emit("rematch:join", { code:state.code, playerId:session.playerId }, (err, res) => {
        finalView.joining = false;
        if (err || !res?.ok) {
          finalView.rematchError = res?.error || "Revanche non confirmée. Réessaie.";
          toast(finalView.rematchError);
          if (session.state?.phase === "finished") renderFinishedV2();
        }
      });
    };
  }

  function avatarImg(player) {
    if (typeof window.PtitBacAvatars?.markup === "function") {
      return window.PtitBacAvatars.markup(player?.avatar, "fs2-avatar-img", "", player?.id || player?.name || "");
    }
    return '<img class="fs2-avatar-img" src="/a1.webp" alt="">';
  }

  // Revanche d'un salon privé : arrivée dans le nouveau salon privé
  // (même traitement qu'une réponse de room:create / room:join).
  try {
    socket.on("rematch:moved", res => {
      if (!res?.ok || !res.code) return;
      clearInterval(finalView.ticker);
      stopFinalSound();
      document.getElementById("finConfetti")?.remove();
      if (typeof setWalletState === "function") setWalletState(res.walletToken, res.balance);
      saveSession(res.code, res.playerId);
      session.state = res.state;
      render();
    });
  } catch {}

  // Refus individuel de la revanche (ex. plus de vie) : message sur le bouton.
  // Si le joueur avait déjà quitté l'ancien salon, retour à l'accueil.
  try {
    socket.on("rematch:error", payload => {
      if (payload?.left) {
        clearInterval(finalView.ticker);
        clearSession();
        renderHome();
        toast(String(payload?.message || "Revanche indisponible."));
        return;
      }
      finalView.rematchError = String(payload?.message || "Revanche indisponible.");
      if (session.state?.phase === "finished") renderFinishedV2();
      toast(finalView.rematchError);
    });
  } catch {}

  window.renderFinished =
    renderFinishedV2;

  try {
    renderFinished =
      renderFinishedV2;
  } catch {}
})();

/* ==== en-têtes des écrans de partie ==== */
(() => {
  "use strict";

  /*
   * En-têtes des écrans de partie (catégories, lettre, récap, réponses,
   * attente, résultats). Remplace six scripts quasi identiques qui avaient
   * chacun leur MutationObserver : comme ils réécrivaient du texte à chaque
   * passage, ils se redéclenchaient en boucle à chaque image pendant toute la
   * partie. Un seul module, branché sur les événements partagés d'app.js.
   */

  const BACK_ARROW = "/back-arrow.png";
  let scheduled = false;

  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }

  function useBackArrow(img) {
    if (img && img.getAttribute("src") !== BACK_ARROW) img.src = BACK_ARROW;
  }

  /* Fenêtres « quitter » : Annuler / Quitter la partie, sans retour au salon. */
  function patchExitModal(selector) {
    const modal = document.querySelector(selector);
    if (!modal) return;

    setText(modal.querySelector('[data-action="cancel"]'), "Annuler");
    setText(modal.querySelector('[data-action="home"]'), "Quitter la partie");
    modal.querySelector('[data-action="lobby"]')?.remove();
  }

  function syncCategories() {
    const root = document.querySelector("main.catv3");
    if (!root) return;

    useBackArrow(root.querySelector("#returnLobbyCategoriesBtn img"));
    setText(root.querySelector("#categoryExitNo"), "Annuler");
    setText(root.querySelector("#categoryExitHome"), "Quitter la partie");
    /* La flèche sert à quitter la partie, pas à retourner au salon. */
    root.querySelector("#categoryExitLobby")?.remove();
  }

  function syncLetter() {
    const root = document.querySelector(".pbw1-screen.letter-prototype");
    if (root) useBackArrow(root.querySelector("#pbw1Exit img"));
    patchExitModal(".pbw1-modal-backdrop");
  }

  function syncRecap() {
    const root = document.querySelector(".pri-screen.recap-screen");
    if (root) useBackArrow(root.querySelector("#priExit img"));
    patchExitModal(".pri-exit-modal-backdrop");
  }

  function syncAnswers() {
    /* L'écran des réponses rend lui-même son en-tête (flèche, logo,
       lettre, chrono) : seule la fenêtre « quitter » reste à ajuster. */
    patchExitModal(".asv1-exit-modal-backdrop");
  }

  function sync() {
    scheduled = false;
    for (const step of [syncCategories, syncLetter, syncRecap, syncAnswers]) {
      try {
        step();
      } catch (error) {
        console.warn("[P'tit Bac] en-tête de partie", error);
      }
    }
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(sync);
  }

  function start() {
    schedule();
    document.addEventListener("ptitbac:screen-rendered", schedule);
    document.addEventListener("ptitbac:dom-updated", schedule);
    try {
      socket?.on?.("room:state", schedule);
    } catch {}
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once:true });
  } else {
    start();
  }
})();
