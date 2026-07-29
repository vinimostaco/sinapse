# Constituição do Sinapse

Princípios não-negociáveis. Qualquer spec ou plano futuro (`002-...`, `003-...`) deve
respeitar estes pontos; se um deles precisar mudar, a mudança tem que ser explícita e
justificada aqui, não silenciosamente contornada em uma fase posterior.

1. **O vault é a fonte da verdade.** O Sinapse nunca é a única cópia dos dados sobre um
   projeto. Se o vault for perdido, o pior cenário é ter que re-escanear o código — não
   perder conhecimento que só existia dentro do Sinapse.

2. **Sinapse não gerencia sincronização.** Ele lê e escreve arquivos `.md` num caminho de
   vault configurado pelo usuário. Se esse caminho está dentro de uma pasta sincronizada
   por iCloud, Syncthing, Obsidian Sync ou um NAS, isso é responsabilidade de fora do
   Sinapse. Nenhuma lógica de sync é implementada dentro do produto.

3. **Nenhuma API key embutida.** O Sinapse não traz um motor de IA próprio nem cobra por
   chamadas de modelo. Toda análise é feita através de um motor que o usuário já tem
   instalado/configurado na própria máquina (CLI de IA ou, como fallback, uma API key que
   o próprio usuário fornece via variável de ambiente).

4. **Edição manual do usuário nunca é sobrescrita silenciosamente.** Se uma nota gerada
   foi editada à mão e o código-fonte mudou depois, o Sinapse propõe uma atualização —
   nunca substitui o conteúdo editado sem o usuário revisar e aceitar.

5. **Nenhuma interpolação de shell.** Toda invocação de processo externo (CLI de IA,
   ferramentas de sistema) usa array de argumentos, nunca concatenação de string. Código-
   fonte do usuário e saída de motores de IA são tratados como texto não confiável.

6. **Escaneamento "qualquer projeto da máquina" é sempre limitado.** Por padrão, o Sinapse
   nunca varre o disco inteiro. As raízes de busca são configuráveis e confirmadas
   explicitamente pelo usuário durante o onboarding — guardrail de privacidade e
   performance.

Ver [`specs/001-sinapse-core/spec.md`](001-sinapse-core/spec.md) para o produto e
[`specs/001-sinapse-core/plan.md`](001-sinapse-core/plan.md) para a arquitetura técnica
que implementa esses princípios.
