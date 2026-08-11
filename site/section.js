/* Coisas baratas e independentes do heroi: copiar comando, ciclo de estados do
 * mockup de scan, e o fallback de reveal pra browsers sem animation-timeline. */

(() => {
  "use strict";

  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ── copiar ── */
  for (const btn of document.querySelectorAll("[data-copy]")) {
    const status = btn.parentElement.querySelector("[data-copy-status]");
    let timer = 0;
    // O rotulo original e guardado UMA vez: lendo textContent no clique, um
    // segundo clique dentro dos 1,5 s gravaria "copiado" como se fosse o
    // original e o botao ficaria assim pra sempre.
    const label = btn.textContent;

    btn.addEventListener("click", async () => {
      const text = btn.dataset.copy;
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // clipboard bloqueado (http, permissao): seleciona pro usuario copiar.
        const code = btn.parentElement.querySelector(".cmd-text");
        if (code) getSelection().selectAllChildren(code);
        if (status) status.textContent = "Nao foi possivel copiar — o comando foi selecionado.";
        return;
      }
      clearTimeout(timer);
      btn.textContent = "copiado";
      btn.dataset.done = "";
      if (status) status.textContent = "Comando copiado.";
      timer = setTimeout(() => {
        btn.textContent = label;
        delete btn.dataset.done;
        if (status) status.textContent = "";
      }, 1500);
    });
  }

  /* ── o scan da secao 01 roda de verdade ──
   * Cada linha percorre os estados reais da fila. Quando uma vira "atualizado",
   * dispara o neuronio correspondente da regua (hero.js expoe window.__fire). */
  const scanScript = [
    [0, [
      ["accent", "modulo src/db (3/7)..."],
      ["accent", "modulo src/jobs (6/7)..."],
      ["ok", "atualizado · 7/7 modulo(s)"],
    ]],
    [1, [["dim", "sem mudancas — pulando"]]],
    [2, [
      ["dim", "aguardando"],
      ["accent", "modulo src/tokens (1/3)..."],
      ["ok", "atualizado · 3/3 modulo(s)"],
    ]],
    [3, [["warn", "sem consentimento"]]],
  ];

  const slot = document.getElementById("slot-scan");
  if (slot && !reduced) {
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      for (const [row, steps] of scanScript) {
        const detail = slot.querySelector(`[data-scan="${row}"]`);
        const dot = detail && detail.previousElementSibling.previousElementSibling;
        if (!detail || !dot) continue;
        steps.forEach(([state, text], i) => {
          setTimeout(() => {
            detail.textContent = text;
            dot.className = "dot dot-" + state;
            if (state === "ok" && window.__fire) window.__fire(0);
          }, 900 + i * 1100 + row * 260);
        });
      }
      // O titulo do painel acompanha o fim da fila.
      setTimeout(() => {
        const title = slot.closest(".panel").querySelector(".panel-title");
        if (title) title.textContent = "Scan concluido";
      }, 900 + 2 * 1100 + 3 * 260 + 400);
    };

    new IntersectionObserver((entries, obs) => {
      for (const e of entries) {
        if (e.isIntersecting) { start(); obs.disconnect(); }
      }
    }, { threshold: 0.4 }).observe(slot);
  }

  /* ── fallback de reveal ──
   * So entra quando animation-timeline nao existe (Firefox < 156, Safari
   * antigo). Com suporte nativo, o CSS ja resolveu e isso nao roda. */
  const hasViewTimeline = CSS.supports("animation-timeline: view()");
  if (!hasViewTimeline && !reduced) {
    const targets = document.querySelectorAll(".sec-text, .sec-visual, .sec-full > *");
    for (const el of targets) {
      el.style.opacity = "0";
      el.style.transform = "translateY(26px)";
      el.style.transition = "opacity .6s ease, transform .6s ease";
    }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.style.opacity = "1";
        e.target.style.transform = "none";
        io.unobserve(e.target);
      }
    }, { rootMargin: "0px 0px -12% 0px" });
    for (const el of targets) io.observe(el);
  }
})();
