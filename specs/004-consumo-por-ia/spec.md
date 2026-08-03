# Spec: Consumo por IA — servidor MCP e export por projeto (004)

Respeita a [constituição](../constitution.md). Não altera nenhum princípio existente, mas
estende o princípio 4 (edição manual nunca sobrescrita) para um lugar novo: arquivos
escritos **fora** do vault, dentro do repositório do usuário — ver "Riscos".

## Problema & visão

`001-sinapse-core/spec.md` abre declarando o objetivo do produto: a base de conhecimento
gerada "vira a fonte da verdade que tanto o usuário quanto qualquer assistente de IA podem
consultar, em vez de reconstruir esse entendimento a cada interação".

Metade disso está entregue. O vault é escrito, reconciliado, versionado por hash,
navegável no Obsidian e no Notion. A outra metade — **a IA consultar** — não tem nenhum
mecanismo. Não existe uma linha no produto que aponte um assistente de IA para o vault:
as notas ficam em `Sinapse/<projeto>/_index.md` dentro de uma pasta que nenhum agente é
instruído a ler. O usuário consulta; a IA, na prática, nunca.

Fechar essa lacuna não é adicionar conteúdo — o conteúdo existe. É adicionar **entrega**.

### O conteúdo não tem valor uniforme, e a entrega deve refletir isso

Olhando o que `core/analyzeProject.ts` produz hoje, há duas categorias com valor muito
diferente para um agente de IA:

