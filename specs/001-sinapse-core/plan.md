# Plano técnico: Sinapse Core (001)

Implementa os requisitos de [`spec.md`](spec.md) respeitando a
[constituição](../constitution.md). Nenhum código é escrito nesta rodada — este documento
descreve a arquitetura que guiará a Fase 1 em diante.

## Componentes

- **CLI/UI (`sinapse`, Ink)**: wizards de onboarding, setup de vault, escolha de motor de
  IA, dashboard de status, comandos de controle do daemon, tela de revisão de conflitos.
- **Core lib**: scanner de projetos, registro de adapters de motor de IA, vault
  writer/reconciler, lógica de fila/estado. Compartilhada entre o modo one-shot (CLI
  direta) e o daemon.
- **Daemon (`sinapsed`)**: processo de longa duração que hospeda o watcher de arquivos, a
  fila de análise e o core lib; expõe controle via IPC.
- **Config & state store**: `~/.sinapse/`.

Um único pacote com módulos internos (`src/core`, `src/adapters`, `src/vault`,
`src/cli`, `src/daemon`) — sem monorepo prematuro; workspaces só fariam sentido se
houvesse um segundo consumidor real do `core`.

## Toolchain e distribuição

**Bun** é o runtime de desenvolvimento e a ferramenta de build; `bun build --compile`
gera um executável único e autocontido (`dist/sinapse`), sem exigir Node instalado na
máquina do usuário — propriedade valiosa para uma ferramenta que roda em background e
precisa sobreviver a trocas de versão de Node do usuário. `tsc --noEmit` continua sendo
usado só para checagem de tipos (o Bun não typecheca).

O código usa exclusivamente APIs `node:` builtin, então permanece compatível com Node —
a escolha do Bun é de empacotamento, não de lock-in de runtime.

Ressalva registrada: o binário tem ~99MB, porque embute o runtime do Bun. Distribuir
Linux/macOS/Windows significa ~300MB de artefatos de release. O trade-off foi aceito em
favor de instalação sem dependências.

Detalhe de build necessário: o Ink importa `react-devtools-core` estaticamente (usado só
quando `DEV=true`). Isso quebra o `--compile`; `scripts/build-binary.ts` resolve o módulo
para um stub inerte via plugin do bundler — `--external` não serve, pois só adia a falha
para o runtime.

## Modelo de comunicação

- **Fase 1 (sem daemon)**: a CLI roda o core lib in-process, de forma síncrona. Não há o
  que um cliente falaria com um servidor ainda.
- **Fase 2 em diante**: a CLI vira cliente do daemon para controle/observabilidade
  (start/stop/status/logs/dashboard/fila de revisão), via socket Unix local
  (`~/.sinapse/daemon.sock`, permissões `0600`), protocolo request/response estilo
  JSON-RPC newline-delimited, mais um modo de subscribe/stream de eventos para o
  dashboard ao vivo. A CLI continua podendo rodar um scan one-shot in-process mesmo com o
  daemon ativo (útil para uso manual/CI sem depender do processo em background).
- Rejeitado: processo único monolítico sem separação CLI/daemon (não atende start/stop/
  status independentes). Rejeitado: servidor HTTP (superfície desnecessária — porta,
  autenticação — para uma ferramenta local de um único usuário).

## Adapters de motor de IA

Interface conceitual: `id`, `displayName`, `detect()` → `{installed, version?,
authStatus?, confidence, canIncurCost}`, `invoke(promptSpec, context)` → saída
estruturada.

Registro ordenado e plugável de adapters candidatos:
- **ClaudeCodeAdapter**: binário `claude` no PATH e/ou diretório `~/.claude`. Referência
  de implementação (confirmado disponível no ambiente de desenvolvimento atual).
  Invocação via modo não-interativo/print (`claude -p "<prompt>" --output-format json`).
- **GeminiCLIAdapter**: binário `gemini` / `~/.gemini`.
- **CodexAdapter**: binário `codex` / `~/.codex`.
- **OllamaAdapter**: binário `ollama` + probe do servidor local (`localhost:11434`) —
  única opção totalmente local, relevante para projetos sensíveis à privacidade.
- **GitHubCopilotCLIAdapter**: via extensão `gh copilot` (`gh` precisa estar presente e
  com a extensão instalada).
- **DirectAPIKeyAdapter** (fallback): lê `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` /
  `GOOGLE_API_KEY` e chama o SDK do provedor diretamente, atrás da mesma interface.
  Prioridade mais baixa; se houver mais de uma key, pergunta ao usuário qual usar.

