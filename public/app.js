// Dashboard HC Offside – čistý JavaScript bez buildu. Mluví s JSON API serveru (/api/*).

const $ = (sel) => document.querySelector(sel);
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const TIME_OF_DAY = { morning: "ráno", day: "den", evening: "večer", night: "noc" };
const METHOD = { majority: "většinou", tie_break: "remíza → pravidlo", fallback_quorum: "nouzové řešení (kvórum)" };
const PRODUCTION = { script_only: "jen scénář", prepared: "podklady připraveny", produced: "video hotové", published: "zveřejněno", failed: "chyba" };

let state = null;
let selectedEpisodeId = null;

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

function toast(message, isError = false) {
  const el = $("#toast");
  el.textContent = message;
  el.className = `toast show${isError ? " error" : ""}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.className = "toast"), isError ? 7000 : 3500);
}

/** Spustí akci s vypnutými tlačítky a následným obnovením stavu. */
async function action(fn, successMessage) {
  document.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    const result = await fn();
    const msg = typeof successMessage === "function" ? successMessage(result) : successMessage;
    if (msg) toast(msg);
    await refresh();
  } catch (err) {
    toast(err.message, true);
  } finally {
    document.querySelectorAll("button").forEach((b) => (b.disabled = false));
  }
}

const characterName = (id) => {
  const c = state.characters.find((x) => x.id === id);
  return c ? (c.nickname ?? c.name) : id;
};
const locationName = (id) => state.world.locations.find((l) => l.id === id)?.name ?? id;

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
  const cur = world.treasury.currency;
  $("#treasury-balance").textContent = `${world.treasury.balance} ${cur}`;
  $("#milestones").innerHTML = world.milestones
    .map((m) => {
      const pct = Math.min(100, Math.round((world.treasury.balance / m.threshold) * 100));
      return `<li class="milestone ${m.reached ? "reached" : ""}" title="${esc(m.description)}">
        <div class="row-between"><span>${m.reached ? "✅" : "⬜"} ${esc(m.title)}</span><small>${m.threshold} ${esc(cur)}</small></div>
        <div class="progress"><span style="width:${m.reached ? 100 : pct}%"></span></div>
      </li>`;
    })
    .join("");

  const flags = Object.entries(world.flags);
  $("#flags").innerHTML = flags.length
    ? flags.map(([k, v]) => `<li>${esc(k)} = <b>${esc(v)}</b></li>`).join("")
    : `<li class="muted">žádné</li>`;

  $("#history").innerHTML = world.decisionHistory.length
    ? world.decisionHistory
        .map((d) => `<li><b>Díl ${d.episode}:</b> ${esc(d.winningOptionId)} – ${esc(d.winningLabel)} <span class="muted">(${METHOD[d.method] ?? d.method}, ${d.totalWeight} b.)</span></li>`)
        .join("")
    : `<li class="muted">Zatím žádné rozhodnutí.</li>`;

  $("#voters").innerHTML = state.topVoters.length
    ? state.topVoters.map((v) => `<li>${esc(v.displayName)} – ${v.points} b. <span class="muted">(${v.votesCast}× hlasoval/a)</span></li>`).join("")
    : `<li class="muted">Zatím nikdo.</li>`;
}

function renderRound() {
  const round = state.activeRound;
  const el = $("#round");
  if (!round) {
    el.innerHTML = `<p class="muted">Žádné otevřené hlasování.</p>
      <div class="row"><button class="gold" id="btn-generate">🎬 Vygenerovat další díl</button></div>`;
    $("#btn-generate").onclick = generateEpisode;
    return;
  }
  const total = round.liveTally.reduce((s, t) => s + t.weight, 0);
  const cur = state.world.treasury.currency;
  el.innerHTML = `
    <p class="muted">Kolo <code>${esc(round.id)}</code> · rozhoduje o dílu ${round.forEpisode}</p>
    <h3>${esc(round.question)}</h3>
    <p>${esc(round.context)}</p>
    ${round.options
      .map((o) => {
        const t = round.liveTally.find((x) => x.optionId === o.id) ?? { weight: 0, votes: 0 };
        const pct = total ? Math.round((t.weight / total) * 100) : 0;
        const d = o.effects.treasuryDelta;
        return `<div class="option">
          <div class="option-head">
            <div><span class="option-id">${esc(o.id)}</span><b>${esc(o.label)}</b></div>
            <button class="small" data-vote="${esc(o.id)}">Hlasovat ${esc(o.id)}</button>
          </div>
          <div>${esc(o.description)}</div>
          <div class="bar"><span style="width:${pct}%"></span></div>
          <div class="row-between effects">
            <span>${t.weight} b. · ${t.votes} hlasů · ${pct} %</span>
            <span>kasa ${d >= 0 ? "+" : ""}${d} ${esc(cur)}${o.id === round.rules.fallbackOptionId ? " · nouzová volba" : ""}</span>
          </div>
        </div>`;
      })
      .join("")}
    <div class="row vote-form">
      <label>Přezdívka <input id="voter-id" placeholder="např. pepa-z-tribuny" value="${esc(localStorage.getItem("voterId") ?? "")}" /></label>
      <label>Posílení <input id="boost" type="number" min="0" max="${round.rules.maxBoostPerVote}" value="0" /></label>
      <span class="muted">1 hlas zdarma + až ${round.rules.maxBoostPerVote} bodů navíc (body jdou do kasy)</span>
    </div>
    <p class="muted">Kvórum: ${total}/${round.rules.quorumWeight} b. · remíza: ${esc(round.rules.tieBreak)} · nouzová volba: ${esc(round.rules.fallbackOptionId)}</p>
    <div class="row">
      <button class="ghost" id="btn-simulate">🎲 Simulovat 10 hlasů</button>
      <button class="ghost" id="btn-close">🔒 Uzavřít kolo</button>
      <button class="gold" id="btn-generate">🎬 Uzavřít a vygenerovat díl</button>
    </div>`;

  el.querySelectorAll("[data-vote]").forEach((btn) => {
    btn.onclick = () => {
      const voterId = $("#voter-id").value.trim();
      if (!voterId) return toast("Vyplň přezdívku.", true);
      localStorage.setItem("voterId", voterId);
      const boost = Number($("#boost").value || 0);
      action(
        () => api(`/api/rounds/${round.id}/votes`, { method: "POST", body: { voterId, optionId: btn.dataset.vote, boost } }),
        (r) => `Hlas pro ${r.vote.optionId} (váha ${r.vote.weight}). Zůstatek bodů: ${r.voter.points}.` +
          r.reachedMilestones.map((m) => `\n🏆 ${m.title}`).join(""),
      );
    };
  });
  $("#btn-simulate").onclick = () =>
    action(() => api(`/api/rounds/${round.id}/simulate`, { method: "POST", body: { count: 10 } }), "Přidáno 10 hlasů.");
  $("#btn-close").onclick = () =>
    action(() => api(`/api/rounds/${round.id}/close`, { method: "POST" }), (r) =>
      `Kolo uzavřeno: ${r.round.result.note}` + r.reachedMilestones.map((m) => `\n🏆 ${m.title}`).join(""));
  $("#btn-generate").onclick = generateEpisode;
}

function generateEpisode() {
  toast("Generuji díl… (s Claude to může trvat i několik minut)");
  action(
    () => api("/api/episodes/generate", { method: "POST", body: {} }),
    (r) => {
      selectedEpisodeId = r.episode.id;
      return `Hotovo: ${r.episode.id} „${r.episode.title}“` + (r.episode.generatedBy.note ? `\n⚠ ${r.episode.generatedBy.note}` : "");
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
    el.innerHTML = `<p class="muted">Zatím nebyl vygenerován žádný díl. Uzavři hlasování a klikni na „Vygenerovat díl“.</p>`;
    return;
  }
  const ep = await api(`/api/episodes/${selectedEpisodeId}`);
  const gen = ep.generatedBy;
  el.innerHTML = `
    <h3>Díl ${ep.episodeNumber}: ${esc(ep.title)}</h3>
    <p><i>${esc(ep.logline)}</i></p>
    <div class="episode-meta">
      <span class="badge">volba ${esc(ep.basedOn.winningOptionId)}: ${esc(ep.basedOn.winningLabel)}</span>
      <span class="badge">${gen.mode === "claude" ? `✨ ${esc(gen.model ?? "Claude")}` : "🧩 šablona"}</span>
      <span class="badge">~${Math.round(ep.estimatedDurationSec)} s · ${ep.scenes.length} scén</span>
      <span class="badge">${PRODUCTION[ep.production.status] ?? ep.production.status}</span>
      <button class="small ghost" id="btn-produce">⚙️ Postprodukce (stuby)</button>
      <a class="badge" href="/api/episodes/${esc(ep.id)}/markdown" target="_blank">Markdown</a>
    </div>
    ${gen.note ? `<p class="warning">⚠ ${esc(gen.note)}</p>` : ""}
    <p>${esc(ep.synopsis)}</p>
    ${ep.scenes.map(renderScene).join("")}
    <h4>Navazující hlasování</h4>
    <p><b>${esc(ep.nextVote.question)}</b></p>
    <ul>${ep.nextVote.options.map((o) => `<li><b>${esc(o.id)}</b>: ${esc(o.label)} – ${esc(o.description)}</li>`).join("")}</ul>
    ${ep.qa.warnings.length ? `<h4>QA upozornění</h4><ul>${ep.qa.warnings.map((w) => `<li class="warning">${esc(w)}</li>`).join("")}</ul>` : ""}
    ${ep.production.steps.length ? `<h4>Postprodukce</h4><ul>${ep.production.steps
      .map((s) => `<li>${esc(s.stage)} · ${esc(s.provider)} · ${esc(s.status)} – ${esc(s.note)}</li>`)
      .join("")}</ul>` : ""}`;
  $("#btn-produce").onclick = () =>
    action(() => api(`/api/episodes/${ep.id}/produce`, { method: "POST" }), (r) => `Postprodukce: ${PRODUCTION[r.production.status]}`);
}

function renderScene(scene) {
  return `<div class="scene">
    <h3>Scéna ${scene.sceneNumber} · ${esc(locationName(scene.locationId))} · ${TIME_OF_DAY[scene.timeOfDay] ?? esc(scene.timeOfDay)}</h3>
    <p class="muted">${esc(scene.summary)}</p>
    ${scene.shots
      .map(
        (shot) => `<div class="shot">
        <div class="shot-head">${scene.sceneNumber}.${shot.shotNumber} · ${esc(shot.shotType)} · ${shot.durationSec}s
          ${shot.characters.length ? ` · ${shot.characters.map((id) => esc(characterName(id))).join(", ")}` : ""}</div>
        <div>${esc(shot.action)}</div>
        ${shot.dialogue
          .map((d) => `<div class="line"><span class="who">${esc(characterName(d.characterId))}:</span> ${esc(d.text)}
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
  state = await api("/api/state");
  renderHeader();
  renderTreasury();
  renderRound();
  renderEpisodeTabs();
  renderCharacters();
  await renderEpisode();
}

$("#btn-reset").onclick = () => {
  if (!confirm("Opravdu obnovit všechna data ze seed souborů? Vygenerované díly budou smazány.")) return;
  selectedEpisodeId = null;
  action(() => api("/api/reset", { method: "POST" }), "Data obnovena.");
};

refresh().catch((err) => toast(err.message, true));
