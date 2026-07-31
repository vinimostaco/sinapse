# Research & decisões: Sinapse Core (001)

Log do porquê por trás das escolhas em [`plan.md`](plan.md), para não perder o raciocínio
conforme o projeto evolui.

## Ink como framework de CLI

Escolhido por já ser usado em produção por Claude Code, GitHub Copilot CLI, Wrangler
(Cloudflare), Gatsby e Prisma — padrão maduro e conhecido, não uma aposta experimental.
Renderer React para terminal, layout via flexbox (Yoga), hooks (`useInput`, `useFocus`,
`useFocusManager`), componente `<Static>` para output persistente. Bom encaixe para os
wizards multi-etapa do onboarding e para o dashboard ao vivo do daemon.

## CLI-cliente-de-daemon via socket Unix, não HTTP

Sem necessidade de autenticação ou gestão de porta para uma ferramenta local de um único
usuário — um socket Unix com permissões `0600` já dá isolamento suficiente. Rejeitado
processo único monolítico por não atender ao requisito de start/stop/status
independentes do daemon. Rejeitado servidor HTTP por adicionar superfície (porta, CORS,
auth) sem benefício real nesse contexto.

## Saída estruturada (JSON) do motor de IA, não markdown livre

Necessário para que o hashing e a reconciliação (ver `plan.md`) sejam confiáveis: é muito
mais seguro comparar hashes de um template que o Sinapse controla totalmente do que tentar
diferenciar prosa livre gerada por IA contra si mesma entre execuções.

## Reconciliação híbrida (regiões delimitadas + hash + bloco proposto)

Três alternativas descartadas:
- **Merge automático de texto livre** (3-way merge de prosa): tende a gerar texto
  quebrado/incoerente, não é uma operação bem definida para markdown narrativo.
- **Overwrite cego**: viola diretamente o requisito do usuário de nunca perder edição
  manual (princípio 4 da constituição).
- **Revisão manual de tudo, sempre**: atrito desnecessário no caso comum (a maioria das
  regenerações não tem conflito nenhum).

A abordagem escolhida dá um caminho silencioso para o caso sem conflito e um mecanismo
visível, dentro do próprio arquivo do vault, para o caso com conflito.

## Bun como toolchain de build/distribuição

Decisão tomada depois de validar empiricamente (não por preferência): o produto é uma
ferramenta que roda em background na máquina do usuário, então "instalar sem precisar de
Node na versão certa" vale mais do que tamanho de artefato.

Verificado nesta sessão com um binário compilado de verdade (`bun build --compile`):
- o wizard Ink completo renderiza a partir do binário (incluindo o WASM do `yoga-layout`,
  que era o risco real);
- o binário roda com `env -i PATH=/usr/bin:/bin`, ou seja, sem Node/Volta no PATH;
- `spawn` do CLI `claude` a partir de dentro do binário funciona;
- um scan real gerou a nota no vault normalmente.

Custo aceito: ~99MB por binário (runtime do Bun embutido). Alternativa descartada:
publicar como pacote npm (~100KB), que exigiria Node instalado e na versão certa —
fricção maior justamente no público que o produto quer atender.

Detalhe de build descoberto no teste: o Ink importa `react-devtools-core` estaticamente,
o que faz o `--compile` falhar. `--external` não resolve (a falha só migra para o
runtime, com `Cannot find package ... from '/$bunfs/root/...'`); a solução é um plugin de
bundler que resolve o módulo para um stub inerte, já que esse código só roda com
`DEV=true`.

Não-lock-in: o código usa exclusivamente APIs `node:` builtin, então continua executável
sob Node — a escolha é de empacotamento, e o `tsc` segue no projeto para checagem de tipos
(o Bun não typecheca).

## Ambiente de desenvolvimento confirmado nesta sessão (WSL2)

Dado concreto coletado durante o planejamento, usado para calibrar a Fase 1:
- `systemd --user` ativo — viabiliza unidade systemd como mecanismo de daemon na Fase 2.
- Node/npm disponíveis via Volta.
- `claude` CLI e diretório `~/.claude` presentes — confirma o `ClaudeCodeAdapter` como
  adapter de referência a implementar primeiro.
- `gh` presente — candidato a `GitHubCopilotCLIAdapter` futuro (ainda precisa checar a
  extensão `gh copilot` especificamente).
- `gemini`, `codex`, `ollama` **não** instalados neste ambiente — adapters
  correspondentes ficam como stub/Fase 3 até haver ambiente de teste real.
- Nenhuma env var de API key setada — reforça que `DirectAPIKeyAdapter` é fallback, não
  caminho principal, neste ambiente.

## Riscos identificados e mitigação proposta