Cada adapter expõe `canIncurCost` para o dashboard avisar sobre chamadas não supervisionadas
com custo real. Toda invocação usa array de argumentos, nunca string de shell (princípio 5
da constituição). Novos adapters são um arquivo implementando `detect()`/`invoke()`,
auto-registrado.

**Encanamento compartilhado**: `runCli.ts` (spawn com prompt por stdin e prazo obrigatório)
e `analysisOutput.ts` (montagem do prompt + validação da saída). Um único ponto onde a saída
do motor deixa de ser texto não confiável, para que trocar de motor não mude o formato do
vault.

**Grau de validação, por adapter** — a ordem do registro reflete isso, e `detect()` nunca
reporta `confidence: "high"` para um motor cujas flags não foram verificadas:
- `claude-code`, `ollama`: exercitados de ponta a ponta.
- `gemini-cli`: modo headless verificado contra a CLI real (v0.33.0). A suposição original
  — "stdin não-TTY basta" — estava errada: a CLI só sai do modo interativo com `-p`. Como
  `-p` aceita string vazia e anexa o stdin, o prompt continua indo por stdin e o argv fica
  mínimo. A resposta de sucesso em si não pôde ser exercitada (sem `GEMINI_API_KEY`).
- `direct-api-key`: exercitado contra servidor falso; nunca contra os provedores reais.
- `codex`, `github-copilot-cli`: flags inferidas de documentação, não verificadas.

Por isso cada adapter de CLI aceita `SINAPSE_<ID>_ARGS` para sobrescrever seus argumentos:
quem tiver a ferramenta instalada corrige uma flag errada sem esperar release.

**Isolamento de ferramentas**: só o Claude Code tem flag de desligar ferramentas verificada
(`--tools ""`), e por isso é o único que roda dentro do diretório do projeto. Os demais
adapters de CLI rodam em um diretório temporário vazio — as ferramentas de arquivo deles
ficam ancoradas ali e não há nada para ler, já que o Sinapse injeta no prompt o que o modelo
deve ver. Risco residual documentado: uma CLI que leia caminho absoluto fora do workspace
sem aprovação não é barrada por isso. Ollama e as APIs diretas não têm superfície de
ferramenta nenhuma.

**Fallback encadeado** (`chain.ts`): `config.aiEngine.fallbackIds` lista motores tentados em
ordem quando o primeiro falha — CLI ausente, key rejeitada, servidor fora, resposta vazia ou
malformada, recusa do modelo. Todos significam "este motor não produziu nota utilizável". O
prazo é da cadeia inteira, não de cada motor: com prazo por motor, três motores travados
prenderiam um slot da fila por 3× o timeout configurado, violando "nenhuma chamada de IA sem
prazo".

**Contrato de saída**: o motor de IA retorna JSON estruturado (`{summary, sections, links}`),
não markdown livre. O Sinapse renderiza o markdown final a partir de um template próprio —
isso desacopla a "criatividade" da IA da formatação/hash/reconciliação, o que é o que
viabiliza a reconciliação por hash descrita abaixo.

## Vault writer / reconciliação

Este é o problema central do produto: notas são geradas por IA mas também editáveis à mão.

**Layout no vault**, por projeto habilitado, sob `Sinapse/<projeto>/`:
- `_index.md` — hub do projeto, linka para todas as notas de módulo.
- `Architecture.md` — visão de arquitetura de alto nível.
- `Modules/<caminho-do-módulo>.md` — uma nota por módulo/diretório (granularidade em
  diretórios, não por arquivo, para manter o vault navegável em projetos grandes).

**Frontmatter por nota**:
```yaml
sinapse:
  managed: true
  source_paths: ["src/foo/bar.ts", "src/foo/baz.ts"]
  source_hash: "sha256:..."
  note_hash: "sha256:..."
  generated_at: "2026-07-29T10:00:00Z"
  generated_by: "claude-code"
  status: current | stale | conflict | user-override
  schema_version: 1
tags: [sinapse, project/<nome>]
```

**Regiões delimitadas no corpo da nota**:
- `<!-- sinapse:generated:start/end -->` — única região reescrita automaticamente.
- `<!-- sinapse:user:start/end -->` — nunca tocada, sempre preservada.
- `<!-- sinapse:proposed:start/end -->` — inserida só quando há conflito.

**Máquina de estados na regeneração**:
1. Compara hash da região gerada atual com `note_hash` salvo.
2. **Bate** (usuário não editou desde a última geração) → regenera automaticamente,
   silencioso, `status: current`. Caminho comum, sem fricção.
