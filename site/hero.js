/* Sinapse — o heroi.
 *
 * A peca e a mesma que o produto ja desenha no terminal durante o onboarding
 * (src/cli/components/SynapseAnimation.tsx): mesmos 6 neuronios em coordenadas
 * fracionarias, mesmas 8 arestas, mesmo marca-passo de 700+rand*1100ms, mesma
 * chance de 25% de propagacao, mesmos cooldowns de 320/220ms, mesmo teto de 3
 * saltos. O site e o CLI rodam o mesmo modelo — nao e um campo de particulas
 * com atracao, e um modelo de disparo com estado, e por isso as cascatas as
 * vezes morrem no primeiro salto e as vezes atravessam a rede inteira.
 *
 * Ordem da cena:
 *   1. parede de codigo REAL do repo, revelada como um `cat`
 *   2. uma banda de leitura desce e marca o que importa
 *   3. os tokens marcados migram e se remontam na nota .md
 *   4. os [[wikilinks]] da nota viram arestas; a rede acorda
 *   5. as cascatas acendem o wordmark
 * No scroll a rede nao apaga: ela se desembaraca e vira a regua vertical que
 * atravessa a pagina, com um neuronio por secao.
 *
 * O conteudo da nota-alvo NAO e hardcoded aqui: e parseado de #slot-nota no
 * boot. O destino da migracao e, por construcao, o que o site mostra na secao
 * 02 — o heroi vira uma promessa que a pagina cumpre 800px abaixo.
 */