| Risco | Mitigação proposta |
|---|---|
| Exfiltração de código proprietário para motor de IA de terceiros | Consentimento explícito por projeto no onboarding; lista de exclusão; opção de restringir projetos sensíveis a motores locais (Ollama) |
| Custo de chamadas de IA não supervisionadas pelo daemon | Limites de invocação por hora/dia, "quiet hours", pausa manual, agregação/debounce para reduzir volume |
| ToS de CLIs de terceiros usadas de forma não-interativa/automatizada | Revisão por adapter antes de habilitar por padrão; não assumir seguro sem checar |
| `inotify` não confiável em paths `/mnt/c` no WSL | Fallback `usePolling` documentado explicitamente para esses caminhos |
| Corrida de escrita com sincronização externa do vault (iCloud/Syncthing/etc.) | Escrita atômica (arquivo temporário + rename); divergência de hash detectada no próximo scan; risco residual aceito e documentado |
| Alucinação de IA nas notas geradas | Fila de revisão + aviso "gerado por IA, verificar" em toda nota gerada |
| Limite de contexto em projetos muito grandes | Questão em aberto — provável necessidade de abordagem map-reduce (resumir submódulos, depois alimentar a nota-índice); não desenhado em detalhe ainda |
| Uso do mesmo vault por múltiplas máquinas | Não coordenado em v1; documentar "uma máquina ativa por vez" como limitação conhecida |

## Rodada de revisao pos-Fase 2 (2026-07-29)

Tres revisoes independentes (daemon, core/CLI, vault) sobre o codigo da Fase 2.
O resultado mudou invariantes do projeto, nao so linhas de codigo.

### O achado que redefiniu um invariante

A deteccao de mudanca vinha do mesmo material montado para a IA (arvore rasa +
uns poucos manifestos da raiz). Consequencia: o usuario podia reescrever todas as
funcoes de `src/` e o hash saia identico — o daemon dizia "sem mudancas" e nao
fazia nada. A unica razao de existir do daemon estava silenciosamente inoperante.

Invariante estabelecido: **o sinal de mudanca e o contexto da IA sao coisas
separadas e nao devem compartilhar implementacao.** O contexto e limitado por
orcamento de tokens; o sinal precisa cobrir o que o usuario considera "mudou".
Hoje isso vive em `core/fingerprint.ts`, que le o conteudo dos arquivos nao
ignorados, independente do que vai no prompt.

Licao de teste associada: o teste de ponta a ponta da Fase 2 passou porque
adicionava arquivos e mexia no README — exatamente os dois casos que o hash
antigo enxergava. Testar o caminho que o autor imaginou nao e testar o caminho
que o usuario percorre.

### Invariantes adicionais que passaram a valer

- **Saida do motor de IA e entrada nao confiavel.** Resposta vazia ou com chaves
  inesperadas era aceita, renderizava regiao vazia, sobrescrevia uma nota boa e
  gravava o hash como atualizado — nunca se corrigia. Validacao agora acontece
  antes de qualquer escrita no vault.
- **Nenhuma chamada de IA sem prazo.** Um `claude` travado prendia a fila para
  sempre, sem log e sem erro, com o daemon parecendo saudavel.
- **O motor nao decide o que pode ler.** A CLI agentica rodava dentro do projeto
  com ferramentas habilitadas e podia ler `.env` ou o que o `.gitignore` excluiu.
  Passou a ser invocada com `--tools ""`: o Sinapse escolhe o que o modelo ve e
  injeta no prompt. Verificado empiricamente que a flag impede leitura de arquivo.
- **Publicar "daemon encerrado" e um compromisso.** Liberar socket e pidfile antes
  de drenar permitia um segundo daemon subir e competir pela mesma nota.
- **Prompt nao vai por argv.** Acima de ~128KB estoura `spawn E2BIG`, e o conteudo
  fica legivel em `/proc/<pid>/cmdline` enquanto a chamada roda. Vai por stdin.
- **Estado do produto tem que ser redirecionavel.** `paths.ts` congelava
  `~/.sinapse` em constantes no import, e o proprio suite de testes escrevia no
  diretorio real do usuario — um daemon rodando adotou a fila deixada pelos testes
  como trabalho legitimo. Existe `SINAPSE_HOME` por isso.

### Ajuste no subconjunto de .gitignore

A regra "ignore qualquer segmento que comece com ponto" era agressiva demais:
escondia `.github/`, `.config/` e, em um repo de dotfiles, o projeto inteiro.
Trocada por uma lista de diretorios notoriamente ruidosos (`.git`, `.venv`,
`.next`, caches). Tambem corrigidos: `build/` ignorava um arquivo chamado `build`,
e um padrao com barra era aplicado em qualquer profundidade em vez de ancorado.

### Limitacao conhecida que permanece

