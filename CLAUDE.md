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

- **Google Gemini** — HTTP, API de interações (`/v1beta/interactions`), modelo
  `gemini-3.6-flash`. Manda o WAV inline e recebe `output_text`. BYOK: a chave é do
  usuário, guardada com `safeStorage` (DPAPI) e enviada no cabeçalho `x-goog-api-key`.
  **Nunca na URL** — query string vaza em log de proxy e em relatório de erro.
- **whisper.cpp** — binário local, servidor HTTP em `127.0.0.1:8971`. Fallback
  Vulkan → BLAS → CPU. Buscar os binários: `npm run whisper` (não são versionados).
- **ffmpeg — NÃO usamos.** A conversão webm → WAV 16 kHz mono acontece no renderer,
  com o `decodeAudioData` do Chromium. Ver a seção abaixo.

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
- **O Windows NÃO traz o runtime .NET 8.** Ele traz o .NET Framework 4.x, que é
  outro produto e não executa binário `net8.0`. Um helper `SelfContained=false`
  funciona na máquina de quem desenvolve — o SDK instalou o runtime junto — e não
  sobe na de quem baixa o instalador. O app abre, o ícone aparece na bandeja, e
  nenhum atalho funciona, sem erro na tela. Custo de corrigir: 10,6 MB com
  trimming, não os 60 MB que se supõe.
- **`extraResources` ausente é AVISO, não erro, no electron-builder.** Um recurso
  que sumiu produz um instalador aparentemente normal e sem o arquivo dentro. Por
  isso `npm run check:resources` roda antes de empacotar.
- **Canvas tem tamanho intrínseco 300×150.** Sem regra de CSS explícita ele estoura a
  janela sem erro nenhum no console.

---

## Sem ffmpeg e sem MediaRecorder

O whisper.cpp quer WAV 16 kHz mono. O caminho óbvio seria gravar com o
`MediaRecorder` e converter com ffmpeg — e isso custa dezenas de MB no instalador, um
processo novo a cada ditado, e um arquivo temporário com o áudio da pessoa no disco.

**`new AudioContext({ sampleRate: 16000 })`** faz o Chromium reamostrar a entrada do
microfone para a taxa certa na origem, com o mesmo código nativo que o ffmpeg usaria.
Um `AudioWorklet` entrega os quadros já prontos e o resto é montar 44 bytes de
cabeçalho WAV. Capturar, juntar, empacotar — sem codificar e decodificar no meio.

**O webm foi descartado também porque não se fatia:** o segundo pedaço em diante não
tem cabeçalho e não decodifica sozinho. Uma reunião de 40 minutos viraria um arquivo
único de mais de 100 MB com o texto aparecendo só no fim. PCM cru se corta em qualquer
ponto.

Consequência de arquitetura: o áudio que chega ao `main` **já é WAV**. Não há
conversão em `local-engine.ts`, de propósito.

Três coisas travadas por medição:

- **`assetsInlineLimit: 0` no vite.** O padrão embute recurso menor que 4 kB, e o
  worklet cai nisso. `audioWorklet.addModule()` de uma `data:` URL é BARRADO pelo
  `script-src 'self'` do CSP — e o sintoma é o microfone não gravar nada, sem erro
  visível.
- **O worklet nunca aloca em `process()`.** Ele roda numa thread de tempo real, 128
  vezes por segundo; um `new` ali acorda o coletor de lixo dentro do caminho de áudio
  e o sintoma é estalo na gravação.
- **O nó do worklet não é conectado ao destino.** Conectá-lo tocaria a voz da pessoa
  de volta nos alto-falantes. Um `AudioWorkletNode` roda sem saída conectada.

Duas armadilhas travadas por teste:

- **A escala de 16 bits é diferente para cada lado.** O inteiro com sinal vai de
  -32768 a +32767; multiplicar tudo por 32768 estoura o positivo e o pico vira um
  estalo. Positivo usa `0x7fff`, negativo `0x8000`.
- **Todo campo numérico do WAV é little-endian.** Um `byteRate` errado faz o áudio
  ser lido em velocidade errada, e o whisper transcreve outra coisa sem erro nenhum.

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
| `npm run whisper` | baixa os binários do whisper.cpp para `resources/whisper/` |
| `npm run helper` | publica o `fala-helper.exe` (precisa do .NET 8 SDK) |
| `npm run check:resources` | recusa empacotar se faltar helper, ícone ou whisper |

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
| 5c | Transcrição local funcionando ponta a ponta | ✔ |
| 6a | Captação em PCM cru (sem MediaRecorder, sem webm) | ✔ |
| 6b | Modo reunião: motor, bandeja e persistência | ✔ |
| 6c | Modo reunião: tela, pausa visível e recuperação | ✔ |
| 7 | Motor Gemini: de WebSocket para HTTP em lote | ✔ |
| 8 | Reunião ouvindo os dois lados, com quem falou | ✔ |
| 9 | Estruturação por tópicos e presets por tipo de reunião | ✔ |

