# Plano: Consumo por IA — servidor MCP e export por projeto (004)

Arquitetura para [`spec.md`](spec.md). As três questões de escopo (destino do export, quais
convenções de arquivo, consentimento próprio) já estão decididas na spec; o que segue são as
decisões técnicas e o que a rodada de investigação encontrou no código existente.

## Componentes novos

```
src/mcp/server.ts          # ciclo de vida do servidor, registro das ferramentas
src/mcp/tools.ts           # definição e handlers das ferramentas
src/mcp/consent.ts         # leitura/escrita do consentimento de exposição
src/export/contextFile.ts  # escrita reconciliada em CLAUDE.md / AGENTS.md
src/cli/commands/mcp.ts    # `sinapse mcp`, `sinapse mcp setup`
src/cli/commands/export.ts # `sinapse export`
```

Nada em `src/core/`, `src/daemon/` ou `src/adapters/` muda de responsabilidade. A exceção é
`VaultBackend`, que ganha um método — ver a seção seguinte, que é o achado central desta
rodada.

## 1. O achado: o estado da nota não atravessa os backends hoje

O requisito 4 da spec exige que toda resposta do MCP carregue o estado de reconciliação e a
data da última análise. A investigação mostrou que **não existe caminho para obter isso de
forma uniforme**, e a suposição de que existia era falsa:

- No Obsidian, esses dados vivem no frontmatter YAML (`sinapse: {status, generated_at, ...}`)
  e são lidos por `readSinapseMeta()` (`vault/noteFile.ts`).
- No Notion, `readNoteRaw()` (`vault/notion/backend.ts:148`) devolve
  `blocksToMarkdown(listChildren(page))` — o corpo convertido de blocos, **sem frontmatter
  nenhum**. `readSinapseMeta()` sobre esse retorno devolve `null` sempre.

Ou seja: um servidor MCP que lesse `readNoteRaw` e extraísse metadados do frontmatter
funcionaria no Obsidian e reportaria silenciosamente "estado desconhecido" para todo usuário
de Notion — precisamente a falha que o requisito 4 existe para impedir, e a mesma classe de
erro que o `listConflicts` já corrigiu quando `sinapse review` varria o diretório por conta
própria (ver `001-sinapse-core/plan.md`, "Backend do Notion").

**Decisão**: `VaultBackend` ganha `readNote(relPath): Promise<StoredNote | null>`, onde
`StoredNote` traz `{ relPath, title, generated, userNotes, status, generatedAt, generatedBy }`.
Cada backend obtém isso da sua própria fonte — frontmatter no Obsidian, propriedades da
página no Notion — do mesmo jeito que `listConflicts` já é responsabilidade do backend.
`readNoteRaw` continua existindo para quem só quer o texto cru (a reconciliação, que precisa
enxergar o arquivo byte a byte).

`userNotes` vem separado de `generated` em vez de concatenado: a prosa que o usuário escreveu
é a metade mais autoritativa da nota — um humano a escreveu de propósito — e o consumidor
precisa distinguir as duas origens. No Obsidian sai da região `user`, descartando o
placeholder que o template semeia (devolvê-lo inventaria autoria); no Notion são os blocos de
topo fora dos dois toggles do Sinapse, já que lá a página inteira é a região do usuário menos
o que o Sinapse possui.

Rejeitado: o servidor MCP parsear frontmatter por conta própria. É exatamente o caminho que
quebra em qualquer backend que não seja pasta de markdown, e o produto já pagou esse preço
uma vez.

Consequência para a spec 002: o `LogseqVaultBackend`, quando existir, precisa implementar
`readNote` também — o que reforça a decisão já registrada lá de verificar antes o formato de
metadado de página do Logseq (`chave:: valor` vs YAML).

## 2. Servidor MCP

### Transporte e dependência

Stdio, conforme não-objetivo da spec. `sinapse mcp` fala JSON-RPC em stdin/stdout e é
invocado pelo cliente, não pelo usuário — o que traz uma restrição operacional que vale
declarar: **nada pode escrever em stdout além do protocolo.** Qualquer `console.log` de
diagnóstico corrompe o canal. Diagnóstico vai para stderr ou para o log em disco que
`daemon/log.ts` já implementa.

