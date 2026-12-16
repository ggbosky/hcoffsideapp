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

// ── Záložky (hlavní sekce + podzáložky detailu dílu) ─────────────────────────
const TABS = ["studio", "hlasovani", "dily", "vyroba", "vice"];
const MORE = ["komunita", "klub", "provoz"];
const EP_SUBS = ["prehled", "scenar", "zvuk", "video", "publikace"];
let moreSub = localStorage.getItem("moreSub") ?? "komunita";
if (!MORE.includes(moreSub)) moreSub = "komunita";
// Staré odkazy (#komunita, #klub, #provoz) vedou do „Další“.
const hashTab = location.hash.slice(1);
if (MORE.includes(hashTab)) moreSub = hashTab;
let activeTab = MORE.includes(hashTab) ? "vice" : (TABS.find((t) => t === hashTab) ?? localStorage.getItem("tab") ?? "studio");
if (!TABS.includes(activeTab)) activeTab = "studio";
let epSub = localStorage.getItem("epSub") ?? "prehled";
if (!EP_SUBS.includes(epSub)) epSub = "prehled";

function showTab(name) {
  if (MORE.includes(name)) {
    moreSub = name;
    name = "vice";
  }
  activeTab = TABS.includes(name) ? name : "studio";
  localStorage.setItem("tab", activeTab);
  history.replaceState(null, "", `#${activeTab}`);
  document.querySelectorAll(".tabs [data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === activeTab)));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.dataset.panel === activeTab));
  showMore(moreSub);
}

function showMore(name) {
  moreSub = MORE.includes(name) ? name : "komunita";
  localStorage.setItem("moreSub", moreSub);
  document.querySelectorAll(".more-tabs [data-more]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.more === moreSub)));
  document.querySelectorAll(".more-sub").forEach((p) => p.classList.toggle("active", p.dataset.morePanel === moreSub));
}
document.querySelectorAll(".more-tabs [data-more]").forEach((b) => (b.onclick = () => showMore(b.dataset.more)));

function showEpSub(name) {
  epSub = EP_SUBS.includes(name) ? name : "prehled";
  localStorage.setItem("epSub", epSub);
  document.querySelectorAll(".subtabs [data-sub]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.sub === epSub)));
  document.querySelectorAll(".ep-sub").forEach((p) => p.classList.toggle("active", p.dataset.subpanel === epSub));
}

/** Otevře díl v záložce Díly (volitelně na konkrétní podzáložce). */
function openEpisode(id, sub) {
  selectedEpisodeId = id;
  if (sub) epSub = sub;
  showTab("dily");
  renderEpisodeTabs();
  return renderEpisode();
}

document.querySelectorAll(".tabs [data-tab]").forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
window.addEventListener("hashchange", () => {
  const t = location.hash.slice(1);
  if ((TABS.includes(t) || MORE.includes(t)) && t !== activeTab) showTab(t);
});
showTab(activeTab);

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
  const { world, generator, environment: env } = state;
  const envBadge = $("#env-badge");
  envBadge.textContent = `🌍 ${env.label} (${env.name})`;
  envBadge.className = `badge env-badge env-${env.name}`;
  envBadge.title = [
    env.paidApis ? "placená API povolena" : "bez placených API (šablona, mock hlasy, knihovna obrázků)",
    env.allowLivePublish ? "živá publikace povolena" : "jen dry-run publikace",
    ...env.notes,
  ].join(" · ");
  $("#series-title").textContent = world.series.title;
  $("#series-logline").textContent = world.series.logline;
  $("#generator-badge").textContent =
    generator.mode === "claude" ? `✨ Claude · ${generator.model}` : "🧩 šablonový generátor (offline)";
  const next = state.formats?.nextEpisode ?? world.currentEpisode + 1;
  $("#stat-episode").textContent = world.currentEpisode ? `${world.currentEpisode}. · další ${next}.` : `zatím žádný · další ${next}.`;
  $("#stat-treasury").textContent = `${world.treasury.balance} ${cur()}`;
  $("#count-episodes").textContent = state.episodes.length ? String(state.episodes.length) : "";
  const failed = state.pipeline.runs.filter((r) => r.stage === "failed").length;
  const pc = $("#count-pipeline");
  pc.textContent = failed ? `${failed} ❌` : "";
  pc.className = `tab-count${failed ? " alert" : ""}`;
  document.title = `${world.series.title} – režie seriálu`;
}

// ── 🏠 Studio: kde jsem a co udělat teď ─────────────────────────────────────
const isDemo = () => Boolean(window.HCO_DEMO);
const latestEpisode = () => state.episodes.at(-1) ?? null;

/** Kroky výroby dílu pro hlavní přehled (jednoduše: hotovo / teď / čeká). */
function studioSteps(ep) {
  const published = ep?.production.status === "published";
  const steps = [
    { id: "vote", icon: "🗳", label: "Hlasování", done: Boolean(ep) },
    { id: "script", icon: "📜", label: "Scénář", done: Boolean(ep) },
    { id: "audio", icon: "🎙", label: "Zvuk", done: Boolean(ep?.audio) },
    { id: "video", icon: "🎬", label: "Video", done: Boolean(ep?.video?.full) },
    { id: "publish", icon: "📤", label: "Publikace", done: published },
  ];
  const current = steps.find((s) => !s.done);
  return steps.map((s) => ({ ...s, state: s.done ? "done" : s === current ? "now" : "todo" }));
}

/** Co je teď nejdůležitější – jedno velké tlačítko. */
function studioNext(ep) {
  const round = state.activeRound;
  const n = state.formats?.nextEpisode ?? state.world.currentEpisode + 1;
  if (!ep || ep.production.status === "published") {
    return {
      title: ep ? `Díl ${ep.episodeNumber} je venku 🎉 Na řadě je ${n}. díl` : `Začni ${n}. dílem`,
      text: round ? `Fanoušci hlasují: „${round.question}“. Až bude hlasů dost, uzavři kolo – vznikne scénář ${n}. dílu (min. 8 minut).` : "Otevři nové hlasování.",
      primary: round ? { label: `📜 Uzavřít hlasování a napsat ${n}. díl`, run: closeAndGenerate } : null,
      secondary: round
        ? [
            { label: "🎲 Simulovat 10 hlasů", run: () => action(() => api(`/api/rounds/${round.id}/simulate`, { method: "POST", body: { count: 10 } }), "Přidáno 10 hlasů.") },
            { label: "🗳 Otevřít hlasování", run: () => showTab("hlasovani") },
          ]
        : [],
    };
  }
  const canVideo = state.video.ok;
  if (!ep.audio || (canVideo && !ep.video?.full)) {
    return {
      title: `Vyrob ${ep.episodeNumber}. díl „${ep.title}“`,
      text: canVideo
        ? "Jedním klikem: hlasy, hudba, zvukové efekty a mix → obrázky, střih a titulky → hotové video a balíček k publikaci. Render trvá pár minut."
        : "Vyrobí se zvuk dílu (hlasy, hudba, efekty a mix). Video se renderuje v aplikaci na PC (FFmpeg).",
      primary: {
        label: canVideo ? "🎬 Vyrobit díl (zvuk + video)" : "🎙 Vyrobit zvuk dílu",
        run: () => {
          toast(canVideo ? "🎬 Vyrábím díl: zvuk → video → balíček. Může to trvat několik minut…" : "🎙 Vyrábím zvuk dílu…");
          action(
            () => (canVideo ? api(`/api/episodes/${ep.id}/produce`, { method: "POST" }) : api(`/api/episodes/${ep.id}/audio`, { method: "POST" })),
            (r) => (canVideo ? runReportText(r) : `🎙 Zvuk hotový: ${tc(r.audio.totalDurationSeconds)}, ${r.audio.lines} replik.`),
          );
        },
      },
      secondary: [
        { label: "📜 Přečíst scénář", run: () => openEpisode(ep.id, "scenar") },
        ...(ep.audio ? [{ label: "🎧 Poslechnout zvuk", run: () => openEpisode(ep.id, "zvuk") }] : []),
      ],
    };
  }
  if (!canVideo && !ep.video?.full) {
    return {
      title: `Zvuk ${ep.episodeNumber}. dílu je hotový`,
      text: isDemo() ? "Poslechni si hlasy, hudbu a efekty. Video vyrenderuje aplikace na PC (FFmpeg)." : `Poslechni si hlasy, hudbu a efekty. Video teď nejde vyrenderovat: ${state.video.detail}`,
      primary: { label: "🎧 Poslechnout díl", run: () => openEpisode(ep.id, "zvuk") },
      secondary: [{ label: "📜 Přečíst scénář", run: () => openEpisode(ep.id, "scenar") }],
    };
  }
  return {
    title: `${ep.episodeNumber}. díl je hotový – zkontroluj a publikuj`,
    text: "Podívej se na video, zkontroluj název, popis a klipy na sítě, pak díl schval a publikuj (nebo naplánuj).",
    primary: { label: "📤 Zkontrolovat a publikovat", run: () => openEpisode(ep.id, "publikace") },
    secondary: [
      { label: "▶ Přehrát video", run: () => openEpisode(ep.id, "video") },
      { label: "📱 Klipy na sítě", run: () => openEpisode(ep.id, "publikace") },
    ],
  };
}

function renderStudio() {
  const el = $("#studio");
  const ep = latestEpisode();
  const steps = studioSteps(ep);
  const next = studioNext(ep);
  const audio = ep?.audio;
  el.innerHTML = `
    <section class="card studio-hero">
      <ol class="studio-steps">${steps
        .map((s, i) => `<li class="ss-${s.state}"><span class="ss-dot">${s.state === "done" ? "✓" : i + 1}</span><span class="ss-label">${s.icon} ${esc(s.label)}</span></li>`)
        .join("")}</ol>
      <h2>${esc(next.title)}</h2>
      <p>${esc(next.text)}</p>
      <div class="row studio-actions">
        ${next.primary ? `<button class="gold big" id="studio-primary">${esc(next.primary.label)}</button>` : ""}
        ${next.secondary.map((b, i) => `<button class="ghost" data-studio="${i}">${esc(b.label)}</button>`).join("")}
      </div>
    </section>
    ${renderVoicesCard()}
    ${
      ep
        ? `<section class="card studio-episode">
        <div class="row-between"><h2>${ep.format === "daily_short" ? "📱 " : ""}${ep.episodeNumber}. díl: ${esc(ep.title)}</h2>
          <button class="small ghost" id="studio-open">Otevřít detail →</button></div>
        <p><i>${esc(ep.logline)}</i></p>
        <div class="episode-meta">
          <span class="badge">⏱ ${audio ? tc(audio.totalDurationSeconds) : `~${tc(ep.estimatedDurationSec)}`}</span>
          <span class="badge">${PRODUCTION[ep.production.status] ?? esc(ep.production.status)}</span>
          ${ep.pacing ? `<span class="badge pacing-${ep.pacing.status}">${QUALITY_ICON[ep.pacing.status]} tempo ${ep.pacing.score}/100</span>` : ""}
          ${audio ? `<span class="badge">${audio.silent ? "🔇 bez hlasů" : audio.provider === "recorded" ? "🎤 tvůj hlas" : `🎙 ${esc(audio.provider)}`}${audio.mixPath ? " + 🎵 hudba a efekty" : ""}</span>` : ""}
        </div>
        ${ep.video?.full ? `<video class="studio-video" controls preload="none" src="${media(ep.video.full.path)}"></video>` : ""}
        ${!ep.video?.full && (audio?.mixPath || audio?.fullMixPath) ? `<p class="small muted">🎧 Finální zvuk dílu:</p><audio controls preload="none" src="${media(audio.mixPath ?? audio.fullMixPath)}"></audio>` : ""}
      </section>`
        : ""
    }`;
  const primary = $("#studio-primary");
  if (primary) primary.onclick = next.primary.run;
  el.querySelectorAll("[data-studio]").forEach((b) => (b.onclick = () => next.secondary[Number(b.dataset.studio)].run()));
  const open = $("#studio-open");
  if (open) open.onclick = () => openEpisode(ep.id, "prehled");
  bindVoicesCard(el);
}

// ── 🎙 Hlasy: offline české hlasy (Piper) ──
let voicesPoll = null;
function renderVoicesCard() {
  const t = state.tts;
  const p = t.piper ?? { installed: false, canInstall: false, installing: false };
  if (t.provider === "elevenlabs") return `<section class="card voices ok"><b>🎙 Hlasy: ElevenLabs</b> <span class="muted small">– nejvyšší kvalita (placené API). Hudba a zvukové efekty se generují zdarma.</span></section>`;
  if (t.provider === "gemini") return `<section class="card voices ok"><b>🎙 Hlasy: Google Gemini (Puck)</b> <span class="muted small">– přirozený hlas, vypravěč Puck, každá postava má svůj hlas (config/audio.json › tts.gemini). Hudba a efekty zdarma.</span></section>`;
  if (t.provider === "piper") return `<section class="card voices ok"><b>🎙 Hlasy: offline české hlasy (Piper)</b> <span class="muted small">– zdarma, bez internetu. Každá postava má vlastní výšku a tempo hlasu; k tomu hudba, efekty a mix. Pro ještě lepší hlasy přidej <code>ELEVENLABS_API_KEY</code> do <code>.env</code>.</span></section>`;
  const button = isDemo()
    ? '<p class="muted small">V ukázce na webu se hlasy nestahují – v aplikaci na PC je to jedno kliknutí.</p>'
    : p.canInstall
      ? `<button class="gold" id="btn-voices-install" ${p.installing ? "disabled" : ""}>${p.installing ? "⏳ Stahuji hlasy…" : "⬇ Stáhnout české hlasy zdarma (~90 MB)"}</button>`
      : '<p class="muted small">Pro tento systém se hlasy nedají stáhnout automaticky – viz README (Piper) nebo použij ElevenLabs.</p>';
  return `<section class="card voices warn">
    <div class="row-between"><div><b>🔇 Díly zatím nemají hlasy</b><br /><span class="small">Hudba a zvukové efekty se už generují, ale repliky jsou tiché. Stáhni offline české hlasy (Piper, zdarma) – nebo přidej <code>GEMINI_API_KEY</code> (hlas Puck) či <code>ELEVENLABS_API_KEY</code> do <code>.env</code>.</span></div>
    ${button}</div>
    <div id="voices-log" class="small muted"></div>
  </section>`;
}

function bindVoicesCard(el) {
  const btn = el.querySelector("#btn-voices-install");
  if (btn)
    btn.onclick = async () => {
      btn.disabled = true;
      btn.textContent = "⏳ Stahuji hlasy…";
      try {
        await api("/api/voices/install", { method: "POST" });
        pollVoices();
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
      }
    };
  if (state.tts.piper?.installing) pollVoices();
}

function pollVoices() {
  if (voicesPoll) return;
  voicesPoll = setInterval(async () => {
    try {
      const v = await api("/api/voices");
      const log = $("#voices-log");
      if (log) log.innerHTML = v.log.map((l) => `<div>${esc(l)}</div>`).join("") + (v.error ? `<div class="warning">⚠ ${esc(v.error)}</div>` : "");
      if (!v.installing) {
        clearInterval(voicesPoll);
        voicesPoll = null;
        if (v.installed) toast("🎙 České hlasy jsou připravené – další zvuk dílu už bude namluvený.");
        else toast(`Stažení hlasů se nepovedlo: ${v.error ?? "neznámá chyba"}`, true);
        await refresh();
      }
    } catch {
      clearInterval(voicesPoll);
      voicesPoll = null;
    }
  }, 1500);
}

/** Úvod pro nový seriál: co dělat, než vznikne 1. díl. */
function renderStartGuide() {
  const el = $("#start-guide");
  if (state.episodes.length) return (el.innerHTML = "");
  const full = state.formats?.choices.find((c) => c.id === "full_episode");
  const min = full?.minSec ? Math.round(full.minSec / 60) : 8;
  el.innerHTML = `<section class="card guide">
    <h2>Začínáme 1. dílem</h2>
    <p class="small">Seriál je na začátku – zatím nevznikl žádný díl. Každý díl má nejméně ${min} minut.</p>
    <ol>
      <li><b>Hlasujte</b> o otázce níže (nebo klikni na „Simulovat hlasy“).</li>
      <li><b>Uzavři kolo</b> – podle výsledku a stavu kasy vznikne scénář 1. dílu.</li>
      <li>V záložce <b>🎬 Díly</b> vyrob <b>zvuk</b> a <b>video</b>, pak ho v <b>📤 Výrobě</b> schval a publikuj.</li>
    </ol>
  </section>`;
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

/** Provoz (krok 7): rozpočet dne, režim kontroly kvality, zálohy stavu a návrat zpět. */
const SNAP_REASON = { manual: "ruční", before_close: "před uzavřením kola", before_fix_pacing: "před úpravou tempa", before_reset: "před resetem", before_rollback: "před návratem" };

async function renderOps() {
  const el = $("#ops");
  const b = state.budget;
  const pct = b.cap ? Math.min(100, Math.round((b.spent / b.cap) * 100)) : 0;
  const snaps = await api("/api/snapshots").catch(() => []);
  el.innerHTML = `
    <div class="row-between"><span>💰 Dnes ${b.spent.toFixed(2)} ${esc(b.currency)}${b.cap !== null ? ` z ${b.cap.toFixed(2)}` : ""}</span><small class="muted">režim ${esc(b.mode)}</small></div>
    ${b.cap !== null ? `<div class="progress ${pct >= 90 ? "warn" : ""}"><span style="width:${pct}%"></span></div>` : ""}
    <p class="muted small">Kontrola kvality: <b>${esc(state.qualityGate)}</b> · zálohy: ${state.snapshots.enabled ? "automaticky" : "<b>vypnuté</b>"}</p>
    <div class="row"><button class="small ghost" id="btn-budget">📒 Rozpočet</button><button class="small" id="btn-snapshot">💾 Záloha teď</button></div>
    <ol class="snapshots">${
      snaps.length
        ? snaps
            .slice(0, 6)
            .map(
              (m) => `<li title="${esc(m.id)}${m.note ? ` – ${esc(m.note)}` : ""}"><div class="row-between"><span>${new Date(m.createdAt).toLocaleString("cs-CZ", { dateStyle: "short", timeStyle: "short" })} · ${esc(SNAP_REASON[m.reason] ?? m.reason)}</span>
                <button class="small ghost" data-rollback="${esc(m.id)}" title="Vrátit svět, kasu, kola a díly do tohoto stavu">⏪</button></div>
                <span class="muted small">díly: ${m.summary.episodes} · kasa ${m.summary.treasury} ${esc(m.summary.currency)} · ${esc(m.summary.activeRoundId ?? "bez kola")}</span></li>`,
            )
            .join("")
        : '<li class="muted small">Zatím žádná záloha – vznikne automaticky před uzavřením kola.</li>'
    }</ol>`;
  $("#btn-snapshot").onclick = () => {
    const note = prompt("Poznámka k záloze (nepovinné):", "") ?? null;
    if (note === null) return;
    action(() => api("/api/snapshots", { method: "POST", body: { note: note || undefined } }), (m) => `💾 Záloha ${m.id} uložena.`);
  };
  $("#btn-budget").onclick = async () => {
    const s = await api("/api/budget").catch((err) => toast(err.message, true));
    if (!s) return;
    const lim = (n) => (n === null ? "∞" : n.toFixed(2));
    const lines = [
      `Rozpočet (${s.environment}, režim ${s.mode}) – dnes ${s.today}`,
      `Utraceno dnes: ${s.spentToday.total.toFixed(2)} / ${lim(s.limits.daily.totalUsd)} ${s.currency}`,
      `  LLM ${s.spentToday.byService.llm.toFixed(2)} / ${lim(s.limits.daily.llmUsd)} · TTS ${s.spentToday.byService.tts.toFixed(2)} / ${lim(s.limits.daily.ttsUsd)} · obrázky ${s.spentToday.byService.images.toFixed(2)} / ${lim(s.limits.daily.imagesUsd)}`,
      `Strop na díl: ${lim(s.limits.perEpisode.totalUsd)} ${s.currency}`,
      ...s.episodes.map((e) => `  ${e.episodeId}: ${e.spent.total.toFixed(2)} ${s.currency}`),
      ...(s.decisions.length ? ["", "Poslední rozhodnutí:", ...s.decisions.slice(0, 5).map((d) => `• ${d.message}`)] : []),
    ];
    alert(lines.join("\n"));
  };
  el.querySelectorAll("[data-rollback]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.rollback;
      const p = await api(`/api/snapshots/${encodeURIComponent(id)}/diff`).catch((err) => toast(err.message, true));
      if (!p) return;
      const d = p.diff;
      if (d.identical) return toast("Stav je shodný se zálohou – není co vracet.");
      const text = [
        `Vrátit stav na zálohu z ${new Date(p.snapshot.createdAt).toLocaleString("cs-CZ")} (${SNAP_REASON[p.snapshot.reason] ?? p.snapshot.reason})?`,
        d.episodesRemoved.length ? `• zmizí díly: ${d.episodesRemoved.join(", ")} (výstupy se přesunou do rolled-back/)` : "",
        d.roundsReopened.length ? `• znovu se otevře kolo: ${d.roundsReopened.join(", ")}` : "",
        `• kasa ${d.treasury.from} → ${d.treasury.to} ${cur()}, hlasy ${d.votes.from} → ${d.votes.to}`,
        "Současný stav se předtím uloží jako záloha (jde se vrátit).",
      ].filter(Boolean);
      if (!confirm(text.join("\n"))) return;
      let force = false;
      if (d.livePublished.length) {
        if (!confirm(`Pozor: dotkne se naostro zveřejněných dílů (${d.livePublished.join(", ")}). Video na platformě zůstane. Opravdu pokračovat?`)) return;
        force = true;
      }
      selectedEpisodeId = null;
      action(() => api(`/api/snapshots/${encodeURIComponent(id)}/rollback`, { method: "POST", body: { force } }), (r) => `⏪ Stav vrácen na ${r.snapshot.id}.${r.extendedRound ? ` Kolo prodlouženo do ${new Date(r.extendedRound.closesAt).toLocaleString("cs-CZ")}.` : ""}`);
    };
  });
}

function renderCountdown() {
  const round = state?.activeRound;
  const el = $("#countdown");
  const top = $("#stat-countdown");
  if (!round) {
    el.textContent = "";
    top.textContent = state ? "žádné" : "–";
    return;
  }
  const ms = Date.parse(round.closesAt) - Date.now();
  if (ms <= 0) {
    el.textContent = "⏰ čas vypršel – kolo se uzavře";
    top.textContent = "končí";
    return;
  }
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  el.textContent = `⏳ konec za ${h} h ${String(m).padStart(2, "0")} min ${String(s).padStart(2, "0")} s`;
  top.textContent = `${h} h ${String(m).padStart(2, "0")} min`;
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
    ${previewBox}
    <details class="plan" id="round-more" ${roundMoreOpen ? "open" : ""}>
      <summary>➕ Podpora kasy (lajky, komentáře…), hlasy ze sítí a pravidla kola</summary>
      <div class="row interactions"><span class="muted small">Podpoř kasu:</span> ${interactions}</div>
      ${renderIngestBox(round)}
      <p class="muted small">Kvórum: ${total}/${round.rules.quorumWeight} b. · remíza: ${esc(round.rules.tieBreak)}</p>
    </details>
    <div class="close-box">
      <div class="row">
        <button class="ghost" id="btn-simulate">🎲 Simulovat 10 hlasů</button>
        ${formatSelect()}
        <button class="gold" id="btn-close">🎬 Uzavřít kolo a napsat ${round.forEpisode}. díl</button>
      </div>
      <p class="muted small">${closeHint()}</p>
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
  bindIngestBox(el, round);
  el.querySelector("#round-more").ontoggle = (e) => (roundMoreOpen = e.target.open);
  $("#btn-simulate").onclick = () =>
    action(() => api(`/api/rounds/${round.id}/simulate`, { method: "POST", body: { count: 10 } }), "Přidáno 10 hlasů.");
  $("#btn-close").onclick = closeAndGenerate;
  const modeSel = $("#close-mode");
  if (modeSel) modeSel.onchange = () => (closeMode = modeSel.value);
}

let roundMoreOpen = false;

// ── Hlasy a interakce z reálného světa (krok 6) ──
const sum = (o) => Object.values(o ?? {}).reduce((a, b) => a + b, 0);
let ingestSource = null;
let ingestOpen = null; // null = výchozí (zavřeno – je to pokročilá věc)

function renderIngestBox(round) {
  const sources = state.ingestion.sources;
  if (!sources.length) return "";
  ingestSource = sources.find((s) => s.id === ingestSource)?.id ?? sources.find((s) => s.kind === "social")?.id ?? sources[0].id;
  const ext = round.external ?? [];
  const current = ext.find((e) => e.source === ingestSource);
  const rule = sources.find((s) => s.id === ingestSource);
  const types = state.interactions.filter((i) => i.type !== "vote");
  const rows = ext
    .map(
      (e) => `<tr><td>${esc(e.label)}</td><td>${sum(e.votes)}${Object.keys(e.votes).length ? ` <span class="muted small">(${Object.entries(e.votes).map(([k, n]) => `${esc(k)} ${n}`).join(", ")})</span>` : ""}</td>
        <td>${Object.entries(e.interactions).map(([k, n]) => `${INTERACTION_ICON[k] ?? esc(k)} ${n}`).join(" · ") || "–"}</td><td><b>${e.points}</b></td><td>${e.batches.length}</td>
        <td class="muted small">${new Date(e.updatedAt).toLocaleString("cs-CZ")}</td></tr>`,
    )
    .join("");
  const extVotes = ext.reduce((s, e) => s + sum(e.votes), 0);
  return `<details class="plan ingest" id="ingest-box" ${ingestOpen ? "open" : ""}>
    <summary>🌐 Hlasy a interakce ze sítí a webu${ext.length ? ` · ${ext.length} zdrojů, ${extVotes} hlasů, ${Math.round(ext.reduce((s, e) => s + e.points, 0) * 100) / 100} b.` : ""}</summary>
    ${rows ? `<table class="ingest-table"><thead><tr><th>Zdroj</th><th>Hlasy</th><th>Interakce</th><th>Body</th><th>Dávky</th><th>Aktualizace</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="muted small">Zatím žádný import. Data přijdou přes webhook, import souboru/API (CLI <code>ingest</code>) nebo je zadej ručně níže.</p>'}
    <div class="ingest-form">
      <label>Zdroj <select id="ingest-source">${sources.map((s) => `<option value="${esc(s.id)}" ${s.id === ingestSource ? "selected" : ""}>${esc(s.label)}</option>`).join("")}</select></label>
      ${round.options.map((o) => `<label title="${esc(o.label)}">Hlasy ${esc(o.id)} <input type="number" min="0" data-ingest-vote="${esc(o.id)}" value="${current?.votes[o.id] ?? 0}" /></label>`).join("")}
      ${types.map((t) => `<label>${INTERACTION_ICON[t.type] ?? ""} ${esc(t.label)} <input type="number" min="0" data-ingest-int="${esc(t.type)}" value="${current?.interactions[t.type] ?? 0}" /></label>`).join("")}
      <label class="check"><input type="checkbox" id="ingest-delta" /> jen přírůstek</label>
      <button class="small" id="btn-ingest">Zapsat</button>
    </div>
    <p class="muted small">Zadávají se <b>součty za kolo</b> (oprava = nové součty, započte se jen rozdíl). ${rule ? `${esc(rule.label)}: body × ${rule.multiplier}, hlas váží ${rule.voteWeight}${rule.maxPointsPerRound !== null ? `, strop ${rule.maxPointsPerRound} b./kolo` : ""}.` : ""}
      Webhook <code>POST /api/ingest/webhook</code>: ${state.ingestion.webhook ? "zapnutý" : "vypnutý (INGEST_WEBHOOK_TOKEN)"}.</p>
  </details>`;
}

function bindIngestBox(el, round) {
  const select = el.querySelector("#ingest-source");
  if (!select) return;
  el.querySelector("#ingest-box").ontoggle = (e) => (ingestOpen = e.target.open);
  select.onchange = () => {
    ingestSource = select.value;
    renderRound();
  };
  el.querySelector("#ingest-delta").onchange = (e) => {
    const delta = e.target.checked;
    const cur = (round.external ?? []).find((x) => x.source === ingestSource);
    el.querySelectorAll("[data-ingest-vote]").forEach((i) => (i.value = delta ? 0 : (cur?.votes[i.dataset.ingestVote] ?? 0)));
    el.querySelectorAll("[data-ingest-int]").forEach((i) => (i.value = delta ? 0 : (cur?.interactions[i.dataset.ingestInt] ?? 0)));
  };
  el.querySelector("#btn-ingest").onclick = () => {
    const pick = (attr) => Object.fromEntries([...el.querySelectorAll(`[data-${attr}]`)].map((i) => [i.dataset[attr === "ingest-vote" ? "ingestVote" : "ingestInt"], Number(i.value || 0)]));
    const delta = el.querySelector("#ingest-delta").checked;
    action(
      () =>
        api(`/api/rounds/${round.id}/ingest`, {
          method: "POST",
          body: { source: select.value, votes: pick("ingest-vote"), interactions: pick("ingest-int"), mode: delta ? "delta" : "cumulative", by: localStorage.getItem("editor") ?? "redakce" },
        }),
      (r) => {
        const pts = Math.round((r.pointsDelta + r.eventPoints) * 100) / 100;
        return `🌐 ${r.label}: ${pts > 0 ? "+" : ""}${pts} ${cur()} do kasy (${r.treasuryBalance}).${r.warnings.length ? `\n⚠ ${r.warnings.join("\n⚠ ")}` : ""}${milestoneLines(r.reachedMilestones)}`;
      },
    );
  };
}

/** Krok 9: režim dalšího dílu – hlavní díl 16:9, nebo krátký denní díl 9:16. */
let closeMode = null;
const enabledFormats = () => (state.formats?.choices ?? []).filter((c) => c.enabled !== false);
const formatLen = (c) => (c.targetSec >= 120 ? `${c.minSec ? `min. ${Math.round(c.minSec / 60)} min, ` : ""}cíl ~${Math.round(c.targetSec / 60)} min` : `${c.minSec}–${c.maxSec} s`);
function formatSelect() {
  const f = state.formats;
  const choices = enabledFormats();
  if (!f || choices.length < 2) return ""; // jediný režim (výchozí: hlavní díl ≥ 8 min) → není co volit
  const current = closeMode ?? f.nextFormat;
  return `<label class="small muted" title="Výchozí podle config/production.json › formats (${esc(f.default)})">Režim dílu
    <select id="close-mode">${choices
      .map((c) => `<option value="${esc(c.id)}" ${c.id === current ? "selected" : ""}>${c.id === "daily_short" ? "📱" : "🖥"} ${esc(c.label)} · ${esc(c.aspect)} · ${formatLen(c)}</option>`)
      .join("")}</select></label>`;
}
function closeHint() {
  const choices = enabledFormats();
  const c = choices.length === 1 ? choices[0] : null;
  const what = c ? `${esc(c.label)} ${esc(c.aspect)} (${formatLen(c)})` : "díl ve zvoleném režimu";
  return `Vyhodnotí hlasy a kasu a napíše ${what}. Díl pak najdeš v záložce 🎬 Díly.`;
}

function closeAndGenerate() {
  const format = $("#close-mode")?.value || undefined;
  closeMode = null;
  toast(`Vyhodnocuji kolo a píšu ${format === "daily_short" ? "krátký denní díl" : "díl"}… (s Claude to může trvat i několik minut)`);
  action(
    () => api("/api/episodes/generate", { method: "POST", body: format ? { format } : {} }),
    (r) => {
      selectedEpisodeId = r.episode?.id ?? selectedEpisodeId;
      if (r.episode) {
        epSub = "prehled";
        showTab("dily");
      }
      const ev = r.evaluation;
      return (
        `${ev.outcome === "funded" ? "✅ Splněno" : "🛠 Nouzové řešení"}: ${ev.applied.label}\n` +
        `Kasa ${ev.balanceBefore} → ${ev.balanceAfter}.` +
        milestoneLines(r.reachedMilestones) +
        (r.episode ? `\n🎬 ${r.episode.id} „${r.episode.title}“${r.episode.format === "daily_short" ? " (krátký díl 9:16)" : ""}` : "") +
        (r.episode?.generatedBy.note ? `\n⚠ ${r.episode.generatedBy.note}` : "")
      );
    },
  );
}

function renderEpisodeTabs() {
  const eps = state.episodes;
  if (!eps.some((e) => e.id === selectedEpisodeId)) selectedEpisodeId = eps.at(-1)?.id ?? null;
  $("#episode-tabs").innerHTML = eps
    .map((e) => `<button class="small ghost ${e.id === selectedEpisodeId ? "active" : ""}" data-ep="${esc(e.id)}" title="${esc(e.title)} · ${e.format === "daily_short" ? "krátký denní díl (9:16)" : "hlavní díl (16:9)"}">${e.format === "daily_short" ? "📱 " : ""}${e.episodeNumber}. díl</button>`)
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
    el.innerHTML = `<div class="guide card"><p>Zatím nevznikl žádný díl. Seriál začíná <b>1. dílem</b>: v záložce 🗳 Hlasování nech fanoušky hlasovat a pak klikni na „Uzavřít kolo a napsat 1. díl“.</p>
      <div class="row" style="margin-top:.6rem"><button class="small" id="btn-go-vote">🗳 Přejít na hlasování</button></div></div>`;
    $("#btn-go-vote").onclick = () => showTab("hlasovani");
    return;
  }
  const ep = await api(`/api/episodes/${selectedEpisodeId}`);
  const gen = ep.generatedBy;
  const b = ep.basedOn;
  const view = runOf(ep.id);
  const min = state.formats?.choices.find((c) => c.id === (ep.format ?? "full_episode"))?.minSec ?? null;
  const sub = (id, label) => `<button role="tab" data-sub="${id}" aria-selected="${id === epSub}">${label}</button>`;
  const panel = (id, html) => `<div class="ep-sub ${id === epSub ? "active" : ""}" data-subpanel="${id}">${html}</div>`;
  el.innerHTML = `
    <h3>${ep.episodeNumber}. díl: ${esc(ep.title)}</h3>
    <p><i>${esc(ep.logline)}</i></p>
    <div class="episode-meta">
      <span class="badge">⏱ ${ep.audio ? tc(ep.audio.totalDurationSeconds) : `~${tc(ep.estimatedDurationSec)}`}${min ? ` (min. ${Math.round(min / 60)} min)` : ""} · ${ep.scenes.length} scén</span>
      <span class="badge">${b.outcome === "funded" ? "✅ splněno" : `🛠 nouzově: ${esc(b.appliedLabel)}`}</span>
      <span class="badge">${gen.mode === "claude" ? `✨ ${esc(gen.model ?? "Claude")}` : "🧩 šablona"}</span>
      <span class="badge">${PRODUCTION[ep.production.status] ?? ep.production.status}</span>
      ${ep.pacing ? `<span class="badge pacing-${ep.pacing.status}" title="Kontrola tempa a délky">${QUALITY_ICON[ep.pacing.status]} tempo ${ep.pacing.score}/100</span>` : ""}
      ${gateBadge(ep.qualityGate?.video, "video")}${gateBadge(ep.qualityGate?.package, "balíček")}
      <button class="small ghost" id="btn-markdown">📄 Scénář (Markdown)</button>
    </div>
    <nav class="subtabs" role="tablist" aria-label="Detail dílu">
      ${sub("prehled", "📋 Přehled")}${sub("scenar", `📜 Scénář (${ep.scenes.length} scén)`)}${sub("zvuk", `🎙 Zvuk${ep.audio ? " ✅" : ""}`)}${sub("video", `🎬 Video${ep.video?.full ? " ✅" : ""}`)}${sub("publikace", "📤 Publikace")}
    </nav>
    ${panel(
      "prehled",
      `${view ? `<h4>Postup výroby</h4>${stepper(view)}<p class="small"><b>➜ ${esc(view.nextAction)}</b></p>` : ""}
      ${gen.note ? `<p class="warning">⚠ ${esc(gen.note)}</p>` : ""}
      <h4>O čem díl je</h4>
      <p>${esc(ep.synopsis)}</p>
      <p class="small">🗳 Rozhodnutí fanoušků: <b>${esc(b.winningOptionId)} – ${esc(b.winningLabel)}</b>${b.outcome === "funded" ? " (v kase bylo dost)" : ` → nouzové řešení „${esc(b.appliedLabel)}“`}</p>
      ${ep.community?.events.length ? `<p class="small">🤝 Od komunity: ${ep.community.events.map((c) => `${c.incorporated ? "✅" : "⚠️"} ${esc(c.title)}${c.value && c.value !== c.title ? ` („${esc(c.value)}“)` : ""}`).join(" · ")}</p>` : ""}
      ${renderGatePanel(ep)}
      <h4>Navazující hlasování</h4>
      <p><b>${esc(ep.nextVote.question)}</b></p>
      <ul>${ep.nextVote.options
        .map((o) => `<li><b>${esc(o.id)}</b>: ${esc(o.label)} (cena ${o.cost}) – ${esc(o.description)}${o.cost > 0 ? `<br /><span class="muted small">nouzově: ${esc(o.fallback.label)}</span>` : ""}</li>`)
        .join("")}</ul>
      ${ep.qa.warnings.length ? `<details class="plan"><summary>⚠ Upozornění ke scénáři (${ep.qa.warnings.length})</summary><ul>${ep.qa.warnings.map((w) => `<li class="warning">${esc(w)}</li>`).join("")}</ul></details>` : ""}`,
    )}
    ${panel("scenar", `${await renderPacingPanel(ep)}${ep.scenes.map(renderScene).join("")}`)}
    ${panel("zvuk", await renderAudioPanel(ep))}
    ${panel("video", await renderVideoPanel(ep))}
    ${panel(
      "publikace",
      `${(await renderPublishPanel(ep)) || '<p class="muted">Publikace se otevře, až bude díl ve výrobě (pipeline).</p>'}${await renderReportPanel(ep)}
      ${ep.production.steps.length ? `<details class="plan"><summary>🛠 Záznam postprodukce (${ep.production.steps.length})</summary><ul>${ep.production.steps
        .map((s) => `<li>${esc(s.stage)} · ${esc(s.provider)} · ${esc(s.status)} – ${esc(s.note)}</li>`)
        .join("")}</ul></details>` : ""}`,
    )}`;
  el.querySelectorAll(".subtabs [data-sub]").forEach((btn) => (btn.onclick = () => showEpSub(btn.dataset.sub)));
  $("#btn-markdown").onclick = () => openApi(`/api/episodes/${ep.id}/markdown`);
  bindPublishPanel(el, ep);
  bindPacingPanel(el, ep);
  bindReportPanel(el, ep);
  const gateBtn = el.querySelector("#btn-gate");
  if (gateBtn)
    gateBtn.onclick = () =>
      action(
        () => api(`/api/episodes/${ep.id}/quality-gate`, { method: "POST" }),
        (r) => `🧪 Kontrola kvality: video ${r.video ? r.video.status.toUpperCase() : "–"}, balíček ${r.package ? r.package.status.toUpperCase() : "–"}`,
      );
  const renderVideo = (preview) => {
    const format = videoAspect(ep);
    const variant = format !== mainAspect(ep);
    toast(preview ? `⚡ Renderuji rychlý náhled ${format} (${state.video.previewSeconds} s)…` : `🎬 Generuji vizuály a renderuji ${variant ? `variantu ${format}` : "celé video"} – může to trvat několik minut…`);
    action(
      () => api(`/api/episodes/${ep.id}/video`, { method: "POST", body: { preview, format } }),
      (r) => {
        const src = variant ? r.video.variants?.find((x) => x.aspect === format) : r.video;
        const v = preview ? src?.preview : src?.full;
        return v ? `🎬 ${preview ? "Náhled" : variant ? `Varianta ${format}` : "Video"} hotové: ${tc(v.durationSeconds)} · ${v.width}×${v.height} · render ${v.elapsedSeconds} s` : "🎬 Hotovo.";
      },
    );
  };
  const aspectSel = el.querySelector("#video-aspect");
  if (aspectSel)
    aspectSel.onchange = () => {
      aspectChoice.set(ep.id, aspectSel.value);
      renderEpisode();
    };
  const packBtn = $("#btn-pack");
  if (packBtn)
    packBtn.onclick = async () => {
      packBtn.disabled = true;
      packBtn.textContent = "🎨 Generuji… (může trvat několik minut)";
      try {
        const r = await api("/api/assets/pack", { method: "POST", body: { maxImages: Number(packBtn.dataset.n) || 12 } });
        toast(`🎨 Hotovo: ${r.generated} nových obrázků, v knihovně ${r.status.ready}/${r.status.total}.${r.warnings.length ? ` ⚠ ${r.warnings.slice(0, 2).join(" · ")}` : ""} Přerenderuj video.`);
      } catch (err) {
        toast(err.message, true);
      }
      renderEpisode();
    };
  $("#btn-video-preview").onclick = () => renderVideo(true);
  $("#btn-video").onclick = () => renderVideo(false);
  $("#btn-docx").onclick = async () => {
    try {
      const res = await fetch(`/api/episodes/${ep.id}/voiceover.docx`);
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error?.message ?? `HTTP ${res.status}`);
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? `${ep.id}-scenar-k-namluveni.docx`;
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement("a"), { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast(`📄 Word scénář stažen (${name}). Přečti ho a nahrávku sem nahraj.`);
    } catch (err) {
      toast(err.message, true);
    }
  };
  const recFile = $("#rec-file");
  if (recFile) {
    $("#btn-rec").onclick = () => recFile.click();
    recFile.onchange = () => {
      const file = recFile.files?.[0];
      if (!file) return;
      if (ep.audio && !confirm("Nahrávka nahradí stávající audio dílu (a zahodí video, vyrenderuje se znovu). Pokračovat?")) {
        recFile.value = "";
        return;
      }
      toast(`⏫ Nahrávám ${file.name} (${(file.size / 1e6).toFixed(1)} MB), stříhám podle scénáře a míchám hudbu – chvíli to potrvá…`);
      action(
        async () => {
          const res = await fetch(`/api/episodes/${ep.id}/recording?${new URLSearchParams({ filename: file.name })}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
          return data;
        },
        recordingToast,
      );
    };
  }
  const realign = $("#btn-rec-realign");
  if (realign)
    realign.onclick = () =>
      action(() => api(`/api/episodes/${ep.id}/recording/realign?minPause=${encodeURIComponent($("#rec-pause").value || "0.45")}`, { method: "POST" }), recordingToast);
  $("#btn-audio").onclick = () => {
    if (ep.audio?.provider === "recorded" && !confirm("Audio je teď z tvé nahrávky. Přegenerováním ho nahradí syntetický hlas. Pokračovat?")) return;
    toast(state.tts.silent ? "🎵 Generuji hudbu, efekty a časovou osu (repliky zatím bez hlasů)…" : "🎙 Namlouvám repliky, míchám hudbu a efekty – může to chvíli trvat…");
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

/** Kontrola kvality (krok 7): odznak a seznam selhaných kontrol. */
const gateBadge = (g, what) =>
  g ? `<span class="badge pacing-${g.status}" title="Kontrola kvality (${esc(what)}) ${esc(g.checkedAt)}">🧪 ${esc(what)} ${QUALITY_ICON[g.status]}</span>` : "";

function renderGatePanel(ep) {
  const gates = [ep.qualityGate?.video, ep.qualityGate?.package].filter(Boolean);
  if (!ep.video?.full && !gates.length) return "";
  const bad = gates.flatMap((g) => g.checks.filter((c) => c.status !== "pass").map((c) => ({ ...c, stage: g.stage })));
  const failed = gates.some((g) => g.status === "fail");
  return `<details class="plan gate-panel" ${failed ? "open" : ""}><summary>🧪 Kontrola kvality výstupů: ${gates.map((g) => `${g.stage === "video" ? "video" : "balíček"} ${QUALITY_ICON[g.status]} ${g.status.toUpperCase()}`).join(" · ") || "zatím neproběhla"}</summary>
    ${bad.length ? `<ul class="quality">${bad.map((c) => `<li>${c.status === "fail" ? "❌" : "⚠️"} <b>${esc(c.label)}</b> (${c.stage === "video" ? "video" : "balíček"}) – ${esc(c.detail)}</li>`).join("")}</ul>` : '<p class="muted small">Všechny kontroly prošly: soubory, délka videa, titulky a časová osa scén sedí.</p>'}
    ${failed && state.qualityGate === "block" ? '<p class="warning small">Díl nepostoupí, dokud kontrola neprojde – oprav příčinu a přerenderuj video / připrav balíček znovu.</p>' : ""}
    <div class="row"><button class="small ghost" id="btn-gate">🧪 Zkontrolovat znovu</button></div>
  </details>`;
}

const recordingToast = (r) =>
  `🎤 Nahrávka rozstřihána: ${r.report.units} vět, audio dílu ${tc(r.audio?.totalDurationSeconds)}${r.report.forcedCuts ? ` · ⚠ ${r.report.forcedCuts} střihů odhadnuto (chybí pauzy)` : " · všechny střihy v pauzách"}${r.timeline?.shortBySec > 0 ? ` · ⚠ do minima chybí ${tc(r.timeline.shortBySec)}` : r.timeline?.padded ? " · pauzy prodlouženy do 8 min" : ""}.`;

/** Zvukové studio: stopáž vs. cíl, stav stop, přehrávače. */
/** Vlastní namluvení: Word scénář → nahrávka → rozstřihání. */
async function voiceoverCard(ep) {
  const demo = isDemo();
  const rec = demo ? null : await api(`/api/episodes/${ep.id}/recording`).catch(() => null);
  const meta = rec?.meta;
  const r = meta?.report;
  const unitLabel = (i) => {
    const u = meta.units[i];
    return `${i + 1}. ${u.text.length > 46 ? `${u.text.slice(0, 46)}…` : u.text}`;
  };
  const odd = r ? r.perUnit.map((u, i) => ({ u, i })).filter(({ u }) => u.cutBefore === "forced" || u.durationSec / u.expectedSec < 0.55 || u.durationSec / u.expectedSec > 1.8) : [];
  const status = meta
    ? `<p class="small"><b>✅ Nahráno:</b> ${esc(meta.filename)} · ${tc(r.recordingSec)} nahrávky · ${r.units} vět · pauz ${r.pausesFound} z ${r.pausesNeeded} potřebných${r.forcedCuts ? ` · <span class="warning">⚠ ${r.forcedCuts} odhadnutých střihů</span>` : " · všechny střihy v pauzách"}</p>
      ${
        meta.timeline?.shortBySec > 0
          ? `<p class="warning small">⚠ Díl má jen ${tc(meta.timeline.totalSec)} – do minima ${tc(meta.timeline.minSec)} chybí ${tc(meta.timeline.shortBySec)}, i když aplikace pauzy prodloužila na maximum. Přečti scénář pomaleji a výrazněji a nahraj znovu.</p>`
          : meta.timeline?.padded
            ? `<p class="small muted">⏱ Nahrávka by sama dala jen ${tc(meta.timeline.baseSec)}, proto aplikace prodloužila pauzy mezi větami na ${meta.timeline.pauseBetweenLinesSec.toFixed(2)} s – díl má ${tc(meta.timeline.totalSec)} (minimum ${tc(meta.timeline.minSec)}).</p>`
            : ""
      }
      ${rec.stale ? `<p class="warning small">⚠ ${esc(rec.stale)} Nahraj nahrávku znovu (stáhni nový Word).</p>` : ""}
      ${r.warnings.map((w) => `<p class="warning small">⚠ ${esc(w)}</p>`).join("")}
      ${odd.length ? `<details class="plan" open><summary>Věty ke kontrole (${odd.length})</summary><ul class="small">${odd.map(({ u, i }) => `<li>${esc(unitLabel(i))} – ${u.durationSec.toFixed(1)} s (čekáno ${u.expectedSec.toFixed(1)} s)${u.cutBefore === "forced" ? " · střih odhadnut" : ""}</li>`).join("")}</ul></details>` : ""}
      <div class="row small"><span class="muted">Nejkratší pauza mezi větami</span> <input type="number" id="rec-pause" min="0.2" max="2" step="0.05" value="${meta.minPauseSec}" style="width:5rem"> <span class="muted">s</span>
        <button class="small ghost" id="btn-rec-realign" title="Znovu rozstřihne uloženou nahrávku s jinou citlivostí na pauzy – bez nového nahrávání">✂ Přestřihnout</button></div>`
    : "";
  return `<section class="card voiceover" style="margin-bottom:.8rem">
    <div class="audio-head"><h4>🎤 Namluvím sám</h4>${meta ? '<span class="badge">nahrávka nahrána</span>' : ""}</div>
    <p class="small muted">① Stáhni Word se scénářem a přečti ho do mikrofonu – klidně jednou nahrávkou, mezi větami udělej pauzu ~1,5 s (mezi scénami ~3,5 s). ② Nahraj soubor (MP3, WAV, M4A…): aplikace ho podle pauz rozstřihá na repliky, doplní hudbu a efekty a srovná s obrazem. Díl má mít aspoň 8 minut – odhad je přímo ve Wordu.</p>
    <div class="row"><button class="small" id="btn-docx">📄 Stáhnout Word scénář</button>
      ${demo ? '<span class="muted small">Nahrání nahrávky funguje v PC verzi.</span>' : `<button class="small gold" id="btn-rec" ${rec && !rec.ffmpeg ? "disabled title=\"Chybí FFmpeg – spusť npm install\"" : ""}>🎙 ${meta ? "Nahrát jinou nahrávku" : "Nahrát nahrávku"}</button><input type="file" id="rec-file" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac" hidden>`}</div>
    ${rec && !rec.ffmpeg ? '<p class="warning small">⚠ Pro převod nahrávky je potřeba FFmpeg (spusť <code>npm install</code>).</p>' : ""}
    ${status}
  </section>`;
}

async function renderAudioPanel(ep) {
  const provider = ep.audio?.provider === "recorded" ? "🎤 tvůj hlas (nahrávka)" : state.tts.silent ? "🔇 bez hlasů (tiché repliky)" : state.tts.provider === "piper" ? "🎙 offline české hlasy (Piper)" : esc(state.tts.provider);
  const head = `<div class="audio-head"><h4>🎙 Zvukové studio</h4><span class="badge">${provider}</span>
    <button class="small" id="btn-audio">🎙 ${ep.audio ? "Přegenerovat audio" : "Vygenerovat audio pro epizodu"}</button></div>`;
  const failed = ep.production.steps.find((s) => s.stage === "audio" && s.status === "failed");
  const failNote = failed ? `<p class="warning">⚠ Poslední pokus selhal: ${esc(failed.note)}</p>` : "";
  const own = await voiceoverCard(ep);
  if (!ep.audio) return `${own}<div class="audio-panel">${head}${failNote}<p class="muted">Audio zatím nevzniklo – repliky, stopáž ani časová osa.</p></div>`;

  const a = ep.audio;
  const manifest = await api(`/api/episodes/${ep.id}/audio-manifest`).catch(() => null);
  const pct = Math.min(100, Math.round((a.totalDurationSeconds / a.targetDurationSeconds) * 100));
  const t = manifest?.tracks;
  const tracks = [
    ["🗣 Repliky", `${a.lines} klipů${a.cachedLines ? ` (${a.cachedLines} z cache)` : ""}`, true],
    ["🎤 Vypravěč", a.narration.map((n) => (n.kind === "intro" ? "úvod" : "výzva k hlasování")).join(" + ") || "vypnuto", a.narration.length > 0],
    ["🎞 Stopy scén", `${ep.scenes.filter((s) => s.audioFilePath).length} × WAV`, ep.scenes.some((s) => s.audioFilePath)],
    ["💥 Zvukové efekty", t ? `${t.sfx.filter((x) => x.audioFilePath).length} z ${t.sfx.length} efektů` : "–", Boolean(t?.sfx.some((x) => x.audioFilePath))],
    ["🎵 Hudba", t ? `${t.music.length} úseků (znělka, podkres, napětí), ztlumení pod řečí ${manifest.ducking.gainDb} dB` : "–", Boolean(t?.music.some((x) => x.audioFilePath))],
    ["🎚 Finální mix", a.mixPath ? "hlasy + hudba + efekty → použije ho video" : "–", Boolean(a.mixPath)],
  ];
  return `${own}<div class="audio-panel">${head}${failNote}
    <div class="audio-duration">
      <div><b>${tc(a.totalDurationSeconds)}</b> <span class="muted">/ cíl ${tc(a.targetDurationSeconds)} · ${pct} %</span></div>
      <div class="meter"><div style="width:${pct}%"></div></div>
    </div>
    ${a.mixPath ? `<p class="small"><b>🎚 Finální mix</b> (hlasy + hudba + efekty)</p><audio controls preload="none" src="${media(a.mixPath)}"></audio>` : ""}
    ${a.fullMixPath ? `<details class="plan"><summary>🗣 Jen dialogy (bez hudby)</summary><audio controls preload="none" src="${media(a.fullMixPath)}"></audio></details>` : ""}
    ${a.silent ? '<p class="warning small">🔇 Repliky jsou tiché – na kartě 🏠 Studio stáhni české hlasy zdarma (nebo nastav ElevenLabs) a zvuk přegeneruj.</p>' : ""}
    <ul class="tracks">${tracks
      .map(([name, info, ready]) => `<li><span>${ready ? "✅" : "🕓"} ${name}</span><span class="muted small">${esc(info)}${ready ? "" : " – soubory zatím chybí"}</span></li>`)
      .join("")}</ul>
    <details class="plan"><summary>🎞 Dialogové stopy jednotlivých scén (${ep.scenes.length})</summary>
    <table class="audio-scenes"><thead><tr><th>Scéna</th><th>Začátek</th><th>Délka</th><th>Dialogová stopa</th></tr></thead><tbody>
      ${ep.scenes
        .map(
          (s) => `<tr><td>${s.sceneNumber}</td><td>${tc(s.startTimeSeconds)}</td><td>${(s.durationSeconds ?? 0).toFixed(1)} s</td>
            <td>${s.audioFilePath ? `<audio controls preload="none" src="${media(s.audioFilePath)}"></audio>` : "–"}</td></tr>`,
        )
        .join("")}
    </tbody></table></details>
    <p class="muted small">Pauza mezi replikami ${a.pauseBetweenLinesSec} s · ${a.sampleRate} Hz ·
      <a href="${media(a.manifestPath)}" target="_blank">audio-manifest.json</a></p>
    ${a.warnings.map((w) => `<p class="warning small">⚠ ${esc(w)}</p>`).join("")}
  </div>`;
}

const CAMERA = { static: "statická", "push-in": "nájezd", "pull-out": "odjezd", "pan-left": "posun ←", "pan-right": "posun →" };
const POSITION = { left: "vlevo", center: "uprostřed", right: "vpravo" };
const BOARD = { title: "titulní karta", decision: "rozhodnutí komunity", treasury: "kasa", milestone: "milník", vote: "hlasování" };

/** Vizuály a video: akce, přehrávač s titulky, storyboard, vizuální plán. */
/** Krok 9: hlavní poměr stran dílu (podle formátu) a zvolený poměr pro render/plán. */
const aspectChoice = new Map();
const mainAspect = (ep) => ep.video?.aspect ?? (ep.format === "daily_short" ? "9:16" : "16:9");
const videoAspect = (ep) => aspectChoice.get(ep.id) ?? mainAspect(ep);

async function renderVideoPanel(ep) {
  const r = state.video;
  const disabled = r.ok ? "" : `disabled title="${esc(r.detail)}"`;
  const aspect = videoAspect(ep);
  const isVariant = aspect !== mainAspect(ep);
  const head = `<div class="audio-head"><h4>🎬 Vizuály a video</h4><span class="badge">${r.ok ? esc(r.detail) : "render nedostupný"}</span>
    <span class="badge">obrázky: ${esc(r.images)}</span>
    <label class="small muted" title="16:9 = YouTube / web, 9:16 = Shorts / TikTok / Reels. Druhý poměr se vyrenderuje jako varianta (vlastní rozložení postav, titulků a hlasovací výzvy).">Poměr
      <select id="video-aspect">${["16:9", "9:16"].map((a) => `<option value="${a}" ${a === aspect ? "selected" : ""}>${a === "9:16" ? "📱 9:16" : "🖥 16:9"}${a === mainAspect(ep) ? " (hlavní)" : " (varianta)"}</option>`).join("")}</select></label>
    <button class="small ghost" id="btn-video-preview" ${disabled}>⚡ Rychlý náhled (${r.previewSeconds} s)</button>
    <button class="small" id="btn-video" ${disabled}>🎬 Vygenerovat vizuály a vyrenderovat video</button></div>`;
  const failed = ep.production.steps.find((s) => s.stage === "render" && s.status === "failed");
  const notes = [
    r.ok ? "" : `<p class="warning small">⚠ ${esc(r.detail)}</p>`,
    failed ? `<p class="warning">⚠ Poslední render selhal: ${esc(failed.note)}</p>` : "",
  ].join("");
  if (!ep.audio) return `<div class="audio-panel">${head}${notes}<p class="muted">Video se řídí časovou osou audia – nejdřív vygeneruj audio (nebo klikni na render, audio se vyrobí samo).</p></div>`;

  const v = ep.video;
  const variant = v?.variants?.find((x) => x.aspect === aspect) ?? null;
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
        <li><span>🖼 Obrázky</span><span class="muted small">${v.assets.library}× knihovna · ${v.assets.generated}× vygenerováno · ${v.assets.builtin || 0}× vestavěná kresba</span></li>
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
  const plan = await api(`/api/episodes/${ep.id}/visual-plan${isVariant ? `?format=${encodeURIComponent(aspect)}` : ""}`).catch(() => null);
  const planTable = plan
    ? `<details class="plan"><summary>Vizuální plán ${esc(plan.aspect ?? aspect)}: ${plan.segments.length} segmentů (kamera, postavy, tabule)</summary>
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
  const variants = (v?.variants ?? []).filter((x) => x.full || x.preview);
  const variantNote = isVariant
    ? `<p class="muted small">Varianta ${esc(aspect)}: stejné audio, scény a titulky, jiné rozložení (bezpečné zóny ${aspect === "9:16" ? "mobilních aplikací – postavy a titulky mimo horní lištu, boční tlačítka a spodní popisek" : "16:9"}). ${v?.full ? "" : "Nejdřív vyrenderuj hlavní video."}</p>`
    : "";
  const playersHtml = isVariant
    ? `${player(variant?.full, `Varianta ${esc(aspect)}`)}${player(variant?.preview, `Náhled ${esc(aspect)}`)}`
    : `${player(v?.full, `Celý díl ${esc(mainAspect(ep))}`)}${player(v?.preview, "Rychlý náhled")}${variants.length ? `<p class="muted small">Varianty: ${variants.map((x) => `${esc(x.aspect)}${x.full ? ` · <a href="${media(x.full.path)}" download>MP4</a>` : " (jen náhled)"}`).join(", ")}</p>` : ""}`;
  const pack = isVariant ? "" : await assetPackCard();
  return `<div class="audio-panel video-panel ${aspect === "9:16" ? "portrait" : ""}">${head}${notes}${pack}${variantNote}${playersHtml}${isVariant ? "" : stats + storyboard}${planTable}${warnings}</div>`;
}

/** Krok 15: balíček AI obrázků (postavy ve všech výrazech + prostředí) – vygeneruje se jednou, pak platí pro všechny díly. */
async function assetPackCard() {
  if (isDemo()) return "";
  const p = await api("/api/assets/pack").catch(() => null);
  if (!p) return "";
  const pct = Math.round((p.ready / Math.max(1, p.total)) * 100);
  const done = p.missing === 0;
  const body = done
    ? `<p class="small">✅ Všech ${p.total} obrázků je v knihovně (<code>${esc(p.assetsDir)}</code>) – každý díl je používá automaticky.</p>`
    : p.generator
      ? `<p class="small">Chybí <b>${p.missing}</b> z ${p.total} obrázků (pozadí, postavy ve všech výrazech, zavřená pusa pro mluvení). Odhad ceny celého balíčku: <b>~${p.estimatedUsd.toFixed(2)} USD</b> (${p.perImageUsd} USD/obrázek, ${esc(p.generator)}). Generuje se po dávkách – každou dávku spustíš sám.</p>
         <div class="row"><button class="small gold" id="btn-pack" data-n="12">🎨 Vygenerovat dalších ${Math.min(12, p.missing)} obrázků (~${(Math.min(12, p.missing) * p.perImageUsd).toFixed(2)} USD)</button></div>`
      : `<p class="small">Teď se kreslí vestavěné vektorové postavy. Kvalitnější malované postavy a prostředí (styl vesnického kresleného seriálu) vygeneruje AI jednou do knihovny – pak se používají ve všech dílech.</p>
         <p class="warning small">ℹ ${esc(p.howTo)}</p>`;
  return `<section class="card voiceover" style="margin:.6rem 0">
    <div class="audio-head"><h4>🎨 AI postavy a prostředí</h4><span class="badge">${p.ready}/${p.total} · ${pct} %</span></div>
    <div class="meter"><div style="width:${pct}%"></div></div>${body}
  </section>`;
}

// ── Pipeline a publikace (krok 5) ───────────────────────────────────────────

const runOf = (episodeId) => state.pipeline.runs.find((r) => r.episodeId === episodeId);
const stepper = (view) =>
  `<ol class="stepper">${view.steps
    .map((s) => `<li class="st-${s.status}" title="${esc(s.label)}${s.note ? ` – ${esc(s.note)}` : ""}${s.attempts > 1 ? ` (${s.attempts}× pokus)` : ""}"><span>${STEP_ICON[s.status]}</span>${esc(s.label)}</li>`)
    .join("")}</ol>`;
const RUN_ICON = { done: "✅", failed: "❌", waiting: "⏸", blocked: "⏸", stopped: "⏹" };
const runReportText = (r) =>
  [
    `Pipeline (${r.mode === "dry-run" ? "dry-run" : "živě"}) – ${r.ok ? "OK" : "s chybou"}`,
    r.closed ? `🗳 Uzavřeno kolo → ${r.closed.episodeId}` : "",
    ...r.episodes.map((e) => {
      const did = e.steps.filter((s) => s.action !== "skipped").map((s) => `${RUN_ICON[s.action] ?? "·"} ${s.step}`);
      const why = e.error ? `\n⚠ ${e.error}` : e.steps.filter((s) => s.action === "blocked" || s.action === "waiting").map((s) => `\nℹ ${s.note}`).join("");
      return `${e.episodeId}: ${did.join(", ") || "nic k práci"}${why}`;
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
        <td class="nowrap">${v.episodeId ? `<a href="#" data-goto="${esc(v.episodeId)}" title="${esc(v.episodeId)}">${v.episodeNumber}. díl</a>` : `${v.episodeNumber}. díl`}</td>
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
      openEpisode(a.dataset.goto, "publikace");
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
        (c) => `<li><span class="badge clip-${esc(c.kind)}">${CLIP_KIND[c.kind] ?? esc(c.kind)}</span> <button class="small ghost" data-seek-video="${c.startTimeSeconds}">▶ ${tc(c.startTimeSeconds)}</button> <b>${esc(c.title)}</b> · ${c.durationSeconds.toFixed(1)} s · skóre ${c.score.toFixed(2)}
          ${c.file ? ` · <a href="${media(c.file)}" target="_blank">16:9</a>` : ""}${c.files?.vertical ? ` · <a href="${media(c.files.vertical)}" target="_blank">9:16</a>` : ""}${c.files?.srt ? ` · <a href="${media(c.files.srt)}" target="_blank">titulky</a>` : ""}
          <br /><span class="small">🪝 <b>${esc(c.hook)}</b> — ${esc(c.caption)} <span class="muted">${c.hashtags.map(esc).join(" ")}</span></span>
          ${c.quote && !c.title.includes(c.quote.text) ? `<br /><span class="muted small">„${esc(c.quote.text)}“ – ${esc(c.quote.speaker)}</span>` : ""}${c.reasons.length ? `<br /><span class="muted small">${c.reasons.map(esc).join(" · ")}</span>` : ""}</li>`,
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
      <h5>✂ Klipy (Shorts / Reels / TikTok) ${ep.video?.full ? `<button class="small ghost" id="btn-clips">✂ ${content.clips.some((c) => c.file) ? "Vyříznout znovu" : "Vyříznout klipy"}</button>` : '<span class="muted small">– vyříznou se z celého videa</span>'}</h5>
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
  on("#btn-clips", () => {
    toast("✂ Stříhám klipy 16:9 a 9:16…");
    action(() => api(`/api/episodes/${ep.id}/clips`, { method: "POST", body: { force: true } }), (r) => `✂ ${r.clips.length} klipů hotovo${r.warnings.length ? ` (⚠ ${r.warnings.join("; ")})` : ""}.`);
  });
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
      showEpSub("video");
      video.currentTime = Number(b.dataset.seekVideo);
      video.scrollIntoView({ behavior: "smooth", block: "center" });
      video.play().catch(() => {});
    };
  });
}