3. **Não bate** (usuário editou a região gerada à mão) → não sobrescreve. Insere bloco
   `sinapse:proposed` com o novo conteúdo gerado + um callout explicando o conflito,
   `status: conflict`. Fica no próprio arquivo (não em um arquivo-sombra separado) —
   nativo do Obsidian, fácil de comparar/mesclar no editor normal.
4. `sinapse review` (Ink, Fase 2) lista todas as notas em `conflict`; usuário aceita
   (promove proposto → gerado), rejeita (descarta proposto, `status: user-override`) ou
   mescla manualmente.
5. Config opcional `reconcileStrategy: auto` para quem nunca edita a região gerada e
   quer sobrescrita sem fricção — documentado explicitamente como uma opção com perda.

Cache local (`~/.sinapse/state/<projeto>/index.json`) existe só por performance de scan —
descartável e reconstruível a partir do frontmatter das notas; o vault continua sendo a
fonte durável (princípio 1). Links `[[wikilink]]` entre notas relacionadas aproveitam o
grafo nativo do Obsidian para visualizar a "rede" do código — a materialização mais direta
da metáfora "sinapse".

`VaultBackend` é definido como interface desde a Fase 1, mesmo com uma única implementação
(Obsidian), para que a Fase 3 (outros backends) seja aditiva em vez de reescrita.

## Backend do Notion

Segundo `VaultBackend`, escolhido no onboarding (`config.vault.backend`). Um backend por
instalação: dois donos para a mesma nota gerariam um conflito que o Sinapse não tem como
resolver, e coordenar escritores concorrentes é não-objetivo declarado.

**Layout**: um banco de dados `Sinapse` sob uma página que o usuário indica, uma linha por
nota. O frontmatter vira propriedades do banco (`Caminho`, `Status`, `Hash da fonte`,
`Hash da nota`, `Gerado em`, `Gerado por`, `Arquivos`) — uma página fora de um banco não tem
onde pendurar metadado, e o estado de reconciliação precisa morar junto da nota, já que o
cache local é descartável (princípio 1). `Caminho` é a chave estável, não o título.

**Regiões viram toggles**, porque o Notion não tem comentário HTML: `Gerado pelo Sinapse`
(única região reescrita) e `Atualizacao proposta pelo Sinapse (revisar)`, inserida só em
conflito e aberta por um callout explicando o que aconteceu. Tudo fora desses dois blocos é
do usuário e nunca é tocado.

**Detecção de edição não usa hash de markdown.** Renderizar blocos de volta para markdown
não é o inverso de interpretar markdown em blocos, então um hash do markdown mudaria a cada
varredura e prenderia toda nota em conflito falso permanente — a nota nunca mais seria
atualizada. Em vez disso os dois lados da comparação saem da representação em blocos da
própria API (`canonicalize()`: tipo do bloco + texto, ignorando id, timestamp e autoria),
cruzada com `last_edited_by`, que o Obsidian não tem equivalente. Vale qualquer um dos dois
sinais: `canonicalize` pega texto alterado ou bloco removido, `last_edited_by` pega quem
mexeu e desfez, ou reformatou sem mudar o texto.

**Autenticação**: token de integração interna lido de `NOTION_TOKEN` no momento da chamada,
nunca gravado — mesma regra das API keys de motor de IA. A página-raiz precisa ser
explicitamente compartilhada com a integração; o onboarding cria o banco na hora justamente
para que um token errado ou uma página não compartilhada apareçam ali, e não na primeira
varredura não supervisionada.

**Limites da API respeitados no cliente**: ritmo de ~3 requisições/segundo com retry em 429
e 5xx, paginação em toda listagem (o Notion corta em 100, o que truncaria silenciosamente
uma nota longa ou um projeto com muitos módulos), e no máximo 2000 caracteres por item de
`rich_text` — um parágrafo maior é fatiado, porque um item acima do limite faz o Notion
rejeitar a requisição inteira e perder a nota toda.

A revisão de conflito passou a fazer parte da interface `VaultBackend` (`listConflicts`,
`acceptProposed`, `rejectProposed`). Antes o `sinapse review` percorria o diretório do vault
por conta própria, o que devolve silenciosamente nada para qualquer backend que não seja uma
pasta de arquivos.

## Relações entre projetos

Detecção de que um projeto depende de outro. Fica em `core/relations/`, é **local e sem
IA** na detecção, e nunca escreve uma relação no vault sem confirmação humana.

**Duas heurísticas** produzem candidatas (`RelationCandidateInput`):
- `package-dependency` — o `package.json` de A declara como dependência um pacote cujo
  `name` é o de outro projeto habilitado. Sinal forte, praticamente sem falso positivo.
