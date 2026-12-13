// Dashboard HC Offside – čistý JavaScript bez buildu. Mluví s JSON API serveru (/api/*).

const $ = (sel) => document.querySelector(sel);
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const TIME_OF_DAY = { morning: "ráno", day: "den", evening: "večer", night: "noc" };
const METHOD = { majority: "většinou", tie_break: "remíza → pravidlo", quorum_default: "bez kvóra → výchozí" };
const PRODUCTION = { script_only: "jen scénář", prepared: "podklady připraveny", produced: "video hotové", published: "zveřejněno", failed: "chyba" };
const STEP_ICON = { done: "✅", pending: "·", running: "⏳", failed: "❌", waiting: "⏸" };
const QUALITY_ICON = { pass: "✅", warn: "⚠️", fail: "❌" };
const INTERACTION_ICON = { like: "👍", comment: "💬", share: "🔁", follow: "➕" };
/** Časový kód m:ss.s */
const tc = (sec) => {
  if (sec === undefined || sec === null) return "–";
  const t = Math.round(sec * 10) / 10;
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
};
/** URL vygenerovaného souboru (audio, video, manifest). Ukázka na GitHub Pages ho podává z paměti prohlížeče. */
const media = (rel) => window.HCO_DEMO?.mediaUrl(rel) ?? `/media/${rel.split("/").map(encodeURIComponent).join("/")}`;
/** Jeden sdílený přehrávač pro tlačítka ▶ u replik. */
const linePlayer = new Audio();

let state = null;
let selectedEpisodeId = null;

/** ID relace prohlížeče – server podle něj brání vícenásobnému hlasování z jednoho zařízení. */
const sessionId =
  localStorage.getItem("sessionId") ??
  (() => {
    const id = crypto.randomUUID().replaceAll("-", "");
    localStorage.setItem("sessionId", id);
    return id;
  })();

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method ?? "GET",
    headers: options.body ? { "content-type": "application/json" } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
  return data;
}

/** Otevře odpověď API v nové záložce (funguje i v ukázce, kde API běží v prohlížeči). */
async function openApi(path) {
  const tab = window.open("", "_blank");
  try {
    const res = await fetch(path);
    const blob = new Blob([await res.text()], { type: "text/plain; charset=utf-8" });
    tab.location.href = URL.createObjectURL(blob);
  } catch (err) {
    tab?.close();
    toast(err.message, true);
  }
}