const CLIP_KIND = { humor: "😂 humor", twist: "🔄 zvrat", vote: "🗳 výzva" };
const SEVERITY = { error: "❌", warn: "⚠️", info: "·" };

/** Kontrola tempa a délky: cíl ~8 min, statická místa, dlouhé repliky, monology. */
async function renderPacingPanel(ep) {
  const r = await api(`/api/episodes/${ep.id}/pacing?cached=1`).catch(() => null);
  if (!r) return "";
  const s = r.stats;
  const pct = Math.round(s.ratio * 100);
  const shown = r.issues.filter((i) => i.severity !== "info");
  const fixable = r.issues.some((i) => i.autoFixable);
  return `<div class="audio-panel pacing-panel" id="pacing-panel">
    <div class="audio-head"><h4>⏱ Tempo a délka</h4>
      <span class="badge pacing-${r.status}">${QUALITY_ICON[r.status]} ${r.status.toUpperCase()} · ${r.score}/100</span>
      <span class="badge">${r.measured ? "změřeno z audia" : "odhad z textu"}</span>
      <button class="small ghost" id="btn-pacing-check">🔍 Zkontrolovat</button>
      ${fixable ? `<button class="small" id="btn-pacing-fix" title="Rozdělí dlouhé repliky a záběry na kratší se změnou výrazu/pozice${ep.audio ? " – zahodí audio a video" : ""}">✂ Rozdělit dlouhé repliky</button>` : ""}
    </div>
    <div class="duration-bar ${pct > 100 + r.settings.tolerance * 100 || pct < 100 - r.settings.tolerance * 100 ? "off" : ""}"><span style="width:${Math.min(100, pct)}%"></span></div>
    <p class="small">${tc(s.totalSec)} / cíl ${tc(s.targetSec)} (${pct} %) · ${s.scenes} scén · ${s.shots} záběrů (Ø ${s.avgShotSec.toFixed(1)} s) · ${s.lines} replik ·
      ${s.changesPerMinute} změn obrazu/min · nejdelší statické místo ${s.longestStaticSec.toFixed(1)} s · řeč ${Math.round(s.speechShare * 100)} %</p>
    ${shown.length ? `<details class="plan" ${r.status === "pass" ? "" : "open"}><summary>${shown.length} nálezů</summary><ul class="quality">${shown
      .map((i) => `<li>${SEVERITY[i.severity]} ${i.at !== null ? `<span class="timecode">${tc(i.at)}</span> ` : ""}${esc(i.message)}<br /><span class="muted small">➜ ${esc(i.suggestion)}${i.autoFixable ? " (opraví „Rozdělit“)" : ""}</span></li>`)
      .join("")}</ul></details>` : '<p class="muted small">Bez výhrad – díl drží délku i tempo.</p>'}
  </div>`;
}