Usar `@modelcontextprotocol/sdk` em vez de implementar JSON-RPC à mão: o protocolo evolui e
reimplementá-lo é re-derivar uma especificação de terceiros sem ganho.

**Verificado** (SDK 1.30.0): sobrevive a `bun build --compile`. Compilar não bastava como
evidência — o precedente do `yoga-layout` (WASM do Ink, ver `001-sinapse-core/research.md`) é
justamente o de algo que compila e quebra em runtime —, então o binário compilado foi dirigido
por um cliente falando JSON-RPC de verdade: handshake `initialize` (protocolo negociado em
`2025-06-18`), `tools/list` devolvendo JSON Schema gerado do Zod, `tools/call` respondendo, e
argumento de tipo errado virando `isError` em vez de derrubar o processo. `stderr` vazio e
saída 0.

**Custo de tamanho: desprezível.** O runtime do Bun sozinho já são 97,6 MB; o binário atual do
Sinapse tem 99,0 MB e a sonda com o SDK, 98,6 MB. O SDK acrescenta ~1 MB — as dependências de
servidor HTTP que ele declara (`express`, `hono`, `cors`, `jose`) não entram no bundle porque
só `server/mcp.js` e `server/stdio.js` são importados.

**Custo de dependências: 92 pacotes** num projeto que tinha 6 diretos. É a contrapartida de
não reimplementar o protocolo, e vale registrar como escolha consciente em vez de descobrir
depois. `zod` (4.4.3) entra junto e é o que descreve o schema de entrada de cada ferramenta.

O servidor não depende do daemon: lê `~/.sinapse/` e o vault direto. Um usuário sem daemon
instalado tem MCP funcionando; a contrapartida é que as notas ficam tão atuais quanto o
último `sinapse scan`, e é por isso que o estado de cada nota vai em toda resposta.

### Superfície: ferramentas, não recursos

MCP oferece *resources* (dirigidos pelo host, que decide o que incluir no contexto) e *tools*
(dirigidas pelo modelo, que decide quando chamar). As notas do vault parecem recursos à
primeira vista — são documentos endereçáveis.

**Decisão: ferramentas como superfície primária.** O valor central desta spec é consulta
cross-project sob demanda ("quais projetos tocam a tabela `pagamentos`?"), que é uma pergunta
que o modelo formula, não um documento que o host escolhe anexar. Além disso o suporte a
resources varia entre clientes, enquanto ferramentas são exercitadas do mesmo jeito por todos.
Expor os mesmos dados também como recursos é aditivo e fica para depois de um cliente real ter
exercitado as ferramentas.

### As ferramentas, e como a descrição delas carrega a decisão de valor

A spec decidiu que relações e regras valem mais que notas de módulo, e que módulo não deve ter
o mesmo destaque. O mecanismo concreto para isso **é o texto da descrição de cada ferramenta**
— é o único canal pelo qual o servidor influencia quando o modelo escolhe chamar o quê.

| Ferramenta | Papel |
|---|---|
| `list_projects` | Descoberta: nome, id, caminho, última análise, tem regras/relações |
| `get_project_rules` | Regras declaradas. Descrição afirma: intenção do autor, não inferência |
| `get_project_relations` | Relações **confirmadas**, com evidência (arquivo, linha, trecho) e o par de projetos |
| `get_project_overview` | Nota-hub, com estado e data |
| `search_notes` | Busca textual atravessando projetos |
| `get_module_note` | Resumo de um módulo. Descrição diz explicitamente que pode estar defasado e que ler o arquivo real é mais confiável |

Só relações com `status === "confirmed"` saem (`core/relations/types.ts`). Candidatas
`proposed` e rejeitadas não: servir uma hipótese não revisada como conhecimento contradiz o
invariante de confirmação humana do produto.

Toda resposta que envolve nota inclui `status` e `generatedAt` vindos do `readNote` da seção 1.
Uma nota `stale` ou `conflict` é servida com o aviso junto, não omitida — o consumidor decide.

### Consentimento

`ProjectRecord` ganha `mcpShared?: boolean`, eixo separado de `consented`, e o config ganha
`mcp?: { consentedAt: string }` marcando o sim global.

Regra de exposição, fail-closed em duas camadas:

```
expõe(p)  ⟺  config.mcp?.consentedAt != null  ∧  p.consented === true  ∧  p.mcpShared !== false
```

