**⚠️ Instrução inicial pro Claude Code:**
Leia primeiro `~/.claude/context/README.md` (o roteador) e
`~/.claude/context/core/00-principios.md` (base inegociável).
Este arquivo *estende* aquele contexto. Onde houver conflito, o que está aqui manda.

## Roteamento para ESTE projeto

O roteador global assume SaaS web (NestJS + Next.js + Prisma). **Fala.AI é aplicativo
desktop local.** Seis arquivos do contexto global — 942 das 1.249 linhas, 65% do total —
descrevem camadas que não existem aqui. Carregá-los é gastar contexto para ler sobre
coisa que o projeto não tem.

| Vou fazer... | Carregue |
|---|---|
| Qualquer coisa (base) | `core/00-principios.md` |
| Ajustar tom/formato | `core/01-comunicacao.md` |
| Nomear arquivo, classe, tipo, branch | `core/03-naming.md` |
| Code review / decidir se aceito código | `llm/anti-patterns.md` |
| Regra de negócio, pipeline de texto, sessão | **este arquivo** + `src/core/` |
| Persistência, migração, repositório | **este arquivo** + `src/data/` |
| Interface (sinal ou Preferências) | [DESIGN.md](DESIGN.md) + [PRODUCT.md](PRODUCT.md) |

### Não carregue neste projeto

`backend/nestjs.md` · `backend/templates.md` · `frontend/nextjs.md` ·
`frontend/templates.md` · `database/prisma.md` · `database/templates.md`

Não é que sejam ruins — é que descrevem NestJS, Next.js App Router e Prisma, e nenhum
dos três existe aqui. O porquê de cada ausência está na tabela de divergências abaixo.
`core/02-stack.md` também não vale como stack: a tabela de divergências o substitui.

---

## Projeto

- **Nome:** Fala.AI
- **Propósito:** Ditado por voz no Windows. Transforma fala em texto no campo onde o
  cursor já está, com dois tipos de motor: local (áudio nunca sai da máquina) e em
  nuvem (mais rápido, áudio sai). Para quem escreve muito e digita mais devagar do que
  pensa.
- **Status atual:** Em construção.
  **Prontos e testados** (299 testes): núcleo de texto (dobra, comandos de voz,
  vocabulário, pipeline), registro de motores, cota, métricas, máquina de sessão,
  schema com migrações e **a camada de dados inteira** — as 7 tabelas têm repositório.
  Frontend do sinal de gravação pronto.
  **Falta:** contrato de IPC, janela de Preferências, adaptadores de motor (local e
  Gemini) sobre o registro, e a camada Electron (janelas, bandeja, ciclo de vida).

Contexto estratégico e visual mora em [PRODUCT.md](PRODUCT.md) e [DESIGN.md](DESIGN.md).
Não duplicar aqui.

---

## Stack — divergências do default

> O default global é NestJS + Next.js 15 + Prisma + PostgreSQL + Docker, para SaaS web
> multi-usuário. **Fala.AI é aplicativo desktop local, mono-usuário.** As divergências
> abaixo não são preferência: são ausência de camada.

| Camada | Default global | Aqui | Por quê |
|---|---|---|---|
| Backend | NestJS (`*-api`) | **Processo main do Electron** | Não existe servidor. Nada atende HTTP |
| Frontend | Next.js 15 App Router | **React 18 + Vite** (renderer) | SPA local. Sem SSR, sem Server Component, sem rota por arquivo |
| Banco | PostgreSQL 16 + Prisma | **SQLite via `node:sqlite`**, migrações numeradas | Exigir o usuário subir um servidor de banco para ditar texto é absurdo |
| Transporte | REST `/api/v1/` + envelope `{data, meta}` | **IPC do Electron** via `contextBridge` tipado | Sem HTTP. É chamada de função entre processos |
| Auth | JWT + refresh + RBAC + `tenantId` | **Nenhuma** | Um usuário, uma máquina, sem login |
| Filas | BullMQ + Redis | **Processo filho** (`whisper-server`) | Sem infra de fila; o trabalho pesado já é um binário separado |
| Testes | Jest + supertest | **Vitest** | Runner nativo do Vite/Electron; supertest não se aplica sem HTTP |
| Entrega | Docker + Nginx + GitHub Actions deploy | **electron-builder NSIS** | O artefato é um instalador, não um container |
| Validação | class-validator (back) + Zod (front) | **Zod nos dois lados** | Sem decorator do Nest; Zod roda igual no main e no renderer |

