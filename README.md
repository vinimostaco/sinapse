# Sinapse

Um cérebro persistente para IAs de código: um processo em background que entende os
projetos da sua máquina e mantém um vault do Obsidian como fonte da verdade sobre cada
codebase, atualizado conforme o código muda.

## Uso

```bash
bun install
bun run dev          # roda o onboarding direto do TypeScript
bun run build        # gera o binario autocontido em ./dist/sinapse (para o host atual)
bun run build:all    # cross-compile para linux-x64, darwin-x64/arm64 e windows-x64
bun run typecheck    # checagem de tipos (tsc --noEmit)

./dist/sinapse                 # onboarding interativo
./dist/sinapse scan            # escaneia os projetos agora
./dist/sinapse review          # revisa notas em conflito
./dist/sinapse dashboard       # painel ao vivo do daemon

./dist/sinapse daemon start    # roda em background observando os projetos
./dist/sinapse daemon status   # estado, fila e projetos observados
./dist/sinapse daemon stop
./dist/sinapse daemon install  # servico do SO (systemd --user no Linux, launchd no macOS; opcional)
```

O build produz um executável único que não exige Node instalado na máquina.

## Documentação

Veja:

- [`specs/constitution.md`](specs/constitution.md) — princípios não-negociáveis do projeto.
- [`specs/001-sinapse-core/spec.md`](specs/001-sinapse-core/spec.md) — o quê e por quê.
- [`specs/001-sinapse-core/plan.md`](specs/001-sinapse-core/plan.md) — arquitetura técnica.
- [`specs/001-sinapse-core/research.md`](specs/001-sinapse-core/research.md) — decisões e
  alternativas descartadas.
- [`specs/002-fase-3-restante/spec.md`](specs/002-fase-3-restante/spec.md) — backend
  Logseq, `launchd` no macOS e distribuição multiplataforma.
- [`specs/003-regras-do-projeto/spec.md`](specs/003-regras-do-projeto/spec.md) — regras
  principais por projeto, definidas pelo usuário e respeitadas pela IA.