Opcional com semântica de opt-out (`!== false`) porque o sim global já cobriu o conjunto;
`consented === true` estrito porque lá o padrão é fechado e continua sendo. Sem o sim global,
o servidor sobe, responde ao handshake e devolve lista vazia com uma mensagem dizendo para
rodar `sinapse mcp setup` — em vez de falhar de um jeito que o cliente reporta como servidor
quebrado.

Estado é lido a cada requisição, não cacheado na subida: o requisito 6 exige que
`projects mcp deny` valha na requisição seguinte, e o servidor é um processo longo que o
cliente mantém vivo por toda a sessão. Cachear significaria revogação sem efeito até o
usuário reiniciar o cliente — uma revogação de privacidade que silenciosamente não revoga.

### Busca sobre backend remoto

`search_notes` no Obsidian é varredura de arquivos local, barata. No Notion é chamada de API
paginada sob o limite de ~3 req/s que o cliente já respeita (`001-sinapse-core/plan.md`,
"Limites da API respeitados no cliente") — uma busca ampla pode estourar o timeout do cliente
MCP.

**Decisão**: `search_notes` é implementada pelo backend (mesma lógica de `listConflicts`), com
limite de resultados e um retorno que declara truncamento explicitamente quando corta.
Rejeitado por ora: índice local espelhando o Notion — é cache de conteúdo remoto, com
invalidação própria, e viola na prática o princípio 1 (o vault deixa de ser a única fonte da
verdade sobre si mesmo). Se a latência do Notion se mostrar inaceitável na prática, isso volta
como decisão consciente, não como atalho.

**IMPLEMENTADA**: `searchNotes` no `VaultBackend`, com `vault/search.ts` guardando o que os
dois backends compartilham (`matchExcerpt`, `firstHit`). Obsidian varre o disco sem teto —
capar reportaria `truncated` numa busca que de fato cobriu tudo; Notion para em 40 notas,
porque o corpo de cada uma é um request pago a ~3/s e 200 notas passariam de um minuto, muito
além do que um cliente espera.

Duas coisas que só apareceram escrevendo:

- **Acento tinha que ser ignorado.** As notas são escritas em português por um modelo; casar
  literalmente faria a busca falhar justo nas palavras que carregam sentido ("migração" vs
  "migracao"). O dobramento é feito com um mapa caractere-a-caractere em vez de `NFD` de
  propósito: `NFD` divide "ç" em dois code points e desloca todos os índices seguintes, o que
  jogaria a janela do trecho no lugar errado.
- **A ordem entre limite e filtro de exposição importa.** O backend aplica o limite antes de o
  servidor filtrar por projeto exposto, então pedir exatamente N devolveria zero quando a
  primeira página fosse toda de projetos retirados. O servidor pede com folga e corta depois.

A nota de relações (`Sinapse/Relations/`) fica fora da busca de propósito: ela nomeia todos os
projetos, inclusive os retirados, e `get_project_relations` já serve isso por projeto com o
filtro certo.

## 3. Export para `CLAUDE.md` / `AGENTS.md`

### O mecanismo de região já existe e é reusável como está

`vault/regions.ts` e `vault/noteFile.ts` não têm nada de específico do Obsidian: delimitador
em comentário HTML, tolerância a CRLF, `sanitizeRegionContent` neutralizando delimitadores que
apareçam no conteúdo, e `replaceRegionContent` que devolve `null` quando a região sumiu em vez
de inventar uma. Todos os invariantes que o requisito 10 pede já estão implementados e
testados (`test/preservation.test.ts`).

O export reusa esse mecanismo sem duplicá-lo. `RegionName` ganha o valor necessário, ou o
export reusa `"generated"` — detalhe de implementação, não decisão de arquitetura.

### O caso que o vault nunca enfrentou: delimitador apagado num arquivo que não é nosso

Dentro do vault, uma nota sem região `generated` é uma nota que o Sinapse criou e o usuário
mutilou; `replaceRegionContent` devolve `null` e a escrita é recusada. Num `CLAUDE.md`,
"arquivo existe e não tem região do Sinapse" é o **caso normal do primeiro export**, não uma
anomalia.

Regra, que distingue os dois pela existência prévia e nunca por heurística de conteúdo:

1. Arquivo não existe → cria com a região delimitada e mais nada.
2. Existe, sem região do Sinapse → **acrescenta** a região ao final, preservando byte a byte
   o que já estava lá.
3. Existe, com região → substitui só o conteúdo interno (`replaceRegionContent`).
4. Existiu com região e ela sumiu (o Sinapse já escreveu ali antes, registrado no estado) →
   recusa e avisa. É edição deliberada do usuário; reinserir seria sobrescrita silenciosa, que
   o princípio 4 proíbe.

O caso 4 exige lembrar que o Sinapse já exportou para aquele caminho: um campo por projeto no
estado, junto do destino escolhido.

### Destino e os dois arquivos

`ProjectRecord` ganha `exportPath?: string` (default: raiz do projeto) e o registro de que
já houve export. Os dois arquivos recebem **o mesmo conteúdo** e são tratados como destinos
independentes: cada um tem sua própria região, e nada reconcilia um contra o outro. Se o
usuário editar dentro da região de um só, o outro segue seu próprio ciclo — sincronizá-los
entre si criaria um terceiro dono para o mesmo texto, sem nenhum pedido que justifique.

Conteúdo exportado: regras declaradas + resumo do hub. Notas de módulo ficam de fora — o
arquivo é carregado em toda sessão do agente naquele repositório, então cada linha custa
contexto, e é exatamente o conteúdo que a spec já classificou como re-derivável.

## 4. Conformidade com a constituição

- **Princípio 1** (vault é a fonte da verdade): o export é projeção derivada e regenerável;
  o MCP é estritamente leitura. Nenhum dos dois vira a única cópia de nada.
- **Princípio 3** (nenhuma API key embutida): o servidor MCP não chama motor de IA nenhum.
  A ausência de ferramenta de escrita ou de scan é o que garante isso.
- **Princípio 4** (edição manual nunca sobrescrita): estendido para fora do vault pela regra
  de quatro casos acima.
- **Princípio 5** (nenhuma interpolação de shell): nada aqui invoca processo externo. Os
  caminhos que entram por argumento (`--path`) são tratados como texto não confiável e
  resolvidos com `expandUserPath` (`core/paths.ts`), como os demais.

## Fases

- **`readNote` no `VaultBackend` — IMPLEMENTADA**: interface e `StoredNote` em
  `vault/types.ts` (com `asNoteStatus` compartilhado, para que um valor desconhecido vire
  null num lugar só em vez de ser convertido às cegas em dois), implementações em
  `vault/obsidian.ts` e `vault/notion/backend.ts`. O contrato é asserido contra os dois
  backends no mesmo bloco (`test/vault.readNote.test.ts`) — testá-los separadamente é
  precisamente o que deixaria passar a divergência que o método existe para impedir.

  Achado da implementação: o fake do Notion (`test/helpers.notion.ts`, extraído de
  `notion.backend.test.ts` para poder ser compartilhado) devolvia as propriedades sem o campo
  `type` que a API real sempre inclui. Como `plainProp` despacha nesse campo, **toda leitura
  de status vinha null**, mascarando silenciosamente o ramo `noteIsUserOwned` do `writeNote`,
  que nenhum teste exercitava de fato. O fake foi corrigido para etiquetar as propriedades
  como a API real faz; a suíte inteira continua passando, o que confirma que o ramo
  desmascarado já se comportava certo.
- **Servidor MCP, cinco ferramentas — IMPLEMENTADA**: `src/mcp/server.ts` (registro e
  ciclo de vida), `src/mcp/data.ts` (as formas servidas). `sinapse mcp` sem subcomando é o
  servidor; o import é dinâmico para o SDK não entrar no caminho de nenhum outro comando.

  Correção de uma decisão anterior do plano: as ferramentas devolvem **JSON estruturado**, e
  as relações **não** reusam `buildRelationsBody`. Aquela função renderiza `[[wikilinks]]`
  para caminhos do vault — corretos dentro do Obsidian, referências mortas para um agente
  dentro de um repositório, que é exatamente o motivo pelo qual o export já descarta a lista
  de módulos. `data.ts` monta as views (`relationsFor` com direção e evidência) sem passar
  por markdown.

  Módulos saem de `loadProjectIndex`, não de `discoverModules`: uma chamada de ferramenta não
  pode virar uma varredura de até 5000 arquivos, e o índice já lista exatamente os módulos que
  têm nota.

  Estado relido a cada requisição, como a seção acima exige — há teste que revoga com o
  servidor no ar e confirma que a requisição seguinte já não vê o projeto.

  Testes: `test/helpers.mcp.ts` conecta um `Client` real do SDK ao servidor real por
  `InMemoryTransport`, então registro, validação de schema e dispatch são o mesmo caminho que
  um cliente spawnado exercita. Além disso, o **binário compilado foi dirigido por stdio de
  verdade**: handshake, `tools/list` com as cinco, `list_projects`, `get_project_relations` e
  `get_project_overview` respondendo, `stderr` vazio (a disciplina de stdout se manteve) e
  saída 0.