Antes dela vieram: núcleo em TypeScript, camada de dados (7 tabelas), contrato de
IPC e janela de Preferências.

### O motor remoto

Ele era `mode: 'streaming'` sobre a Live API por WebSocket. Dois defeitos, os dois
achados conferindo o protocolo contra a documentação em vez de confiar no que estava
escrito:

- **`speechState` não existe na API.** Metade da condição que decidia "a fala acabou"
  comparava um campo fantasma com uma string.
- **O serviço abria e fechava um motor de streaming SEM MANDAR O ÁUDIO.** Escolher o
  Gemini fazia todo ditado voltar vazio — e vazio conta como sucesso, então o ditado
  sumia sem erro e sem cair para o motor local. Nenhum teste exercitava esse caminho,
  e foi por isso que sobreviveu.

A Live API é para CONVERSA em tempo real, e o acesso aqui é em lote: quando o motor é
chamado o áudio já acabou. Pagava-se handshake, gestão de turno e uma instrução de
sistema pedindo ao modelo que ficasse calado — sem usar nada disso. A API de interações
aceita `audio/wav` direto, que é o que o app já produz.

O serviço continua sabendo alimentar um motor de streaming (`pcm16FromWav` + quadros de
4096 amostras), agora corretamente. **Nenhum motor usa esse caminho hoje** — ele deixou
de estar silenciosamente errado, o que é diferente de estar em uso.

**O cabeçalho de leitura do WAV não tem 44 bytes sempre.** Essa é a forma mínima; um
arquivo de outro programa traz blocos extras (`LIST`, `fact`) antes do `data`, e os
blocos são alinhados em 2 — um de tamanho ímpar carrega um byte de preenchimento que
não conta no tamanho declarado. Pular 44 fixos lê metadado como se fosse som.

### Estruturação por tópicos

O **preset é o prompt**. Uma reunião comercial e um feedback pedem coisas opostas do
mesmo texto: uma quer objeção e próximo passo, a outra quer combinado e ponto a
melhorar. Prompt genérico devolve resumo genérico, e resumo genérico ninguém relê.

Quatro vêm de fábrica (comercial, projeto, alinhamento, feedback), todos editáveis. A
marca `builtin` sobrevive à edição — é o que permitiria oferecer "voltar ao original".

**O resumo é ARTEFATO DERIVADO.** Tabela separada, não coluna em `sessions`: a
transcrição crua nunca é tocada nem "melhorada", e é ela que vale se o modelo inventar.
A tela mostra o resumo acima, com a transcrição inteira logo abaixo.

- **`preset_name` é copiado, não é chave estrangeira.** Apagar ou renomear um preset
  não pode invalidar o texto que ele já produziu.
- **Uma linha por sessão: refazer substitui.** Guardar histórico de tentativas seria
  acumular texto de máquina que ninguém relê. O `ON CONFLICT` limpa o `deleted_at`,
  senão apagar e refazer travaria no índice único para sempre.
- **Reunião curta demais é bloqueada ANTES de chamar o modelo.** Gastar cota devolveria
  um resumo mais longo que o original.
- **Resposta vazia não sobrescreve.** Aqui vazio não é silêncio legítimo como no
  ditado: pedimos uma estruturação e não veio nada, e gravar apagaria um resumo bom.
- **O Markdown é mostrado como texto, não renderizado.** Renderizar exigiria
  sanitização — e injetar HTML gerado por IA numa janela com acesso ao bridge é porta
  que não se abre por conveniência.

No prompt, as regras gerais vêm **depois** das instruções do preset: a última palavra é
a que mais pesa, e a que mais importa é a de não inventar. O texto avisa que a
transcrição vem de reconhecimento de voz e tem erro — sem isso o modelo "corrige" nome
próprio mal transcrito e inventa uma pessoa que não estava na reunião.

Transcrição longa é cortada pelo **fim**, com aviso no texto. O começo é onde a pauta e
as pessoas costumam ser ditas.

`askGemini` reaproveita endpoint, cabeçalho de chave e leitura de erro do motor de
transcrição — é a mesma API sem o áudio, e duplicar isso seria como um dos dois ficaria
para trás quando o Google mudasse algo.

### Ouvir os dois lados

O microfone traz só você. O que as outras pessoas dizem sai pelos alto-falantes, e
capturar isso exige o **loopback do sistema**: `getDisplayMedia` no renderer, com o
main autorizando por `setDisplayMediaRequestHandler` e `audio: 'loopback'`. Só funciona
no Windows, que é o único alvo.

Até a sprint 8 o modo reunião gravava **apenas o microfone** — metade da conversa, sem
nada na tela dizendo isso.

- **`audio: 'loopback'`, não `loopbackWithMute`.** A segunda emudeceria a reunião para
  quem está ouvindo.
- **O pedido leva `video: true` porque o Chromium recusa `getDisplayMedia` sem vídeo.**
  A faixa é descartada no renderer assim que chega — manter uma captura de tela viva
  durante quarenta minutos seria absurdo.