function bindPacingPanel(el, ep) {
  const check = el.querySelector("#btn-pacing-check");
  if (check) check.onclick = () => action(() => api(`/api/episodes/${ep.id}/pacing`), (r) => `⏱ Tempo ${r.status.toUpperCase()} · ${r.score}/100 · ${tc(r.stats.totalSec)}`);
  const fix = el.querySelector("#btn-pacing-fix");
  if (fix)
    fix.onclick = () => {
      if (ep.audio && !confirm("Rozdělení změní záběry – audio a video se zahodí a vytvoří znovu. Pokračovat?")) return;
      action(() => api(`/api/episodes/${ep.id}/pacing/fix`, { method: "POST" }), (r) => `✂ Tempo ${r.before.score} → ${r.after.score}/100 · ${r.changes.length} úprav${r.resetProduction ? " · audio/video se vytvoří znovu" : ""}`);
    };
}

/** Přehled dílu: náklady (odhad × skutečnost), časy kroků, hlasování a milníky. */
async function renderReportPanel(ep) {
  const r = await api(`/api/episodes/${ep.id}/report`).catch(() => null);
  if (!r) return "";
  const money = (n) => (n === null ? "?" : `${n.toFixed(n !== 0 && Math.abs(n) < 0.1 ? 4 : 2)} ${esc(r.currency)}`);
  const qty = (a, unit) => (a ? `${a.quantity.toLocaleString("cs-CZ")} ${esc(unit)} · ${money(a.cost)}` : "–");
  const secs = (x) => (x === null ? "–" : x >= 90 ? `${Math.floor(x / 60)} min ${Math.round(x % 60)} s` : `${x.toFixed(1)} s`);
  const STEP_STATUS = { done: "hotovo", failed: "selhalo", running: "běží", pending: "čeká" };
  const STEP = { close_voting: "Uzavření kola", script: "Scénář", audio: "Audio", video: "Video", package: "Balíček", approval: "Schválení", publish: "Publikace" };
  const votes = r.voting
    .map(
      (v) => `<li><b>${v.role === "basis" ? "Kolo dílu" : "Navazující kolo"}</b> <code>${esc(v.id)}</code> · ${v.directVotes} hlasů z aplikace + ${v.externalVotes} ze sítí · ${v.points} b.
        ${v.result ? ` · vítěz <b>${esc(v.result.winnerOptionId)}</b> (${v.result.outcome === "funded" ? "splněno" : "nouzově"})` : ""}
        ${v.external.length ? `<br /><span class="muted small">${v.external.map((e) => `${esc(e.label)}: ${e.votes} hlasů, ${e.points} b.`).join(" · ")}</span>` : ""}</li>`,
    )
    .join("");
  return `<details class="plan report-panel" id="report-panel"><summary>📊 Přehled dílu: náklady ${money(r.costs.actualTotal)} (odhad ${money(r.costs.estimatedTotal)}) · práce ${secs(r.timing.workSec)}</summary>
    <table class="report-table"><thead><tr><th>Položka</th><th>Poskytovatel</th><th>Odhad</th><th>Skutečnost</th></tr></thead><tbody>
      ${r.costs.lines.map((l) => `<tr title="${esc(l.note)}"><td>${esc(l.label)}</td><td>${esc(l.provider)}</td><td>${qty(l.estimated, l.unit)}</td><td>${qty(l.actual, l.unit)}</td></tr>`).join("")}
    </tbody></table>
    <table class="report-table"><thead><tr><th>Krok</th><th>Stav</th><th>Pokusy</th><th>Čas</th></tr></thead><tbody>
      ${r.steps.map((s) => `<tr><td>${STEP[s.step] ?? esc(s.step)}</td><td>${STEP_ICON[s.status] ?? ""} ${STEP_STATUS[s.status] ?? esc(s.status)}</td><td>${s.attempts}</td><td>${secs(s.totalSec)}</td></tr>`).join("")}
    </tbody></table>
    <h5>🗳 Hlasování a milníky</h5><ul>${votes}</ul>
    <p class="small">Kasa ${r.treasury.balance} ${esc(r.treasury.currency)}${r.treasury.milestonesReached.length ? ` · 🏆 ${r.treasury.milestonesReached.map((m) => esc(m.title)).join(", ")}` : ""}${r.treasury.nextMilestone ? ` · další: ${esc(r.treasury.nextMilestone.title)} (chybí ${r.treasury.nextMilestone.missing})` : ""}</p>
    ${r.warnings.map((w) => `<p class="warning small">⚠ ${esc(w)}</p>`).join("")}
    <div class="row"><button class="small ghost" id="btn-report-md">📄 Report (Markdown)</button><button class="small ghost" id="btn-report-save">💾 Uložit report</button></div>
  </details>`;
}