(() => {
  "use strict";

  const canvas = document.getElementById("net");
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const css = getComputedStyle(document.documentElement);
  const C = (n, fb) => (css.getPropertyValue(n) || fb).trim();

  const COL = {
    accent: C("--accent", "#7cc4ff"),
    deep: C("--accent-deep", "#2b6ea8"),
    dim: C("--dim", "#6b7280"),
    fg: C("--fg", "#e6e9ef"),
    muted: C("--muted", "#8b93a7"),
    border: C("--border", "#232838"),
    bg: C("--bg", "#0b0e14"),
    ok: C("--ok", "#7ee787"),
  };

  /* ─────────────────── modelo, verbatim do produto ─────────────────── */

  const NEURON_DEFS = [
    { x: 0.10, y: 0.35, pace: true },
    { x: 0.32, y: 0.12, pace: false },
    { x: 0.28, y: 0.62, pace: false },
    { x: 0.58, y: 0.40, pace: true },
    { x: 0.82, y: 0.20, pace: false },
    { x: 0.72, y: 0.72, pace: false },
  ];
  const EDGE_DEFS = [[0, 1], [0, 2], [1, 2], [1, 3], [2, 3], [3, 4], [3, 5], [4, 5]];
  /* Estas 5 formam um caminho hamiltoniano dentro do EDGE_DEFS real — e por
   * isso que o grafo pode virar uma corrente vertical sem inventar aresta. */
  const CHAIN = new Set(["0,1", "1,2", "2,3", "3,4", "4,5"]);
  const EDGE_COOLDOWN_MS = 320;
  const FIRE_COOLDOWN_MS = 220;
  const MAX_HOPS = 3;
  const DECAY = 1.8;

  /* Os 3 nos que nascem dos wikilinks sao modulos; os 3 que entram de fora
   * sao os outros projetos. Isso arma a secao 04. */
  const LABELS = ["src/api", "src/db", "src/jobs", "loja-web", "design-system", "relatorios"];

  /* ─────────────────── a parede: codigo real do repo ─────────────────── */

  const WALL = [
    "src/reports/revenue.ts:42",
    "  const rows = await db",
    "    .from('pagamentos')",
    "    .where('status', 'pago')",
    "",
    "db/schema.sql:118",
    "  CREATE TABLE pagamentos (",
    "    id uuid PRIMARY KEY,",
    "    pedido_id uuid NOT NULL,",
    "  );",
    "",
    "src/db/knex.ts:14",
    "  export const db = knex(config)",
    "",
    "@@ -14,7 +14,12 @@",
    "-  filas em memoria",
    "+  filas em Redis",
    "+  worker em src/jobs/",
    "",
    "src/",
    "├─ api/      rotas HTTP",
    "├─ db/       knex + migrations",
    "└─ jobs/     worker de filas",
    "",
    "watcher: alteracao em",
    "  db/schema.sql",
    "  aguardando 5000ms de calmaria",
    "",
    "fingerprint 6b1f0a7c9d2e4f83",
    "note_hash   c4e8a2f60b9d1c3e",
    "",
    "package.json",
    '  "@vini/design-system": "^2.1.0"',
    "",
    "src/jobs/pagamentos.ts:8",
    "  queue.process('pagamentos', ...)",
    "",
    "modulo src/db · 3/7",
    "  hash inalterado — pulando",
  ];

  /* Wordmark de 60 colunas, o mesmo do src/cli/components/Wordmark.tsx. */
  const WORDMARK = [
    " ███████╗ ██╗ ███╗   ██╗  █████╗  ██████╗  ███████╗ ███████╗",
    " ██╔════╝ ██║ ████╗  ██║ ██╔══██╗ ██╔══██╗ ██╔════╝ ██╔════╝",
    " ███████╗ ██║ ██╔██╗ ██║ ███████║ ██████╔╝ ███████╗ █████╗  ",
    " ╚════██║ ██║ ██║╚██╗██║ ██╔══██║ ██╔═══╝  ╚════██║ ██╔══╝  ",
    " ███████║ ██║ ██║ ╚████║ ██║  ██║ ██║      ███████║ ███████╗",
    " ╚══════╝ ╚═╝ ╚═╝  ╚═══╝ ╚═╝  ╚═╝ ╚═╝      ╚══════╝ ╚══════╝",
  ];

  /* ─────────────────────────── estado ─────────────────────────── */

  let W = 0, H = 0, dpr = 1;
  let fs = 12, cw = 7, ch = 18, cols = 0, rows = 0;
  let fontStr = '12px monospace';
  let mobile = false;

  const neurons = [];
  const edges = [];
  let pulses = [];
  let tokens = [];        // os tokens que migram do codigo pra nota
  let wallLines = [];     // {text, row, col, revealAt}
  let wordmarkBox = null; // rect da caixa reservada no DOM
  let noteLines = [];     // conteudo parseado de #slot-nota

  let t0 = 0;             // origem do tempo da cena
  let now = 0;
  let band = -1;          // y da banda de leitura, em linhas
  let noteAlpha = 0, wallAlpha = 0, wallTarget = 0, netAlpha = 0, wordAlpha = 0, edgeGrow = 0;
  let noteBox = null;     // caixa da nota, em px — o painel que a segura
  let p = 0;              // progresso dos FADES do heroi, 0..1 (curto)
  let q = 0;              // progresso da REGUA, 0..1 (longo, proposital)
  let railY = [];         // y dos 6 nos quando ancorados ao conteudo
  let running = true;
  let finished = false;

  /* ─────────────────────────── layout ─────────────────────────── */

  function measure() {
    W = innerWidth; H = innerHeight;
    mobile = W <= 900;   // casa com o @media (max-width: 900px)
    dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    wordmarkBox = document.querySelector("[data-wordmark]");
    const wb = wordmarkBox ? wordmarkBox.getBoundingClientRect() : null;

    // A escala nasce das 60 colunas reais do wordmark: ele tem que caber na
    // caixa que o DOM reservou, e o resto da grade herda essa medida.
    const boxW = wb && wb.width > 0 ? wb.width : W * 0.4;
    fs = Math.max(9, Math.min(14, Math.floor(boxW / 36)));
    fontStr = fs + "px " + C("--mono", "monospace");
    ctx.font = fontStr;
    cw = ctx.measureText("M").width || fs * 0.6;
    ch = Math.round(fs * 1.5);
    cols = Math.ceil(W / cw) + 1;
    rows = Math.ceil(H / ch) + 1;

    layoutWall();
    layoutNote();
    noteOrigin();   // define noteBox — layoutNeurons precisa dela pra repelir
    layoutNeurons();
    measureRail();

    // A geometria mudou: reconstroi os tokens no lugar novo preservando o
    // progresso de cada um, senao a caixa da nota anda e o texto fica pra tras.
    if (tokens.length) {
      const prev = tokens.map((t) => t.t);
      startMigration();
      for (let i = 0; i < tokens.length; i++) tokens[i].t = prev[i] ?? 1;
    }
  }

  function layoutWall() {
    wallLines = [];
    // A parede preenche a tela inteira, repetindo o bloco. Revelada de cima
    // pra baixo como um `cat` — nunca chuva vertical, que e o cliche.
    const perCol = Math.ceil(rows / 1);
    const blockW = 34;
    const nCols = Math.max(1, Math.floor(cols / blockW));
    for (let c = 0; c < nCols; c++) {
      for (let r = 0; r < perCol; r++) {
        const text = WALL[(r + c * 7) % WALL.length];
        if (!text) continue;
        wallLines.push({
          text,
          col: c * blockW + 1,
          row: r,
          revealAt: (r / rows) * 600,
        });
      }
    }
  }

  function layoutNote() {
    // Conteudo do DOM (fonte da verdade), geometria calculada aqui.
    const slot = document.getElementById("slot-nota");
    noteLines = [];
    if (!slot) return;
    const els = slot.querySelectorAll("[data-line]");
    for (const el of els) {
      if (mobile && el.dataset.mobile === "skip") continue;
      const raw = el.textContent.replace(/ /g, " ").replace(/\s+$/, "");
      noteLines.push({ text: raw, cls: el.className });
    }
  }

  /* Devolve a origem da nota em celulas, ou null quando ela nao cabe — e ai o
   * heroi simplesmente para na rede e no wordmark. Sempre define noteBox. */
  function noteOrigin() {
    noteBox = null;
    // No mobile a coluna de texto ocupa a tela toda; a nota e o payoff da
    // secao 02 de qualquer forma.
    if (mobile) return null;

    const width = noteLines.reduce((m, l) => Math.max(m, l.text.length), 0);
    // Piso pela ESQUERDA: a coluna do heroi tem largura fixa, e sem essa
    // guarda a nota invadia o wordmark e a pill do curl entre ~900 e ~1150px.
    const cmd = document.querySelector(".hero-overlay .cmd");
    const guard = cmd ? cmd.getBoundingClientRect().right + 28 : W * 0.5;
    const minCol = Math.ceil(guard / cw);
    if (minCol + width + 3 > cols) return null;

    const o = {
      col: Math.max(minCol, Math.min(Math.floor(cols * 0.57), cols - width - 3)),
      row: Math.max(1, Math.floor((rows - noteLines.length) / 2)),
    };
    const pad = 14;
    noteBox = {
      x: o.col * cw - pad,
      y: o.row * ch - pad,
      w: width * cw + pad * 2,
      h: noteLines.length * ch + pad * 2,
    };
    return o;
  }

  function layoutNeurons() {
    // A rede ocupa a area em volta da nota. Um no que caia DENTRO da caixa da
    // nota e empurrado pra fora pela borda mais proxima: a nota pousa sobre o
    // grafo em vez de brigar com ele, e o layout assimetrico do produto
    // sobrevive.
    const ax = mobile ? W * 0.04 : W * 0.40;
    const aw = mobile ? W * 0.92 : W * 0.58;
    const ay = mobile ? H * 0.08 : H * 0.12;
    const ah = mobile ? H * 0.30 : H * 0.76;

    neurons.length = 0;
    NEURON_DEFS.forEach((d, i) => {
      let x = ax + d.x * aw, y = ay + d.y * ah;
      if (noteBox) {
        const m = 34;
        const bx = noteBox.x - m, by = noteBox.y - m;
        const bw = noteBox.w + m * 2, bh = noteBox.h + m * 2;
        if (x > bx && x < bx + bw && y > by && y < by + bh) {
          const dl = x - bx, dr = bx + bw - x, dt = y - by, db = by + bh - y;
          const min = Math.min(dl, dr, dt, db);
          if (min === dl) x = bx; else if (min === dr) x = bx + bw;
          else if (min === dt) y = by; else y = by + bh;
        }
      }
      x = Math.max(40, Math.min(W - 40, x));
      y = Math.max(40, Math.min(H - 40, y));
      neurons.push({
        hx: x, hy: y,   // posicao no heroi
        x, y,           // posicao corrente
        pace: d.pace,
        brightness: 0,
        nextAutoFireAt: 700 + Math.random() * 1100,
        lastFiredAt: -1e9,
        label: LABELS[i],
      });
    });

    edges.length = 0;
    EDGE_DEFS.forEach(([a, b]) => {
      edges.push({ a, b, cooldownUntil: -1e9, chain: CHAIN.has(a + "," + b) });
    });
  }

  function measureRail() {
    // Os 6 nos da regua ancoram nos eyebrows numerados das secoes 01..06.
    railY = [];
    for (let i = 0; i < 6; i++) {
      const el = document.querySelector(`[data-rail-node="${i}"]`);
      // offsetTop, nunca getBoundingClientRect: o rect inclui o
      // `transform: translateY(26px)` do estado inicial do @keyframes reveal,
      // e como measureRail so roda no resize o erro nunca se corrigia.
      if (!el) { railY.push(0); continue; }
      let y = 0, e = el;
      while (e) { y += e.offsetTop; e = e.offsetParent; }
      railY.push(y);
    }
  }

  /* ─────────────────────── disparo (modelo real) ─────────────────────── */

  function fire(i, hops = 0) {
    const n = neurons[i];
    if (!n || now - n.lastFiredAt < FIRE_COOLDOWN_MS) return;
    n.lastFiredAt = now;
    n.brightness = 1;
    if (hops >= MAX_HOPS) return;
    edges.forEach((e, ei) => {
      if (e.a !== i && e.b !== i) return;
      if (now < e.cooldownUntil) return;
      // 25% — e por isso que a cascata as vezes morre no primeiro salto.
      if (Math.random() > 0.25) return;
      e.cooldownUntil = now + EDGE_COOLDOWN_MS;
      pulses.push({
        edge: ei,
        forward: e.a === i,
        t: 0,
        speed: 1.1 + Math.random() * 0.6,
        hops: hops + 1,
      });
    });
  }
  // section.js chama isso quando uma linha do scan vira verde: a escrita da
  // nota E a sinapse.
  window.__fire = (i) => fire(i);

  /* ─────────────────────────── timeline ─────────────────────────── */

  const timeline = [
    [0, () => { wallAlpha = 0; wallTarget = 0; }],
    [120, () => { wallTarget = 1; }],
    [700, () => { band = 0; }],
    // A parede nao e substituida: ela RECUA e vira substrato. Nunca vai a
    // zero — as notas nascem do codigo e ficam por cima dele.
    [1600, () => { band = -1; wallTarget = 0.18; startMigration(); }],
    [3400, () => { noteAlpha = noteBox ? 1 : 0; }],
    [3900, () => { netAlpha = 1; edgeGrow = 0; }],
    [4600, () => { wordAlpha = 1; }],
    [5200, () => { finished = true; }],
  ];
  let tlIndex = 0;

  /* Um unico caminho de codigo pro estado final. O botao pular, o scroll, o
   * Esc e o prefers-reduced-motion chamam todos esta funcao — nao existe uma
   * segunda implementacao do estado final que possa divergir. */
  function finish(instant) {
    while (tlIndex < timeline.length) {
      timeline[tlIndex][1]();
      tlIndex++;
    }
    if (instant) {
      band = -1;
      wallAlpha = 0.18;
      noteAlpha = noteBox ? 1 : 0;
      netAlpha = 1;
      wordAlpha = 1;
      edgeGrow = 1;
      for (const tk of tokens) { tk.t = 1; }
    }
    finished = true;
  }

  function startMigration() {
    tokens = [];
    // No mobile nao ha metade direita nem metade inferior livre: a coluna de
    // texto ocupa a tela toda. A nota e o payoff da secao 02 de qualquer
    // forma — aqui o heroi para na rede e no wordmark.
    const o = noteOrigin();
    if (!o) { noteAlpha = 0; return; }
    const wallByText = new Map();
    for (const l of wallLines) {
      for (const m of l.text.matchAll(/[A-Za-z_][\w./-]{2,}/g)) {
        const key = m[0].toLowerCase();
        if (!wallByText.has(key)) wallByText.set(key, []);
        wallByText.get(key).push({ col: l.col + m.index, row: l.row });
      }
    }

    noteLines.forEach((line, li) => {
      const row = o.row + li;
      // Migra por TOKEN, nao por glifo: ~180 tokens contra ~950 letras, e o
      // visitante consegue LER o token viajando — letra solta voando e
      // exatamente o cliche de text-to-particle.
      const re = /\S+/g;
      let m;
      while ((m = re.exec(line.text)) !== null) {
        const key = m[0].toLowerCase().replace(/[^\w./-]/g, "");
        const src = wallByText.get(key);
        const from = src && src.length
          ? src[(Math.random() * src.length) | 0]
          : { col: (Math.random() * cols) | 0, row: (Math.random() * rows) | 0 };
        tokens.push({
          text: m[0],
          fromX: from.col * cw, fromY: from.row * ch,
          toX: (o.col + m.index) * cw, toY: row * ch,
          t: 0,
          delay: li * 42 + Math.random() * 160,
          cls: line.cls,
        });
      }
    });
  }

  /* ─────────────────────────── desenho ─────────────────────────── */

  // Alpha quantizado em 8 degraus + buckets cor×alpha: sem isso o wordmark
  // sozinho pediria ~360 trocas de fillStyle por frame.
  const Q = (a) => Math.round(Math.max(0, Math.min(1, a)) * 8) / 8;
  const buckets = new Map();

  function put(text, x, y, color, alpha) {
    const a = Q(alpha);
    if (a <= 0) return;
    const key = color + "|" + a;
    let b = buckets.get(key);
    if (!b) { b = []; buckets.set(key, b); }
    b.push(text, x, y);
  }

  function flush() {
    for (const [key, arr] of buckets) {
      const i = key.indexOf("|");
      ctx.fillStyle = key.slice(0, i);
      ctx.globalAlpha = +key.slice(i + 1);
      for (let k = 0; k < arr.length; k += 3) ctx.fillText(arr[k], arr[k + 1], arr[k + 2]);
    }
    ctx.globalAlpha = 1;
    buckets.clear();
  }

  /* A parede nunca pode disputar legibilidade com a coluna de texto nem com a
   * nota. Um scrim do proprio --bg, com borda suave, abre o buraco — e a
   * regra inegociavel do projeto: o comando esta legivel em 0ms. */
  function scrim(x, y, w, h, strength) {
    const r = Math.max(w, h);
    const g = ctx.createRadialGradient(x + w / 2, y + h / 2, Math.min(w, h) * 0.28, x + w / 2, y + h / 2, r * 0.72);
    g.addColorStop(0, COL.bg);
    g.addColorStop(0.62, COL.bg);
    g.addColorStop(1, "rgba(11,14,20,0)");
    ctx.globalAlpha = strength;
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, w + r * 2, h + r * 2);
    ctx.globalAlpha = 1;
  }

  function drawScrims() {
    const fade = 1 - Math.min(1, Math.max(0, (p - 0.5) / 0.4));
    if (fade <= 0.01) return;
    // coluna de texto do heroi (+ o wordmark logo acima dela)
    const ov = document.querySelector(".hero-overlay");
    if (ov) {
      const r = ov.getBoundingClientRect();
      const sw = (mobile ? r.width : Math.min(r.width, W * 0.52)) + 48;
      scrim(r.left - 24, r.top - 16, sw, r.height + 32, 0.94 * fade);
    }
    // a nota, quando ja existe
    if (noteBox && noteAlpha > 0.01) {
      scrim(noteBox.x, noteBox.y, noteBox.w, noteBox.h, 0.9 * noteAlpha * fade);
      ctx.globalAlpha = 0.5 * noteAlpha * fade;
      ctx.strokeStyle = COL.border;
      ctx.lineWidth = 1;
      ctx.strokeRect(Math.round(noteBox.x) + 0.5, Math.round(noteBox.y) + 0.5, noteBox.w, noteBox.h);
      ctx.globalAlpha = 1;
    }
  }

  function drawWall() {
    if (wallAlpha <= 0.01) return;
    const fade = 1 - Math.min(1, Math.max(0, (p - 0.5) / 0.4));
    for (const l of wallLines) {
      if (now < l.revealAt) continue;
      const y = l.row * ch + fs;
      if (y < -ch || y > H + ch) continue;
      // A banda de leitura acende o que toca.
      const d = band >= 0 ? Math.abs(l.row - band) : 99;
      const lit = d < 4 ? 1 - d / 4 : 0;
      const a = wallAlpha * fade * (0.32 + lit * 0.68);
      put(l.text, l.col * cw, y, lit > 0.35 ? COL.fg : COL.dim, a);
    }
    if (band >= 0) {
      const y = band * ch;
      ctx.globalAlpha = 0.5 * fade;
      ctx.fillStyle = COL.accent;
      ctx.fillRect(0, y + ch * 3.6, W, 1);
      ctx.globalAlpha = 0.05 * fade;
      ctx.fillRect(0, y, W, ch * 3.6);
      ctx.globalAlpha = 1;
    }
  }

  function drawTokens() {
    if (!tokens.length) return;
    const fade = 1 - Math.min(1, Math.max(0, (p - 0.5) / 0.4));
    for (const tk of tokens) {
      const e = tk.t;
      if (e <= 0) continue;
      const k = e * e * (3 - 2 * e); // smoothstep
      const x = tk.fromX + (tk.toX - tk.fromX) * k;
      const y = tk.fromY + (tk.toY - tk.fromY) * k + fs;
      if (y < -ch || y > H + ch) continue;
      let color = COL.muted;
      if (e >= 1) {
        // Token exato, nunca substring: "mark" casava dentro de "mark-ok" e
        // "h" casava dentro de tudo.
        const has = (c) => tk.cls.split(/\s+/).includes(c);
        if (has("mark-ok")) color = COL.ok;
        else if (has("mark") || has("mark-warn")) color = COL.accent;
        else if (has("h1") || has("h3") || has("h2m")) color = COL.fg;
        else if (has("fm-rule")) color = COL.border;
      } else {
        color = COL.deep;
        // Rastro curto, so em token curto — em token longo vira borrao.
        if (tk.text.length <= 8 && e > 0.05) {
          const kk = Math.max(0, k - 0.06);
          put(tk.text, tk.fromX + (tk.toX - tk.fromX) * kk, tk.fromY + (tk.toY - tk.fromY) * kk + fs, COL.deep, 0.25 * fade);
        }
      }
      put(tk.text, x, y, color, (e >= 1 ? noteAlpha : 0.85) * fade);
    }
  }

  function drawWordmark() {
    if (wordAlpha <= 0.01 || mobile) return;
    const wb = wordmarkBox && wordmarkBox.getBoundingClientRect();
    if (!wb || wb.width <= 0) return;
    const fade = 1 - Math.min(1, Math.max(0, (p - 0.5) / 0.4));
    if (fade <= 0.01) return;
    // Espacamento proprio, colado: os glifos de desenho de caixa (█ ╗ ═ ║) so
    // conectam entre linhas quando o passo vertical e o proprio corpo da
    // fonte. Com o line-height da grade (1.5x) o nome vira cacos.
    const wch = fs * 1.02;
    const x0 = wb.left;
    const y0 = wb.top + (wb.height - wch * WORDMARK.length) / 2 + fs;
    for (let r = 0; r < WORDMARK.length; r++) {
      const line = WORDMARK[r];
      const y = y0 + r * wch;
      for (let c = 0; c < line.length; c++) {
        const gl = line[c];
        if (gl === " ") continue;
        const x = x0 + c * cw;
        // O nome nao faz fade: ele e ACESO pela atividade da rede.
        let lit = 0;
        for (const n of neurons) {
          if (n.brightness <= 0.02) continue;
          const dx = (n.x - x) / W, dy = (n.y - y) / H;
          lit = Math.max(lit, n.brightness * Math.max(0, 1 - Math.hypot(dx, dy) * 1.3));
        }
        const a = (0.30 + lit * 0.70) * wordAlpha * fade;
        put(gl, x, y, lit > 0.5 ? COL.fg : COL.accent, a);
      }
    }
  }

  function drawNet() {
    if (netAlpha <= 0.01) return;
    const grid = 1 - Math.max(0, Math.min(1, (q - 0.35) / 0.35)); // glifos
    const vec = 1 - grid;                                        // vetorial

    // arestas
    for (const e of edges) {
      const a = neurons[e.a], b = neurons[e.b];
      // As 3 arestas extras somem no handoff; sobra a corrente.
      const alive = e.chain ? 1 : 1 - Math.max(0, Math.min(1, (q - 0.15) / 0.35));
      if (alive <= 0.01) continue;
      const al = netAlpha * alive * edgeGrow;
      if (vec > 0.01) {
        ctx.globalAlpha = al * vec * 0.55;
        ctx.strokeStyle = COL.border;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (grid > 0.01) {
        const steps = Math.max(2, Math.round(Math.hypot(b.x - a.x, b.y - a.y) / cw));
        for (let s = 0; s <= steps; s++) {
          const f = s / steps;
          if (f > edgeGrow) break;
          put("·", a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, COL.border, al * grid * 0.9);
        }
      }
    }

    // pulsos
    for (const pu of pulses) {
      const e = edges[pu.edge];
      const a = neurons[e.a], b = neurons[e.b];
      const f = pu.forward ? pu.t : 1 - pu.t;
      const x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
      if (grid > 0.01) put("*", x, y, "#ffffff", netAlpha * grid);
      if (vec > 0.01) {
        // Cometa, nao ponto: na regua a aresta tem quase a altura de uma tela,
        // e um disco de 2px atravessando isso nao se le como deslocamento. O
        // rastro e que diz "esta indo pra la".
        const ft = Math.max(0, f - (pu.forward ? 0.09 : -0.09));
        const tx = a.x + (b.x - a.x) * ft, ty = a.y + (b.y - a.y) * ft;
        const grad = ctx.createLinearGradient(tx, ty, x, y);
        grad.addColorStop(0, "rgba(124,196,255,0)");
        grad.addColorStop(1, COL.accent);
        ctx.globalAlpha = netAlpha * vec * 0.9;
        ctx.strokeStyle = grad;
        ctx.lineWidth = 2;
        ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(x, y); ctx.stroke();
        ctx.lineWidth = 1;

        const halo = ctx.createRadialGradient(x, y, 0, x, y, 13);
        halo.addColorStop(0, C("--accent-glow", "rgba(124,196,255,.35)"));
        halo.addColorStop(1, "rgba(124,196,255,0)");
        ctx.globalAlpha = netAlpha * vec;
        ctx.fillStyle = halo;
        ctx.beginPath(); ctx.arc(x, y, 13, 0, 6.284); ctx.fill();

        ctx.fillStyle = "#ffffff";
        ctx.beginPath(); ctx.arc(x, y, 2.4, 0, 6.284); ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    // neuronios
    for (const n of neurons) {
      const br = n.brightness;
      if (grid > 0.01) {
        const gl = br > 0.66 ? "@" : br > 0.33 ? "O" : br > 0.1 ? "o" : "·";
        put(gl, n.x, n.y, br > 0.66 ? "#ffffff" : COL.accent, netAlpha * grid * (0.35 + br * 0.65));
      }
      if (vec > 0.01) {
        if (br > 0.02) {
          const g = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, 22);
          g.addColorStop(0, C("--accent-glow", "rgba(124,196,255,.35)"));
          g.addColorStop(1, "rgba(124,196,255,0)");
          ctx.globalAlpha = br * netAlpha * vec;
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(n.x, n.y, 22, 0, 6.284); ctx.fill();
        }
        ctx.globalAlpha = netAlpha * vec * (0.5 + br * 0.5);
        ctx.fillStyle = COL.accent;
        ctx.beginPath(); ctx.arc(n.x, n.y, 3, 0, 6.284); ctx.fill();
        ctx.globalAlpha = 1;
      }
      // Rotulos: convertem a rede de "marca" pra "produto" — sao modulos e
      // projetos, ou seja, o graph view do Obsidian. Somem no handoff.
      if (!mobile && finished && p < 0.2) {
        const lw = n.label.length * cw;
        // Rotulo pra dentro quando esbarraria na borda direita OU na nota.
        const limite = noteBox && noteAlpha > 0.01 ? Math.min(W - 16, noteBox.x - 8) : W - 16;
        const lx = n.x + 10 + lw > limite ? n.x - 10 - lw : n.x + 10;
        put(n.label, lx, n.y + 4, COL.dim, netAlpha * (1 - p / 0.2) * 0.7 * grid);
      }
    }
  }

  /* A regua, e o SINAL viajando nela.
   *
   * Cada secao e um neuronio; o espaco entre duas secoes e a aresta. Enquanto
   * voce rola esse espaco, o sinal percorre a aresta preso ao scroll: e a
   * informacao passando de um passo pro proximo, que e literalmente o que o
   * produto faz. Quando o sinal chega, o neuronio dispara de verdade — pelo
   * mesmo fire() do modelo — e a cascata pode se propagar sozinha dali. */
  const FOCO = 0.55;   // linha de leitura, em fracao da altura do viewport
  let lastLit = -1;

  function drawRail() {
    if (q < 0.35) return;
    const a = Math.min(1, (q - 0.35) / 0.35);
    const x = neurons[0].x;
    const foco = H * FOCO;

    // A espinha atravessa o viewport inteiro: e ela que ocupa a tela no lugar
    // do heroi, entao nao pode terminar no ultimo no.
    ctx.lineWidth = 1;
    ctx.globalAlpha = a * 0.5;
    ctx.strokeStyle = COL.border;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();

    // i = ultimo no acima da linha de leitura.
    let i = -1;
    for (let k = 0; k < 6; k++) if (neurons[k].y <= foco) i = k;

    // Trecho ja lido em accent: barra de progresso de leitura de graca.
    ctx.globalAlpha = a * 0.45;
    ctx.strokeStyle = COL.accent;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, i >= 0 ? neurons[i].y : 0); ctx.stroke();
    ctx.globalAlpha = 1;

    // Passou de uma secao pra outra: o neuronio dispara e SOLTA um pulso pela
    // aresta ate o proximo. O pulso viaja no tempo, nao no scroll — se ele
    // fosse posicionado pela propria linha de leitura ficaria preso nela e
    // nunca pareceria transitar. Quem desenha e o drawNet, com o mesmo
    // renderer dos pulsos do heroi.
    if (i !== lastLit) {
      const desceu = i > lastLit;
      lastLit = i;
      if (i >= 0) {
        fire(i);
        if (desceu && i < 5) emitirNaCorrente(i, i + 1);
      }
    }
  }

  /* Empurra um pulso deterministico na aresta a->b da corrente. O fire() do
   * modelo so propaga com 25% de chance, o que e certo pra rede viva do heroi
   * e errado aqui: a transicao entre duas secoes tem que acontecer sempre. */
  function emitirNaCorrente(a, b) {
    const ei = edges.findIndex((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a));
    if (ei < 0) return;
    const e = edges[ei];
    pulses.push({
      edge: ei,
      forward: e.a === a,
      t: 0,
      speed: 1.1 + Math.random() * 0.6,
      hops: MAX_HOPS,   // nao encadeia: quem manda na regua e a leitura
    });
  }

  /* ─────────────────────────── loop ─────────────────────────── */

  let last = 0;
  let rafId = 0;
  let slow = 0, frames = 0, acc = 0;

  function frame(ts) {
    if (!running) { rafId = 0; return; }
    rafId = requestAnimationFrame(frame);

    const dt = last ? Math.min(64, ts - last) : 16;
    last = ts;
    if (!t0) t0 = ts;
    now = ts - t0;

    // Uma unica leitura de layout por frame, sempre antes de escrever estilo.
    const sy = scrollY;
    p = Math.max(0, Math.min(1, sy / (innerHeight * 0.22)));
    // A regua tem progresso proprio e bem mais longo. Amarrar as duas coisas
    // no mesmo p fazia a corrente se montar em ~120px de rolagem, o que le
    // como a barra "despencando" em vez de se organizar.
    q = Math.max(0, Math.min(1, sy / (innerHeight * 0.95)));

    // timeline
    while (tlIndex < timeline.length && now >= timeline[tlIndex][0]) {
      timeline[tlIndex][1]();
      tlIndex++;
    }
    if (band >= 0) band = (now - 700) / 900 * rows;
    // A parede sobe rapido e recua devagar.
    wallAlpha += (wallTarget - wallAlpha) * Math.min(1, dt / (wallTarget > wallAlpha ? 220 : 700));

    for (const tk of tokens) {
      if (now > 1600 + tk.delay) tk.t = Math.min(1, tk.t + dt / 900);
    }
    if (edgeGrow < 1 && netAlpha > 0) edgeGrow = Math.min(1, edgeGrow + dt / 700);

    // fisica da rede
    for (const n of neurons) {
      n.brightness = Math.max(0, n.brightness - (DECAY * dt) / 1000);
      if (n.pace && netAlpha > 0 && now >= n.nextAutoFireAt) {
        n.nextAutoFireAt = now + 700 + Math.random() * 1100;
        fire(neurons.indexOf(n), 0);
      }
    }
    pulses = pulses.filter((pu) => {
      const e = edges[pu.edge];
      const a = neurons[e.a], b = neurons[e.b];
      const len = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
      pu.t += (pu.speed * dt) / (len * 1.6);
      if (pu.t >= 1) { fire(pu.forward ? e.b : e.a, pu.hops); return false; }
      return true;
    });

    // handoff: os neuronios interpolam pra fila vertical na goteira esquerda,
    // com stagger por indice, e depois ancoram nas secoes.
    const gutter = mobile ? 14 : 34;
    for (let i = 0; i < 6; i++) {
      const n = neurons[i];
      const s = 0.10 + i * 0.06;
      const e = Math.max(0, Math.min(1, (q - s) / 0.45));
      const k = e < 0.5 ? 4 * e * e * e : 1 - Math.pow(-2 * e + 2, 3) / 2;
      let ty;
      if (q > 0.70 && railY[i]) {
        const anchored = railY[i] - sy + 10;
        const lerp = Math.min(1, (q - 0.70) / 0.30);
        ty = (0.40 + i * 0.18) * innerHeight * (1 - lerp) + anchored * lerp;
      } else {
        ty = (0.40 + i * 0.18) * innerHeight;
      }
      n.x = n.hx + (gutter - n.hx) * k;
      n.y = n.hy + (ty - n.hy) * k;
    }

    // render
    ctx.clearRect(0, 0, W, H);
    ctx.font = fontStr;
    ctx.textBaseline = "alphabetic";

    // Ordem: parede -> scrims abrem o buraco -> rede por tras -> nota e
    // wordmark por cima. A nota POUSA sobre o grafo, nao briga com ele.
    drawWall();
    flush();
    drawScrims();
    drawNet();
    flush();
    drawTokens();
    drawWordmark();
    flush();
    drawRail();

    // Unica escrita de estilo do frame, depois de TODAS as leituras de layout
    // (drawScrims e drawWordmark chamam getBoundingClientRect).
    document.documentElement.style.setProperty("--p", p.toFixed(3));

    // Degradacao adaptativa medida, nao chutada: media movel de 20 frames.
    acc += dt; frames++;
    if (frames >= 20) {
      if (acc / frames > 24 && slow === 0) {
        slow = 1;
        // Corta o que tem menos peso visual, uma vez so, sem histerese.
        // So a parede: os tokens da nota carregam o argumento inteiro (uma
        // versao anterior filtrava por substring "k" e apagava justamente os
        // marcadores <!-- sinapse:* -->, que sao `mark`/`mark-ok`).
        wallLines = wallLines.filter((_, i) => i % 2 === 0);
      }
      acc = 0; frames = 0;
    }
  }

  /* ─────────────────────────── boot ─────────────────────────── */

  measure();

  let rt;
  addEventListener("resize", () => {
    clearTimeout(rt);
    rt = setTimeout(measure, 150);
  }, { passive: true });

  new ResizeObserver(() => measureRail()).observe(document.body);

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { running = false; cancelAnimationFrame(rafId); rafId = 0; }
    else if (!running) { running = true; last = 0; rafId = requestAnimationFrame(frame); }
  });

  const skipBtn = document.querySelector("[data-skip]");
  if (skipBtn) skipBtn.addEventListener("click", () => {
    finish(true);
    document.getElementById("s01").scrollIntoView({ behavior: reduced ? "auto" : "smooth" });
  });
  addEventListener("keydown", (e) => {
    if ((e.key === "Escape" || e.key === " ") && !finished) finish(true);
  });
  // Rolar antes do fim interrompe a cena: e inegociavel que o scroll ganhe.
  addEventListener("scroll", () => {
    if (!finished && scrollY > 40) finish(true);
  }, { passive: true, once: false });

  if (reduced) finish(true);
  rafId = requestAnimationFrame(frame);
})();