- **O cancelamento de eco do microfone é obrigatório aqui.** Sem ele o microfone capta
  os alto-falantes, e a fala das outras pessoas apareceria nas DUAS faixas, duplicada
  no texto final.
- **As faixas ficam separadas, não somadas.** Somar é mais simples e produz um monólogo
  em que ninguém sabe quem assumiu qual pendência — que é justamente o que a
  estruturação por tópicos precisa saber.

O `fullText` monta o **diálogo**: trechos seguidos do mesmo falante viram uma linha
(são fatias de fala contínua), e a quebra acontece quando o falante muda. Sessão de um
falante só não ganha rótulo, senão um ditado longo viraria "Você: …" sem ninguém do
outro lado.

**Se o loopback falhar, a reunião continua com o microfone** e a tela avisa na hora —
o renderer reporta no início, não no primeiro trecho. Esperar o primeiro trecho seriam
vinte segundos, e se o loopback tivesse falhado o aviso nunca chegaria.

Migração 2 acrescentou `speaker` em `session_chunks`, com default `self`: todo trecho
gravado antes dela veio do microfone, porque o áudio do sistema nem era capturado.

### Modo reunião

Uma máquina de sessão só, dois controladores. O que decide para onde o evento vai é
`snapshot.mode`, e nada mais — é isso que garante que ditado curto e reunião nunca
rodem juntos.

`main/meeting-controller.ts` existe separado do de ditado porque as regras são
opostas onde importa:

| | Ditado curto | Reunião |
|---|---|---|
| Áudio | um bloco, no fim | uma fatia a cada 20 s |
| Destino | colado no campo do usuário | linha no banco que cresce |
| `Esc` | descarta | **pausa** |
| Falha | é o resultado inteiro; avisa | são 20 s de 40 min; **segue gravando** |

Quatro decisões com teste e controle negativo:

- **A linha no banco nasce no início, vazia.** Criar só no fim significaria perder a
  reunião inteira numa queda.
- **Reunião sem nenhum trecho é descartada, não fechada.** Começar e encerrar sem
  falar deixaria uma linha vazia que a pessoa teria que apagar à mão.
- **Trecho que termina depois do encerramento é jogado fora.** A transcrição leva
  segundos; gravar tarde escreveria numa sessão já fechada.
- **Trecho que chega durante a pausa não é transcrito.** O renderer pode ter um
  recorte em trânsito quando o Esc chega.

**A pausa SOLTA o microfone.** Mantê-lo aberto acenderia o indicador do Windows
durante uma pausa que pode durar meia hora, e acumularia 64 kB por segundo de áudio
que ninguém usaria. Consequência que a primeira versão errou: como nada é capturado
durante a pausa, um trecho que chega com a reunião pausada é necessariamente áudio de
ANTES — o recorte parcial que o renderer manda ao pausar. Descartá-lo perderia até
vinte segundos de fala de verdade.

**A lista mostra só as encerradas.** Descartar é lógico, como todo model do projeto:
uma reunião sem trecho continua no banco e apareceria como linha vazia. E a sessão que
ficou aberta por uma queda é **fechada no boot** — retomar é impossível, o áudio não
existe mais, e deixá-la aberta manteria o texto já transcrito preservado no banco e
invisível na tela.

`CHUNK_INTERVAL_MS` mora no **contrato**, não no controlador: o renderer precisa dela
para saber quando cortar e o main para dizer ao motor quanto áudio o trecho
representa. Duas cópias divergiriam sem erro em lugar nenhum — só a duração no
histórico ficaria errada.

A reunião começa pela **bandeja**, não por atalho global. É um gesto deliberado, e um
atalho a mais só somaria uma combinação para conflitar com outro programa.

### O servidor local

`main/whisper-lifecycle.ts` sobe o `whisper-server` no boot e o vigia. Três decisões:

- **Sobe no boot, não no primeiro ditado.** Carregar o modelo leva dezenas de segundos,
  e o primeiro ditado é justamente quando a pessoa decide se o app funciona.
- **A vigilância é por ping a cada 30 s, não por evento de saída.** Processo que morre
  é fácil de ver; o caso que dói é o outro — continua vivo e para de responder. O ping
  vê os dois.
- **Espera crescente entre tentativas: 2 s, 10 s, 30 s, 60 s, e desiste.** Cada
  tentativa recarrega 1,6 GB do disco; insistir de 250 em 250 ms travaria a máquina.
  Desistir é o que impede um problema de configuração de se disfarçar de lentidão.

**BLAS vale os 49 MB de `libopenblas.dll`** — medido em 6 inferências por backend na
mesma máquina: mediana 2061 ms contra 2564 ms do CPU puro (19,6% mais rápido), e muito
mais estável (2000–2236 ms contra 2245–3120 ms).

**Não há build Vulkan oficial para Windows.** O slot continua primeiro no
`BACKEND_ORDER` porque `availableBackends` filtra pelo que existe no disco — quem
compilar o seu ganha a preferência sem tocar em código.

---

*Estende `~/.claude/CLAUDE.md`. Não duplicar padrões globais aqui.*
