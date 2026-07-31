# Plano técnico: Fase 3 restante (002)

Implementa os requisitos de [`spec.md`](spec.md). Três frentes independentes — não há
dependência de ordem entre elas, cada uma pode ser implementada e revisada sozinha.

## 1. Backend Logseq

### O que já existe e pode ser reaproveitado

`VaultBackend` (`src/vault/types.ts`) já separa reconciliação de storage: `writeNote`
recebe `GeneratedNoteInput` (corpo gerado, sem frontmatter/delimitadores) e devolve
`ReconcileOutcome`; `listConflicts`/`acceptProposed`/`rejectProposed` já são método de
interface, não código que anda por fora dela (isso foi corrigido especificamente na
revisão do backend do Notion — ver `001-sinapse-core/research.md`). Um backend novo é
`createVaultBackend` (`src/vault/factory.ts`) ganhando um terceiro ramo — nenhum outro
call site muda.

`ObsidianVaultBackend` hoje já é, na prática, "uma pasta de markdown com frontmatter
YAML + região delimitada por comentário HTML" — o próprio comentário no código a chama
de "the reference VaultBackend: a folder of markdown files". A única coisa
Obsidian-específica é criar `.obsidian/` em `init()` (marcador que faz o Obsidian
reconhecer a pasta como vault). Achado desta rodada: **isso significa que markdown puro
não é um backend novo — é `ObsidianVaultBackend` sem o `mkdir(".obsidian")`.** Fica fora
do escopo desta spec como item separado; entra como um parâmetro (`createDotfile:
boolean`) no backend existente, ou uma segunda opção no onboarding que instancia a mesma
classe. Detalhe de implementação a decidir na hora, não uma incógnita de arquitetura.

### O que é genuinamente diferente no Logseq

Logseq é outline/block-based, não prosa contígua: cada linha do arquivo é um bullet
(`- texto`), blocos aninham por indentação, e a página como um todo é uma árvore de
blocos, não um documento markdown linear. Duas consequências diretas para o mecanismo
herdado do Obsidian:

- **Frontmatter YAML** (`sinapse: {managed, source_hash, note_hash, status, ...}`) pode
  não sobreviver como está — a forma idiomática de metadado de página no Logseq é
  propriedades no primeiro bloco (`chave:: valor`), configurável para também aceitar
  YAML dependendo da versão/config do usuário. **Não verificado nesta sessão** (sem
  instância de Logseq disponível); primeira coisa a confirmar antes de escrever código,
  não depois.
- **Comentário HTML como delimitador** (`<!-- sinapse:generated:start -->`) pode não
  se comportar como um bloco "normal" dentro da árvore outline — não verificado se o
  Logseq trata isso como um bloco de texto comum (o que bastaria) ou interpreta de
  outra forma.

### Decisão: replicar o caminho já percorrido com o Notion, não assumir compatibilidade

