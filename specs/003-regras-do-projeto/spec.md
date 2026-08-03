# Spec: Regras principais por projeto (003)

Respeita a [constituição](../constitution.md). Não altera nenhum princípio existente;
acrescenta uma segunda fonte de "verdade sobre o projeto" além do código-fonte, sujeita às
mesmas garantias de não sobrescrita (princípio 4).

## Problema & visão

As notas geradas hoje (`001-sinapse-core`) descrevem o que o código *é* — arquitetura,
módulos, tecnologias — inferido puramente do código-fonte pela IA. Não há lugar para o que
o código não expressa sozinho: convenções deliberadas, restrições de arquitetura,
princípios do projeto ("nunca fazer X", "toda rota precisa de Y") — o equivalente, por
projeto rastreado, ao que `specs/constitution.md` é para o próprio Sinapse.

Sem isso, cada scan da IA parte do zero e pode contradizer uma decisão que o time já
tomou conscientemente mas que não é visível olhando só o código. E qualquer assistente de
IA que consulte o vault depois (o objetivo declarado do produto, ver `001-sinapse-core/
spec.md`, "Problema & visão") não tem como saber dessas regras a não ser que estejam
documentadas em algum lugar que ele também consulte.

## Usuários & cenários de uso

- **Definição inicial**: ao habilitar um projeto (onboarding ou `sinapse projects add`),
  o usuário pode opcionalmente listar as regras principais do projeto — uma por vez, texto
  livre curto, no estilo dos itens de `specs/constitution.md`.
- **Manutenção contínua**: o usuário adiciona, remove ou edita uma regra depois, sem
  precisar refazer o onboarding nem tocar em nenhuma outra configuração do projeto —
  mesmo padrão já estabelecido por `sinapse projects consent`/`revoke`.
- **Consulta**: as regras aparecem numa seção própria da nota-hub do projeto
  (`_index.md`), junto com o resto do que o vault já documenta sobre aquele projeto.
- **Mudança de regra reflete no vault**: se o usuário adiciona, remove ou reescreve uma
  regra via `sinapse projects rules`, a nota é atualizada para refletir isso no próximo
  scan — do mesmo jeito que uma mudança de código dispara atualização da seção gerada
  pela IA, não é preciso nenhum passo manual extra além de rodar o scan normal.

## Fluxos de usuário

### Definir regras no onboarding / ao adicionar projeto
Depois de confirmar um projeto (fluxo existente em `001-sinapse-core/spec.md`,
"Onboarding"), um passo opcional pergunta: "Alguma regra principal desse projeto que a IA
deveria sempre respeitar? (Enter vazio para terminar)" — captura uma regra por linha,
repetindo até uma linha vazia. Pular inteiramente é uma opção válida (a maioria dos
projetos não tem nada especial a declarar).

### Editar depois
```
sinapse projects rules list <projeto>            # lista as regras atuais, numeradas
sinapse projects rules add <projeto> "<texto>"    # acrescenta uma regra
sinapse projects rules remove <projeto> <indice>  # remove pelo numero mostrado em `list`
```

### Reflexo no vault
No próximo `sinapse scan` (manual ou via daemon), se as regras armazenadas mudaram desde
a última nota escrita, a seção de regras da nota é reescrita para bater com o estado
atual — reconciliada com a mesma garantia de não sobrescrever edição manual que já vale
para a seção gerada pela IA (ver `001-sinapse-core/plan.md`, "Vault writer /
reconciliação").

## Requisitos funcionais (v1)

1. O sistema deve permitir declarar zero ou mais regras de texto livre por projeto
   habilitado, capturadas no onboarding/`projects add` ou depois via comando dedicado.
2. O sistema deve permitir listar, adicionar e remover regras de um projeto já habilitado
   sem afetar nenhuma outra configuração desse projeto.
3. A nota-hub do projeto (`_index.md`) deve exibir as regras atuais numa seção própria,
   distinta da seção gerada pela IA e da seção de notas do usuário.
4. Uma mudança nas regras armazenadas deve ser refletida na nota no próximo scan,
   seguindo a mesma máquina de estados de reconciliação (atualização silenciosa quando
   não há edição manual conflitante; proposta quando há) já usada para a seção gerada
   pela IA.
5. Regras são, por padrão, específicas do Sinapse (guardadas no estado local), não um
   arquivo que o projeto rastreado precisa ter — funciona igual para um projeto que já
   tem sua própria documentação de convenções e para um que não tem nada.

## Não-objetivos (v1)

- Não importar/sincronizar automaticamente regras a partir de um arquivo já existente no
  próprio projeto (ex.: um `CONTRIBUTING.md` ou `CONSTITUTION.md` do projeto rastreado).
  Entrada é sempre explícita do usuário via Sinapse.
- Não validar automaticamente se o código viola alguma regra declarada — isso seria uma
  feature de lint/verificação, bem maior em escopo, e nenhuma regra aqui é estruturada o
  suficiente para isso (é texto livre).
- Não decidir nesta spec se as regras entram no prompt enviado à IA para influenciar a
  seção gerada — ver "Riscos & questões em aberto".

## Riscos & questões em aberto

- **As regras influenciam a seção gerada pela IA, ou são só documentação passiva?** Duas
  leituras razoáveis do pedido original: (a) regras são só uma seção a mais no vault,
  sem efeito sobre o que a IA escreve nas outras seções; (b) regras devem ser injetadas
  no prompt de análise, para que a descrição de arquitetura/módulos gerada pela IA já
  nasça respeitando-as — o que tornaria uma regra alterada um motivo genuíno para
  regenerar também a seção gerada, não só a seção de regras. **(b)** é o que dá valor
  real ao recurso (regra existe pra ser seguida, não só lida), mas manda código do
  usuário para o motor de IA em cada scan mesmo sem mudança de código — precisa decisão
  explícita antes de virar `plan.md`.
- **Conflito na própria seção de regras**: se o usuário editar a seção de regras
  diretamente no vault (Obsidian) em vez de usar `sinapse projects rules`, isso diverge
  do estado em `~/.sinapse/state/projects.json`. Mesma pergunta que o Notion já resolveu
  para a seção gerada (ver `001-sinapse-core/research.md`, "Backend do Notion"): qual
  lado é fonte da verdade quando os dois mudam? Proposta a confirmar em `plan.md`: tratar
  como qualquer outra reconciliação — hash da última seção escrita vs. hash atual decide
  se sobrescreve em silêncio ou propõe.
- **Regras muito longas**: nada limita o tamanho de uma regra ou a quantidade delas hoje;
  se (b) acima for a decisão, isso vira orçamento de tokens do prompt, igual ao resto do
  contexto (`core/gatherContext.ts`).

Ver [`plan.md`](plan.md) para a arquitetura técnica (a escrever depois das perguntas acima
serem respondidas).