function bindReportPanel(el, ep) {
  const md = el.querySelector("#btn-report-md");
  if (md) md.onclick = () => openApi(`/api/episodes/${ep.id}/report?format=md`);
  const save = el.querySelector("#btn-report-save");
  if (save) save.onclick = () => action(() => api(`/api/episodes/${ep.id}/report`, { method: "POST" }), () => `💾 Uloženo: episodes/${ep.id}/report.json + report.md`);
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

// ── Komunita (krok 8): výzvy, hlasování o detailech, speciální zápasy, milníky, nápady diváků ──
const CE_KIND = { challenge: "🎯 Výzva", detail_vote: "🗳 Hlasování o detailu", special_match: "🏒 Speciální zápas", milestone: "🏆 Milník kasy", idea: "💡 Nápad diváka" };
const CE_STATUS = { proposed: "čeká na schválení", open: "probíhá", approved: "připraveno do dílu", used: "použito v dílu", rejected: "zamítnuto", expired: "vypršelo" };
const CE_FIELD = { text: "heslo / nápis", character: "postava", match: "soupeř / zápas", location: "místo", custom: "detail" };
const CE_METRIC = { points: "bodů", votes: "hlasů", interactions: "interakcí", like: "lajků", comment: "komentářů", share: "sdílení", follow: "sledujících" };
let communityShowAll = false;
let communityMax = 2;
let communityFormOpen = false;
/** Rozepsaný formulář přežije automatické obnovení stránky (každých 15 s). */
let communityDraft = null;

const fmtDate = (iso) => new Date(iso).toLocaleString("cs-CZ", { dateStyle: "short", timeStyle: "short" });
const communityUser = () => {
  const typed = $("#voter-id")?.value.trim() || localStorage.getItem("voterId");
  const id = typed || prompt("Tvoje přezdívka:", "")?.trim();
  if (!id) throw new Error("Vyplň přezdívku.");
  localStorage.setItem("voterId", id);
  return id;
};

function renderCommunityEvent(e) {
  const p = e.poll;
  const total = p ? p.votes.length : 0;
  const pollOpen = e.status === "open" && p;
  const pollHtml = p
    ? `<p class="small"><b>${esc(p.question)}</b> <span class="muted">· ${esc(CE_FIELD[p.field] ?? p.field)} · ${total} hlasů (min. ${p.minVotes})${pollOpen ? ` · do ${fmtDate(p.closesAt)}` : ""}</span></p>
       <ul class="ce-poll">${p.options
         .map((o) => {
           const pct = total ? Math.round((o.votes / total) * 100) : 0;
           const won = e.result && e.result.value === o.value;
           return `<li class="${won ? "won" : ""}"><span>${won ? "✅ " : ""}${esc(o.label)}${o.suggestedBy ? ` <span class="muted small">(návrh: ${esc(o.suggestedBy)})</span>` : ""}</span>
             <span class="row"><span class="muted small">${o.votes} · ${pct} %</span>${pollOpen ? `<button class="small" data-ce-vote="${esc(e.id)}" data-opt="${esc(o.id)}">Hlasovat</button>` : ""}</span>
             <div class="bar"><span style="width:${pct}%"></span></div></li>`;
         })
         .join("")}</ul>`
    : "";
  const ch = e.challenge;
  const chPct = ch ? Math.min(100, Math.round((ch.progress / ch.target) * 100)) : 0;
  const chHtml = ch
    ? `<p class="small">Cíl: <b>${ch.target} ${esc(CE_METRIC[ch.metric] ?? ch.metric)}</b> do ${fmtDate(ch.endsAt)} · odměna: <i>${esc(ch.reward)}</i></p>
       <div class="progress"><span style="width:${chPct}%"></span></div><p class="muted small">${ch.progress} / ${ch.target} (${chPct} %)</p>`
    : "";
  const tr = e.trigger;
  const trHtml = tr
    ? `<p class="small">Spustí se při: ${
        tr.milestoneId ? `milníku <b>${esc(state.world.milestones.find((m) => m.id === tr.milestoneId)?.title ?? tr.milestoneId)}</b>` : ""
      }${tr.milestoneId && tr.treasuryTotal !== null ? " nebo " : ""}${tr.treasuryTotal !== null ? `celkem vybráno <b>${tr.treasuryTotal} ${esc(cur())}</b> (teď ${state.world.treasury.totalRaised})` : ""}</p>`
    : "";
  const buttons = [
    e.status === "proposed" ? `<button class="small" data-ce-approve="${esc(e.id)}">✔ Schválit</button>` : "",
    pollOpen && p.allowSuggestions ? `<button class="small ghost" data-ce-suggest="${esc(e.id)}">➕ Navrhnout možnost</button>` : "",
    pollOpen ? `<button class="small ghost" data-ce-close="${esc(e.id)}" data-total="${total}" data-min="${p.minVotes}">🔒 Uzavřít hlasování</button>` : "",
    ["proposed", "open", "approved"].includes(e.status) ? `<button class="small ghost" data-ce-reject="${esc(e.id)}" title="Zamítnout / stáhnout">✖</button>` : "",
  ].join("");
  return `<div class="ce st-${e.status}">
    <div class="ce-head"><span><b>${esc(CE_KIND[e.kind] ?? e.kind)}:</b> ${esc(e.title)}</span>
      <span class="row"><span class="ce-status ${e.status}">${esc(CE_STATUS[e.status] ?? e.status)}${e.usedInEpisode ? ` ${e.usedInEpisode}` : ""}</span><code class="small muted" title="ID pro CLI">${esc(e.id.split("-").slice(0, 2).join("-"))}</code></span></div>
    ${e.description ? `<p class="small">${esc(e.description)}</p>` : ""}
    <p class="muted small">${e.source.type === "viewer" ? `navrhl(a) <b>${esc(e.source.by)}</b>` : e.source.type === "system" ? "systém" : `tým (${esc(e.source.by)})`}${e.source.platform ? ` · ${esc(e.source.platform)}` : ""} · priorita ${e.priority}${e.targetEpisode ? ` · od dílu ${e.targetEpisode}` : ""}</p>
    ${pollHtml}${chHtml}${trHtml}
    ${e.result ? `<p class="ce-result">✅ ${esc(e.result.label)}${e.result.label !== e.result.value ? `: <b>${esc(e.result.value)}</b>` : ""} <span class="muted small">(${esc(e.result.detail)})</span></p>` : ""}
    ${buttons ? `<div class="row">${buttons}</div>` : ""}
  </div>`;
}

function communityFormHtml() {
  const milestones = state.world.milestones.filter((m) => !m.reached);
  return `<details class="ingest" id="ce-form-box" ${communityFormOpen ? "open" : ""}><summary>➕ Nová komunitní událost / nápad</summary>
    <form class="ce-form" id="ce-form">
      <div class="grid2">
        <label>Typ<select name="kind">${Object.entries(CE_KIND).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
        <label>Název<input name="title" maxlength="120" required placeholder="např. Nápis na nové dresy" /></label>
      </div>
      <label>Popis / zadání pro scenáristu<input name="description" maxlength="600" placeholder="Co přesně se má v dílu stát (nepovinné)" /></label>
      <div class="ce-kind" data-for="detail_vote special_match">
        <div class="grid2">
          <label>Otázka<input name="question" maxlength="200" placeholder="Co bude na dresech?" /></label>
          <label>O čem se hlasuje<select name="field">${Object.entries(CE_FIELD).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
        </div>
        <label>Možnosti (každá na nový řádek; u postav/míst stačí jméno)<textarea name="options" placeholder="Za Boženu!&#10;Led je náš&#10;Offside navždy"></textarea></label>
      </div>
      <div class="ce-kind grid2" data-for="challenge">
        <label>Metrika<select name="metric">${Object.entries(CE_METRIC).map(([k, v]) => `<option value="${k}" ${k === "share" ? "selected" : ""}>${v}</option>`).join("")}</select></label>
        <label>Cíl<input name="target" type="number" min="1" value="50" /></label>
        <label style="grid-column:1/-1">Odměna (co se po splnění stane v dílu)<input name="reward" maxlength="300" placeholder="Trenér Bohouš si oholí knír" /></label>
      </div>
      <div class="ce-kind grid2" data-for="milestone">
        <label>Milník kasy<select name="milestoneId"><option value="">– žádný –</option>${milestones.map((m) => `<option value="${esc(m.id)}">${esc(m.title)} (${m.target})</option>`).join("")}</select></label>
        <label>nebo celkem vybráno<input name="treasuryTotal" type="number" min="1" placeholder="${state.world.treasury.totalRaised + 100}" /></label>
      </div>
      <div class="grid2">
        <label class="row" style="flex-direction:row;align-items:center"><input type="checkbox" name="viewer" /> nápad diváka (projde schválením)</label>
        <label>Autor / platforma<input name="by" maxlength="64" placeholder="přezdívka · instagram" /></label>
      </div>
      <div class="row"><button type="submit">Založit</button><span class="muted small">Schválené události se automaticky zapracují do dalšího dílu (max. ${communityMax} na díl).</span></div>
    </form></details>`;
}

function bindCommunityForm(el) {
  const form = el.querySelector("#ce-form");
  const box = el.querySelector("#ce-form-box");
  box.ontoggle = () => (communityFormOpen = box.open);
  const sync = () => {
    const kind = form.elements.namedItem("kind").value;
    form.querySelectorAll(".ce-kind").forEach((d) => (d.style.display = d.dataset.for.split(" ").includes(kind) ? "" : "none"));
  };
  // Pozor: form.title / form.target jsou atributy formuláře – pole čteme přes elements.
  const f = (name) => form.elements.namedItem(name);
  f("kind").onchange = sync;
  sync();
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const val = (name) => f(name).value.trim();
    const kind = val("kind");
    const [by, platform] = val("by").split("·").map((s) => s.trim());
    const viewer = f("viewer").checked;
    const body = { kind, title: val("title"), description: val("description") || undefined };
    if (viewer || by) body.source = { type: viewer ? "viewer" : "team", by: by || undefined, platform: platform || null };
    if (kind === "detail_vote" || kind === "special_match") {
      const options = val("options").split("\n").map((s) => s.trim()).filter(Boolean).map((label) => ({ label }));
      if (options.length) body.poll = { question: val("question") || body.title, field: kind === "special_match" ? "match" : val("field"), options };
    }
    if (kind === "challenge") body.challenge = { metric: val("metric"), target: Number(val("target")), reward: val("reward") };
    if (kind === "milestone") body.trigger = { milestoneId: val("milestoneId") || null, treasuryTotal: val("treasuryTotal") ? Number(val("treasuryTotal")) : null };
    communityDraft = null;
    communityFormOpen = false;
    action(() => api("/api/community", { method: "POST", body }), (e) => `${CE_KIND[e.kind]} „${e.title}“ – ${CE_STATUS[e.status]}.`);
  };
}

