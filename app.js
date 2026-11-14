/* Name Picker — pairwise baby-name ranking.
   Vanilla JS, no build step, no network calls. Everything stays in localStorage. */

(() => {
  "use strict";

  const DATA = window.NAME_DATA || { countries: [] };
  const COUNTRIES = DATA.countries || [];
  const COUNTRY = {};
  COUNTRIES.forEach((c) => { COUNTRY[c.k] = c; });

  /* countries asked for that have no usable public list yet */
  const MISSING = [
    ["sg", "Singapore"], ["ca", "Canada"], ["pr", "Puerto Rico"], ["tw", "Taiwan"],
    ["qa", "Qatar"], ["ae", "United Arab Emirates"], ["sa", "Saudi Arabia"],
    ["nz", "New Zealand"],
  ];

  const norm = (s) => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
  const chipLabel = (c) => (c.k === "us" ? "USA"
    : c.label === "Czech Republic" ? "Czechia"
      : c.label === "United Kingdom" ? "UK" : c.label);

  /* one index of every name for the chosen sex: name -> country ranks */
  let NAMES = [];
  const NAME_BY_KEY = new Map();
  let indexSex = null;

  function buildIndex(sex) {
    indexSex = sex;
    NAMES = [];
    NAME_BY_KEY.clear();
    COUNTRIES.forEach((c) => {
      const lists = sex === "boy" ? [["b", c.boys]]
        : sex === "girl" ? [["g", c.girls]]
          : [["g", c.girls], ["b", c.boys]];
      lists.forEach(([tag, names]) => {
        (names || []).forEach((name, i) => {
          const k = norm(name);
          let rec = NAME_BY_KEY.get(k);
          if (!rec) {
            rec = { name, ranks: {}, best: Infinity, bestK: null, inAll: 0, sexes: new Set() };
            NAME_BY_KEY.set(k, rec);
            NAMES.push(rec);
          } else if (/[^\x00-\x7F]/.test(name) && !/[^\x00-\x7F]/.test(rec.name)) {
            rec.name = name;                    // keep the spelling with accents
          }
          const rank = i + 1;
          const seen = rec.ranks[c.k];
          rec.ranks[c.k] = seen ? Math.min(seen, rank) : rank;
          rec.inAll += 1;
          rec.sexes.add(tag);
          if (rank < rec.best) { rec.best = rank; rec.bestK = c.k; }
        });
      });
    });
    NAMES.sort((x, y) => x.best - y.best || y.inAll - x.inAll || x.name.localeCompare(y.name));
    (settings.custom || []).forEach((name) => addCustomName(name, true));
  }

  const countryCount = (c, sex) =>
    sex === "boy" ? c.boys.length : sex === "girl" ? c.girls.length : c.girls.length + c.boys.length;

  const codeOf = (k) => k.toUpperCase();
  const labelOf = (k) => (COUNTRY[k] ? COUNTRY[k].label : k);

  const STORE = "namepicker:v4";
  const SAVES = "namepicker:saves:v1";
  const HISTORY = "namepicker:history:v1";
  const BOARD_N = 20;             // how deep a run feeds the all-time leaderboard
  const STORE_TOP = 50;           // how much of a run is kept for movement comparisons
  const ELO_START = 1500;
  const ELO_K = 16;
  const FINAL_BOARD = 8;          // at this size the duels take over
  const REASSESS_SIZES = [6, 10, 20, 50];
  const MAX_SAVES = 3;

  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const clone = (o) => JSON.parse(JSON.stringify(o));

  /* first name + surname, as two spans so the first name stays dominant */
  const surname = () => settings.surname || "";

  function nameEl(name, cls = "nm") {
    const wrap = el("span", cls);
    wrap.append(document.createTextNode(name + (surname() ? " " : "")));
    if (surname()) wrap.append(el("span", "surname", surname()));
    return wrap;
  }
  const fullName = (name) => (surname() ? `${name} ${surname()}` : name);

  const settings = {
    sex: "girl",             // girl / boy / both
    pools: ["ie", "de", "us"],
    deckKey: "quick",        // 150 by default; parents can keep going after
    surname: (DATA.surnameDefault || ""),
    custom: [],              // names the user typed in themselves
  };
  const DUEL_GROUP = 4;      // head-to-head stage: pick one of up to four
  let run = null;
  let reassessN = 10;

  const nf = new Intl.NumberFormat("en-US");
  const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`;

  /* --------------------------------------------------------------- pools */

  const poolFor = (pools) => NAMES.filter((n) => n.custom || pools.some((c) => n.ranks[c]));

  /* a name the user typed in: no country ranks, always in the deck */
  function addCustomName(raw, silent) {
    const name = String(raw || "").normalize("NFC").replace(/\s+/g, " ").trim().slice(0, 28);
    if (!name) return null;
    const k = norm(name);
    const existing = NAME_BY_KEY.get(k);
    if (existing) {
      if (existing.custom && !silent) toast("Already in the list");
      return existing;
    }
    const rec = { name, ranks: {}, best: Infinity, bestK: null, inAll: 0, custom: true, sexes: new Set() };
    NAME_BY_KEY.set(k, rec);
    NAMES.push(rec);
    if (!silent) {
      settings.custom = [...(settings.custom || []).filter((n) => norm(n) !== k), name];
      save();
    }
    return rec;
  }

  function removeCustomName(name) {
    const k = norm(name);
    settings.custom = (settings.custom || []).filter((n) => norm(n) !== k);
    const i = NAMES.findIndex((n) => n.custom && norm(n.name) === k);
    if (i !== -1) {
      NAME_BY_KEY.delete(k);
      NAMES.splice(i, 1);
    }
    save();
  }
  const bestIn = (n, pools) => {
    const r = pools.map((c) => n.ranks[c]).filter(Boolean);
    return r.length ? Math.min(...r) : Infinity;
  };

  /* how many names a pool of countries holds in total (before dedupe) */
  const rawCount = (pools) =>
    pools.reduce((sum, k) => sum + (COUNTRY[k] ? countryCount(COUNTRY[k], settings.sex) : 0), 0);

  const DECK_SIZES = { quick: 150, standard: 400 };

  /* the swipe deck: every name from the chosen countries, best-known first,
     cut to the deck size */
  function deckFor(pools, deckKey) {
    const all = poolFor(pools).sort((a, b) => bestIn(a, pools) - bestIn(b, pools));
    const mine = all.filter((n) => n.custom);
    const rest = all.filter((n) => !n.custom);
    const cap = DECK_SIZES[deckKey] || all.length;
    return [...mine, ...rest].slice(0, Math.max(cap, mine.length));
  }

  /* kept for the head-to-head estimate */
  function poolForSize(pools, sizeKey) {
    return deckFor(pools, sizeKey);
  }

  /* picks needed to cull n names down to one, with groups of g */
  function tapCost(n, g) {
    let taps = 0;
    while (n > 1) {
      const groups = Math.ceil(n / (n > FINAL_BOARD ? g : 2));
      taps += groups;
      n = groups;
    }
    return taps;
  }

  /* -------------------------------------------------------------- set-up */

  function togglePool(k) {
    const on = settings.pools.includes(k);
    if (on && settings.pools.length === 1) return;
    settings.pools = on ? settings.pools.filter((x) => x !== k) : [...settings.pools, k];
    save();
    renderSetup();
  }

  let setupStep = 0;

  function renderSetup() {
    [0, 1, 2].forEach((i) => { $("step-" + i).hidden = setupStep !== i; });
    $("surname").value = settings.surname;
    if (setupStep === 0) renderSexOptions();
    if (setupStep === 2) renderCountries();
    $("btn-resume").hidden = !canResume();
    renderSaves();
  }

  const SEXES = [
    ["girl", "Girl", "girls' name records"],
    ["boy", "Boy", "boys' name records"],
    ["both", "Both", "every name from both lists"],
  ];

  function renderSexOptions() {
    const box = $("sex-options");
    box.innerHTML = "";
    SEXES.forEach(([k, title, sub]) => {
      const b = el("button", "opt");
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", settings.sex === k ? "true" : "false");
      b.innerHTML = `<span class="dot"></span><span><span class="name">${title}</span><span class="sub">${sub}</span></span>`;
      b.onclick = () => {
        settings.sex = k;
        buildIndex(k);
        save();
        renderSexOptions();
      };
      box.append(b);
    });
  }

  function canResume() {
    if (!run) return false;
    if (run.phase === "swipe") return run.pos < (run.deck || []).length;
    if (run.phase === "duel" || run.phase === "reassess") return run.alive && run.alive.length > 1;
    return false;
  }

  function renderCountries() {
    const chips = $("pool-chips");
    chips.innerHTML = "";
    COUNTRIES.forEach((c) => {
      const b = el("button", "chip");
      b.type = "button";
      b.dataset.k = c.k;
      b.setAttribute("aria-pressed", settings.pools.includes(c.k) ? "true" : "false");
      b.title = c.label;
      b.innerHTML = `<span class="lbl">${chipLabel(c)}</span><span class="n">${nf.format(countryCount(c, settings.sex))}</span>` +
        `<span class="src ${c.kind}" title="${c.kind === "births" ? "Recent birth records" : "All-age population list"}"></span>`;
      b.onclick = () => togglePool(c.k);
      chips.append(b);
    });
    MISSING.forEach(([, label]) => {
      const b = el("button", "chip off");
      b.type = "button";
      b.disabled = true;
      b.title = "No public name list found for this country yet";
      b.innerHTML = `<span class="lbl">${label}</span><span class="n">none</span>`;
      chips.append(b);
    });

    const pool = poolFor(settings.pools);
    const chosen = settings.pools.map(labelOf);
    const all = rawCount(settings.pools);
    const shared = pool.filter((n) => settings.pools.filter((k) => n.ranks[k]).length >= 2).length;
    $("pool-hint").textContent =
      `${plural(pool.length, "name", "names")} across ${chosen.length === 1 ? chosen[0] : plural(chosen.length, "country", "countries")}` +
      (chosen.length > 1 ? `, from ${nf.format(all)} list entries. ${nf.format(shared)} appear in more than one.` : ".");

    const decks = [
      ["quick", "Quick", "a 150-name deck"],
      ["standard", "Standard", "a 400-name deck"],
      ["all", "Everything", `${nf.format(pool.length)} names`],
    ];
    const so = $("size-options");
    so.innerHTML = "";
    decks.forEach(([k, title, sub]) => {
      const n = deckFor(settings.pools, k).length;
      const b = el("button", "opt");
      b.type = "button";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", settings.deckKey === k ? "true" : "false");
      b.innerHTML = `<span class="dot"></span><span><span class="name">${title}</span><span class="sub">${sub}</span></span>` +
        `<span class="cost">${nf.format(n)} swipes</span>`;
      b.onclick = () => { settings.deckKey = k; save(); renderCountries(); };
      so.append(b);
    });

    renderCustomList();
  }

  function renderCustomList() {
    const box = $("custom-list");
    box.innerHTML = "";
    (settings.custom || []).forEach((name) => {
      const chip = el("span", "chip own-chip");
      chip.append(el("span", "lbl", name));
      const x = el("button", "x", "\u00d7");
      x.type = "button";
      x.setAttribute("aria-label", `Remove ${name}`);
      x.onclick = () => {
        removeCustomName(name);
        renderCountries();
      };
      chip.append(x);
      box.append(chip);
    });
    const n = (settings.custom || []).length;
    $("custom-hint").textContent = n
      ? `${plural(n, "name", "names")} of your own, at the front of the deck.`
      : "Add any name you already love - it goes in the deck with the rest.";
  }

  /* --------------------------------------------------------- saved lists */

  function readSaves() {
    try { return JSON.parse(localStorage.getItem(SAVES)) || []; } catch (e) { return []; }
  }

  function readHistory() {
    try { return JSON.parse(localStorage.getItem(HISTORY)) || []; } catch (e) { return []; }
  }

  /* one summary row per finished run; a reassess replaces that run's row */
  function recordHistory() {
    if (!run) return;
    const order = orderNames();
    if (!order.length) return;
    const top = order.slice(0, STORE_TOP).map((i) => NAMES[i].name);
    const existing = readHistory().find((r) => r.id === run.id);
    const prev = existing && existing.prevTop
      ? existing.prevTop
      : (readHistory().find((r) => r.id !== run.id) || {}).top || [];
    const rec = {
      id: run.id,
      at: today(),
      size: (run.liked || []).length || order.length,
      swiped: (run.deck || []).length,
      picks: run.taps + (run.rs ? (run.rs.mode === "roundrobin" ? run.rs.pairs.length : run.rs.taps) : 0),
      winner: top[0],
      top,
      prevTop: prev,
      pools: [...run.pools],
      footer: footerFor(run.pools),
    };
    const list = readHistory().filter((r) => r.id !== rec.id);
    list.unshift(rec);
    try { localStorage.setItem(HISTORY, JSON.stringify(list.slice(0, 40))); } catch (e) {}
  }

  /* fold every run into one table: 20 points for first, 1 for twentieth */
  function leaderboard() {
    const rows = new Map();
    readHistory().forEach((rec) => {
      (rec.top || []).slice(0, BOARD_N).forEach((name, i) => {
        const r = rows.get(name) || { name, points: 0, runs: 0, best: 99, wins: 0, last: "" };
        r.points += Math.max(0, BOARD_N - i);
        r.runs += 1;
        r.best = Math.min(r.best, i + 1);
        if (i === 0) r.wins += 1;
        if (rec.at > r.last) r.last = rec.at;
        rows.set(name, r);
      });
    });
    return [...rows.values()].sort((a, b) =>
      b.wins - a.wins || b.points - a.points || a.best - b.best || a.name.localeCompare(b.name));
  }

  function today() {
    const d = new Date();
    const p = (x) => String(x).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function rememberRun() {
    if (!run) return;
    const order = orderNames();
    if (!order.length) return;
    const entry = {
      id: run.id || (run.id = "r" + Date.now()),
      at: today(),
      winner: NAMES[order[0]].name,
      size: (run.liked || []).length || order.length,
      picks: run.taps + (run.rs ? (run.rs.mode === "roundrobin" ? run.rs.pairs.length : run.rs.taps) : 0),
      run: clone(run),
    };
    const list = readSaves().filter((s) => s.id !== entry.id);
    list.unshift(entry);
    try {
      localStorage.setItem(SAVES, JSON.stringify(list.slice(0, MAX_SAVES)));
    } catch (e) { /* storage full: not fatal */ }
  }

  function renderSaves() {
    const list = readSaves();
    $("saved-panel").hidden = list.length === 0;
    const ul = $("saved-list");
    ul.innerHTML = "";
    list.forEach((s) => {
      const li = el("li");
      const info = el("div", "saved-info");
      info.append(el("span", "saved-name", fullName(s.winner)));
      info.append(el("span", "muted",
        `${s.at} · ${plural(s.size, "name", "names")} ranked · ${plural(s.picks, "pick", "picks")}`));
      const open = el("button", "ghost", "Open");
      open.type = "button";
      open.onclick = () => {
        run = clone(s.run);
        show("result");
        renderResult();
      };
      li.append(info, open);
      ul.append(li);
    });
  }

  /* ----------------------------------------------------------------- run */

  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function startRun() {
    const deck = deckFor(settings.pools, settings.deckKey);
    const idx = deck.map((n) => NAMES.indexOf(n));
    /* your own names lead the deck, everything else is shuffled */
    const mine = idx.filter((i) => NAMES[i].custom);
    const rest = shuffle(idx.filter((i) => !NAMES[i].custom));
    const order = [...shuffle(mine), ...rest];
    run = {
      id: "r" + Date.now(),
      at: today(),
      sex: settings.sex,
      surname: settings.surname,
      pools: [...settings.pools],
      deckKey: settings.deckKey,
      /* first pass */
      deck: order,
      pos: 0,
      liked: [],
      nope: [],
      swipes: [],
      /* head-to-head, filled once the swiping is done */
      group: DUEL_GROUP,
      alive: [],
      round: 1,
      cursor: 0,
      next: [],
      eliminated: [],
      ratings: {},
      wins: {},
      h2h: {},
      taps: 0,
      total: 0,
      phase: "swipe",
      rs: null,
      rsOrder: null,
      history: [],
    };
    save();
    show("swipe");
    renderSwipe();
  }

  /* ------------------------------------------------------- first pass */

  const currentSwipe = () => (run && run.deck ? run.deck[run.pos] : null);

  function renderSwipe() {
    const deck = $("deck");
    deck.innerHTML = "";
    const n = currentSwipe();
    const total = run.deck.length;

    $("swipe-tick").textContent = `${run.pos} of ${nf.format(total)}`;
    $("swipe-fill").style.width = `${Math.min(100, (run.pos / Math.max(1, total)) * 100)}%`;
    $("swipe-hint").textContent = run.liked.length
      ? `${plural(run.liked.length, "keeper", "keepers")} so far. Right if you like it, left if you don't.`
      : "Right if you like it, left if you don't.";
    $("btn-swipe-undo").disabled = run.pos === 0;

    if (n == null) {
      renderDeckEnd();
      return;
    }
    $("btn-like").hidden = false;
    $("btn-nope").hidden = false;

    const card = el("button", "card swipe-card");
    card.type = "button";
    const nm = el("div", "nm");
    nm.append(document.createTextNode(NAMES[n].name + (surname() ? " " : "")));
    if (surname()) nm.append(el("span", "surname", surname()));
    const meta = el("div", "meta");
    const bd = bestBadge(n);
    if (bd) meta.append(bd);
    const stampYes = el("span", "stamp yes", "Yes");
    const stampNo = el("span", "stamp no", "No");
    card.append(nm, meta, stampYes, stampNo);
    card.setAttribute("aria-label", fullName(NAMES[n].name));

    /* drag it like a card: right to keep, left to bin */
    let startX = null, dx = 0, dragging = false;
    const reset = () => { card.style.transform = ""; card.style.opacity = ""; stampYes.style.opacity = 0; stampNo.style.opacity = 0; };
    const move = (x) => {
      dx = x - startX;
      card.style.transform = `translate(${dx}px, ${Math.abs(dx) * 0.04}px) rotate(${dx * 0.04}deg)`;
      card.style.opacity = String(Math.max(0.55, 1 - Math.abs(dx) / 700));
      stampYes.style.opacity = dx > 40 ? Math.min(1, (dx - 40) / 90) : 0;
      stampNo.style.opacity = dx < -40 ? Math.min(1, (-dx - 40) / 90) : 0;
    };
    card.addEventListener("pointerdown", (e) => {
      if (e.button != null && e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      card.setPointerCapture && card.setPointerCapture(e.pointerId);
    });
    card.addEventListener("pointermove", (e) => { if (dragging) move(e.clientX); });
    card.addEventListener("pointerup", (e) => {
      if (!dragging) return;
      dragging = false;
      const travelled = e.clientX - startX;
      if (Math.abs(travelled) > 90) {
        card.style.transform = `translate(${travelled > 0 ? 600 : -600}px, 40px) rotate(${travelled > 0 ? 18 : -18}deg)`;
        card.style.opacity = "0";
        setTimeout(() => likeIt(travelled > 0), 130);
      } else {
        reset();
      }
    });
    card.addEventListener("pointercancel", () => { dragging = false; reset(); });
    card.onclick = () => { if (!dragging) likeIt(true); };

    deck.append(card);
  }

  /* after the last card: keep going, or go to the head-to-head */
  function renderDeckEnd() {
    const deck = $("deck");
    deck.innerHTML = "";
    $("btn-like").hidden = true;
    $("btn-nope").hidden = true;
    $("btn-swipe-undo").disabled = run.pos === 0;

    const left = remainingNames().length;
    const kept = run.liked.length;
    $("swipe-tick").textContent = `${run.pos} of ${nf.format(run.deck.length)}`;
    $("swipe-fill").style.width = "100%";
    $("swipe-hint").textContent = `${plural(kept, "keeper", "keepers")} from ${plural(run.pos, "name", "names")}.`;

    const panel = el("div", "panel end-panel");
    panel.append(el("h2", null, run.pos >= run.deck.length ? "Deck finished" : "Paused"));
    const p1 = el("p", "lede small");
    p1.textContent = left
      ? `You kept ${kept} of ${run.pos}. There are ${nf.format(left)} names still in the pool.`
      : `You kept ${kept} of ${run.pos}. That is the lot.`;
    panel.append(p1);

    if (left) {
      const keep = el("button", "primary big", `Keep swiping · next ${nf.format(Math.min(left, 150))}`);
      keep.type = "button";
      keep.onclick = () => extendDeck(150);
      panel.append(keep);
    }

    if (kept) {
      const duel = el("button", left ? "ghost big-ghost" : "primary big");
      duel.type = "button";
      duel.textContent = `Head to head · ${plural(kept, "name", "names")}`;
      duel.onclick = () => finishSwipe();
      panel.append(duel);
    }

    if (!kept && !left) {
      const back = el("button", "ghost big-ghost", "Start over");
      back.type = "button";
      back.onclick = () => { setupStep = 0; show("setup"); renderSetup(); };
      panel.append(back);
    }

    deck.append(panel);
  }

  function extendDeck(n) {
    const left = remainingNames();
    if (!left.length) return;
    run.deck = run.deck.concat(left.slice(0, n));
    save();
    renderSwipe();
  }

  function likeIt(yes) {
    const n = currentSwipe();
    if (n == null) return;
    run.swipes.push({ i: n, yes: !!yes });
    (yes ? run.liked : run.nope).push(n);
    run.pos++;
    save();
    renderSwipe();
  }

  /* names still sitting in the pool, best-known first */
  function remainingNames() {
    const used = new Set(run.deck);
    const out = [];
    NAMES.forEach((rec, i) => {
      if (used.has(i) || rec.custom) return;
      if (run.pools.some((k) => rec.ranks[k])) out.push(i);
    });
    return out;
  }

  function swipeUndo() {
    const last = run.swipes.pop();
    if (!last) return;
    (last.yes ? run.liked : run.nope).pop();
    run.pos = Math.max(0, run.pos - 1);
    save();
    show("swipe");
    renderSwipe();
  }

  function finishSwipe() {
    if (!run.liked.length) {
      show("swipe");
      $("swipe-hint").textContent = "You passed on everything. Undo a few, or start over with different countries.";
      $("btn-like").disabled = true;
      $("btn-nope").disabled = true;
      $("btn-swipe-undo").disabled = run.pos === 0;
      return;
    }
    const idx = shuffle([...run.liked]);
    idx.forEach((n) => { run.ratings[n] = ELO_START; run.wins[n] = run.wins[n] || 0; });
    run.alive = idx;
    run.round = 1;
    run.cursor = 0;
    run.next = [];
    run.eliminated = [];
    run.taps = 0;
    run.group = DUEL_GROUP;
    run.total = tapCost(idx.length, DUEL_GROUP);
    run.phase = "duel";
    advanceFree(run);
    save();
    show("play");
    renderPlay();
  }

  /* ------------------------------------------------------- board helpers */

  /* the running board: the main cull uses `run` itself, a reassess uses `run.rs` */
  function curBoard() {
    return run.phase === "reassess" && run.rs && run.rs.mode === "tournament" ? run.rs : run;
  }

  const effGroup = (b) => (b.alive.length > FINAL_BOARD ? (b.group || run.group) : 2);
  const groupsThisRound = (b) => Math.ceil(b.alive.length / effGroup(b));
  const currentGroup = (b) => b.alive.slice(b.cursor * effGroup(b), (b.cursor + 1) * effGroup(b));

  /* a group with one name is a free pass: it advances without a tap */
  function advanceFree(b) {
    let guard = 0;
    while (guard++ < 10000) {
      if (b.cursor >= groupsThisRound(b)) { endRound(b); return; }
      const g = currentGroup(b);
      if (g.length > 1) return;
      b.next.push(g[0]);
      b.cursor++;
    }
  }

  function endRound(b) {
    b.alive = b.next;
    b.next = [];
    b.cursor = 0;
    b.round++;
    if (b.alive.length <= 1) {
      b.alive = b.alive.length ? b.alive : [];
      if (b === run) {
        run.phase = "done";
      } else {
        finishReassess();
        return;
      }
    } else {
      shuffle(b.alive);
      advanceFree(b);
    }
  }

  function rate(winner, others) {
    const rw = run.ratings[winner];
    others.forEach((o) => {
      const ro = run.ratings[o];
      const ea = 1 / (1 + Math.pow(10, (ro - rw) / 400));
      run.ratings[winner] += ELO_K * (1 - ea);
      run.ratings[o] -= ELO_K * (1 - ea);
      const k = winner < o ? winner + "|" + o : o + "|" + winner;
      const pair = run.h2h[k] || (run.h2h[k] = [0, 0]);
      pair[winner < o ? 0 : 1] += 1;
    });
    run.wins[winner] = (run.wins[winner] || 0) + 1;
  }

  function snapshot() {
    run.history.push(structuredClone({
      alive: run.alive, round: run.round, next: run.next, cursor: run.cursor,
      eliminated: run.eliminated, ratings: run.ratings, wins: run.wins,
      h2h: run.h2h, taps: run.taps, phase: run.phase, rs: run.rs,
      rsOrder: run.rsOrder,
    }));
    if (run.history.length > 10) run.history.shift();
  }

  function restore() {
    const s = run.history.pop();
    if (!s) return false;
    Object.assign(run, s);
    return true;
  }

  /* ---------------------------------------------------------------- pick */

  function pick(i, skip) {
    const b = curBoard();
    const group = currentGroup(b);
    if (group.length < 2) return;
    const chosen = skip ? group[Math.floor(Math.random() * group.length)] : group[i];
    snapshot();
    const others = group.filter((x) => x !== chosen);
    if (!skip) rate(chosen, others);
    b.next.push(chosen);
    others.forEach((o) => b.eliminated.push({ i: o, r: b.round }));
    b.cursor++;
    b.taps++;
    advanceFree(b);
    save();
    afterMove();
  }

  function afterMove() {
    if (run.phase === "done") {
      rememberRun();
      recordHistory();
      show("result");
      renderResult();
    } else {
      renderPlay();
    }
  }

  /* ------------------------------------------------------------ reassess */

  function reassessSizes() {
    const total = orderNames().length;
    return REASSESS_SIZES.filter((n) => n < total);
  }

  function reassessCost(n) {
    return n <= 6 ? (n * (n - 1)) / 2 : tapCost(n, 4);
  }

  function startReassess(n) {
    if (!run || run.phase !== "done") return;
    const top = orderNames().slice(0, n);
    if (n <= 6) {
      const pairs = [];
      for (let i = 0; i < top.length; i++)
        for (let j = i + 1; j < top.length; j++) pairs.push([top[i], top[j]]);
      run.rs = {
        mode: "roundrobin", pool: top, pairs: shuffle(pairs), i: 0, wins: {}, taps: 0,
        total: pairs.length, n,
      };
    } else {
      run.rs = {
        mode: "tournament", pool: top, alive: shuffle([...top]), round: 1, cursor: 0,
        next: [], eliminated: [], taps: 0, total: tapCost(n, 4), n, group: 4,
      };
    }
    run.phase = "reassess";
    save();
    show("play");
    renderPlay();
  }

  function rrPick(i) {
    const rs = run.rs;
    const pair = rs.pairs[rs.i];
    if (!pair || pair.length !== 2) return;
    snapshot();
    const w = pair[i];
    rs.wins[w] = (rs.wins[w] || 0) + 1;
    rate(w, [pair[1 - i]]);
    rs.i++;
    rs.taps++;
    if (rs.i >= rs.pairs.length) {
      finishReassess();
      save();
      afterMove();
      return;
    }
    save();
    renderPlay();
  }

  function finishReassess() {
    const rs = run.rs;
    let order;
    if (rs.mode === "roundrobin") {
      order = [...rs.pool].sort((a, b) =>
        (rs.wins[b] || 0) - (rs.wins[a] || 0) ||
        run.ratings[b] - run.ratings[a] ||
        rs.pool.indexOf(a) - rs.pool.indexOf(b));
    } else {
      const out = [...rs.eliminated].sort((a, b) =>
        b.r - a.r || run.ratings[b.i] - run.ratings[a.i]);
      order = [...rs.alive, ...out.map((e) => e.i)];
    }
    run.rsOrder = order;
    run.rs = rs.mode === "roundrobin" ? { ...rs, done: true } : { ...rs, done: true };
    run.phase = "done";
  }

  /* --------------------------------------------------------------- order */

  function orderNames() {
    if (!run) return [];
    const elim = [...run.eliminated].sort((a, b) =>
      b.r - a.r ||
      (run.ratings[b.i] || 0) - (run.ratings[a.i] || 0) ||
      NAMES[a.i].best - NAMES[b.i].best);
    let full = [...run.alive, ...elim.map((e) => e.i)];
    if (run.rsOrder && run.rsOrder.length) {
      const head = new Set(run.rsOrder);
      full = [...run.rsOrder, ...full.filter((i) => !head.has(i))];
    }
    return full;
  }

  /* ---------------------------------------------------------------- play */

  function badge(c, n) {
    const r = NAMES[n].ranks[c];
    if (!r) return null;
    const b = el("span", "badge", `${codeOf(c)} ${r}`);
    b.title = `${labelOf(c)} #${r}`;
    return b;
  }

  function bestBadge(n) {
    const pools = (run && run.pools && run.pools.length) ? run.pools : ["ie", "de", "us"];
    const ranked = pools.filter((c) => NAMES[n].ranks[c]);
    if (!ranked.length) return null;
    const c = ranked.reduce((a, b) => (NAMES[n].ranks[b] < NAMES[n].ranks[a] ? b : a));
    return badge(c, n);
  }

  function playState() {
    const rs = run.rs;
    if (run.phase === "reassess" && rs && rs.mode === "roundrobin") {
      return { group: rs.pairs[rs.i] || [], done: rs.i, total: rs.pairs.length,
               label: `Reassess top ${rs.n}`, hint: "Same names, different order. Pick the one you prefer." };
    }
    if (run.phase === "reassess" && rs) {
      return { group: currentGroup(rs), done: rs.taps, total: rs.total,
               label: `Reassess · round ${rs.round}`,
               hint: rs.alive.length > FINAL_BOARD ? `Pick your favourite of ${currentGroup(rs).length}.` : "Pick the name you like more." };
    }
    const b = run;
    const g = currentGroup(b);
    return {
      group: g, done: b.taps, total: b.total,
      label: b.alive.length > FINAL_BOARD ? `Round ${b.round}` : "Final rounds",
      hint: g.length > 2 ? `Pick your favourite of ${g.length}.` : "Pick the name you like more.",
    };
  }

  function renderPlay() {
    const st = playState();
    const cards = $("cards");
    cards.innerHTML = "";
    cards.dataset.count = String(st.group.length);
    $("round-label").textContent = st.label;
    $("tick-label").textContent = `${st.done} of ${nf.format(st.total)} picks`;
    $("bar-fill").style.width = `${Math.min(100, (st.done / Math.max(1, st.total)) * 100)}%`;
    $("play-hint").textContent = st.hint;

    const rr = run.phase === "reassess" && run.rs && run.rs.mode === "roundrobin";
    st.group.forEach((n, i) => {
      const b = el("button", "card");
      b.type = "button";
      const meta = el("div", "meta");
      const bd = bestBadge(n);
      if (bd) meta.append(bd);
      const nm = el("div", "nm");
      nm.append(document.createTextNode(NAMES[n].name + (surname() ? " " : "")));
      if (surname()) nm.append(el("span", "surname", surname()));
      b.append(nm, meta);
      if (st.group.length > 1) b.append(el("span", "keycap", String(i + 1)));
      b.setAttribute("aria-label", fullName(NAMES[n].name));
      b.onclick = () => (rr ? rrPick(i) : pick(i));
      cards.append(b);
    });

    $("btn-undo").disabled = run.history.length === 0;
    $("btn-skip").disabled = !!rr;
  }

  /* -------------------------------------------------------------- result */

  function metaRow(n) {
    const meta = el("div", "meta");
    const pools = (run && run.pools && run.pools.length) ? run.pools : COUNTRIES.map((c) => c.k);
    const ranked = pools.filter((c) => NAMES[n].ranks[c])
      .sort((a, b) => NAMES[n].ranks[a] - NAMES[n].ranks[b]);
    ranked.slice(0, 3).forEach((c) => {
      const bd = badge(c, n);
      if (bd) meta.append(bd);
    });
    if (ranked.length > 3) meta.append(el("span", "badge more", `+${ranked.length - 3}`));
    return meta;
  }

  function renderResult() {
    const order = orderNames();
    const champ = order[0];
    const runnerUp = order[1];
    const picks = run.taps + (run.rs ? (run.rs.mode === "roundrobin" ? run.rs.pairs.length : run.rs.taps) : 0);

    const hero = $("winner-name");
    hero.innerHTML = "";
    if (champ != null) {
      hero.append(document.createTextNode(NAMES[champ].name + (surname() ? " " : "")));
      if (surname()) hero.append(el("span", "surname", surname()));
    } else {
      hero.textContent = "—";
    }
    $("result-kicker").textContent = run.rsOrder ? "Still your winner" : "Your winner";
    const swiped = (run.deck || []).length;
    const kept = (run.liked || []).length;
    $("winner-sub").textContent = runnerUp != null
      ? `Runner-up: ${fullName(NAMES[runnerUp].name)} · ${plural(kept, "name", "names")} kept from ${plural(swiped, "swipe", "swipes")}, ranked in ${plural(picks, "pick", "picks")}`
      : "";

    const top = order.slice(0, 10);
    const list = $("ranking");
    list.innerHTML = "";
    top.forEach((n, i) => {
      const li = el("li", i < 3 ? "top" : "");
      li.append(el("span", "place", String(i + 1)), nameEl(NAMES[n].name), metaRow(n));
      list.append(li);
    });

    const rest = order.slice(10);
    const roundOf = new Map(run.eliminated.map((e) => [e.i, e.r]));
    const byRound = new Map();
    rest.forEach((n) => {
      const r = roundOf.get(n) || 0;
      if (!byRound.has(r)) byRound.set(r, []);
      byRound.get(r).push(n);
    });
    const restList = $("rest-list");
    restList.innerHTML = "";
    [...byRound.keys()].sort((a, b) => b - a).forEach((r) => {
      const wrap = el("div", "rest-group");
      wrap.append(el("h3", null, r <= 1 ? "Out in the first round" : `Out in round ${r}`));
      wrap.append(el("div", "rest-names", byRound.get(r).map((n) => fullName(NAMES[n].name)).join(" · ")));
      restList.append(wrap);
    });
    $("rest-label").textContent = rest.length ? `Everyone else (${nf.format(rest.length)})` : "Everyone else";
    $("rest-panel").hidden = rest.length === 0;

    /* the ones that never made it past the first pass */
    const passed = (run.nope || []).map((n) => fullName(NAMES[n].name));
    $("nope-panel").hidden = passed.length === 0;
    $("nope-label").textContent = `You passed on ${nf.format(passed.length)}`;
    $("nope-list").textContent = passed.join(" · ");

    renderReassessControl(order.length);
    $("btn-copy").onclick = () => copyList(order);
    $("btn-csv").onclick = () => downloadCsv(order);
  }

  function renderReassessControl(total) {
    const sizes = reassessSizes();
    const box = $("reassess-n");
    box.innerHTML = "";
    if (!sizes.length) {
      $("btn-reassess").disabled = true;
      $("reassess-hint").textContent = "Not enough names left to reassess.";
      return;
    }
    if (!sizes.includes(reassessN)) reassessN = sizes[Math.min(1, sizes.length - 1)];
    sizes.forEach((n) => {
      const b = el("button", "seg-btn", String(n));
      b.type = "button";
      b.setAttribute("aria-pressed", n === reassessN ? "true" : "false");
      b.onclick = () => { reassessN = n; renderReassessControl(total); };
      box.append(b);
    });
    $("btn-reassess").disabled = false;
    $("btn-reassess").textContent = `Reassess ${reassessN} · ${plural(reassessCost(reassessN), "pick", "picks")}`;
    $("reassess-hint").textContent = reassessN <= 6
      ? `Round robin: every one of the ${reassessN} meets every other, so the order comes out exact.`
      : `Four at a time — each of the ${reassessN} names meets three others before the last head-to-head.`;
  }

  function renderHistory() {
    const rows = leaderboard();
    const runs = readHistory();
    $("btn-share-latest").hidden = runs.length === 0;
    $("history-lede").textContent = runs.length
      ? `${plural(runs.length, "run", "runs")} so far. This is what your past answers add up to.`
      : "No runs yet. Finish a run and it lands here.";

    const board = $("board");
    board.innerHTML = "";
    if (!rows.length) {
      board.append(el("li", "board-empty", "Nothing here yet."));
    }
    rows.slice(0, 25).forEach((r, i) => {
      const li = el("li", i < 3 ? "top" : "");
      li.append(el("span", "place", String(i + 1)));
      const mid = el("div", "board-name");
      mid.append(nameEl(r.name));
      const bits = [];
      if (r.wins) bits.push(`${r.wins}\u00d7 winner`);
      bits.push(`${r.points} pts`);
      bits.push(`best #${r.best}`);
      bits.push(`${r.runs} ${r.runs === 1 ? "run" : "runs"}`);
      mid.append(el("span", "board-meta", bits.join(" · ")));
      li.append(mid, el("span", "board-when", r.last));
      board.append(li);
    });

    const list = $("runs");
    list.innerHTML = "";
    const saves = readSaves();
    runs.forEach((rec) => {
      const li = el("li");
      const info = el("div", "saved-info");
      info.append(el("span", "saved-name", fullName(rec.winner)));
      info.append(el("span", "muted",
        `${rec.at} · top: ${(rec.top || []).slice(0, 3).join(", ")} · ${plural(rec.size, "name", "names")}` +
        (rec.swiped ? ` from ${nf.format(rec.swiped)} swiped` : "")));
      li.append(info);
      const actions = el("div", "row-actions");
      const share = el("button", "ghost icon", "Share");
      share.type = "button";
      share.title = "Save this run as an image";
      share.onclick = () => shareRecord(rec);
      actions.append(share);
      const save = saves.find((s) => s.id === rec.id);
      if (save) {
        const b = el("button", "ghost", "Open");
        b.type = "button";
        b.onclick = () => {
          run = clone(save.run);
          show("result");
          renderResult();
        };
        actions.append(b);
      }
      li.append(actions);
      list.append(li);
    });
    if (!runs.length) list.append(el("li", "board-empty", "No runs yet."));
  }

  function topText(order) {
    return order.slice(0, 10)
      .map((n, i) => `${i + 1}. ${fullName(NAMES[n].name)}${prefix(NAMES[n])}`)
      .join("\n");
  }

  function prefix(n) {
    const bits = [];
    if (n.ie) bits.push(`IE ${n.ie}`);
    if (n.de) bits.push(`DE ${n.de}`);
    if (n.us) bits.push(`US ${n.us}`);
    return bits.length ? `  (${bits.join(" · ")})` : "";
  }

  async function copyList(order) {
    const text = topText(order);
    try {
      await navigator.clipboard.writeText(text);
      toast("Top 10 copied");
    } catch (e) {
      const ta = el("textarea");
      ta.value = text;
      document.body.append(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      toast("Top 10 copied");
    }
  }

  function downloadCsv(order) {
    const rows = [["place", "first_name", "surname", "full_name",
      ...settings.pools.map((k) => `${labelOf(k)} rank`)]];
    order.forEach((n, i) => {
      const d = NAMES[n];
      rows.push([i + 1, d.name, surname(), fullName(d.name),
                 ...settings.pools.map((k) => d.ranks[k] || "")]);
    });
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = el("a");
    a.href = url;
    a.download = "name-ranking.csv";
    a.click();
    URL.revokeObjectURL(url);
  }


  /* ---------------------------------------------------------- share image */

  const INK = "#201d18";
  const SOFT = "#6d6559";
  const LINE = "#e3d9c9";
  const CREAM = "#f7f3ec";
  const CARD = "#fffdf9";
  const ACCENT = "#b4492a";
  const GREEN = "#2f5d43";
  const GOLD = "#b58a3c";
  const SERIF = 'Georgia, "Iowan Old Style", "Times New Roman", serif';
  const SANS = '-apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  function fitText(c, text, maxWidth, size, family, weight) {
    let s = size;
    do {
      c.font = `${weight || 400} ${s}px ${family}`;
      if (c.measureText(text).width <= maxWidth) break;
      s -= 2;
    } while (s > 18);
    return s;
  }

  /* movement of each name against the previous ranking */
  function movements(top, prevTop) {
    return top.map((name, i) => {
      if (!prevTop || !prevTop.length) return { name, delta: 0, isNew: false, none: true };
      const was = prevTop.indexOf(name);
      if (was === -1) return { name, delta: 0, isNew: true };
      return { name, delta: was + 1 - (i + 1), isNew: false };
    });
  }

  function drawShare(rec) {
    const W = 1080, H = 1350, M = 84;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const c = canvas.getContext("2d");

    c.fillStyle = CREAM;
    c.fillRect(0, 0, W, H);

    // soft top wash
    const grad = c.createLinearGradient(0, 0, W, 420);
    grad.addColorStop(0, "#fff8ee");
    grad.addColorStop(1, CREAM);
    c.fillStyle = grad;
    c.fillRect(0, 0, W, 420);

    // brand + date
    c.fillStyle = ACCENT;
    c.font = `600 30px ${SANS}`;
    c.textBaseline = "middle";
    c.fillText("\u2747", M, 96);
    c.fillStyle = SOFT;
    c.font = `600 26px ${SANS}`;
    c.fillText("NAME PICKER", M + 46, 96);

    c.textAlign = "right";
    c.fillStyle = "#a2988a";
    c.font = `400 26px ${SANS}`;
    c.fillText(rec.at, W - M, 96);
    c.textAlign = "left";

    // headline
    c.fillStyle = INK;
    c.font = `500 76px ${SERIF}`;
    c.fillText("Our top ten", M, 210);

    c.fillStyle = SOFT;
    c.font = `400 28px ${SANS}`;
    const sub = `${rec.size ? nf.format(rec.size) + " names ranked" : ""}${rec.picks ? " · " + nf.format(rec.picks) + " picks" : ""}`;
    c.fillText(sub, M, 268);

    // rows
    const rows = movements((rec.top || []).slice(0, 10), rec.prevTop);
    const top = 340;
    const rowH = 92;

    rows.forEach((row, i) => {
      const y = top + i * rowH;
      if (i > 0) {
        c.strokeStyle = LINE;
        c.lineWidth = 1;
        c.beginPath();
        c.moveTo(M, y - rowH / 2);
        c.lineTo(W - M, y - rowH / 2);
        c.stroke();
      }

      // place
      c.fillStyle = i < 3 ? ACCENT : "#b3a897";
      c.font = `600 ${i < 3 ? 40 : 34}px ${SERIF}`;
      c.textAlign = "right";
      c.fillText(String(i + 1), M + 34, y + 4);
      c.textAlign = "left";

      // name + surname
      const label = fullName(row.name);
      const avail = W - M - (M + 80) - 190;
      const size = fitText(c, label, avail, 48, SERIF, 400);
      c.font = `400 ${size}px ${SERIF}`;
      c.fillStyle = INK;
      c.fillText(row.name, M + 80, y + 2);
      const nameW = c.measureText(row.name).width;
      if (surname()) {
        c.fillStyle = "#8b8375";
        c.font = `400 ${Math.max(22, size * 0.52)}px ${SANS}`;
        c.fillText(surname(), M + 80 + nameW + 14, y + 8);
      }

      // movement
      const mx = W - M;
      if (row.none) {
        c.fillStyle = "#b3a897";
        c.font = `400 26px ${SANS}`;
        c.textAlign = "right";
        c.fillText("first ranking", mx, y + 2);
        c.textAlign = "left";
      } else if (row.isNew) {
        c.fillStyle = GOLD;
        c.font = `700 26px ${SANS}`;
        c.textAlign = "right";
        c.fillText("NEW", mx, y + 2);
        c.textAlign = "left";
      } else if (row.delta === 0) {
        c.fillStyle = "#b3a897";
        c.font = `400 28px ${SANS}`;
        c.textAlign = "right";
        c.fillText("=", mx, y + 2);
        c.textAlign = "left";
      } else {
        const up = row.delta > 0;
        const colour = up ? GREEN : ACCENT;
        c.fillStyle = colour;
        c.font = `600 30px ${SANS}`;
        c.textAlign = "right";
        c.fillText(String(Math.abs(row.delta)), mx, y + 2);
        const numW = c.measureText(String(Math.abs(row.delta))).width;
        // triangle, drawn so it never depends on an emoji or arrow font
        const tx = mx - numW - 26;
        const ty = y + 2;
        c.beginPath();
        if (up) {
          c.moveTo(tx, ty + 9);
          c.lineTo(tx + 22, ty + 9);
          c.lineTo(tx + 11, ty - 9);
        } else {
          c.moveTo(tx, ty - 9);
          c.lineTo(tx + 22, ty - 9);
          c.lineTo(tx + 11, ty + 9);
        }
        c.closePath();
        c.fill();
        c.textAlign = "left";
      }
    });

    // footer
    const fy = H - 92;
    c.strokeStyle = LINE;
    c.beginPath();
    c.moveTo(M, fy - 34);
    c.lineTo(W - M, fy - 34);
    c.stroke();

    c.fillStyle = "#a2988a";
    c.font = `400 24px ${SANS}`;
    c.fillText(rec.footer || "birth and name records", M, fy + 2);

    c.textAlign = "right";
    c.fillStyle = ACCENT;
    c.font = `600 24px ${SANS}`;
    c.fillText("▲ up  ▼ down", W - M, fy + 2);
    c.textAlign = "left";

    return canvas;
  }

  const footerFor = (pools) => {
    const list = (pools && pools.length ? pools : settings.pools).map(labelOf);
    return list.length <= 3 ? list.join(" · ") : `${list.slice(0, 3).join(" · ")} +${list.length - 3}`;
  };

  function recordForShare() {
    const order = orderNames();
    if (!order.length) return null;
    const top = order.slice(0, STORE_TOP).map((i) => NAMES[i].name);
    const stored = readHistory().find((r) => r.id === run.id);
    return {
      id: run.id,
      at: (stored && stored.at) || today(),
      size: order.length,
      picks: run.taps + (run.rs ? (run.rs.mode === "roundrobin" ? run.rs.pairs.length : run.rs.taps) : 0),
      top,
      prevTop: stored ? stored.prevTop || [] : [],
      footer: footerFor(run.pools),
    };
  }

  async function shareRecord(rec) {
    if (!rec) return;
    const canvas = drawShare(rec);
    const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
    if (!blob) { toast("Could not make the image"); return; }
    const file = new File([blob], "name-shortlist.png", { type: "image/png" });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "Our name shortlist" });
        return;
      } catch (e) {
        if (e && e.name === "AbortError") return;
      }
    }

    /* fallback: show it, and let a real click on a real link save it */
    const url = URL.createObjectURL(blob);
    const img = $("share-img");
    if (img.src && img.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
    img.src = url;
    $("share-download").href = url;
    $("share-modal").hidden = false;
  }

  let toastTimer;
  function toast(msg) {
    let t = document.querySelector(".toast");
    if (!t) { t = el("div", "toast"); document.body.append(t); }
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 1800);
  }

  /* in-page confirm — a native dialog would block the page */
  function ask(text, yesLabel = "Start over") {
    return new Promise((resolve) => {
      const modal = $("modal");
      $("modal-text").textContent = text;
      $("modal-yes").textContent = yesLabel;
      modal.hidden = false;
      const done = (v) => {
        modal.hidden = true;
        $("modal-yes").onclick = null;
        $("modal-no").onclick = null;
        modal.onclick = null;
        resolve(v);
      };
      $("modal-yes").onclick = () => done(true);
      $("modal-no").onclick = () => done(false);
      modal.onclick = (e) => { if (e.target === modal) done(false); };
      $("modal-no").focus();
    });
  }

  /* --------------------------------------------------------------- shell */

  function show(which) {
    ["setup", "swipe", "play", "result", "history"].forEach((s) => { $("screen-" + s).hidden = s !== which; });
    $("btn-restart").hidden = which === "setup" || which === "history";
    $("btn-history").hidden = which === "history" || readHistory().length === 0;
    window.scrollTo(0, 0);
  }

  function save() {
    try {
      const { history, ...rest } = run || {};
      localStorage.setItem(STORE, JSON.stringify({ settings, run: rest }));
    } catch (e) { /* private mode: carry on without persistence */ }
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORE);
      if (!raw) return;
      const s = JSON.parse(raw);
      if (s.settings) Object.assign(settings, s.settings);
      if (s.run) {
        run = s.run;
        run.history = [];
      }
    } catch (e) { /* ignore corrupt state */ }
  }

  /* ---------------------------------------------------------------- wire */

  $("surname").addEventListener("input", (e) => {
    settings.surname = e.target.value.replace(/\s+/g, " ").slice(0, 24);
    save();
  });
  $("surname").addEventListener("blur", (e) => {
    settings.surname = e.target.value.trim();
    e.target.value = settings.surname;
    save();
  });

  $("btn-start").onclick = async () => {
    if (canResume()) {
      const ok = await ask("Start a fresh run? Your current progress will be lost.");
      if (!ok) return;
    }
    run = null;
    startRun();
  };

  $("btn-step0").onclick = () => { setupStep = 1; renderSetup(); };
  $("btn-step0-back").onclick = () => { setupStep = 0; renderSetup(); };
  $("btn-step1").onclick = () => {
    settings.surname = ($("surname").value || "").trim();
    setupStep = 2;
    save();
    renderSetup();
  };

  function commitCustomName() {
    const input = $("custom-input");
    const rec = addCustomName(input.value);
    if (!rec) return;
    input.value = "";
    renderCountries();
    toast(`${rec.name} added`);
  }
  $("btn-add-name").onclick = commitCustomName;
  $("custom-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); commitCustomName(); }
  });
  $("btn-step1-back").onclick = () => { setupStep = 1; renderSetup(); };
  $("surname").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("btn-step1").click(); }
  });

  $("btn-resume").onclick = () => {
    if (!run) return;
    if (run.sex && run.sex !== settings.sex) {
      settings.sex = run.sex;
      buildIndex(run.sex);
    }
    if (run.phase === "swipe") { show("swipe"); renderSwipe(); }
    else if (run.phase === "done") { show("result"); renderResult(); }
    else { show("play"); renderPlay(); }
  };

  $("btn-like").onclick = () => likeIt(true);
  $("btn-nope").onclick = () => likeIt(false);
  $("btn-swipe-undo").onclick = () => swipeUndo();

  $("btn-restart").onclick = async () => {
    if (run && run.phase !== "done") {
      const ok = await ask("Start over? Your ranking will be lost.");
      if (!ok) return;
    }
    run = null;
    try { localStorage.removeItem(STORE); } catch (e) {}
    show("setup");
    renderSetup();
  };

  $("btn-newrun").onclick = () => { show("setup"); renderSetup(); };

  $("btn-undo").onclick = () => {
    if (!restore()) return;
    save();
    show("play");
    renderPlay();
  };

  $("btn-skip").onclick = () => pick(0, true);

  $("btn-reassess").onclick = () => startReassess(reassessN);

  $("btn-share").onclick = () => shareRecord(recordForShare());
  $("share-close").onclick = () => { $("share-modal").hidden = true; };
  $("share-modal").onclick = (e) => { if (e.target === $("share-modal")) $("share-modal").hidden = true; };
  $("share-download").onclick = () => toast("Saved");
  $("btn-share-latest").onclick = () => {
    const latest = readHistory()[0];
    if (latest) shareRecord(latest);
    else toast("No runs yet");
  };

  let lastScreen = "setup";
  function openHistory(from) {
    lastScreen = from || ($("screen-result").hidden ? "setup" : "result");
    renderHistory();
    show("history");
  }

  $("btn-history").onclick = () => openHistory($("screen-result").hidden ? "setup" : "result");
  $("btn-history2").onclick = () => openHistory("result");
  $("btn-back").onclick = () => {
    if (lastScreen === "result" && run && run.phase === "done") { show("result"); renderResult(); }
    else { show("setup"); renderSetup(); }
  };
  $("btn-clear-history").onclick = async () => {
    const ok = await ask("Clear your leaderboard and past runs? Saved lists stay.", "Clear");
    if (!ok) return;
    try { localStorage.removeItem(HISTORY); } catch (e) {}
    renderHistory();
    show("history");
  };

  document.addEventListener("keydown", (e) => {
    if (!$("screen-swipe").hidden) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowRight" || e.key.toLowerCase() === "l") { e.preventDefault(); likeIt(true); }
      else if (e.key === "ArrowLeft" || e.key.toLowerCase() === "n") { e.preventDefault(); likeIt(false); }
      else if (e.key.toLowerCase() === "u") { e.preventDefault(); swipeUndo(); }
      return;
    }
    if ($("screen-play").hidden) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "u") { $("btn-undo").click(); return; }
    if (k === "s") { if (!$("btn-skip").disabled) pick(0, true); return; }
    const n = parseInt(k, 10);
    if (n >= 1 && n <= 9) {
      const cards = document.querySelectorAll(".card");
      if (cards[n - 1]) cards[n - 1].click();
    }
  });

  /* ------------------------------------------------------------------ go */

  load();
  buildIndex(settings.sex || "girl");
  renderSetup();
  if (run && run.phase === "done" && run.alive) { show("result"); renderResult(); }
  else if (run && run.alive && run.alive.length > 1) { show("play"); renderPlay(); }
  else show("setup");
})();