- `shared-identifier` — um recurso nomeado (hoje: tabelas de banco) aparece escrito em um
  projeto e lido em outro. `identifierPatterns.ts` é um registro plugável de regexes com
  papel `write`/`read` (`CREATE TABLE`, `INSERT INTO`, `__tablename__`/`db_table`/
  `tableName`, `@Entity(...)` para escrita; `FROM`, `.from(...)`, `.table(...)` para
  leitura) — deliberadamente não é um parser de SQL/ORM. Prefere recall a precisão: um
  falso positivo custa uma rejeição de um clique.

Dois filtros de ruído: um identificador escrito por mais de 6 projetos distintos é tratado
como genérico e descartado, e há uma stoplist (`select`, `values`, `table`,
`information_schema`, ...) estendível em runtime.

**Estado**: `~/.sinapse/state/relations.json` (id estável derivado de kind + par de
projetos + identificador, então rescans não duplicam nem perdem decisões já tomadas) e
`~/.sinapse/state/relations-stoplist.json`. Cada relação carrega `status`
(`proposed`/`confirmed`/`rejected`), a evidência que a originou (até 3 ocorrências por
lado, com arquivo/linha/trecho) e o motivo, quando rejeitada.

**Revisão** (`sinapse relations review`, Ink): mostra a evidência e o usuário confirma ou
rejeita com um motivo em texto livre. O motivo é classificado pelo motor de IA em
exatamente **três rótulos fixos** — `false-positive`, `generic-identifier`,
`real-relation-different`. Só `generic-identifier` tem efeito global: adiciona o
identificador à stoplist customizada, suprimindo-o para todos os pares de projetos.
`real-relation-different` cria uma nova candidata corrigida, ligada à original por
`correctedFromId`.

Essa é a única chamada de IA da feature, e ela **falha fechado**: qualquer resposta fora
do contrato (rótulo desconhecido, JSON inválido, erro de chamada, timeout) é tratada como
`false-positive`. Uma resposta corrompida nunca consegue suprimir um identificador
globalmente nem confirmar uma relação. O prompt recebe só os metadados da candidata e os
trechos de evidência já coletados — nunca o código dos projetos.

**Saída no vault**: `Sinapse/Relations/_index.md`, com o corpo recomputado inteiro a cada
escrita (mesmo padrão do hub de projeto — nunca append, então uma confirmação de ontem não
se perde). Só relações `confirmed` viram `[[wikilink]]`; as rejeitadas ficam listadas como
descartadas, para o usuário não reavaliar a mesma coisa toda vez.

## Detecção de mudança vs. contexto da IA

São dois mecanismos distintos e **não devem compartilhar implementação**:

- `core/fingerprint.ts` decide **se** vale gastar uma chamada de IA. Percorre os
  arquivos não ignorados e hasheia conteúdo (metadados para arquivos muito grandes),
  com limites de profundidade e quantidade.
- `core/gatherContext.ts` decide **o que** o modelo vê. É limitado por orçamento de
  tokens: manifestos da raiz, README e uma árvore rasa.

Derivar o sinal de mudança do contexto tornava o daemon inoperante para edições de
conteúdo — ver `research.md`, "Rodada de revisao pos-Fase 2".

## Contrato com o motor de IA

- Invocação por **stdin**, nunca argv: conteúdo de projeto estoura `MAX_ARG_STRLEN`
  (~128KB) com `spawn E2BIG`, e argv é legível em `/proc/<pid>/cmdline`.
- **Sem ferramentas** (`--tools ""` no Claude Code): o Sinapse escolhe o que o modelo
  vê. Uma CLI agêntica com ferramentas habilitadas lê `.env` e arquivos excluídos por
  conta própria.
- **Timeout obrigatório**: um processo travado prende a fila indefinidamente.
- **Saída validada antes do vault**: resposta vazia ou malformada é rejeitada, nunca
  escrita (e nunca cacheada como atualizada).

## Watcher & atualização incremental

- Biblioteca: `chokidar`.
- **Ressalva WSL documentada**: `inotify` não propaga em paths montados do Windows
  (`/mnt/c/...`) — precisa de fallback `usePolling` (mais custoso) para projetos nesses
  caminhos; projetos em filesystem nativo Linux/macOS usam inotify normalmente.
- Filtros: respeita `.gitignore` + `.sinapseignore` própria; ignora por padrão
  `node_modules`, `.git`, `dist`, `build`, `__pycache__`, etc.; ignora a própria pasta do
  vault se estiver aninhada dentro de um projeto observado (evita loop de feedback).