Renomear ou mover um diretorio de projeto gera um novo id (derivado do caminho),
logo um novo `vaultSubpath`: a nota antiga fica orfa em vez de ser atualizada.

## Rodada de adapters (Fase 3)

### O ambiente mudou desde o planejamento

O `research.md` registrava `gemini` como não instalado. Ele está — e checar isso
em vez de confiar na anotação derrubou uma suposição errada que já estava no
código: assumi que a CLI do Gemini entraria em modo não-interativo sozinha
quando o stdin não fosse um TTY. O `--help` da v0.33.0 diz o contrário: ela
"defaults to interactive mode", e só sai disso com `-p`. Uma chamada de teste
confirmou que `-p "" -o json` funciona, e que o `-p` anexa o stdin ao prompt —
então o conteúdo continua indo por stdin e o argv fica mínimo.

Lição: dado de ambiente registrado numa rodada anterior é hipótese, não fato.
Custou um `--help` verificar.

### Motores que saem com código 0 em caso de erro

A mesma chamada revelou que o `gemini` reporta falha *dentro* do JSON
(`{"error":{"message":"...GEMINI_API_KEY..."}}`) e ainda assim sai com código 0.
Como o `runCli` resolve em código 0, o erro chegava ao parser como um payload
sem análise e virava "analise vazia" — mensagem que aponta para o lugar errado.
`analysisOutput.ts` passou a reconhecer o envelope de erro antes de procurar a
análise. Invariante: **código de saída não é o único canal de falha de uma CLI.**

### Grau de validação como dado de produto, não nota de rodapé

Cinco adapters novos, cada um com um grau diferente de confiança: Ollama
exercitado contra servidor real, Gemini com flags verificadas mas resposta de
sucesso não, Codex e Copilot só com flags inferidas de documentação. Enterrar
isso num comentário seria mentir por omissão para quem escolhe o motor no
onboarding.

Duas consequências no código: `detect()` nunca devolve `confidence: "high"` para
um motor cujas flags não foram verificadas, e a ordem do registro coloca os
exercitados primeiro. E como o problema mais provável de um adapter não validado
é uma flag errada, cada CLI aceita `SINAPSE_<ID>_ARGS` — quem tem a ferramenta
instalada corrige sem esperar release.

### Isolamento sem flag de ferramentas

O invariante "o motor não decide o que pode ler" foi estabelecido com
`--tools ""` do Claude Code, verificado empiricamente. Nenhuma das outras CLIs
tem equivalente que se pudesse validar aqui, e passar uma flag inventada é pior
que não passar: uma flag desconhecida derruba a chamada inteira.

A saída foi negar o que ler em vez de proibir a leitura — as demais CLIs rodam
num diretório temporário vazio. As ferramentas de arquivo delas ficam ancoradas
no diretório de trabalho, e ele não tem nada. O Sinapse já injeta no prompt o que
o modelo deve ver, então nenhum adapter precisa do diretório do projeto. O Claude
Code continua rodando dentro do projeto por ser o caminho já verificado de ponta
a ponta.

Risco residual, documentado em vez de escondido: uma CLI que leia caminho
absoluto fora do workspace sem aprovação não é barrada por isso. Ollama e as APIs
diretas não têm superfície de ferramenta nenhuma — é o que torna o Ollama a
resposta real para projeto sensível.

### Prazo é da cadeia, não do motor

O fallback encadeado repartiu o mesmo prazo entre todos os motores em vez de dar
o timeout cheio a cada um. Com três motores a cinco minutos, um projeto cujos
motores estivessem todos travados prenderia um slot da fila por quinze minutos —
o invariante "nenhuma chamada de IA sem prazo" da Fase 2 vale para a cadeia
inteira, não só para cada elo.

### API key direta com `fetch`, sem SDK de provedor

Três provedores atrás da mesma interface (Anthropic, OpenAI, Google), com
chamadas simples: um POST, sem streaming, sem ferramentas, sem estado. Usar o SDK
oficial de cada um significaria três dependências novas num binário autocontido
que hoje tem cinco no total, e ainda assim exigiria tratamento assimétrico. A
orientação padrão da Anthropic para TypeScript é usar o `@anthropic-ai/sdk` — o
desvio é consciente e fica registrado aqui.

Dois detalhes que vieram junto: a key vai por header também no Google (na query
string ela vaza em log de proxy), e uma recusa do classificador chega como HTTP
200 com `content` vazio — ler `content[0]` às cegas transformaria isso num erro de
parsing enganoso.

## Backend do Notion: por que a reconciliação teve que mudar de mecanismo

A máquina de estados da Fase 2 se apoia num hash do texto exato da região gerada.
Isso funciona no Obsidian porque o arquivo volta byte a byte igual. No Notion não
volta: a API é baseada em blocos, e markdown -> blocos -> markdown não é a função
identidade. Espaçamento, agrupamento de parágrafo e formatação inline se
normalizam na volta.