- **Consentimento — IMPLEMENTADA**: a regra vive isolada em `src/mcp/consent.ts`
  (`exclusionReason`/`isExposed`/`exposedProjects`), fora da CLI, para ser testável sem
  console. `sinapse mcp setup|status|revoke` em `cli/commands/mcp.ts`, `projects mcp
  allow|deny` em `cli/commands/projects.ts`, campos novos em `ProjectRecord.mcpShared` e
  `SinapseConfig.mcp`.

  Três decisões além do que o plano dizia:
  - `exclusionReason` devolve **o motivo**, não um booleano. "Não exposto" sem causa é o tipo
    de estado de privacidade que o usuário contorna ligando tudo de volta.
  - `consented` virou **pré-requisito** de `mcpShared`: um projeto que o usuário nunca liberou
    para análise também não deve ser servido. Mais restritivo do que a spec dizia ao pé da
    letra, e na direção segura.
  - `sinapse mcp revoke` não estava previsto. Sem ele, desligar tudo obrigaria a percorrer a
    lista projeto por projeto — e o comando existe justamente para o momento em que a pessoa
    quer desligar rápido.

  Aproveitando: o resolvedor de projeto por nome-ou-caminho, que estava copiado em cinco
  lugares (o helper existente era privado), virou `core/resolveProject.ts`. O servidor MCP
  seria a sexta cópia.

  Verificado com a CLI real: os três portões negando pelo motivo certo, `deny` e `allow`
  alternando sem tocar em `consented`, `revoke` zerando tudo e preservando as escolhas por
  projeto, e `setup` recusando em não-TTY sem `--yes`.
- **Export — IMPLEMENTADA**: `src/export/contextFile.ts` (escrita reconciliada, a regra de
  quatro casos), `src/export/content.ts` (o que vai no arquivo) e `sinapse export` em
  `cli/commands/export.ts`. Estado novo em `ProjectRecord`: `exportPath` e `exportedHashes`.

  Uma decisão a mais que a regra de quatro casos não previa: **edição feita *dentro* da
  região também é recusada**, não só a remoção dos marcadores. O requisito 10 fala em
  preservar o conteúdo de fora, mas o princípio 4 fala em não sobrescrever edição manual, e
  fora do vault não existe `sinapse review` onde propor. Por isso `exportedHashes` guarda o
  hash do que foi escrito por arquivo: divergiu, recusa e explica; `--force` é a saída
  explícita. Sem isso o export seria o único lugar do produto que sobrescreve o usuário
  calado.

  Verificado de ponta a ponta com a CLI real contra um vault de mentira: append preservando
  o `CLAUDE.md` que já existia, segunda execução `unchanged` sem reescrever o arquivo,
  recusa com edição dentro da região, recusa com marcadores apagados (arquivo intacto nos
  dois), e `--force` recriando a seção sem perder o texto do usuário.
- **`search_notes` — IMPLEMENTADA**: ver a seção "Busca sobre backend remoto". Contrato
  asserido contra os dois backends no mesmo bloco (`test/vault.searchNotes.test.ts`), como o
  `readNote` já faz.
- **Validação com cliente real — NÃO INICIADA, e é o que de fato conta.** Mesma classe de
  lacuna já registrada para `launchd` e para os adapters `codex`/`github-copilot-cli`: teste
  unitário passando não é o mesmo que um cliente MCP real conversando com o servidor, e só o
  segundo fecha a fase.
