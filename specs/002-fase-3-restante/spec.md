# Spec: Fase 3 restante — backends adicionais, launchd, distribuição (002)

Fecha os três itens deixados em aberto no final da Fase 3 (ver
[`001-sinapse-core/plan.md`](../001-sinapse-core/plan.md), seção "Fases"). Respeita a
[constituição](../constitution.md); nenhum princípio novo é introduzido aqui.

## Problema & visão

A Fase 1-2 e a maior parte da Fase 3 fecharam o produto para quem usa Obsidian ou Notion,
roda em Linux com `systemd --user`, e compila o próprio binário na máquina de
desenvolvimento. Três lacunas represam alcance sem mudar nada do core:

1. Quem organiza conhecimento em Logseq não tem `VaultBackend` — só Obsidian e Notion
   existem hoje.
2. Quem usa macOS não tem como o daemon sobreviver a reboot/login sem intervenção manual
   a cada vez — só `systemd --user` (Linux) está coberto.
3. Ninguém fora desta máquina de desenvolvimento consegue instalar o Sinapse sem ter o
   Bun instalado e compilar na mão — não existe binário publicado nem CI.

Não há requisito novo de produto: as três lacunas são de alcance (mais SO, mais
ferramenta de vault, mais forma de instalar), não de comportamento.

## Usuários & cenários de uso

- **Usuário Logseq**: já mantém um grafo de notas no Logseq e quer que o Sinapse escreva
  lá, com as mesmas garantias de reconciliação (edição manual preservada, conflito
  proposto) que já valem para Obsidian e Notion.
- **Usuário macOS**: quer `sinapse daemon install` configurando o daemon para iniciar
  sozinho, sem digitar `daemon start` a cada sessão — o mesmo resultado que
  `systemd --user` já dá no Linux.
- **Usuário novo, qualquer SO**: quer baixar um binário pronto de uma página de releases
  e rodar — sem clonar o repo, instalar o Bun ou rodar `bun run build`.

## Fluxos de usuário

### Escolha de backend no onboarding
O passo 3 do onboarding (escolha de onde as notas ficam, ver `001-sinapse-core/spec.md`)
ganha uma terceira opção, "Logseq", ao lado de Obsidian e Notion. O usuário aponta para a
pasta do grafo Logseq (existente ou nova), do mesmo jeito que já aponta para uma pasta de
vault Obsidian.

### Instalação do daemon no macOS
`sinapse daemon install` já existe e hoje só sabe instalar unidade `systemd --user`. No
macOS, o mesmo comando passa a instalar um `LaunchAgent` (`launchctl`) equivalente —
mesma UX, mecanismo de SO diferente por baixo. Continua existindo o fallback de processo
destacado (`spawnDetachedDaemon`) para quem não quer nenhum dos dois.

### Instalação via binário publicado
Usuário abre a página de releases do repositório no GitHub, baixa o artefato do próprio
SO (Linux/macOS/Windows), dá permissão de execução quando aplicável, e roda — sem Bun,
sem clonar o repo. Cada release é publicada a partir de uma tag, com os três artefatos
anexados.

## Requisitos funcionais (v1 desta spec)

1. O sistema deve oferecer Logseq como opção de backend no onboarding, com a mesma
   garantia de reconciliação (edição manual nunca sobrescrita silenciosamente, princípio
   4 da constituição) que Obsidian e Notion já têm.
2. `sinapse review`, `sinapse relations` e o resto da CLI devem funcionar sobre um vault
   Logseq exatamente como já funcionam sobre Obsidian/Notion, sem caminho especial —
   consequência de tudo passar pela interface `VaultBackend`.
3. `sinapse daemon install` deve detectar macOS e instalar um `LaunchAgent`
   (`launchctl`) que reinicia o daemon em falha e o inicia no login do usuário,
   analogamente ao que a unidade `systemd --user` já faz no Linux.
4. O build deve produzir binários autocontidos para macOS (x64 e arm64) e Windows
   (x64) além do Linux x64 já suportado, via `bun build --compile --target=...`.
5. Deve existir um processo (manual ou automatizado) que, a partir de uma tag de
   versão, publica os três artefatos numa release do GitHub, com instruções de
   instalação no corpo da release.

## Não-objetivos (v1 desta spec)

- Não adicionar um serviço de background com auto-start no Windows (Serviço do Windows /
  Task Scheduler). Windows recebe o binário compilado e o modo one-shot/daemon manual
  (`daemon start` em primeiro plano ou destacado); "instalar" como serviço fica fora de
  escopo aqui, do mesmo jeito que a Fase 2 só cobriu `systemd` no Linux.
- Não adicionar um mecanismo de auto-atualização do binário já instalado.
- Não migrar o backend Obsidian existente para nenhuma abstração nova — ele já implementa
  `VaultBackend` e não muda.
- Não sincronizar entre múltiplos backends ao mesmo tempo (continua um backend por
  instalação, ver não-objetivo já registrado em `001-sinapse-core/spec.md`).

## Riscos & questões em aberto

- **Modelo de blocos do Logseq é desconhecido na prática.** O mecanismo de reconciliação
  por região delimitada (`<!-- sinapse:generated:start/end -->`) foi desenhado para
  markdown de prosa contígua (Obsidian) e teve que ser trocado de mecanismo inteiro para
  o Notion por causa do modelo de blocos dele (ver `001-sinapse-core/research.md`,
  "Backend do Notion"). O Logseq também é block/outline-based (cada linha um bullet,
  propriedades de página como `chave:: valor` em vez de frontmatter YAML puro, conforme
  configuração do usuário) — não está verificado nesta rodada se o mecanismo de hash de
  região delimitada sobrevive nesse formato ou se precisa de uma segunda adaptação como a
  do Notion. Isto precisa virar a primeira pergunta do `plan.md`, não uma suposição.
- **`launchd` nunca foi exercitado.** O ambiente de desenvolvimento é Linux/WSL2; não há
  máquina macOS disponível para validar o `LaunchAgent` de ponta a ponta nesta rodada —
  mesma situação que os adapters `codex`/`github-copilot-cli` tiveram na Fase 3 (flags
  inferidas de documentação, não verificadas). O plano deve marcar isso explicitamente em
  vez de reportar confiança que não existe.
- **Binários cross-compilados não são executáveis nesta máquina.** `bun build --compile
  --target=bun-darwin-*/bun-windows-x64` produz o artefato, mas rodá-lo para confirmar que
  o WASM do `yoga-layout` e o resto do Ink funcionam no alvo (a mesma checagem que validou
  o binário Linux, ver `001-sinapse-core/research.md`) não é possível a partir daqui.
- **Não existe CI hoje.** Publicar releases multiplataforma por build manual em três
  máquinas diferentes não escala e é o tipo de processo que silenciosamente para de
  rodar; o `plan.md` precisa decidir se isso já entra nesta spec como workflow do GitHub
  Actions ou fica documentado como próximo passo manual.

Ver [`plan.md`](plan.md) para a arquitetura técnica.