### O que se mantém do global, sem exceção

TypeScript end-to-end · zero `any` · **código e naming em inglês** · arquivos
`kebab-case` · **named export, nunca `export default` em componente** · zero
`console.log` · soft delete + timestamps em todo model · paginação com teto ·
loading/erro/empty em toda ação assíncrona · componentes de ~150 linhas ·
`cursor-pointer` + estado visual em todo clicável · lockfile commitado ·
Conventional Commits · uma tarefa por vez.

---

## Arquitetura específica

Equivalência com a separação de camadas do global — mesma disciplina, sem HTTP:

```
core/         ← lógica pura. Sem Electron, sem fs, sem rede. = "service"
  text/         pipeline de pós-processamento (comandos de voz, vocabulário)
  engines/      registro de motores + cota
  session.ts    máquina de estado do ditado
data/         ← persistência. SQLite + migrações. = "repository"
platform/     ← adaptadores de SO (helper de teclado, colagem, binários)
main/         ← Electron: janelas, tray, IPC. = "controller" (fino, só delega)
renderer/     ← React. Nunca fala com data/ direto; só por IPC
```

**Regra de fronteira (mesma intenção do `check:boundaries` global):**
`core/` não importa de `data/`, `platform/`, `main/` nem `electron`. É o que permite
testar o núcleo inteiro sem Electron e o que deixaria a fundação trocável.

### Processos

