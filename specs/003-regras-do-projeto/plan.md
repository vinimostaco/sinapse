# Plano técnico: Regras principais por projeto (003)

Implementa [`spec.md`](spec.md) com as duas decisões já confirmadas: regras entram no
prompt de análise (não são só documentação passiva), e uma regra editada direto no vault
segue a mesma reconciliação que o resto da nota.

## Decisão central: regra não é uma região nova, é conteúdo dentro da região existente

A tentação óbvia era tratar "Regras" como uma terceira região delimitada
(`<!-- sinapse:rules:start/end -->`), independente da região `generated`, com seu próprio
par hash/status. Rejeitada: isso duplicaria toda a máquina de estados de
`vault/reconcile.ts` (hoje hardcoded para uma única região `generated` + uma `proposed`) e
o próprio `sinapse review`, que assume um diff por nota, não N diffs independentes por
nota. Seria a mesma classe de erro que a Fase 2 já corrigiu uma vez — duplicar um
mecanismo em vez de generalizar o único que existe (ver `001-sinapse-core/research.md`,
"A revisão de conflito não era do backend, e devia ser").

`analyzeProject.ts` já monta `generatedBody` colando pedaços determinísticos (não
escritos pela IA) ao texto que a IA escreveu — `moduleList` e `droppedNote` são exatamente
isso hoje (linhas 182-202). A seção de regras entra do mesmo jeito: um bloco
determinístico, renderizado a partir de `project.rules`, colado dentro da MESMA região
`generated`. Consequência direta: **zero mudança em `reconcile.ts`, `regions.ts`,
`noteFile.ts` ou `sinapse review`** — hash da região inteira já cobre a seção de regras,
então editar as regras à mão no Obsidian é indistinguível, para o mecanismo já existente,
de editar qualquer outro parágrafo gerado. É exatamente a resposta já confirmada para "o
que acontece se o usuário editar direto no vault": a reconciliação de sempre, porque não
existe um caminho separado para driblar.

## Onde as regras moram

`ProjectRecord` (`src/core/types.ts`) ganha `rules?: string[]` — lista de strings curtas,
opcional para configs antigas continuarem carregando (mesmo padrão de `consented?`).
Fonte da verdade é `~/.sinapse/state/projects.json`, como o resto do registro do
projeto — não o vault. O vault mostra um espelho determinístico; editar esse espelho no
Obsidian não volta a escrever em `projects.json` (ver "Não fechado nesta rodada" abaixo).

## Captura: wizard + comando dedicado

**Onboarding** (`src/cli/App.tsx`): o wizard já tem um `Step` dedicado para consentimento
por projeto (`case "consent"`, antes de `"saving"`). Um novo passo `"rules"` entra logo
depois — por projeto habilitado, captura linhas de texto (`RequiredTextInput`, componente
já existente e reutilizado) até uma linha vazia, igual ao fluxo descrito em `spec.md`.
Pular (Enter direto) é o caminho comum e não deve ter fricção.

**Comando dedicado** (`src/cli/commands/projects.ts`, ao lado de `projectsConsent`/
`projectsRevoke`):
```
projectsRulesList(nameOrPath)               // imprime numerado
projectsRulesAdd(nameOrPath, texto)          // push em project.rules
projectsRulesRemove(nameOrPath, indice)      // splice pelo indice mostrado em list
```
Mesmo padrão de resolução por nome/caminho que `projectsConsent` já usa.

## Injeção no prompt: só o hub, não os módulos

`PROJECT_PROMPT` (`src/core/analyzeProject.ts`) ganha as regras anexadas antes da
invocação, quando `project.rules` não é vazio:
```
${PROJECT_PROMPT}

Regras que este projeto declara e que a descricao deve respeitar:
- <regra 1>
- <regra 2>
```
`MODULE_PROMPT` **não** recebe as regras. Duas razões: custo (uma chamada por módulo —
anexar regras ali multiplica o texto de instrução por `modules.length`, sem ganho
proporcional, já que regras são de nível de arquitetura, não de detalhe de arquivo) e
escopo (a seção de regras já vive no hub, junto com o resto do que é "sobre o projeto
como um todo" — `moduleList`, tecnologias, pontos de entrada). Se no futuro um caso real
pedir regra por módulo, é aditivo; nada aqui impede.

## Gatilho de regeneração quando só a regra muda (sem mudança de código)

Hoje `analyzeProject` decide pular a análise assim (linha 118):
```ts
if (!projectStale && staleModules.length === 0 && (await vault.readNoteRaw(relPath)) !== null) {
  return { kind: "skipped", reason: "unchanged" };
}
```
`projectStale` só olha `sourceHash`. Ganha mais um termo: `index.rulesHash !==
rulesHash`, onde `rulesHash = sha256(project.rules.join("\n"))` (string vazia quando não
há regras, hash estável). `ProjectIndex` (`core/projectIndex.ts`) ganha o campo
`rulesHash`, ao lado de `sourceHash`/`modules` — mesma categoria de dado (cache local
descartável, reconstruível: na pior hipótese um `rulesHash` desatualizado só causa uma
regeneração extra no próximo scan, nunca perda de dado, coerente com o que
`001-sinapse-core/plan.md` já documenta sobre esse cache).

Importante: isso só invalida o **hub**, nunca os módulos — `staleModules` continua
calculado só a partir do fingerprint de cada módulo, sem tocar em `rulesHash`. Regra
mudou não é "código mudou", é "o que o hub deve dizer sobre o código mudou".

## Renderização da seção

Novo helper em `vault/templates.ts` (ou inline em `analyzeProject.ts`, ao lado de
`moduleList`/`droppedNote` — decisão de implementação, não de arquitetura):
```
### Regras do projeto

- <regra 1>
- <regra 2>
```
Omitida inteiramente (nem o heading) quando `project.rules` é vazio ou ausente — uma
seção vazia "Regras do projeto" seria ruído em todo projeto que não declarou nada, que é
o caso comum.

## Não fechado nesta rodada (documentado, não escondido)

- **Regra editada no vault não volta para `projects.json`.** A decisão confirmada foi só
  sobre *reconciliação* (não perder a edição, propor em vez de sobrescrever) — não sobre
  *sincronizar de volta*. Uma edição feita direto no Obsidian fica presa ali: enquanto
  ela sobreviver como está (hash bate), a nota permanece `current`; no dia em que
  `rulesHash` do config mudar de novo (qualquer add/remove via CLI) e a região for
  regerada, a edição feita só no vault vira a base comparada — ela ainda é respeitada
  (propõe em vez de sobrescrever, porque o hash não bate com o que a IA geraria), mas
  `sinapse projects rules list` nunca vai refletir o que só existe no Obsidian. Registrar
  isso explicitamente evita a suposição errada de que os dois lados ficam sincronizados
  nos dois sentidos — só ficam no sentido config → vault, com proteção contra
  sobrescrita, não sincronização bidirecional.
- **Limite de tamanho/quantidade de regras.** Não há cap. Como só o hub recebe as regras
  (uma vez por scan, não por módulo), o custo de um exagero é limitado se comparado ao
  contexto do projeto inteiro — mas nada impede hoje um usuário de colar um parágrafo
  gigante como "regra única". Fica como ajuste de UX futuro (ex.: aviso acima de N
  caracteres), não bloqueador.