- **Re-derivável em segundos.** As notas de módulo (`MODULE_PROMPT`: "qual
  responsabilidade este diretório tem, o que cada arquivo faz"). Um agente moderno lê o
  diretório real e obtém isso com precisão total e zero defasagem. A nota é uma cópia com
  perda de algo que o agente lê melhor no original — e que pode estar `stale`.
- **Não re-derivável.** As regras do projeto (spec 003) são intenção declarada, ausente do
  código por definição. As relações entre projetos (`core/relations/`) são invisíveis para
  um agente que enxerga um repositório por vez — e vêm com evidência e confirmação humana,
  que nenhuma inferência de sessão substitui.

A entrega deve privilegiar a segunda categoria. Expor as duas com o mesmo peso convida o
agente a confiar num resumo defasado quando o arquivo real está a uma leitura de distância.

### Dois mecanismos, dois papéis — não redundância

- **Dentro de um projeto**, o formato que os agentes já carregam sozinhos (`CLAUDE.md` /
  `AGENTS.md` na raiz do repositório) é mais barato e mais confiável que qualquer servidor:
  sem processo, sem configuração, carregado automaticamente.
- **Entre projetos**, esse formato não resolve nada: é por repositório, e um agente
  trabalhando no projeto A jamais enxerga o arquivo do projeto B. Só um servidor consultável
  atravessa essa fronteira — e é exatamente onde mora o conhecimento que o Sinapse tem e
  mais ninguém tem.

Por isso esta spec entrega os dois, com escopos deliberadamente distintos.

## Usuários & cenários de uso

- **Usuário com um agente de IA em um projeto rastreado**: quer que o agente já saiba as
  regras declaradas do projeto sem precisar colar nada no prompt, e sem manter um segundo
  arquivo de convenções à mão.
- **Usuário com vários projetos que conversam entre si**: está mexendo no projeto que
  consome um pacote publicado por outro projeto dele. Quer que o agente saiba dessa relação
  — já confirmada por ele em `sinapse relations review` — sem ter que explicar de novo a
  cada sessão.
- **Usuário investigando a própria máquina**: pergunta ao agente "quais dos meus projetos
  tocam a tabela `pagamentos`?" e espera uma resposta vinda do que o Sinapse já mapeou, não
  de um grep improvisado em pastas que o agente teria que adivinhar.
- **Usuário cauteloso**: não quer que um agente conectado ao Sinapse consiga disparar
  análises que gastam chamadas de IA, nem enxergar projetos que ele nunca consentiu enviar
  para motor nenhum.

## Fluxos de usuário

### Servidor MCP

```
sinapse mcp                 # servidor MCP em stdio (uso interno, invocado pelo cliente)
```

O usuário registra o Sinapse uma vez no cliente de IA que usa (por exemplo
`claude mcp add sinapse -- /caminho/para/sinapse mcp`) e a partir daí o agente enxerga as
ferramentas do Sinapse em qualquer sessão, em qualquer diretório — inclusive fora dos
projetos rastreados.

O servidor não exige o daemon rodando: lê o estado em `~/.sinapse/` e o vault pelo
`VaultBackend` já configurado. Funciona igual com Obsidian e Notion, sem caminho especial,
pela mesma razão que `sinapse review` funciona nos dois.

### Consentimento de exposição, uma vez e revogável

Servir conhecimento via MCP é um ato diferente de enviar código ao motor de IA, e tem seu
próprio consentimento. Na primeira vez que o servidor é preparado para uso, o Sinapse
mostra quais projetos seriam expostos, diz explicitamente o que sai (nome, caminho absoluto
na máquina, descrição de arquitetura, regras e relações) e pede um sim. Nada é exposto antes
disso — o padrão é fechado, igual ao `consented`.

```
sinapse mcp setup                    # consentimento inicial; lista o que sera exposto
sinapse projects mcp deny <projeto>  # tira um projeto do servidor, sem mexer no resto
sinapse projects mcp allow <projeto> # devolve
```

O consentimento é global e a revogação é por projeto: um sim para "expor os projetos que
eu já consentí" resolve o caso comum sem acrescentar uma pergunta por projeto ao
onboarding, e quem tem um projeto sensível o remove individualmente.

### Export por projeto

```
sinapse export <projeto>          # escreve/atualiza os arquivos de contexto
sinapse export <projeto> --path <dir>   # escolhe onde (default: raiz do projeto)
sinapse export --all              # todos os projetos habilitados
```

Escreve as regras declaradas e um resumo do hub em **`CLAUDE.md` e `AGENTS.md`** — as duas
convenções, com o mesmo conteúdo. São formatos de ferramentas diferentes, com adoção
desigual, e o conteúdo é derivado e regenerável: duplicá-lo custa pouco e cobre os dois
ecossistemas, enquanto escolher um deixa parte dos usuários sem nada. Um arquivo com
ponteiro para o outro foi descartado porque depende de o agente seguir o ponteiro, o que
não é garantido por nenhuma das duas convenções.

**O destino é escolhido pelo usuário**, não imposto. A raiz do projeto é o default (é onde
as duas convenções procuram), mas o caminho é perguntado na primeira exportação de cada
projeto e guardado — quem não quer o Sinapse escrevendo na raiz de um repositório versionado
aponta para outro lugar e o comando respeita a escolha nas execuções seguintes.

Se o arquivo de destino já existe, o conteúdo do Sinapse vive numa região delimitada dentro
dele e o resto do arquivo — escrito pelo usuário — nunca é tocado, exatamente como já
acontece dentro das notas do vault.

### Nota defasada é sinalizada, não escondida

Toda resposta do servidor MCP sobre uma nota carrega o estado dela (`current`, `stale`,
`conflict`, `user-override`) e a data da última análise. Um agente que recebe uma descrição
`stale` precisa saber que o código andou depois dela — servir conteúdo desatualizado como se
fosse atual é pior do que não servir nada, porque o agente age com confiança indevida.

## Requisitos funcionais (v1)

1. O sistema deve oferecer um servidor MCP (`sinapse mcp`, transporte stdio) que expõe o
   conhecimento já presente no vault e no estado local, sem executar nenhuma análise nova.
2. O servidor deve expor, no mínimo: lista de projetos rastreados; regras declaradas de um
   projeto; relações **confirmadas** de um projeto, com a evidência que as originou; o
   conteúdo da nota-hub; e busca textual sobre as notas do vault.
3. O servidor deve funcionar sobre qualquer `VaultBackend` configurado (Obsidian, Notion e
   os futuros), sem caminho de código específico por backend.
4. Toda informação servida sobre uma nota deve vir acompanhada do estado de reconciliação
   dela e do instante da última análise, para que o consumidor saiba distinguir descrição
   atual de descrição defasada.
5. A exposição via MCP deve ter consentimento próprio, distinto do consentimento de envio
   de código ao motor de IA (`ProjectRecord.consented`), com padrão fechado: nenhum projeto
   é servido antes de um sim explícito que enumere o que será exposto.
6. O usuário deve poder remover e devolver um projeto individualmente à exposição via MCP
   sem alterar nenhuma outra configuração desse projeto, e a mudança deve valer para a
   próxima requisição, sem exigir reinício do servidor.
7. O servidor não deve permitir que o consumidor altere estado do Sinapse nem dispare
   chamadas ao motor de IA.
8. O sistema deve oferecer um comando de export que escreve, para um projeto rastreado, os
   arquivos de contexto nas convenções `CLAUDE.md` e `AGENTS.md`, com o mesmo conteúdo.
9. O destino do export deve ser escolhido pelo usuário por projeto, com a raiz do projeto
   como default, e a escolha deve persistir para as execuções seguintes.
10. O export deve preservar integralmente qualquer conteúdo pré-existente do arquivo de
    destino, escrevendo apenas dentro de uma região que o Sinapse declara como sua — a mesma
    garantia do princípio 4 da constituição, aplicada fora do vault.
11. O export deve ser explícito por invocação do usuário; nenhum arquivo é escrito fora do
    vault como efeito colateral de um scan ou do daemon.

## Não-objetivos (v1)

- **Não expor ferramentas de escrita pelo MCP.** Nada de criar regra, confirmar relação,
  aceitar conflito ou disparar scan pelo servidor. Confirmação humana de relação é um
  invariante do produto (`001-sinapse-core/spec.md`, requisito 10); um agente confirmando
  as próprias hipóteses o esvazia. Análise disparada por agente também colide com o
  princípio de custo supervisionado que motivou o rate limiter do daemon.
- **Não servir o código-fonte dos projetos pelo MCP.** O agente já tem acesso ao sistema de
  arquivos por conta própria; o Sinapse serve o conhecimento *sobre* os projetos, não uma
  segunda via dos arquivos.
- **Não implementar transporte HTTP/SSE.** Só stdio nesta versão — é o que os clientes
  locais usam, e um servidor de rede levanta autenticação e superfície que nada aqui pede.
- **Não gerar o arquivo de export automaticamente a cada scan.** Escrever dentro do
  repositório do usuário sem ele pedir é invasivo, e o arquivo tende a entrar no controle de
  versão do projeto dele.
- **Não substituir a nota do vault pelo arquivo exportado.** O vault continua sendo a fonte
  da verdade (princípio 1); o export é uma projeção derivada, descartável e regenerável.

## Riscos & questões em aberto

- **Escrever fora do vault continua sendo território novo, mesmo com destino escolhido.**
  Perguntar o caminho (requisito 9) tira o Sinapse de decidir sozinho onde escrever, mas não
  elimina o caso central: o default é a raiz do projeto, quase sempre versionada em git e
  possivelmente já com um `CLAUDE.md` trabalhado à mão. O princípio 4 foi escrito pensando em
  notas do vault; estendê-lo para cá é a leitura correta, e o `plan.md` precisa decidir o
  mecanismo concreto de região delimitada em um markdown que o Sinapse não criou — incluindo
  o que fazer quando os delimitadores foram apagados por edição manual.
- **Escrever nas duas convenções duplica conteúdo em disco.** Decidido assim (requisito 8) por
  cobertura, e o custo é baixo porque o conteúdo é derivado e regenerável. O risco residual é
  divergência quando o usuário edita um dos dois arquivos à mão: os dois têm região delimitada
  própria, e nada reconcilia um contra o outro. O `plan.md` deve confirmar que cada arquivo é
  tratado como destino independente, sem tentar sincronizá-los entre si.
- **O consentimento de MCP é global, e a granularidade fina é opt-out.** Decidido assim
  (requisitos 5 e 6): padrão fechado até o sim inicial, revogação por projeto depois. A troca
  aceita conscientemente é que um projeto habilitado *depois* do sim inicial entra exposto sem
  uma nova pergunta. O `plan.md` deve decidir se `projects add` avisa disso no momento em que
  acontece — a alternativa (perguntar de novo a cada projeto novo) reintroduz exatamente a
  fricção que a decisão evitou.
- **Stdio não identifica o cliente.** O consentimento é "expor via MCP", não "expor para o
  cliente X": qualquer processo que consiga executar o binário com `mcp` recebe o mesmo
  conteúdo, e o servidor não tem como distinguir um cliente do outro. É inerente ao transporte
  escolhido, não uma lacuna de implementação — mas o texto do consentimento precisa dizer isso
  com clareza, em vez de sugerir uma granularidade por cliente que não existe.
- **Valor real das notas de módulo pelo MCP ainda não foi medido.** A tese desta spec é que
  elas perdem para a leitura direta do arquivo. É uma hipótese argumentada, não verificada: pode
  ser que num repositório grande o resumo prévio economize exploração o suficiente para
  compensar a defasagem. Expor a ferramenta e observar o uso é mais honesto do que decidir agora
  pelos dois lados — mas ela não deve ser apresentada ao agente com o mesmo destaque das
  relações e regras.
- **Busca textual sobre backend remoto.** `search_notes` sobre Obsidian é varredura de arquivos
  local e barata. Sobre o Notion é chamada de API paginada, sujeita ao mesmo limite de ~3
  requisições/segundo que o cliente já respeita — uma busca ampla pode ficar lenta o suficiente
  para o cliente MCP desistir por timeout. O `plan.md` precisa decidir entre índice local,
  limite de resultados ou degradação explícita.
- **Nenhum cliente MCP foi exercitado contra este servidor ainda.** Mesma classe de lacuna
  já registrada para `launchd` e para os adapters `codex`/`github-copilot-cli`: o protocolo é
  documentado e implementável a partir da especificação, mas "passa no teste unitário" e
  "um cliente real conversa com ele" são coisas distintas, e só a segunda conta.

As três questões que bloqueavam o plano — destino do export, qual convenção de arquivo, e
consentimento próprio para exposição — estão decididas acima e viraram requisitos. Os riscos
que restam são de implementação, não de escopo.

Ver [`plan.md`](plan.md) para a arquitetura técnica.