async function renderCommunity() {
  const el = $("#community");
  const data = await api("/api/community").catch((err) => {
    el.innerHTML = `<p class="warning">${esc(err.message)}</p>`;
    return null;
  });
  if (!data) return;
  const oldForm = $("#ce-form");
  if (oldForm) communityDraft = [...oldForm.elements].filter((x) => x.name).map((x) => [x.name, x.type === "checkbox" ? x.checked : x.value]);
  communityMax = data.maxPerEpisode ?? 2;
  const active = data.events.filter((e) => ["proposed", "open", "approved"].includes(e.status));
  const shown = communityShowAll ? data.events : active;
  const hidden = data.events.length - active.length;
  $("#community-head").innerHTML = `<button class="small ghost" id="btn-library" title="Co z katalogu nápadů dostane příští díl">📚 Katalog nápadů</button>${
    hidden ? `<button class="small ghost" id="btn-ce-all">${communityShowAll ? "Jen aktivní" : `Vše (${data.events.length})`}</button>` : ""
  }`;
  el.innerHTML = `
    <div class="next-up"><b>Do dílu ${data.nextEpisode} půjde:</b>${
      data.next.length
        ? `<ul>${data.next.map((b) => `<li>${esc(CE_KIND[b.kind] ?? b.kind)}: <b>${esc(b.title)}</b>${b.value && b.value !== b.title ? ` → „${esc(b.value)}“` : ""}${b.credit ? ` <span class="muted small">· ${esc(b.credit)}</span>` : ""}</li>`).join("")}</ul>`
        : ' <span class="muted">zatím nic schváleného – díl použije jen nápady z katalogu.</span>'
    }</div>
    ${shown.length ? shown.map(renderCommunityEvent).join("") : '<p class="muted">Žádná aktivní událost. Založ výzvu, hlasování o nápisu nebo zapiš nápad diváka.</p>'}
    ${communityFormHtml()}`;
  if (communityDraft) {
    const form = $("#ce-form");
    for (const [name, v] of communityDraft) {
      const x = form.elements.namedItem(name);
      if (x) x.type === "checkbox" ? (x.checked = v) : (x.value = v);
    }
  }
  bindCommunityForm(el);
  const btnAll = $("#btn-ce-all");
  if (btnAll) btnAll.onclick = () => ((communityShowAll = !communityShowAll), renderCommunity());
  $("#btn-library").onclick = async () => {
    const pick = await api("/api/library").catch((err) => toast(err.message, true));
    if (!pick) return;
    const sec = (title, items) => (items.length ? [`${title}:`, ...items.map((i) => `  • ${i.title} – ${i.text ?? i.question ?? ""}`)] : []);
    alert(
      [
        `Katalog nápadů pro další díl (rotace bez opakování):`,
        ...sec("Scény", pick.scenes),
        ...sec("Zvraty", pick.twists),
        ...sec("Dilemata k hlasování", pick.dilemmas),
        ...sec("Nouzová řešení", pick.fallbacks),
        ...(pick.avoid.titles.length ? ["", `Nedávno použité (neopakovat): ${pick.avoid.titles.join(", ")}`] : []),
      ].join("\n"),
    );
  };
  el.querySelectorAll("[data-ce-vote]").forEach(
    (b) =>
      (b.onclick = () => {
        let voterId;
        try {
          voterId = communityUser();
        } catch (err) {
          return toast(err.message, true);
        }
        action(() => api(`/api/community/${encodeURIComponent(b.dataset.ceVote)}/vote`, { method: "POST", body: { voterId, optionId: b.dataset.opt } }), "🗳 Hlas započítán.");
      }),
  );
  el.querySelectorAll("[data-ce-suggest]").forEach(
    (b) =>
      (b.onclick = () => {
        const label = prompt("Tvůj návrh (nová možnost):", "")?.trim();
        if (!label) return;
        let by;
        try {
          by = communityUser();
        } catch (err) {
          return toast(err.message, true);
        }
        action(() => api(`/api/community/${encodeURIComponent(b.dataset.ceSuggest)}/suggest`, { method: "POST", body: { by, label } }), `➕ Návrh „${label}“ přidán.`);
      }),
  );
  el.querySelectorAll("[data-ce-close]").forEach(
    (b) =>
      (b.onclick = () => {
        const total = Number(b.dataset.total);
        const min = Number(b.dataset.min);
        const force = total < min;
        if (force && !confirm(total ? `Hlasování má jen ${total} z ${min} potřebných hlasů. Uzavřít i tak?` : "Hlasování nemá žádný hlas – vyprší bez výsledku. Pokračovat?")) return;
        action(() => api(`/api/community/${encodeURIComponent(b.dataset.ceClose)}/close`, { method: "POST", body: { force } }), (e) => (e.result ? `🔒 Vyhrálo „${e.result.label}“ – půjde do dílu.` : "Hlasování vypršelo bez výsledku."));
      }),
  );
  el.querySelectorAll("[data-ce-approve]").forEach(
    (b) => (b.onclick = () => action(() => api(`/api/community/${encodeURIComponent(b.dataset.ceApprove)}/approve`, { method: "POST", body: { by: "ui" } }), (e) => `✔ Schváleno – ${CE_STATUS[e.status]}.`)),
  );
  el.querySelectorAll("[data-ce-reject]").forEach(
    (b) =>
      (b.onclick = () => {
        const note = prompt("Důvod zamítnutí (nepovinné):", "");
        if (note === null) return;
        action(() => api(`/api/community/${encodeURIComponent(b.dataset.ceReject)}/reject`, { method: "POST", body: { by: "ui", note: note || undefined } }), "✖ Zamítnuto.");
      }),
  );
}