- Detecção de mudança por **hash de conteúdo**, não mtime (mtime não é confiável entre
  editores/checkouts/ferramentas de sync que tocam timestamp sem mudar conteúdo).
- **Debounce/fila**: debounce por arquivo (2-5s) → agregação por projeto → fila global com
  concorrência configurável (default 1-2 chamadas de IA simultâneas), persistida em
  `~/.sinapse/state/queue.json` para sobreviver a reinício do daemon. Requisições manuais
  (`sinapse scan`) têm prioridade sobre as disparadas pelo watcher. Falhas têm retry
  limitado com backoff, depois viram estado de erro visível no dashboard.
- **Detecção de "projeto"**: caminhada limitada a partir de raízes configuráveis
  (nunca o disco inteiro por padrão — princípio 6). Marcadores de projeto em um registro
  plugável (mesmo padrão dos adapters de IA): `.git`, `package.json`,
  `pyproject.toml`/`setup.py`, `go.mod`, `Cargo.toml`, `pom.xml`, `.csproj`, `Gemfile`,
  `composer.json`. Para de descer ao encontrar uma raiz de projeto, exceto quando
  reconhece marcadores de monorepo/workspace (`pnpm-workspace.yaml`, `lerna.json`, campo
  `workspaces`), que surfaçam sub-pacotes como projetos filhos. Os dois modos de
  onboarding ("qualquer projeto" vs "selecionar") convergem no mesmo picker Ink,
  diferindo só na seleção default e nas raízes de busca.

## Config/state (`~/.sinapse/`)

```
~/.sinapse/
  config.json              # motor de IA, backend e destino do vault, raízes de scan,
                            # ignore patterns, reconcileStrategy, concorrência
  daemon.pid
  daemon.sock
  logs/{daemon.log, cli.log}
  state/
    projects.json           # projetos habilitados: {id, path, name, enabledAt,
                             #   vaultSubpath, lastFullScan}
    queue.json               # fila persistida (pendente/em andamento)
    relations.json           # relações entre projetos + status + evidência
    relations-stoplist.json  # identificadores suprimidos globalmente
    <project-id>/index.json  # cache de performance: path->hash, note->hash, last scan
  adapters/detection-cache.json   # resultados de detecção de motor, reprobados
                                   # periodicamente
```

Sinapse nunca persiste segredos: credenciais de CLI de IA continuam sob controle da
própria ferramenta (ex. `~/.claude/.credentials.json`); API keys diretas são lidas de env
var só no momento da chamada, nunca gravadas em disco pelo Sinapse.

## Fases

- **Fase 1 (sem daemon) — IMPLEMENTADA**: CLI Ink completa (onboarding, setup de vault, escolha de
  motor), scanner + detecção de projeto por marcadores, adapter Claude Code implementado
  primeiro (demais como stub), vault writer já com frontmatter/regiões delimitadas desde o
  início (retrofit depois seria caro), comando síncrono `sinapse scan`.
- **Fase 2 (daemon + reconciliação) — IMPLEMENTADA**: `sinapsed` + socket IPC + comandos de controle na
  CLI, watcher + fila, máquina de estados de reconciliação completa + `sinapse review`,
  dashboard ao vivo via stream de eventos, unidade `systemd --user` (confirmada disponível
  no ambiente atual) com fallback manual para quem não tem systemd.
- **Relações entre projetos — IMPLEMENTADA** (depois da Fase 2, ver seção acima):
  heurísticas locais, store de relações, `sinapse relations scan/list/review`, nota de
  relações no vault.
- **Fase 3, adapters — IMPLEMENTADA**: `invoke()` em Gemini, Codex, Ollama, Copilot e API
  key direta, mais o fallback multi-engine encadeado. Ver "Grau de validação, por adapter"
  acima — nem todos puderam ser exercitados nesta máquina, e isso está refletido no que
  `detect()` reporta.
- **Fase 3, backend do Notion — IMPLEMENTADA** (ver seção acima).
- **Fase 3, restante**: outros `VaultBackend` (markdown puro, Logseq...), suporte
  `launchd` no macOS, cross-compile do binário para macOS/Windows
  (`bun build --compile --target=...`) e distribuição dos releases.

## Identidade visual da CLI

Paleta e ASCII motivados por rede neural/grafo de nós — nós conectados, pulsos de
atividade. `ascii-motion.app/community` foi consultado como referência de estilo, mas é
uma SPA renderizada via JS cujo conteúdo não pôde ser extraído nesta sessão; tratamos como
inspiração geral, não como asset confirmado. A decisão final de estilo fica para uma
passada de design dedicada na Fase 1, não travada aqui.
