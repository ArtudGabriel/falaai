# Design

## Theme

Claro e escuro com **paridade real**, seguindo o tema do sistema operacional. O padrão
de fábrica é o claro.

A cena que decide isso: alguém num desktop Windows, meio da manhã, escrevendo dentro
do Chrome ou do Word — que são brancos — num sistema que vem claro de fábrica. Escolher
escuro aqui seria o reflexo "ferramenta técnica é preta", não uma decisão sobre onde o
produto vive.

O tema escuro é **tingido de cobalto** (croma 0.012 no fundo), não cinza de croma zero.
O cinza neutro near-black é exatamente a paleta anti-referência.

## Color

Estratégia: **restrained** — neutros tingidos e uma cor de marca. A marca aparece no
sinal de gravação, no estado ativo e no foco; nunca como decoração.

Ancoragem em OKLCH, hue 245 (cobalto). Todos os pares abaixo foram **calculados**, não
estimados.

### Claro

| Token | OKLCH | Hex | Contraste |
|---|---|---|---|
| `--bg` | `oklch(1 0 0)` | `#ffffff` | — |
| `--surface` | `oklch(0.975 0.005 245)` | `#f4f7fa` | — |
| `--ink` | `oklch(0.230 0.020 245)` | `#151e26` | 16.86:1 no bg |
| `--muted` | `oklch(0.500 0.020 245)` | `#5a656e` | 5.96:1 no bg |
| `--divisor` | `oklch(0.895 0.010 245)` | `#d7dde3` | decorativo |
| `--borda-controle` | `oklch(0.620 0.020 245)` | `#7d8892` | 3.62:1 no bg |
| `--marca` | `oklch(0.580 0.130 245)` | `#2580c1` | 4.25:1 gráfico |
| `--marca-texto` | `oklch(0.450 0.130 245)` | `#005998` | 7.29:1 no bg |
| `--foco` | `oklch(0.550 0.150 245)` | `#0077c2` | 4.75:1 no bg |
| `--alerta` | `oklch(0.520 0.150 28)` | `#af3d34` | 5.93:1 no bg |
| `--ok` | `oklch(0.520 0.110 150)` | `#317a45` | 5.25:1 no bg |

### Escuro

| Token | OKLCH | Hex | Contraste |
|---|---|---|---|
| `--bg` | `oklch(0.175 0.012 245)` | `#0c1115` | — |
| `--surface` | `oklch(0.225 0.014 245)` | `#161d22` | — |
| `--ink` | `oklch(0.960 0.005 245)` | `#eff2f5` | 16.89:1 no bg |
| `--muted` | `oklch(0.720 0.020 245)` | `#9ba6b1` | 7.67:1 no bg |
| `--divisor` | `oklch(0.330 0.018 245)` | `#2e373e` | decorativo |
| `--borda-controle` | `oklch(0.520 0.022 245)` | `#5f6b75` | 3.48:1 no bg |
| `--marca` | `oklch(0.700 0.130 245)` | `#4fa6e9` | 7.20:1 no bg |
| `--marca-texto` | `oklch(0.760 0.120 245)` | `#6bb9f8` | 8.96:1 no bg |
| `--foco` | `oklch(0.720 0.140 245)` | `#4dacf6` | 7.72:1 no bg |
| `--alerta` | `oklch(0.720 0.130 28)` | `#eb8376` | 7.27:1 no bg |
| `--ok` | `oklch(0.760 0.120 150)` | `#76c788` | 9.30:1 no bg |

### O sinal da gravação é a exceção

A pílula desenha por cima de aplicativo de terceiro e **não sabe qual é o fundo**. Por
isso o sinal usa um valor FIXO nos dois temas — `#2580c1` — escolhido por varredura da
rampa como o único ponto que sobrevive em ambos os extremos:

```
4.25:1  sobre branco  (Word, Chrome)
3.83:1  sobre #f3f3f3 (cinza do Windows 11)
3.92:1  sobre #1e1e1e (editor escuro)
4.94:1  sobre preto
```

Todos acima do mínimo de 3:1 para objeto gráfico. É por isso que o sinal dispensa
halo, contorno ou fundo — ele não precisa de container para ser visto.

## Typography

Uma família em vários pesos, mais uma monoespaçada no eixo de contraste.

- **Inter** — interface. Escolhida por render em tamanho pequeno no Windows, não por
  estilo. Pesos 400 / 500 / 600. Sem 700: em UI densa o semibold já é o topo.
- **JetBrains Mono** — só onde o caractere é dado: tecla de atalho, contagem de cota,
  horário no histórico. Nunca em texto corrido.

Escala: 11 / 12 / 13 / 15 / 20 / 26px. Corpo em 13px com `line-height: 1.55`.
Comprimento de linha máximo 68ch.

Sem eyebrow em caixa alta espaçada acima de seção — é o andaime de IA saturado.
Hierarquia por peso e tamanho.

## Layout

- Preferências: 880×640, sidebar de 200px + conteúdo.
- Linhas de configuração são **linhas com divisória**, não cards. Card por card
  empilhado é a resposta preguiçosa; aqui a lista já tem estrutura.
- Espaçamento: 4 / 8 / 12 / 16 / 24 / 32 / 48.
- Raio: 8px em controle, 12px em agrupamento. Nada de 999px fora de estado ligado.

### Escala de z-index semântica

`--z-conteudo: 0` · `--z-sticky: 10` · `--z-popover: 20` · `--z-modal: 30` ·
`--z-aviso: 40`. Sem 999.

## Motion

Curva única: `cubic-bezier(0.16, 1, 0.3, 1)` (expo-out). Sem bounce, sem elastic.

| Gesto | Duração |
|---|---|
| Estado de controle (hover, ativo) | 120ms |
| Entrada/saída da pílula | 180ms |
| Troca de seção | 200ms |

A onda do sinal é a única animação contínua, e ela é **dado**, não enfeite: a amplitude
é o microfone. Em silêncio ela é uma linha reta — o que é a informação correta.

`prefers-reduced-motion: reduce` troca toda transição por corte seco, e a onda vira uma
barra de nível estática que atualiza a cada 200ms em vez de a cada frame.

## Components

### O sinal de gravação (substitui a pílula)

**Não tem container.** Sem retângulo arredondado, sem fundo, sem borda. O que aparece
na tela é uma linha de 2px em `#2580c1` que se deforma com a voz — reta no silêncio,
ondulada na fala. É o mínimo que comunica "estou ouvindo".

Isso é a divergência deliberada da categoria: Wispr Flow, Superwhisper e Dita Aí
desenham a mesma pílula preta arredondada com equalizador dentro.

Controles (cancelar / concluir) **só aparecem no hover**, flanqueando a linha. Em
repouso não há nada além do sinal.

> Restrição de plataforma que não pode ser perdida: a janela é `focusable: false`, o
> que no Windows vira `WS_EX_NOACTIVATE`. O Chromium responde `MA_NOACTIVATEANDEAT` ao
> `WM_MOUSEACTIVATE` e **descarta o mouse-down**. Logo os controles reagem a
> `onMouseUp`, nunca a `onClick` — um `click` do DOM exige down e up, e o down nunca
> chega. `mouseenter`/`mousemove` chegam normalmente, então o hover funciona.

### Foco

Anel de 2px em `--foco` com offset de 2px. Nunca removido.

## Anti-patterns barrados neste projeto

- Borda lateral colorida como acento
- `background-clip: text` com gradiente
- Glassmorphism decorativo
- Grade de cards idênticos
- Eyebrow em caixa alta acima de cada seção
- Marcador numerado (01 / 02 / 03) como andaime
- Cor como único portador de significado
