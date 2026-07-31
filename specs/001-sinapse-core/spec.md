# Spec: Sinapse Core (001)

## Problema & visão

Assistentes de IA de código perdem contexto entre sessões e entre projetos: cada
conversa recomeça o entendimento da arquitetura do zero. O Sinapse existe para resolver
isso criando e mantendo, em background, uma base de conhecimento em Markdown (um vault do
Obsidian) que descreve cada projeto do usuário — arquitetura, módulos, decisões — e que
se mantém atualizada conforme o código muda. Essa base vira a "fonte da verdade" que
tanto o usuário quanto qualquer assistente de IA podem consultar, em vez de reconstruir
esse entendimento a cada interação.

## Usuários & cenários de uso

- **Primeiro uso (onboarding)**: o usuário instala o Sinapse e roda pela primeira vez. Ele
  decide se quer habilitar para qualquer projeto detectado na máquina ou selecionar
  projetos específicos, configura onde fica o vault, e escolhe qual motor de IA usar.
- **Uso contínuo**: o daemon roda em background, observa os projetos habilitados, e
  atualiza as notas do vault conforme o código muda — sem intervenção do usuário na
  maioria das vezes.
- **Revisão de conflito**: uma nota que o usuário editou manualmente no Obsidian ficou
  desatualizada porque o código mudou. O Sinapse não sobrescreve; o usuário roda
  `sinapse review` para ver a atualização proposta e decidir aceitar, rejeitar ou mesclar
  manualmente.
- **Gerenciar projetos depois**: o usuário adiciona um projeto novo à lista, remove um que
  não quer mais rastrear, ou troca o motor de IA usado.
- **Descobrir relações entre projetos**: o usuário tem vários projetos que conversam entre
  si (um consome o pacote do outro, dois escrevem na mesma tabela). O Sinapse propõe essas
  ligações a partir de sinais no próprio código e o usuário confirma ou rejeita cada uma —
  o que vira uma nota de relações no vault, ligando os projetos no grafo do Obsidian.

## Fluxos de usuário

### Onboarding
1. Escolher entre "qualquer projeto da máquina" (com raízes de busca configuráveis) ou
   "selecionar projetos específicos".
2. Um picker multi-select (Ink) lista os projetos detectados por marcadores conhecidos
   (`.git`, `package.json`, `pyproject.toml`/`setup.py`, `go.mod`, `Cargo.toml`, `pom.xml`,
   `.csproj`, `Gemfile`, `composer.json`, entre outros), com suporte a monorepos/workspaces
   (pnpm/lerna/etc.) surfaçando sub-pacotes como itens filhos.
3. Escolha de onde as notas ficam: Obsidian (apontar para um vault existente ou criar um
   novo, caminho default ou customizado) ou Notion (colar a página onde o banco 'Sinapse'
   será criado, com a integração já compartilhada com ela).
4. Escolha do motor de IA entre os detectados na máquina (ver `plan.md` para o mecanismo
   de detecção). Se nenhum motor for detectado, o usuário pode configurar uma API key
   diretamente como fallback.
5. Consentimento explícito por projeto sobre enviar código para o motor de IA escolhido
   (relevante principalmente para motores não-locais).

### Consulta e revisão
- O usuário abre o vault normalmente na ferramenta escolhida; as notas geradas ficam
  organizadas por projeto, navegáveis e linkadas entre si.
- Quando existe conflito (nota editada à mão + código mudou), a nota mostra a atualização
  proposta ao lado do conteúdo atual — um bloco delimitado no Obsidian, um toggle na
  página do Notion; `sinapse review` lista todos os conflitos pendentes em todos os
  projetos, seja qual for o backend.

### Relações entre projetos
1. `sinapse relations scan` procura, entre os projetos já habilitados e consentidos,
   sinais de que um depende do outro. Nenhuma relação é escrita no vault por conta
   própria — todas nascem como candidatas.
2. `sinapse relations review` mostra cada candidata com a evidência que a gerou (arquivo,
   linha, trecho) e o usuário confirma ou rejeita.
3. Ao rejeitar, o usuário explica o motivo em texto livre. Essa explicação alimenta o
   sistema: uma rejeição do tipo "esse identificador é genérico demais" faz o identificador
   parar de gerar candidatas para qualquer par de projetos daí em diante.
4. Só as relações confirmadas viram `[[wikilink]]` na nota de relações do vault.

## Requisitos funcionais (v1)

1. O sistema deve detectar projetos na máquina do usuário por marcadores de projeto
   configuráveis, com uma raiz de busca explicitamente confirmada pelo usuário.
2. O sistema deve permitir habilitar "todos os projetos detectados" ou uma seleção
   específica, e permitir alterar essa seleção depois.
3. O sistema deve permitir escolher onde as notas ficam: um vault do Obsidian (existente
   ou criado num caminho default ou customizado) ou um banco de dados do Notion sob uma
   página que o usuário indica.
4. O sistema deve detectar motores de IA já disponíveis na máquina do usuário (CLIs
   instaladas/configuradas) e permitir escolher qual usar, com fallback para API key
   fornecida pelo usuário.
5. O sistema deve gerar, para cada projeto habilitado, notas Markdown descrevendo a
   arquitetura e os módulos do projeto, organizadas e linkadas dentro do vault.
6. O sistema deve detectar mudanças no código dos projetos habilitados e re-analisar
   apenas o que mudou (não o projeto inteiro a cada vez).
7. O sistema deve preservar edições manuais feitas pelo usuário nas notas do vault,
   propondo atualizações em vez de sobrescrever quando houver conflito.
8. O sistema deve rodar como processo em background, com comandos para iniciar, parar e
   consultar status.
9. O sistema deve oferecer uma interface de revisão para o usuário decidir sobre notas em
   conflito.
10. O sistema deve propor relações entre projetos habilitados a partir de sinais no
    próprio código, sempre acompanhadas da evidência que as originou, e só registrá-las no
    vault depois de confirmação humana explícita.

## Não-objetivos (v1)

- Não gerenciar sincronização do vault entre dispositivos.
- Não embutir ou cobrar por uma API key própria de IA.
- ~~Não suportar backends de armazenamento além do Obsidian.~~ **Revisto**: o Notion
  passou a ser suportado como backend alternativo (ver `plan.md`). A escolha continua
  sendo de um backend por instalação — coordenar dois donos para a mesma nota segue
  fora de escopo.
- Não escanear a máquina inteira sem uma raiz de busca configurada explicitamente.
- Não coordenar múltiplas máquinas escrevendo no mesmo vault simultaneamente.

## Riscos & questões em aberto

- **Privacidade**: enviar código proprietário para um motor de IA de terceiros exige
  consentimento explícito e a opção de restringir projetos sensíveis a motores locais.
- **Custo não supervisionado**: um daemon chamando um motor de IA automaticamente a cada
  mudança de arquivo precisa de limites de chamadas e forma de pausar.
- **Termos de uso de CLIs de terceiros**: uso não-interativo/automatizado de algumas
  ferramentas pode ter implicações de ToS que o Sinapse não consegue impor tecnicamente.
- **Uso multi-máquina**: duas máquinas observando o mesmo vault sincronizado por fora
  podem gerar mais conflitos; não é coordenado nesta versão.
- **Limite de contexto em projetos grandes**: pode exigir uma abordagem de resumo em
  camadas (map-reduce), ainda não desenhada em detalhe.

Ver [`plan.md`](plan.md) para a arquitetura técnica e [`research.md`](research.md) para o
raciocínio por trás de cada decisão.