function toast(message, isError = false) {
  const el = $("#toast");
  el.textContent = message;
  el.className = `toast show${isError ? " error" : ""}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.className = "toast"), isError ? 7000 : 4500);
}

/** Spustí akci s vypnutými tlačítky a následným obnovením stavu. */
async function action(fn, successMessage) {
  // Vypnout jen tlačítka, která byla zapnutá (trvale vypnutá – např. render bez FFmpeg – nechat být).
  const buttons = [...document.querySelectorAll("button:not([disabled])")];
  buttons.forEach((b) => (b.disabled = true));
  try {
    const result = await fn();
    const msg = typeof successMessage === "function" ? successMessage(result) : successMessage;
    if (msg) toast(msg);
    await refresh();
  } catch (err) {
    toast(err.message, true);
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}

const cur = () => state.world.treasury.currency;
const characterName = (id) => {
  const c = state.characters.find((x) => x.id === id);
  return c ? (c.nickname ?? c.name) : id;
};
const locationName = (id) => state.world.locations.find((l) => l.id === id)?.name ?? id;
const milestoneLines = (list) => list.map((m) => `\n🏆 Odemčeno: ${m.title}`).join("");
const currentUser = () => {
  const id = $("#voter-id")?.value.trim();
  if (!id) throw new Error("Vyplň přezdívku.");
  localStorage.setItem("voterId", id);
  return id;
};

// ── Render ──────────────────────────────────────────────────────────────────

function renderHeader() {
  const { world, generator } = state;
  $("#series-title").textContent = world.series.title;
  $("#series-logline").textContent = world.series.logline;
  $("#generator-badge").textContent =
    generator.mode === "claude" ? `✨ Claude · ${generator.model}` : "🧩 šablonový generátor (offline)";
  $("#episode-badge").textContent = `Poslední díl: ${world.currentEpisode}`;
  document.title = `${world.series.title} – režie seriálu`;
}

function renderTreasury() {
  const { world } = state;
  const t = world.treasury;
  $("#treasury-balance").textContent = `${t.balance} ${cur()}`;
  $("#treasury-totals").textContent = `Celkem vybráno ${t.totalRaised} · utraceno ${t.totalSpent}`;
  $("#milestones").innerHTML = world.milestones
    .map((m) => {
      const byDecision = m.threshold === null;
      const pct = byDecision ? 0 : Math.min(100, Math.round((t.totalRaised / m.threshold) * 100));
      const right = m.reached ? "odemčeno" : byDecision ? "rozhodnutím" : `${m.threshold} ${esc(cur())}`;
      return `<li class="milestone ${m.reached ? "reached" : ""}" title="${esc(m.description)}">
        <div class="row-between"><span>${m.reached ? "✅" : byDecision ? "🔒" : "⬜"} ${esc(m.title)}</span><small>${right}</small></div>
        ${byDecision && !m.reached ? "" : `<div class="progress"><span style="width:${m.reached ? 100 : pct}%"></span></div>`}
      </li>`;
    })
    .join("");

  $("#ledger").innerHTML = [...t.ledger]
    .reverse()
    .slice(0, 30)
    .map((e) => `<li><span>${esc(e.reason)}</span><span class="${e.delta >= 0 ? "plus" : "minus"}">${e.delta >= 0 ? "+" : ""}${e.delta}</span></li>`)
    .join("");

  const flags = Object.entries(world.flags);
  $("#flags").innerHTML = flags.length
    ? flags.map(([k, v]) => `<li>${esc(k)} = <b>${esc(v)}</b></li>`).join("")
    : `<li class="muted">žádné</li>`;

  $("#history").innerHTML = world.decisionHistory.length
    ? world.decisionHistory
        .map(
          (d) => `<li><b>Díl ${d.episode}:</b> ${esc(d.winningOptionId)} – ${esc(d.winningLabel)}
          ${d.outcome === "funded" ? "✅" : `→ 🛠 <i>${esc(d.appliedLabel)}</i>`}
          <span class="muted">(${METHOD[d.method] ?? d.method}, zaplaceno ${d.spent}/${d.cost})</span></li>`,
        )
        .join("")
    : `<li class="muted">Zatím žádné rozhodnutí.</li>`;

  $("#voters").innerHTML = state.topVoters.length
    ? state.topVoters.map((v) => `<li>${esc(v.displayName)} – ${v.points} b. <span class="muted">(${v.votesCast}× hlas)</span></li>`).join("")
    : `<li class="muted">Zatím nikdo.</li>`;
}

function renderCountdown() {
  const round = state?.activeRound;
  const el = $("#countdown");
  if (!round) return (el.textContent = "");
  const ms = Date.parse(round.closesAt) - Date.now();
  if (ms <= 0) return (el.textContent = "⏰ čas vypršel – kolo se uzavře");
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  el.textContent = `⏳ konec za ${h} h ${String(m).padStart(2, "0")} min ${String(s).padStart(2, "0")} s`;
}

function renderRound() {
  const round = state.activeRound;
  const preview = state.preview;
  const el = $("#round");
  if (!round) {
    el.innerHTML = `<p class="muted">Žádné otevřené hlasování.</p>`;
    return;
  }
  const balance = state.world.treasury.balance;
  const total = round.liveTally.reduce((s, t) => s + t.weight, 0);
  const leader = preview?.winnerOptionId;

  const options = round.options
    .map((o) => {
      const t = round.liveTally.find((x) => x.optionId === o.id) ?? { weight: 0, votes: 0 };
      const pct = total ? Math.round((t.weight / total) * 100) : 0;
      const funded = balance >= o.cost;
      const fundPct = o.cost ? Math.min(100, Math.round((balance / o.cost) * 100)) : 100;
      const income = o.effects.treasuryDelta ? ` · příjem ${o.effects.treasuryDelta > 0 ? "+" : ""}${o.effects.treasuryDelta}` : "";
      return `<div class="option ${o.id === leader ? "leading" : ""}">
        <div class="option-head">
          <div><span class="option-id">${esc(o.id)}</span><b>${esc(o.label)}</b></div>
          <button class="small" data-vote="${esc(o.id)}">Hlasovat ${esc(o.id)}</button>
        </div>
        <div>${esc(o.description)}</div>
        <div class="bar"><span style="width:${pct}%"></span></div>
        <div class="row-between effects">
          <span>${t.weight} b. · ${t.votes} hlasů · ${pct} %${o.id === round.rules.defaultOptionId ? " · výchozí bez kvóra" : ""}</span>
          <span>cena ${o.cost} ${esc(cur())}${income} · ${funded ? "✔ v kase je dost" : `chybí ${Math.round((o.cost - balance) * 100) / 100}`}</span>
        </div>
        <div class="funding ${funded ? "ok" : ""}" title="Pokrytí ceny z kasy"><span style="width:${fundPct}%"></span></div>
        ${o.cost > 0 ? `<div class="fallback-note">🛠 Když nebude dost bodů: <b>${esc(o.fallback.label)}</b>${o.fallback.description ? ` – ${esc(o.fallback.description)}` : ""}</div>` : ""}
      </div>`;
    })
    .join("");

  const byType = preview
    ? Object.entries(preview.pointsByType)
        .map(([k, v]) => `${INTERACTION_ICON[k] ?? ""} ${esc(k)} ${v}`)
        .join(" · ")
    : "";

  const previewBox = preview
    ? `<div class="preview ${preview.outcome}">
        <h4>🔮 Kdyby se kolo uzavřelo teď: ${preview.outcome === "funded" ? "✅ splněno" : "🛠 nouzové řešení"}</h4>
        <div>Vítěz <b>${esc(preview.winnerOptionId)}</b> → „${esc(preview.applied.label)}“</div>
        <div class="muted small">Kasa ${preview.balanceBefore} → ${preview.balanceAfter} ${esc(cur())}
          (cena ${preview.cost}, zaplaceno ${preview.spent}${preview.shortfall ? `, <b>chybí ${preview.shortfall}</b>` : ""})</div>
        <div class="muted small">Body nasbírané v kole: <b>${preview.roundPoints}</b>${byType ? ` (${byType})` : ""}</div>
      </div>`
    : "";

  const interactions = state.interactions
    .filter((i) => i.type !== "vote")
    .map((i) => `<button class="small ghost" data-interact="${esc(i.type)}" title="${esc(i.label)} – limit ${i.limit.max}× ${i.limit.scope === "round" ? "za kolo" : "celkem"}">${INTERACTION_ICON[i.type] ?? "•"} ${esc(i.label)} +${i.points}</button>`)
    .join("");

  el.innerHTML = `
    <p class="muted">Kolo <code>${esc(round.id)}</code> · rozhoduje o dílu ${round.forEpisode} · konec ${new Date(round.closesAt).toLocaleString("cs-CZ")}</p>
    <h3>${esc(round.question)}</h3>
    <p>${esc(round.context)}</p>
    ${options}
    <div class="row vote-form">
      <label>Přezdívka <input id="voter-id" placeholder="např. pepa-z-tribuny" value="${esc(localStorage.getItem("voterId") ?? "")}" /></label>
      <label>Posílení <input id="boost" type="number" min="0" max="${round.rules.maxBoostPerVote}" value="0" /></label>
      <span class="muted small">1 hlas zdarma + až ${round.rules.maxBoostPerVote} bodů z konta (jdou do kasy)</span>
    </div>
    <div class="row interactions"><span class="muted small">Podpoř kasu:</span> ${interactions}</div>
    ${previewBox}
    <p class="muted small">Kvórum: ${total}/${round.rules.quorumWeight} b. · remíza: ${esc(round.rules.tieBreak)}</p>
    <div class="row">
      <button class="ghost" id="btn-simulate">🎲 Simulovat 10 hlasů</button>
      <button class="gold" id="btn-close">🎬 Uzavřít kolo a vygenerovat další díl</button>
    </div>`;

  el.querySelectorAll("[data-vote]").forEach((btn) => {
    btn.onclick = () =>
      action(
        () =>
          api(`/api/rounds/${round.id}/votes`, {
            method: "POST",
            body: { voterId: currentUser(), optionId: btn.dataset.vote, boost: Number($("#boost").value || 0), sessionId },
          }),
        (r) => `Hlas pro ${r.vote.optionId} (váha ${r.vote.weight}). Konto: ${r.voter.points} b. Kasa: ${r.treasuryBalance}.${milestoneLines(r.reachedMilestones)}`,
      );
  });
  el.querySelectorAll("[data-interact]").forEach((btn) => {
    btn.onclick = () => {
      const type = btn.dataset.interact;
      const note = type === "comment" ? prompt("Tvůj komentář:") : undefined;
      if (type === "comment" && !note) return;
      action(
        () =>
          api(`/api/rounds/${round.id}/interactions`, {
            method: "POST",
            body: { userId: currentUser(), type, sessionId, note, requestId: crypto.randomUUID() },
          }),
        (r) => `+${r.contribution.points} do kasy (${r.treasuryBalance}).${milestoneLines(r.reachedMilestones)}`,
      );
    };
  });
  $("#btn-simulate").onclick = () =>
    action(() => api(`/api/rounds/${round.id}/simulate`, { method: "POST", body: { count: 10 } }), "Přidáno 10 hlasů.");
  $("#btn-close").onclick = closeAndGenerate;
}

function closeAndGenerate() {
  toast("Vyhodnocuji kolo a píšu díl… (s Claude to může trvat i několik minut)");
  action(
    () => api("/api/episodes/generate", { method: "POST", body: {} }),
    (r) => {
      selectedEpisodeId = r.episode?.id ?? selectedEpisodeId;
      const ev = r.evaluation;
      return (
        `${ev.outcome === "funded" ? "✅ Splněno" : "🛠 Nouzové řešení"}: ${ev.applied.label}\n` +
        `Kasa ${ev.balanceBefore} → ${ev.balanceAfter}.` +
        milestoneLines(r.reachedMilestones) +
        (r.episode ? `\n🎬 ${r.episode.id} „${r.episode.title}“` : "") +
        (r.episode?.generatedBy.note ? `\n⚠ ${r.episode.generatedBy.note}` : "")
      );
    },
  );
}

function renderEpisodeTabs() {
  const eps = state.episodes;
  if (!selectedEpisodeId && eps.length) selectedEpisodeId = eps.at(-1).id;
  $("#episode-tabs").innerHTML = eps
    .map((e) => `<button class="small ghost ${e.id === selectedEpisodeId ? "active" : ""}" data-ep="${esc(e.id)}">Díl ${e.episodeNumber}</button>`)
    .join("");
  $("#episode-tabs").querySelectorAll("[data-ep]").forEach((b) => {
    b.onclick = () => {
      selectedEpisodeId = b.dataset.ep;
      renderEpisodeTabs();
      renderEpisode();
    };
  });
}

async function renderEpisode() {
  const el = $("#episode");
  if (!selectedEpisodeId) {
    el.innerHTML = `<p class="muted">Zatím nebyl vygenerován žádný díl. Klikni na „Uzavřít kolo a vygenerovat další díl“.</p>`;
    return;
  }
  const ep = await api(`/api/episodes/${selectedEpisodeId}`);
  const gen = ep.generatedBy;
  const b = ep.basedOn;
  el.innerHTML = `
    <h3>Díl ${ep.episodeNumber}: ${esc(ep.title)}</h3>
    <p><i>${esc(ep.logline)}</i></p>
    <div class="episode-meta">
      <span class="badge">volba ${esc(b.winningOptionId)}: ${esc(b.winningLabel)}</span>
      <span class="badge">${b.outcome === "funded" ? "✅ splněno" : `🛠 nouzově: ${esc(b.appliedLabel)}`}</span>
      <span class="badge">${gen.mode === "claude" ? `✨ ${esc(gen.model ?? "Claude")}` : "🧩 šablona"}</span>
      <span class="badge">~${Math.round(ep.estimatedDurationSec)} s · ${ep.scenes.length} scén</span>
      <span class="badge">${PRODUCTION[ep.production.status] ?? ep.production.status}</span>
      ${ep.audio ? `<span class="badge">🎙 ${tc(ep.audio.totalDurationSeconds)}</span>` : ""}
      <button class="small ghost" id="btn-markdown">📄 Markdown</button>
    </div>
    ${gen.note ? `<p class="warning">⚠ ${esc(gen.note)}</p>` : ""}
    <p>${esc(ep.synopsis)}</p>
    ${await renderAudioPanel(ep)}
    ${await renderVideoPanel(ep)}
    ${await renderPublishPanel(ep)}
    ${ep.scenes.map(renderScene).join("")}
    <h4>Navazující hlasování</h4>
    <p><b>${esc(ep.nextVote.question)}</b></p>
    <ul>${ep.nextVote.options
      .map((o) => `<li><b>${esc(o.id)}</b>: ${esc(o.label)} (cena ${o.cost}) – ${esc(o.description)}${o.cost > 0 ? `<br /><span class="muted small">nouzově: ${esc(o.fallback.label)}</span>` : ""}</li>`)
      .join("")}</ul>
    ${ep.qa.warnings.length ? `<h4>QA upozornění</h4><ul>${ep.qa.warnings.map((w) => `<li class="warning">${esc(w)}</li>`).join("")}</ul>` : ""}
    ${ep.production.steps.length ? `<h4>Postprodukce</h4><ul>${ep.production.steps
      .map((s) => `<li>${esc(s.stage)} · ${esc(s.provider)} · ${esc(s.status)} – ${esc(s.note)}</li>`)
      .join("")}</ul>` : ""}`;
  $("#btn-markdown").onclick = () => openApi(`/api/episodes/${ep.id}/markdown`);
  bindPublishPanel(el, ep);
  const renderVideo = (preview) => {
    toast(preview ? `⚡ Renderuji rychlý náhled (${state.video.previewSeconds} s)…` : "🎬 Generuji vizuály a renderuji celé video – může to trvat několik minut…");
    action(
      () => api(`/api/episodes/${ep.id}/video`, { method: "POST", body: { preview } }),
      (r) => {
        const v = preview ? r.video.preview : r.video.full;
        return `🎬 ${preview ? "Náhled" : "Video"} hotové: ${tc(v.durationSeconds)} · ${v.width}×${v.height} · render ${v.elapsedSeconds} s`;
      },
    );
  };
  $("#btn-video-preview").onclick = () => renderVideo(true);
  $("#btn-video").onclick = () => renderVideo(false);
  $("#btn-audio").onclick = () => {
    toast(state.tts.silent ? "🎙 Generuji tiché zástupné klipy (mock)…" : "🎙 Namlouvám repliky – může to chvíli trvat…");
    action(
      () => api(`/api/episodes/${ep.id}/audio`, { method: "POST" }),
      (r) => `🎙 Audio hotové: ${tc(r.audio.totalDurationSeconds)} (${r.audio.lines} replik${r.audio.cachedLines ? `, ${r.audio.cachedLines} z cache` : ""}).`,
    );
  };
  el.querySelectorAll("[data-seek]").forEach((fig) => {
    fig.onclick = () => {
      const video = el.querySelector(".video-box video");
      if (!video) return;
      video.currentTime = Number(fig.dataset.seek);
      video.play().catch(() => {});
    };
  });
  el.querySelectorAll("[data-play]").forEach((btn) => {
    btn.onclick = () => {
      linePlayer.src = media(btn.dataset.play);
      linePlayer.play().catch((err) => toast(err.message, true));
    };
  });
}

/** Zvukové studio: stopáž vs. cíl, stav stop, přehrávače. */
async function renderAudioPanel(ep) {
  const provider = state.tts.silent ? "mock – tiché klipy" : esc(state.tts.provider);
  const head = `<div class="audio-head"><h4>🎙 Zvukové studio</h4><span class="badge">${provider}</span>
    <button class="small" id="btn-audio">🎙 ${ep.audio ? "Přegenerovat audio" : "Vygenerovat audio pro epizodu"}</button></div>`;
  const failed = ep.production.steps.find((s) => s.stage === "audio" && s.status === "failed");
  const failNote = failed ? `<p class="warning">⚠ Poslední pokus selhal: ${esc(failed.note)}</p>` : "";
  if (!ep.audio) return `<div class="audio-panel">${head}${failNote}<p class="muted">Audio zatím nevzniklo – repliky, stopáž ani časová osa.</p></div>`;

  const a = ep.audio;
  const manifest = await api(`/api/episodes/${ep.id}/audio-manifest`).catch(() => null);
  const pct = Math.min(100, Math.round((a.totalDurationSeconds / a.targetDurationSeconds) * 100));
  const t = manifest?.tracks;
  const tracks = [
    ["🗣 Repliky", `${a.lines} klipů${a.cachedLines ? ` (${a.cachedLines} z cache)` : ""}`, true],
    ["🎤 Vypravěč", a.narration.map((n) => (n.kind === "intro" ? "úvod" : "výzva k hlasování")).join(" + ") || "vypnuto", a.narration.length > 0],
    ["🎞 Stopy scén", `${ep.scenes.filter((s) => s.audioFilePath).length} × WAV`, ep.scenes.some((s) => s.audioFilePath)],
    ["💥 Zvukové efekty", t ? `${t.sfx.length} časových značek` : "–", false],
    ["🎵 Hudba", t ? `${t.music.length} značek, ducking ${manifest.ducking.gainDb} dB` : "–", false],
  ];
  return `<div class="audio-panel">${head}${failNote}
    <div class="audio-duration">
      <div><b>${tc(a.totalDurationSeconds)}</b> <span class="muted">/ cíl ${tc(a.targetDurationSeconds)} · ${pct} %</span></div>
      <div class="meter"><div style="width:${pct}%"></div></div>
    </div>
    ${a.fullMixPath ? `<audio controls preload="none" src="${media(a.fullMixPath)}"></audio>` : ""}
    <ul class="tracks">${tracks
      .map(([name, info, ready]) => `<li><span>${ready ? "✅" : "🕓"} ${name}</span><span class="muted small">${esc(info)}${ready ? "" : " – soubory zatím chybí"}</span></li>`)
      .join("")}</ul>
    <table class="audio-scenes"><thead><tr><th>Scéna</th><th>Začátek</th><th>Délka</th><th>Dialogová stopa</th></tr></thead><tbody>
      ${ep.scenes
        .map(
          (s) => `<tr><td>${s.sceneNumber}</td><td>${tc(s.startTimeSeconds)}</td><td>${(s.durationSeconds ?? 0).toFixed(1)} s</td>
            <td>${s.audioFilePath ? `<audio controls preload="none" src="${media(s.audioFilePath)}"></audio>` : "–"}</td></tr>`,
        )
        .join("")}
    </tbody></table>
    <p class="muted small">Pauza mezi replikami ${a.pauseBetweenLinesSec} s · ${a.sampleRate} Hz ·
      <a href="${media(a.manifestPath)}" target="_blank">audio-manifest.json</a></p>
    ${a.warnings.map((w) => `<p class="warning small">⚠ ${esc(w)}</p>`).join("")}
  </div>`;
}

const CAMERA = { static: "statická", "push-in": "nájezd", "pull-out": "odjezd", "pan-left": "posun ←", "pan-right": "posun →" };
const POSITION = { left: "vlevo", center: "uprostřed", right: "vpravo" };
const BOARD = { title: "titulní karta", decision: "rozhodnutí komunity", treasury: "kasa", milestone: "milník", vote: "hlasování" };

/** Vizuály a video: akce, přehrávač s titulky, storyboard, vizuální plán. */
async function renderVideoPanel(ep) {
  const r = state.video;
  const disabled = r.ok ? "" : `disabled title="${esc(r.detail)}"`;
  const head = `<div class="audio-head"><h4>🎬 Vizuály a video</h4><span class="badge">${r.ok ? esc(r.detail) : "render nedostupný"}</span>
    <span class="badge">obrázky: ${esc(r.images)}</span>
    <button class="small ghost" id="btn-video-preview" ${disabled}>⚡ Rychlý náhled (${r.previewSeconds} s)</button>
    <button class="small" id="btn-video" ${disabled}>🎬 Vygenerovat vizuály a vyrenderovat video</button></div>`;
  const failed = ep.production.steps.find((s) => s.stage === "render" && s.status === "failed");
  const notes = [
    r.ok ? "" : `<p class="warning small">⚠ ${esc(r.detail)}</p>`,
    failed ? `<p class="warning">⚠ Poslední render selhal: ${esc(failed.note)}</p>` : "",
  ].join("");
  if (!ep.audio) return `<div class="audio-panel">${head}${notes}<p class="muted">Video se řídí časovou osou audia – nejdřív vygeneruj audio (nebo klikni na render, audio se vyrobí samo).</p></div>`;

  const v = ep.video;
  // Náhledový obrázek přehrávače = snímek storyboardu na začátku vyrenderovaného úseku.
  const posterFor = (render) => {
    const frame = (v?.storyboard ?? []).filter((f) => f.startTimeSeconds <= (render.fromSeconds ?? 0) + 0.001).at(-1);
    return frame ? ` poster="${media(frame.path)}"` : "";
  };
  const player = (render, label) =>
    render
      ? `<div class="video-box"><div class="muted small">${label} · ${render.width}×${render.height} @ ${render.fps} fps · ${tc(render.durationSeconds)}${render.fromSeconds ? ` od ${tc(render.fromSeconds)}` : ""} · ${(render.sizeBytes / 1048576).toFixed(1)} MB · render ${render.elapsedSeconds} s · <a href="${media(render.path)}" download>stáhnout MP4</a></div>
        <video controls preload="metadata"${posterFor(render)} src="${media(render.path)}">${v.subtitlesVttPath && !render.fromSeconds ? `<track kind="subtitles" srclang="cs" label="Čeština" src="${media(v.subtitlesVttPath)}">` : ""}</video></div>`
      : "";
  const stats = v
    ? `<ul class="tracks">
        <li><span>🎞 Segmenty a stavy</span><span class="muted small">${v.segments} segmentů · ${v.states} vizuálních stavů · ${v.boards} tabulí</span></li>
        <li><span>🖼 Obrázky</span><span class="muted small">${v.assets.library}× knihovna · ${v.assets.generated}× vygenerováno · ${v.assets.placeholder}× zástupný</span></li>
        <li><span>💬 Titulky</span><span class="muted small">${v.subtitles} titulků${v.subtitlesPath ? ` · <a href="${media(v.subtitlesPath)}" target="_blank">SRT</a>` : ""}</span></li>
      </ul>`
    : state.video?.ok
      ? `<p class="muted">Video zatím nevzniklo. Začni rychlým náhledem – ověří kompozici, titulky a časování za pár sekund.</p>`
      : "";
  const storyboard = v?.storyboard.length
    ? `<div class="storyboard">${v.storyboard
        .map((s) => `<figure data-seek="${s.startTimeSeconds}"><img loading="lazy" src="${media(s.path)}" alt="${esc(s.label)}" /><figcaption>${tc(s.startTimeSeconds)} · ${esc(s.label)}</figcaption></figure>`)
        .join("")}</div>`
    : "";
  const plan = await api(`/api/episodes/${ep.id}/visual-plan`).catch(() => null);
  const planTable = plan
    ? `<details class="plan"><summary>Vizuální plán: ${plan.segments.length} segmentů (kamera, postavy, tabule)</summary>
        <table class="audio-scenes"><thead><tr><th>Segment</th><th>Čas</th><th>Kamera</th><th>Na scéně (🗣 mluví)</th><th>Tabule</th></tr></thead><tbody>
        ${plan.segments
          .map((s) => {
            const who = [...new Map(s.states.flatMap((st) => st.characters).map((c) => [c.characterId, c])).values()]
              .map((c) => `${esc(c.name)} <span class="muted">(${POSITION[c.position]})</span>`)
              .join(", ");
            const speakers = [...new Set(s.states.filter((st) => st.speakerId).map((st) => st.characters.find((c) => c.speaking)?.name))].filter(Boolean);
            return `<tr><td>${esc(s.label)}</td><td>${tc(s.startTimeSeconds)}–${tc(s.endTimeSeconds)}</td><td>${CAMERA[s.camera.type] ?? s.camera.type}</td>
              <td>${who || "–"}${speakers.length ? `<br /><span class="muted small">🗣 ${speakers.map(esc).join(", ")}</span>` : ""}</td>
              <td>${s.boards.map((b) => BOARD[b.kind] ?? b.kind).join(", ") || "–"}</td></tr>`;
          })
          .join("")}
        </tbody></table></details>`
    : "";
  const warnings = v?.warnings.length
    ? `<details class="plan"><summary>⚠ Upozornění (${v.warnings.length})</summary>${v.warnings.map((w) => `<p class="warning small">${esc(w)}</p>`).join("")}</details>`
    : "";
  return `<div class="audio-panel video-panel">${head}${notes}${player(v?.full, "Celý díl")}${player(v?.preview, "Rychlý náhled")}${stats}${storyboard}${planTable}${warnings}</div>`;
}

// ── Pipeline a publikace (krok 5) ───────────────────────────────────────────

const runOf = (episodeId) => state.pipeline.runs.find((r) => r.episodeId === episodeId);
const stepper = (view) =>
  `<ol class="stepper">${view.steps
    .map((s) => `<li class="st-${s.status}" title="${esc(s.label)}${s.note ? ` – ${esc(s.note)}` : ""}${s.attempts > 1 ? ` (${s.attempts}× pokus)` : ""}"><span>${STEP_ICON[s.status]}</span>${esc(s.label)}</li>`)
    .join("")}</ol>`;
const runReportText = (r) =>
  [
    `Pipeline (${r.mode === "dry-run" ? "dry-run" : "živě"}) – ${r.ok ? "OK" : "s chybou"}`,
    r.closed ? `🗳 Uzavřeno kolo → ${r.closed.episodeId}` : "",
    ...r.episodes.map((e) => {
      const did = e.steps.filter((s) => s.action !== "skipped").map((s) => `${STEP_ICON[s.action === "done" ? "done" : s.action === "waiting" ? "waiting" : s.action === "failed" || s.action === "blocked" ? "failed" : "pending"]} ${s.step}`);
      return `${e.episodeId}: ${did.join(", ") || "nic k práci"}${e.error ? `\n⚠ ${e.error}` : ""}`;
    }),
    r.episodes.length ? "" : "Nic k práci.",
  ]
    .filter(Boolean)
    .join("\n");

function runPipeline(body = {}) {
  toast("▶ Pipeline běží: audio → video → balíček (render může trvat několik minut)…");
  action(() => api("/api/pipeline/run", { method: "POST", body }), runReportText);
}

function renderPipeline() {
  const p = state.pipeline;
  const live = p.mode === "live";
  $("#pipeline-head").innerHTML = `
    <span class="badge ${live ? "live" : "dry"}" title="${live ? "Publikace nahrává na platformu (DRY_RUN=false)" : "DRY_RUN=true – připraví balíček a účtenku, nic nenahraje"}">${live ? "🔴 ŽIVĚ" : "🧪 DRY-RUN"}</span>
    <span class="badge" title="${esc(p.publisher.detail)}">publisher: ${esc(p.publisher.name)}${p.publisher.ok ? "" : " ⚠"}</span>
    <span class="badge">${p.requireApproval || live ? "schválení povinné" : "bez schvalování"}</span>
    <button class="small" id="btn-pipeline-run" title="Uzavře kolo po termínu a posune díly: audio → video → balíček → schválení → publikace">▶ Spustit pipeline</button>`;
  const rows = p.runs
    .map(
      (v) => `<tr class="${v.stage === "failed" ? "row-failed" : ""}">
        <td>${v.episodeId ? `<a href="#" data-goto="${esc(v.episodeId)}">${esc(v.episodeId)}</a>` : `díl ${v.episodeNumber}`}</td>
        <td><b>${esc(v.stageLabel)}</b>${v.failure ? `<br /><span class="warning small">❌ ${esc(v.failure.step)}: ${esc(v.failure.reason)}</span>` : ""}</td>
        <td>${stepper(v)}</td>
        <td class="small muted">${esc(v.nextAction)}</td>
      </tr>`,
    )
    .join("");
  $("#pipeline").innerHTML = `
    ${live && !p.publisher.ok ? `<p class="warning small">⚠ ${esc(p.publisher.detail)}</p>` : ""}
    <table class="pipeline-table"><thead><tr><th>Díl</th><th>Fáze</th><th>Kroky</th><th>Další krok</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="muted small">Automaticky: <code>npm run run-pipeline</code> (cron / GitHub Actions)${p.autoRunSec ? ` · plánovač serveru každých ${p.autoRunSec} s` : ""} · hotové kroky se přeskočí, selhaný se zopakuje (automaticky max ${p.maxAttempts}×).</p>`;
  $("#btn-pipeline-run").onclick = () => runPipeline({});
  $("#pipeline").querySelectorAll("[data-goto]").forEach((a) => {
    a.onclick = (e) => {
      e.preventDefault();
      selectedEpisodeId = a.dataset.goto;
      renderEpisodeTabs();
      renderEpisode().then(() => $("#publish-panel")?.scrollIntoView({ behavior: "smooth" }));
    };
  });
}

/** Publikace dílu: stav běhu, akce, náhled balíčku (metadata, kapitoly, klipy, kvalita). */
async function renderPublishPanel(ep) {
  const view = runOf(ep.id);
  if (!view) return "";
  const info = await api(`/api/episodes/${ep.id}/package`).catch(() => null);
  const pkg = info?.package ?? null;
  const content = pkg ?? info?.preview ?? null;
  const live = state.pipeline.mode === "live";
  const step = (id) => view.steps.find((s) => s.step === id);
  const can = {
    pkg: Boolean(ep.video?.full),
    approve: step("package").done && !step("publish").done,
    publish: step("approval").done,
  };
  const buttons = `
    <button class="small ghost" id="btn-pub-run" title="run-pipeline jen pro tento díl: doplní chybějící kroky a zastaví se u schválení">▶ Pipeline pro díl</button>
    <button class="small ghost" id="btn-pub-package" ${can.pkg ? "" : 'disabled title="Nejdřív je potřeba vyrenderované celé video."'}>📦 ${pkg ? "Připravit balíček znovu" : "Připravit balíček"}</button>
    <button class="small" id="btn-pub-approve" ${can.approve ? "" : 'disabled title="Schvaluje se aktuální publikační balíček."'}>👍 Schválit k publikaci</button>
    <button class="small ghost" id="btn-pub-reject" ${can.approve ? "" : "disabled"}>👎 Zamítnout</button>
    <button class="small ${live ? "danger" : ""}" id="btn-pub-publish" ${can.publish ? "" : 'disabled title="Publikovat lze až schválený balíček."'}>🚀 ${live ? `Publikovat (${esc(state.pipeline.publisher.name)})` : "Publikovat (dry-run)"}</button>
    ${live && can.publish ? `<button class="small ghost" id="btn-pub-dry">🧪 Zkusit nanečisto</button>` : ""}
    ${view.failure ? `<button class="small" id="btn-pub-retry">🔁 Zopakovat krok „${esc(view.failure.step)}“</button>` : ""}`;

  const notes = [
    view.failure ? `<p class="warning">❌ Selhal krok <b>${esc(view.failure.step)}</b> (${view.failure.attempt}. pokus): ${esc(view.failure.reason)}</p>` : "",
    view.approval ? `<p class="small">${view.approval.status === "approved" ? "👍 Schválil" : "👎 Zamítl"} ${esc(view.approval.by)}${view.approval.note ? `: „${esc(view.approval.note)}“` : ""}${view.approval.valid ? "" : ' <span class="muted">(pro starší verzi balíčku – neplatí)</span>'}</p>` : "",
    view.publication
      ? `<p class="small">🚀 ${view.publication.dryRun ? "Dry-run publikace" : "Zveřejněno"} (${esc(view.publication.publisher)}): ${
          view.publication.url ? `<a href="${esc(view.publication.url)}" target="_blank" rel="noopener">${esc(view.publication.url)}</a>` : view.publication.receiptPath ? `<a href="${media(view.publication.receiptPath)}" target="_blank">účtenka</a>` : ""
        }${view.publication.valid ? "" : ' <span class="muted">(neplatí pro aktuální režim/balíček)</span>'}</p>`
      : "",
    info && !info.prepared ? `<p class="muted small">Náhled spočítaný z dat (balíček zatím nevznikl${ep.audio ? "" : ", časy jsou odhad bez audia"}).</p>` : "",
    info?.prepared && !info.fresh ? `<p class="warning small">⚠ Balíček je ze starší verze dílu (nové audio/video) – připrav ho znovu.</p>` : "",
  ].join("");

  let body = "";
  if (content) {
    const m = content.metadata;
    const chapters = content.chapters;
    const clipRows = content.clips
      .map(
        (c) => `<li><button class="small ghost" data-seek-video="${c.startTimeSeconds}">▶ ${tc(c.startTimeSeconds)}</button> <b>${esc(c.title)}</b> · ${c.durationSeconds.toFixed(1)} s · skóre ${c.score.toFixed(2)}
          ${c.quote && !c.title.includes(c.quote.text) ? `<br /><span class="muted small">„${esc(c.quote.text)}“ – ${esc(c.quote.speaker)}</span>` : ""}${c.reasons.length ? `<br /><span class="muted small">${c.reasons.map(esc).join(" · ")}</span>` : ""}
          ${c.file ? ` · <a href="${media(c.file)}" target="_blank">MP4</a>` : ""}</li>`,
      )
      .join("");
    const quality = pkg
      ? `<details class="plan" ${pkg.quality.status === "pass" ? "" : "open"}><summary>${QUALITY_ICON[pkg.quality.status]} Kontrola kvality: ${pkg.quality.status.toUpperCase()}${pkg.quality.liveReady ? " – připraveno naostro" : " – naostro zatím ne"}</summary>
          <ul class="quality">${pkg.quality.checks.map((c) => `<li>${QUALITY_ICON[c.status]} <b>${esc(c.label)}</b> – ${esc(c.detail)}${c.blocksLive && c.status !== "pass" ? ' <span class="badge live">blokuje živou publikaci</span>' : ""}</li>`).join("")}</ul></details>`
      : "";
    body = `
      <div class="pub-grid ${pkg?.files.thumbnail ? "" : "no-thumb"}">
        ${pkg?.files.thumbnail ? `<img class="thumb" src="${media(pkg.files.thumbnail)}" alt="Náhledový obrázek" />` : ""}
        <div>
          <div class="muted small">Název (${m.title.length}/100)</div>
          <div class="pub-title">${esc(m.title)}</div>
          ${m.titleVariants.length > 1 ? `<div class="muted small">Varianty: ${m.titleVariants.slice(1).map(esc).join(" · ")}</div>` : ""}
          <div class="tags">${m.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>
        </div>
      </div>
      <h5>⏱ Kapitoly${chapters.valid ? "" : ' <span class="warning small">(YouTube je nezobrazí – potřebuje ≥ 3 kapitoly po ≥ 10 s)</span>'}</h5>
      <ol class="chapters">${chapters.chapters.map((c) => `<li><button class="small ghost" data-seek-video="${c.startTimeSeconds}">${esc(c.timestamp)}</button> ${esc(c.title)} <span class="muted small">${c.durationSeconds.toFixed(0)} s</span></li>`).join("")}</ol>
      <h5>✂ Klipy (Shorts / Reels)</h5>
      <ul class="clips">${clipRows || '<li class="muted">Žádný vhodný úsek.</li>'}</ul>
      ${quality}
      <details class="plan"><summary>📝 Popis videa (${m.description.length}/5000 znaků)</summary><pre class="desc">${esc(m.description)}</pre></details>
      <details class="plan"><summary>📣 Texty pro sociální sítě</summary>
        <h5>Krátký post (${m.social.short.length}/280)</h5><pre class="desc">${esc(m.social.short)}</pre>
        <h5>Instagram / TikTok / Shorts</h5><pre class="desc">${esc(m.social.caption)}</pre>
        <h5>Komunita</h5><pre class="desc">${esc(m.social.community)}</pre></details>
      ${pkg ? `<p class="muted small">Balíček ${esc(pkg.fingerprint)} · ${esc(pkg.files.dir)} · <a href="${media(pkg.files.review)}" target="_blank">review.md</a> · <a href="${media(`${pkg.files.dir}/package.json`)}" target="_blank">package.json</a></p>` : ""}
      ${m.warnings.length ? m.warnings.map((w) => `<p class="warning small">⚠ ${esc(w)}</p>`).join("") : ""}`;
  }
  return `<div class="audio-panel publish-panel" id="publish-panel">
    <div class="audio-head"><h4>📤 Publikace</h4><span class="badge ${live ? "live" : "dry"}">${live ? "🔴 ŽIVĚ" : "🧪 DRY-RUN"}</span><span class="badge">${esc(view.stageLabel)}</span></div>
    ${stepper(view)}
    <div class="row wrap">${buttons}</div>
    <p class="muted small">➜ ${esc(view.nextAction)}</p>
    ${notes}${body}</div>`;
}

function bindPublishPanel(el, ep) {
  const on = (id, fn) => {
    const b = el.querySelector(id);
    if (b) b.onclick = fn;
  };
  on("#btn-pub-run", () => runPipeline({ episodeId: ep.id }));
  on("#btn-pub-package", () => {
    toast("📦 Připravuji balíček: metadata, kapitoly, klipy, náhledový obrázek, kontrola kvality…");
    action(
      () => api(`/api/episodes/${ep.id}/package`, { method: "POST" }),
      (r) => `📦 Balíček hotový: ${r.chapters.chapters.length} kapitol, ${r.clips.length} klipů, kvalita ${r.quality.status}.`,
    );
  });
  on("#btn-pub-approve", () => {
    const by = prompt("Kdo schvaluje? (zapíše se do historie)", localStorage.getItem("editor") ?? "redakce");
    if (by === null) return;
    localStorage.setItem("editor", by);
    action(() => api(`/api/episodes/${ep.id}/approve`, { method: "POST", body: { by } }), "👍 Schváleno k publikaci.");
  });
  on("#btn-pub-reject", () => {
    const note = prompt("Proč zamítnout? Co opravit?");
    if (!note) return;
    action(() => api(`/api/episodes/${ep.id}/reject`, { method: "POST", body: { by: localStorage.getItem("editor") ?? "redakce", note } }), "👎 Zamítnuto.");
  });
  const publish = (dryRun) => {
    if (state.pipeline.mode === "live" && !dryRun && !confirm(`Opravdu nahrát ${ep.id} na ${state.pipeline.publisher.name}?`)) return;
    action(
      () => api(`/api/episodes/${ep.id}/publish`, { method: "POST", body: dryRun ? { dryRun: true } : {} }),
      (r) => (r.publication.url ? `🚀 Zveřejněno: ${r.publication.url}` : `🧪 Dry-run hotový – nic se nenahrálo. Účtenka: ${r.publication.receiptPath}`),
    );
  };
  on("#btn-pub-publish", () => publish(false));
  on("#btn-pub-dry", () => publish(true));
  on("#btn-pub-retry", () => {
    toast("🔁 Opakuji selhaný krok…");
    action(() => api(`/api/episodes/${ep.id}/retry`, { method: "POST" }), runReportText);
  });
  el.querySelectorAll("[data-seek-video]").forEach((b) => {
    b.onclick = () => {
      const video = el.querySelector(".video-box video");
      if (!video) return toast("Video zatím není vyrenderované.", true);
      video.currentTime = Number(b.dataset.seekVideo);
      video.scrollIntoView({ behavior: "smooth", block: "center" });
      video.play().catch(() => {});
    };
  });
}

function renderScene(scene) {
  return `<div class="scene">
    <h3>Scéna ${scene.sceneNumber} · ${esc(locationName(scene.locationId))} · ${TIME_OF_DAY[scene.timeOfDay] ?? esc(scene.timeOfDay)}
      ${scene.startTimeSeconds !== undefined ? `<span class="timecode">${tc(scene.startTimeSeconds)} · ${scene.durationSeconds.toFixed(1)} s</span>` : ""}</h3>
    <p class="muted">${esc(scene.summary)}</p>
    ${scene.shots
      .map(
        (shot) => `<div class="shot">
        <div class="shot-head">${scene.sceneNumber}.${shot.shotNumber} · ${esc(shot.shotType)} · ${
          shot.startTimeSeconds !== undefined ? `⏱ ${tc(shot.startTimeSeconds)}–${tc(shot.endTimeSeconds)}` : `${shot.durationSec}s`
        }
          ${shot.characters.length ? ` · ${shot.characters.map((id) => esc(characterName(id))).join(", ")}` : ""}</div>
        <div>${esc(shot.action)}</div>
        ${shot.dialogue
          .map((d) => `<div class="line">${d.audioFilePath ? `<button class="play" title="Přehrát (${d.durationSeconds.toFixed(2)} s)" data-play="${esc(d.audioFilePath)}">▶</button>` : ""}<span class="who">${esc(characterName(d.characterId))}:</span> ${esc(d.text)}
            <span class="how">(${esc(d.emotion)}; ${esc(d.delivery)})</span></div>`)
          .join("")}
        <div class="notes">🔊 ${esc(shot.soundNotes)}<br />🎨 ${esc(shot.visualNotes)}</div>
      </div>`,
      )
      .join("")}
  </div>`;
}

function renderCharacters() {
  $("#characters").innerHTML = state.characters
    .map(
      (c) => `<div class="character" style="--c:${esc(c.visual.palette[0] ?? "")}">
        <h4>${esc(c.name)}${c.nickname ? ` „${esc(c.nickname)}“` : ""}</h4>
        <div class="role">${esc(c.role)} · ${esc(c.status)}${c.canSpeak ? "" : " · nemluví"}</div>
        <p>${esc(c.description)}</p>
        <div class="tags">${c.personality.map((p) => `<span class="tag">${esc(p)}</span>`).join("")}</div>
        ${c.catchphrases[0] ? `<p><i>„${esc(c.catchphrases[0])}“</i></p>` : ""}
      </div>`,
    )
    .join("");
}

async function refresh() {
  // Zachovat rozepsanou přezdívku/posílení přes překreslení.
  const typedUser = $("#voter-id")?.value;
  state = await api("/api/state");
  renderHeader();
  renderTreasury();
  renderRound();
  renderCountdown();
  if (typedUser) $("#voter-id") && ($("#voter-id").value = typedUser);
  renderPipeline();
  renderEpisodeTabs();
  renderCharacters();
  await renderEpisode();
}

$("#btn-reset").onclick = () => {
  if (!confirm("Opravdu obnovit všechna data ze seed souborů? Vygenerované díly budou smazány.")) return;
  selectedEpisodeId = null;
  action(() => api("/api/reset", { method: "POST" }), "Data obnovena.");
};

setInterval(renderCountdown, 1000);
// Průběžné výsledky: obnova stavu každých 15 s (když uživatel zrovna nepíše).
setInterval(() => {
  if (document.activeElement?.tagName !== "INPUT") refresh().catch(() => {});
}, 15000);

refresh().catch((err) => toast(err.message, true));