| Processo | Papel |
|---|---|
| main (Node) | Janelas, IPC, banco, motores, ciclo de vida |
| renderer (Chromium) | Duas superfícies: sinal de gravação e Preferências |
| `fala-helper.exe` (C#) | Hook global de teclado + colagem. Contrato: uma linha JSON por evento no stdout |
| `whisper-server` | Inferência local. Processo filho HTTP em `127.0.0.1` |

---

## Regras de negócio chave

1. **Reformatação só quando pedida.** Nada de detectar lista sozinho. Depois de colado
   no campo do usuário não existe desfazer.
2. **Esc não é o mesmo nos dois modos.** Ditado curto: descarta. Modo longo (reunião):
   **pausa**. A gravidade do gesto acompanha a gravidade da perda.
3. **Todo motor declara `leavesMachine`.** Campo obrigatório, sem default. A etiqueta
   de privacidade da tela sai dele — default errado ali é mentira na interface.
4. **Cota é estimativa local** e o texto na tela precisa dizer isso. Quem decide o
   limite real é o provedor.
5. **Vocabulário atua em dois pontos:** enviesa o motor local (prompt inicial, teto de
   ~224 tokens) e corrige o texto depois. O segundo é o único que funciona para motores
   remotos.

---

## Integrações

- **Google Gemini Live** — WebSocket `bidiGenerateContent`, transcrição em tempo real.
  BYOK: a chave é do usuário, guardada com `safeStorage` (DPAPI).
- **whisper.cpp** — binário local, servidor HTTP. Fallback Vulkan → BLAS → CPU.
- **ffmpeg** — conversão webm → wav 16kHz mono.

---

## Particularidades / pegadinhas

> O que já custou caro descobrir. Não reaprender.

- **Botões da janela do sinal usam `onMouseUp`, NUNCA `onClick`.** A janela é
  `focusable: false` → `WS_EX_NOACTIVATE` → o Chromium responde
  `MA_NOACTIVATEANDEAT` ao `WM_MOUSEACTIVATE` e **descarta o mouse-down**. Um `click`
  do DOM exige down e up; sem o down o evento nunca se forma e o botão fica inerte.
- **Windows 11 pinta um fundo opaco atrás de janela sem moldura.** Exige
  `backgroundColor: '#00000000'` **e** `roundedCorners: false`.
- **Callback do hook de teclado tem ~300ms (LowLevelHooksTimeout).** Estourar faz o
  Windows desregistrar o hook em silêncio. O helper C# escreve numa
  `BlockingCollection` e uma thread separada faz o I/O.
- **Todo `spawn`/`execFile` precisa de `windowsHide: true`.** Sem isso o usuário ganha
  janela de prompt de comando. Ignorado no macOS, então não custa nada.
- **Glossário na `systemInstruction` do Gemini não faz nada.** Medido: saída idêntica
  palavra por palavra. A transcrição de entrada passa por um caminho de ASR que ignora
  a instrução do modelo. Corrigir depois, no pipeline, é o único ponto que funciona.
- **`\b` de regex não serve para português.** É definido sobre `[A-Za-z0-9_]`, então
  enxerga borda dentro de "seção". Usar classes Unicode `\p{L}\p{N}`.
- **Canvas tem tamanho intrínseco 300×150.** Sem regra de CSS explícita ele estoura a
  janela sem erro nenhum no console.

---

## Sem módulo nativo

O banco usa **`node:sqlite`**, que faz parte da plataforma no Node 24 — a versão que
o Electron 43 embute. Isso elimina o `better-sqlite3` e, com ele:

- o `electron-rebuild` e o passo de postinstall que recompila o binding a cada troca
  de versão do Electron;
- a classe de erro `NODE_MODULE_VERSION x, esperado y`, que só aparece depois de
  empacotar.

Efeito colateral bom: a suíte já usava `node:sqlite`. Teste e produção exercitam o
**mesmo driver** — comportamento que passa aqui não diverge lá por causa do binding.

## Empacotamento

`esbuild` para main e preload, `vite` para o renderer, `electron-builder` NSIS para o
instalador. **Não usamos `electron-vite`**: ele só aceita vite ≤7 e o vitest desta
suíte traz o vite 8; rebaixar o vitest devolveria as vulnerabilidades que motivaram a
subida.

| Comando | O que faz |
|---|---|
| `npm run build` | esbuild + vite, saída em `out/` |
| `npm run pack:win` | empacota sem instalador (`dist/win-unpacked/`) |
| `npm run build:win` | `verify` + build + instalador NSIS em `dist/` |
| `npm run icons` | regera `resources/*.ico` (precisa de Python com Pillow) |

Três coisas que não dão erro quando quebram:

- **`out/package.json` com `{"type":"commonjs"}`.** O `package.json` do app diz
  `"type": "module"`, mas o main usa `__dirname` e o preload é carregado como CJS. O
  Node resolve o tipo pelo `package.json` mais próximo, e para tudo em `out/` esse
  passa a ser aquele. Sem ele o app morre em `__dirname is not defined` já dentro do
  instalador. O `build-main.mjs` se recusa a escrever esse arquivo na raiz do app —
  já sobrescreveu o `package.json` de verdade uma vez.
- **`base: './'` no vite.** Empacotado, o HTML é carregado por `file://` de dentro do
  asar; com o `/` absoluto do padrão a janela abre em branco, sem erro.
- **`vitest.config.ts` separado.** Sem ele o vitest herda o `vite.config.ts`, cuja
  `root` é `src/renderer`, e a suíte inteira deixa de ser encontrada.

**Instalação por usuário** (`perMachine: false`), não em `Program Files`. Não é só
para evitar o UAC: por UIPI um processo elevado e um comum não trocam entrada, e o
Fala.AI vive de mandar `Ctrl+V` para a janela de outro programa.

**Não há assinatura de código.** O SmartScreen vai avisar na primeira execução.

## Sprints

| # | Escopo | Estado |
|---|---|---|
| 1 | Orquestração de transcrição | ✔ |
| 2 | Adaptadores de motor (local, Gemini) | ✔ |
| 3 | Ciclo de vida dos binários | ✔ |
| 4 | Camada Electron | ✔ |
| 5a | Cofre de credenciais, helper C#, colagem | ✔ |
| 5b | Empacotamento (esbuild + vite + NSIS) e primeira execução | ✔ |

Antes dela vieram: núcleo em TypeScript, camada de dados (7 tabelas), contrato de
IPC e janela de Preferências.

### O que ainda falta para transcrever de verdade

O app **instala e abre**, mas ainda não transcreve: `platform/whisper-server.ts` está
escrito e testado e **não está ligado no `main`**, e os binários do whisper.cpp não
estão no disco. O `electron-builder.yml` já reserva o lugar deles
(`resources/whisper/`) e a ausência não quebra o build.

Ordem sugerida: baixar os binários → ligar o ciclo de vida do servidor no `main` →
converter webm para wav 16 kHz com ffmpeg antes de mandar ao motor.

---

*Estende `~/.claude/CLAUDE.md`. Não duplicar padrões globais aqui.*