// ── Analytika (krok 8): zapojení, volby, délky, pipeline, ruční zásahy ──
let analyticsOpen = false;
const pctTxt = (x) => (x === null || x === undefined ? "–" : `${Math.round(x * 100)} %`);
const mmss = (sec) => (sec === null || sec === undefined ? "–" : `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`);

async function renderAnalytics() {
  const el = $("#analytics");
  $("#analytics-head").innerHTML = `${analyticsOpen ? '<button class="small ghost" id="btn-an-md">📄 Report (Markdown)</button>' : ""}<button class="small ${analyticsOpen ? "ghost" : ""}" id="btn-an-toggle">${analyticsOpen ? "Skrýt" : "Zobrazit přehled"}</button>`;
  $("#btn-an-toggle").onclick = () => ((analyticsOpen = !analyticsOpen), renderAnalytics());
  if (!analyticsOpen) {
    el.innerHTML = '<p class="muted small">Které volby přinesly nejvíc zapojení, jak dopadají délky a kde vzniká nejvíc ručních zásahů.</p>';
    return;
  }
  $("#btn-an-md").onclick = () => openApi("/api/analytics?format=md");
  const r = await api("/api/analytics").catch((err) => {
    el.innerHTML = `<p class="warning">${esc(err.message)}</p>`;
    return null;
  });
  if (!r) return;
  const t = r.totals;
  const kpi = (v, label) => `<div class="kpi"><b>${v}</b><span>${label}</span></div>`;
  const maxArea = Math.max(1, ...r.interventionsByArea.map((a) => a.count));
  const eps = r.episodes.filter((e) => !e.removed);
  el.innerHTML = `
    <div class="kpis">
      ${kpi(t.episodes, "dílů")}
      ${kpi(t.roundsClosed, "uzavřených kol")}
      ${kpi(t.votes, "hlasů celkem")}
      ${kpi(t.avgActionsPerRound ?? "–", "Ø zapojení / uzavřené kolo")}
      ${kpi(pctTxt(t.fundedRate), "voleb splněno")}
      ${kpi(mmss(t.avgDurationSec), "Ø délka videa / audia")}
      ${kpi(t.avgPipelineWorkSec === null ? "–" : t.avgPipelineWorkSec < 1 ? "< 1 s" : `${Math.round(t.avgPipelineWorkSec)} s`, "práce pipeline / díl")}
      ${kpi(t.interventions, "ručních zásahů")}
      ${kpi(t.communityUsed, "komunitních událostí v dílech")}
    </div>
    ${r.insights.length ? `<ul class="insights">${r.insights.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>` : ""}
    <h4>Kola podle zapojení</h4>
    ${
      r.topRounds.length
        ? `<table class="an-table"><tr><th>Otázka</th><th class="num">Zapojení</th><th class="num">Hlasy</th><th>Vítěz</th><th>Výsledek</th></tr>${r.topRounds
            .slice(0, 6)
            .map(
              (x) =>
                `<tr><td>${esc(x.question)}</td><td class="num">${x.actions}</td><td class="num">${x.votes}</td><td>${esc(x.winner ?? "–")}${x.winnerShare !== null ? ` <span class="muted">(${pctTxt(x.winnerShare)})</span>` : ""}</td><td>${x.outcome === "funded" ? "✅ splněno" : x.outcome === "fallback" ? "🛠 nouzově" : '<span class="muted">běží</span>'}</td></tr>`,
            )
            .join("")}</table>`
        : '<p class="muted small">Zatím žádné kolo.</p>'
    }
    <h4>Nejsilnější možnosti</h4>
    ${
      r.topOptions.length
        ? `<table class="an-table"><tr><th>Možnost</th><th class="num">Hlasy</th><th class="num">Váha</th><th class="num">Cena</th><th>Vyhrála</th></tr>${r.topOptions
            .slice(0, 6)
            .map((o) => `<tr><td>${esc(o.label)}</td><td class="num">${o.votes}</td><td class="num">${pctTxt(o.share)}</td><td class="num">${o.cost}</td><td>${o.won ? "✅" : "–"}</td></tr>`)
            .join("")}</table>`
        : ""
    }
    <h4>Díly</h4>
    ${
      eps.length
        ? `<table class="an-table"><tr><th>Díl</th><th>Volba</th><th class="num">Délka / cíl</th><th class="num">Pipeline</th><th class="num">Zásahy</th><th class="num">Komunita</th><th class="num">Odezva</th></tr>${eps
            .map(
              (e) =>
                `<tr><td>${esc(e.episodeId)}</td><td>${e.outcome === "funded" ? "✅" : "🛠"} ${esc(e.winnerLabel)}</td><td class="num">${mmss(e.durationSec)} / ${mmss(e.targetSec)}${e.lengthDeviationPct !== null ? ` <span class="muted">(${e.lengthDeviationPct > 0 ? "+" : ""}${Math.round(e.lengthDeviationPct)} %)</span>` : ""}</td><td class="num">${e.pipeline.workSec ? (e.pipeline.workSec < 1 ? "< 1 s" : `${Math.round(e.pipeline.workSec)} s`) : "–"}${e.pipeline.failures ? ` <span class="warning">${e.pipeline.failures}×❌</span>` : ""}</td><td class="num">${e.interventions.total}</td><td class="num">${e.community.incorporated}/${e.community.events}</td><td class="num">${e.response.actions ?? "–"}</td></tr>`,
            )
            .join("")}</table>`
        : '<p class="muted small">Zatím žádný vygenerovaný díl.</p>'
    }
    <h4>Kde vzniká nejvíc ručních zásahů</h4>
    ${
      r.interventionsByArea.length
        ? r.interventionsByArea
            .map(
              (a) =>
                `<div class="hbar" title="${esc(Object.entries(a.kinds).map(([k, n]) => `${k}: ${n}`).join(", "))}"><span>${esc(a.label)}</span><div class="bar"><span style="width:${Math.round((a.count / maxArea) * 100)}%"></span></div><b>${a.count}</b></div>`,
            )
            .join("")
        : '<p class="muted small">Zatím bez ručních zásahů. 👍</p>'
    }`;
}

// ── Publikační kalendář (krok 9) ────────────────────────────────────────────

let distEpisode = "";
const DIST_STATUS = { prepared: "📦 připraveno", scheduled: "🗓 naplánováno", published: "✅ zveřejněno", skipped: "⏭ vynecháno" };
const DIST_ASSET = { full_episode: "hlavní díl", daily_short: "krátký díl", teaser: "upoutávka" };
const fmtWhen = (iso, tz) => (iso ? new Date(iso).toLocaleString("cs-CZ", { timeZone: tz, weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }) : "–");

async function renderDistribution() {
  const el = $("#distribution");
  const eps = state.episodes;
  if (distEpisode && !eps.some((e) => e.id === distEpisode)) distEpisode = "";
  $("#distribution-head").innerHTML = `
    <select id="dist-episode" title="Filtr dílu"><option value="">Všechny díly</option>${eps
      .map((e) => `<option value="${esc(e.id)}" ${e.id === distEpisode ? "selected" : ""}>${e.format === "daily_short" ? "📱" : "🖥"} Díl ${e.episodeNumber}</option>`)
      .join("")}</select>
    ${eps.length ? `<button class="small" id="btn-dist-plan" title="Připraví výstupy a texty pro všechny povolené platformy">📦 Připravit výstupy ${esc(distEpisode || eps.at(-1).id)}</button>` : ""}
    <button class="small ghost" id="btn-dist-md">📄 Kalendář (Markdown)</button>`;
  $("#dist-episode").onchange = (e) => ((distEpisode = e.target.value), renderDistribution());
  $("#btn-dist-md").onclick = () => openApi(`/api/distribution?format=md${distEpisode ? `&episode=${encodeURIComponent(distEpisode)}` : ""}`);
  const planBtn = $("#btn-dist-plan");
  if (planBtn) {
    planBtn.onclick = () => {
      const id = distEpisode || eps.at(-1).id;
      action(
        () => api(`/api/distribution/plan/${encodeURIComponent(id)}`, { method: "POST" }),
        (r) => `📦 ${id}: ${r.entries.length} výstupů (${r.entries.filter((e) => e.ready).length} připraveno k odeslání). Texty v episodes/${id}/distribution/.`,
      );
    };
  }
  const view = await api(`/api/distribution${distEpisode ? `?episode=${encodeURIComponent(distEpisode)}` : ""}`).catch((err) => {
    el.innerHTML = `<p class="warning">${esc(err.message)}</p>`;
    return null;
  });
  if (!view) return;
  const label = Object.fromEntries(view.platforms.map((p) => [p.id, p.label]));
  const c = view.counts;
  const summary = `<div class="kpis">${Object.entries(DIST_STATUS)
    .map(([k, l]) => `<div class="kpi"><b>${c[k] ?? 0}</b><span>${l}</span></div>`)
    .join("")}</div>`;
  if (!view.entries.length) {
    el.innerHTML = `${summary}<p class="muted small">Zatím žádné výstupy. Po renderu videa / přípravě balíčku se kalendář naplní sám (config/distribution.json › autoPlan), nebo klikni na „Připravit výstupy“. Hlavní díl jde na YouTube/Facebook/web v 16:9, krátké díly a upoutávky v 9:16 na Shorts, TikTok a Reels – každá platforma s vlastním popiskem a výzvou k hlasování.</p>`;
    return;
  }
  const actions = (e) => {
    const b = (act, text, title) => `<button class="small ghost" data-dist="${act}" data-id="${esc(e.id)}" title="${esc(title)}">${text}</button>`;
    return [
      b("texts", "📝", "Texty pro platformu (název, popisek, CTA, hashtagy)"),
      e.status === "prepared" && e.ready ? b("schedule", "🗓", "Naplánovat na nejbližší volný slot platformy") : "",
      (e.status === "prepared" || e.status === "scheduled") && e.ready ? b("publish", "✅", "Označit jako zveřejněné (v DRY_RUN jen záznam)") : "",
      e.status === "prepared" || e.status === "scheduled" ? b("skip", "⏭", "Na tuto platformu neposílat") : "",
      e.status === "scheduled" || e.status === "skipped" ? b("unschedule", "↩", "Zpět mezi připravené") : "",
    ].join("");
  };
  el.innerHTML = `${summary}
    <table class="an-table dist-table"><tr><th>Kdy</th><th>Platforma</th><th>Díl / výstup</th><th>Formát</th><th>Stav</th><th></th></tr>${view.entries
      .map(
        (e) => `<tr class="dist-${e.status}"><td>${e.status === "published" ? fmtWhen(e.publishedAt, view.timezone) : e.status === "scheduled" ? fmtWhen(e.scheduledAt, view.timezone) : "–"}</td>
          <td>${esc(label[e.platform] ?? e.platform)}</td>
          <td>${esc(e.episodeId)} · ${DIST_ASSET[e.asset] ?? e.asset}${e.durationSec ? ` <span class="muted">(${tc(e.durationSec)})</span>` : ""}</td>
          <td>${esc(e.aspect ?? "–")}</td>
          <td>${DIST_STATUS[e.status]}${e.dryRun ? ' <span class="muted small">(dry-run)</span>' : ""}${e.url ? ` · <a href="${esc(e.url)}" target="_blank" rel="noopener">odkaz</a>` : ""}${e.ready ? "" : `<br /><span class="warning small">⚠ ${esc(e.blockers.join(" "))}</span>`}</td>
          <td class="row">${actions(e)}</td></tr>`,
      )
      .join("")}</table>
    <p class="muted small">Časy v pásmu ${esc(view.timezone)}. Sloty a platformy: config/distribution.json. Texty a CTA se ukládají do episodes/&lt;díl&gt;/distribution/.</p>
    <div id="dist-texts"></div>`;
  el.querySelectorAll("[data-dist]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.id;
      const act = btn.dataset.dist;
      const path = `/api/distribution/${encodeURIComponent(id)}`;
      if (act === "texts") {
        const e = view.entries.find((x) => x.id === id);
        const t = e.texts;
        $("#dist-texts").innerHTML = `<details class="plan" open><summary>📝 ${esc(label[e.platform] ?? e.platform)} – ${DIST_ASSET[e.asset]} (${esc(e.id)})</summary>
          ${t.title ? `<p><b>${esc(t.title)}</b></p>` : ""}<pre class="dist-caption">${esc(t.caption)}</pre>
          ${t.firstComment ? `<p class="muted small">Připnutý komentář:</p><pre class="dist-caption">${esc(t.firstComment)}</pre>` : ""}
          ${t.warnings.map((w) => `<p class="warning small">⚠ ${esc(w)}</p>`).join("")}
          <p class="muted small">Soubor: ${e.file ? `<a href="${media(e.file)}" target="_blank">${esc(e.file)}</a>` : "–"} · text: ${esc(e.textFile ?? "–")}</p></details>`;
        return;
      }
      if (act === "publish") {
        const url = prompt("URL zveřejněného videa (nepovinné):", "") ?? null;
        if (url === null) return;
        return action(() => api(`${path}/publish`, { method: "POST", body: url ? { url } : {} }), (r) => `✅ ${r.entries.map((x) => x.id).join(", ")} – zveřejněno${r.entries[0]?.dryRun ? " (DRY_RUN – jen záznam)" : ""}.`);
      }
      const done = { schedule: "🗓 Naplánováno", skip: "⏭ Vynecháno", unschedule: "↩ Vráceno mezi připravené" }[act];
      action(
        () => api(`${path}/${act}`, { method: "POST", body: {} }),
        (r) => `${done}: ${r.entries.map((x) => `${x.id}${x.status === "scheduled" ? ` (${fmtWhen(x.scheduledAt, view.timezone)})` : ""}`).join(", ")}`,
      );
    };
  });
}