Aplicar o hash de markdown assim mesmo daria um conflito falso em toda varredura,
e nota em conflito não é atualizada — ou seja, o backend nasceria com todas as
notas congeladas. É a mesma classe do bug de fingerprint da Fase 2: um mecanismo
que parece funcionar e deixa o produto silenciosamente inoperante.

A saída foi trocar o que é comparado, não o que é feito com a comparação. Os dois
lados agora saem da representação em blocos da própria API — `canonicalize()` lê
tipo do bloco e texto, ignorando id, timestamp e autoria, que são do servidor. O
que o Sinapse escreveu e o que a API devolve canonicalizam igual, e isso é
testado explicitamente.

Em cima disso entrou um sinal que o Obsidian simplesmente não tem: `last_edited_by`
por bloco. Como o Sinapse escreve autenticado como integração, dá para saber se um
humano tocou nos blocos gerados. Os dois sinais pegam coisas diferentes —
`canonicalize` pega texto alterado ou bloco removido, autoria pega quem mexeu e
desfez, ou reformatou sem mudar o texto — e qualquer um deles basta para propor
em vez de sobrescrever. Fail closed continua valendo: hash ausente também conta
como "não dá para provar que é nosso".

### Wikilink não vira link

O grafo do Obsidian é a materialização mais direta da metáfora do produto, e a
tentação era converter `[[wikilink]]` em menção de página do Notion. Não dá sem
quebrar a estabilidade: criar a menção exige saber o id da página destino no
momento da escrita, então a forma canônica passaria a depender de quais páginas já
existem — a mesma nota canonicalizaria diferente conforme a ordem do scan. O
wikilink vira texto em `code`, visível e estável. Perde-se o grafo nativo; ganha-se
uma nota que continua sendo atualizável.

### A revisão de conflito não era do backend, e devia ser

`sinapse review` percorria o diretório do vault por conta própria. Com um segundo
backend isso não é uma limitação, é uma tela vazia: nenhum conflito aparece, e
nada indica que a busca foi feita no lugar errado. `listConflicts`,
`acceptProposed` e `rejectProposed` passaram para a interface `VaultBackend`.

Lição repetida da Fase 2 em outro lugar: uma interface só está sendo respeitada se
não houver caminho paralelo que a contorne.

## Relações entre projetos: heurística local primeiro, IA só na interpretação

O caminho óbvio seria mandar dois projetos para o motor de IA e perguntar "esses se
relacionam?". Descartado por três razões:

- **Custo e escala.** Relação é um problema quadrático: N projetos são N² pares. Uma
  chamada de IA por par torna a feature cara justamente para quem tem muitos projetos,
  que é exatamente quem precisa dela.
- **Privacidade.** Detectar relação exigiria enviar código de dois projetos ao mesmo
  tempo, incluindo pares onde um deles é sensível. A heurística local não envia nada.
- **Verificabilidade.** Uma relação alucinada é indistinguível de uma real quando a
  justificativa também é gerada. A heurística sempre produz um ponteiro concreto —
  arquivo, linha, trecho — que o usuário confere em segundos.

A IA entra num único ponto, onde a heurística não alcança: interpretar o texto livre em
que o usuário explica *por que* rejeitou uma candidata. Isso é classificação de linguagem
natural, algo que regex não faz.

Essa chamada é deliberadamente engaiolada: três rótulos fixos e um identificador curto,
nunca um prompt aberto que altere código de heurística. E falha fechado — qualquer coisa
fora do contrato vira `false-positive`, o rótulo sem efeito colateral. O motivo é que o
rótulo `generic-identifier` tem alcance global: ele suprime um identificador para todos os
pares de projetos, presentes e futuros. Uma resposta malformada com poder de silenciar
detecção em todo o sistema seria um modo de falha silencioso e difícil de perceber — o
usuário só notaria pela ausência de propostas que ele nem sabe que deveriam existir.
Aplica-se aqui o mesmo invariante da Fase 2: saída de motor de IA é entrada não confiável.

O par write/read (em vez de "identificador aparece nos dois") é o que dá direção à
relação: quem escreve na tabela é o provedor, quem lê é o consumidor. Sem isso a nota
diria só "esses dois projetos se tocam", sem dizer quem depende de quem.

## Referências consultadas

- Ink — https://github.com/vadimdemedes/ink
- github/spec-kit (inspiração de estrutura constitution/spec/plan/research) —
  https://github.com/github/spec-kit
- ascii-motion.app/community — consultado como referência de estilo visual; página é uma
  SPA renderizada via JS, conteúdo específico não pôde ser extraído nesta sessão.