A Fase 3 já mostrou esse padrão exato uma vez: a suposição "hash de markdown funciona
igual" quebrou no Notion porque markdown → blocos → markdown não é a função identidade
(ver `001-sinapse-core/research.md`, "Backend do Notion: por que a reconciliação teve
que mudar de mecanismo"). Tratar o Logseq como "só mais uma pasta de markdown" sem
verificar primeiro seria repetir esse erro sem a licença de já ter sido pego uma vez.

Plano de trabalho, em ordem:
1. Instalar Logseq localmente (ou usar a especificação de formato de arquivo publicada
   pelo projeto) e escrever um teste manual: gerar uma página com o layout que o Sinapse
   pretende usar, abrir no Logseq, editar a mão, fechar e reabrir, reler o arquivo em
   disco. Confirma ou derruba as duas suposições acima antes de qualquer linha de
   `LogseqVaultBackend`.
2. Se a árvore de blocos sobreviver ida-e-volta como está no disco (hipótese otimista,
   por analogia com o Obsidian, que é a mesma categoria de app — arquivo local editado
   por um app desktop, ao contrário do Notion que é uma API remota): `LogseqVaultBackend`
   é uma variação pequena do `ObsidianVaultBackend` — prefixar `generatedBody` com `- `
   por linha em vez de deixar prosa livre, sem trocar o mecanismo de hash.
3. Se não sobreviver (mesma classe de problema do Notion): `LogseqVaultBackend` precisa
   da própria função de canonicalização antes de comparar hash, como
   `notion/blocks.ts` já faz — reaproveitando o padrão, não o código (o parser de blocos
   do Logseq não tem nada em comum com a API de blocos do Notion).

**Wikilinks**: Logseq usa a mesma sintaxe `[[Página]]` do Obsidian nativamente — ao
contrário do Notion, aqui não há motivo para rebaixar o link a texto em `code` (ver
`001-sinapse-core/research.md`, "Wikilink não vira link"); o grafo nativo do Logseq
resolve `[[wikilink]]` do mesmo jeito.

**Config**: `config.vault.backend` ganha o valor `"logseq"`, ao lado de `"obsidian"` e
`"notion"`; `config.vault.path` é reaproveitado (aponta para a pasta do grafo Logseq, que
é só uma pasta de arquivos `.md`, sem servidor).

## 2. `launchd` no macOS

### Espelha o `systemd` existente, com uma lição já aprendida a reaplicar

`src/daemon/supervisor.ts` hoje tem `systemdAvailable()`, `renderUnitFile()` e
`installSystemdUnit()`, gated por `process.platform === "linux"`. O trabalho é o mesmo
três vezes, trocando o alvo:

- `launchdAvailable()`: `process.platform === "darwin"` — não há o que sondar além
  disso, `launchd` é sempre o init do macOS (ao contrário do `systemctl`, que pode
  faltar num container Linux).
- `renderLaunchAgentPlist()`: XML plist em vez de INI. `ProgramArguments` (array,
  não string concatenada — mesmo princípio 5 da constituição que já vale para
  `ExecStart`) com `selfInvocation()` reaproveitado sem mudança. `KeepAlive` com
  `SuccessfulExit: false` é o equivalente do `Restart=on-failure`. `RunAtLoad: true`
  substitui `WantedBy=default.target`.
- `installLaunchAgent()`: escreve em `~/Library/LaunchAgents/com.sinapse.daemon.plist`
  e roda `launchctl bootstrap gui/$UID <path>` (substitui o `load -w` legado,
  descontinuado desde macOS 10.11).

**A lição do PATH se aplica igual.** `renderUnitFile()` tem o comentário: `systemd
--user` não lê rc files de shell de login, então o daemon herdava um PATH sem
`~/.local/bin`/volta/nvm/bun e toda análise falhava com `ENOENT` procurando o `claude`.
`launchd` tem exatamente o mesmo comportamento — processos que ele inicia não herdam o
PATH de um shell de login, e no macOS isso é ainda mais comum de morder porque Homebrew
(`/opt/homebrew/bin`) não está no PATH default do sistema. `renderLaunchAgentPlist()`
precisa do mesmo `EnvironmentVariables.PATH` explícito que `renderUnitFile()` já injeta,
capturado de `process.env.PATH` no momento da instalação.

`spawnDetachedDaemon()` (fallback sem gerenciador de serviço) já é multiplataforma como
está — não muda.

### Grau de validação — registrado como tal, não escondido

Sem máquina macOS disponível nesta sessão. `installLaunchAgent()` fica na mesma
categoria que os adapters `codex`/`github-copilot-cli` da Fase 3 (ver
`001-sinapse-core/plan.md`, "Grau de validação, por adapter"): plist e comando de
`launchctl` inferidos de documentação da Apple, não exercitados. `sinapse daemon
install` deve reportar isso — mensagem explícita de "não testado neste ambiente,
reporte se `launchctl bootstrap` falhar" — em vez de dar a mesma confiança que o
caminho `systemd`, que foi confirmado disponível e funcional no ambiente de
desenvolvimento (ver `001-sinapse-core/research.md`, "Ambiente de desenvolvimento
confirmado nesta sessão").

## 3. Cross-compile e distribuição de releases

### Build

`scripts/build-binary.ts` já resolve o stub do `react-devtools-core` no nível do
bundler, antes de qualquer passo específico de plataforma — isso não muda por target.
O único ajuste é expor o `--target` do `bun build --compile` (hoje implícito, compila
para o host) como parâmetro:

```
bun build --compile --target=bun-linux-x64   ./src/cli/bin.tsx --outfile dist/sinapse-linux-x64
bun build --compile --target=bun-darwin-x64  ./src/cli/bin.tsx --outfile dist/sinapse-darwin-x64
bun build --compile --target=bun-darwin-arm64 ./src/cli/bin.tsx --outfile dist/sinapse-darwin-arm64
bun build --compile --target=bun-windows-x64 ./src/cli/bin.tsx --outfile dist/sinapse-windows-x64.exe
```

`package.json` ganha um script por target (`build:linux`, `build:darwin`,
`build:windows` ou um `build:all` que roda os quatro) — mantém `bun run build` atual
como alias do target do host, para não quebrar o fluxo de dev existente.

**Não verificável nesta máquina**: o binário cross-compilado roda no alvo. A validação
que existe hoje (`001-sinapse-core/research.md`, "Bun como toolchain") só cobriu o
binário nativo Linux — WASM do `yoga-layout`, spawn de CLI externa, wizard Ink
renderizando sem Node no PATH. Nada disso foi reexercitado para `darwin`/`windows`
porque não há como rodar esses binários a partir de um host Linux. Isso é um risco
aceito e explícito, não uma lacuna descoberta depois: a mitigação é a release
automatizada (abaixo) rodar em runners do SO de destino, que aí sim podem executar
`--version`/`--help` como smoke test antes de publicar.

### CI/CD

Não existe workflow de CI hoje (`.github/` não existe no repo). Escopo mínimo desta
spec: um workflow do GitHub Actions (`.github/workflows/release.yml`) disparado por tag
(`v*`), com uma matriz de 3 runners (`ubuntu-latest`, `macos-latest`,
`windows-latest`— cobre `darwin-arm64` via runner `macos-latest` que já é Apple
Silicon; `darwin-x64` fica como build cross-compilado sem smoke test, já que não há
runner Intel gratuito padrão), cada um rodando `bun install`, o `build:<os>`
correspondente, um smoke test (`./dist/sinapse-<alvo> --help` deve sair 0), e anexando
o artefato a uma release do GitHub via `softprops/action-gh-release` ou equivalente.

Rejeitado: publicar via `bun build --compile --target=...` cross-compilado para todos os
4 alvos a partir de um único runner Linux, sem smoke test em 3 dos 4 — mais rápido, mas
reintroduz exatamente o risco que a spec lista ("binários cross-compilados não são
executáveis nesta máquina") na pipeline de release em vez de resolvê-lo.

## Fases

- **`launchd` — IMPLEMENTADA**: `renderLaunchAgentPlist`/`installLaunchAgent`/
  `launchdAvailable` em `src/daemon/supervisor.ts`, `daemonInstall` (`src/cli/commands/
  daemon.ts`) ramificando por `process.platform`. Teste unitário cobre a função pura de
  renderização (`test/supervisor.launchd.test.ts`); `installLaunchAgent`/`launchctl`
  continuam não exercitados em máquina macOS real, e a CLI reporta isso explicitamente
  ao usuário no output de `daemon install`.
- **Cross-compile + release — IMPLEMENTADA**: `scripts/build-binary.ts` aceita um
  segundo argumento de `--target`; `package.json` ganhou `build:linux-x64`,
  `build:darwin-x64`, `build:darwin-arm64`, `build:windows-x64` e `build:all`.
  `.github/workflows/release.yml` builda a matriz nos 3 runners na tag `v*`, roda o
  smoke test (`--help` sai 0) em todos os alvos exceto `darwin-x64` (sem runner Intel
  gratuito) e publica os 4 artefatos numa release do GitHub. Cross-compile para Windows
  verificado localmente nesta rodada (build + binário gerado); a execução real em cada
  SO de destino só é validada quando o workflow rodar de fato, o que exige uma tag.
- **Backend Logseq — NÃO INICIADA**: continua bloqueada pela verificação manual descrita
  acima (passo 1) — precisa de uma instância real do Logseq para confirmar se o
  frontmatter YAML e o comentário HTML de delimitação sobrevivem ao ciclo de edição do
  app antes de decidir se o backend é uma variação pequena do `ObsidianVaultBackend` ou
  exige canonicalização própria como o Notion. Sem isso disponível nesta sessão, fica
  como próximo passo explícito, não como suposição otimista.