async function refresh() {
  // Zachovat rozepsanou přezdívku/posílení přes překreslení.
  const typedUser = $("#voter-id")?.value;
  state = await api("/api/state");
  renderHeader();
  renderStudio();
  renderStartGuide();
  renderTreasury();
  renderRound();
  renderCountdown();
  if (typedUser) $("#voter-id") && ($("#voter-id").value = typedUser);
  renderPipeline();
  await renderOps();
  await renderCommunity();
  await renderDistribution();
  await renderAnalytics();
  renderEpisodeTabs();
  renderCharacters();
  await renderEpisode();
}

$("#btn-reset").onclick = () => {
  if (!confirm("Začít seriál znovu od 1. dílu? Vygenerované díly, hlasy a kasa se vrátí na začátek – současný stav se předtím uloží jako záloha (jde vrátit v záložce Statistiky a provoz).")) return;
  selectedEpisodeId = null;
  action(() => api("/api/reset", { method: "POST" }), "Hotovo – seriál začíná znovu 1. dílem.").then(() => showTab("studio"));
};

setInterval(renderCountdown, 1000);
// Průběžné výsledky: obnova stavu každých 15 s (když uživatel zrovna nepíše).
setInterval(() => {
  if (!["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName)) refresh().catch(() => {});
}, 15000);

refresh().catch((err) => toast(err.message, true));
