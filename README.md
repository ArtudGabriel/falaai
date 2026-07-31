<div align="center">

# Fala.AI

**Fale. O texto aparece onde você está escrevendo.**

Aperte um atalho, fale, e o que você disse vira texto no campo onde o cursor já
está — no Word, no navegador, no WhatsApp, em qualquer lugar.

### [⬇️ Baixar para Windows](https://github.com/ArtudGabriel/falaai/releases/latest/download/Fala.AI-Setup-0.1.0.exe)

Windows 10 ou 11 · não precisa instalar mais nada

</div>

---

## Como começar

**1. Baixe e abra o instalador** pelo botão acima.

> O Windows vai mostrar um aviso azul dizendo *"O Windows protegeu o
> computador"*. Isso acontece com todo programa novo que ainda não pagou por um
> certificado — não é vírus. Clique em **Mais informações** e depois em
> **Executar assim mesmo**.

**2. Na primeira vez, o Fala.AI baixa 1,6 GB.** É o arquivo que reconhece a sua
voz dentro do seu computador. Leva alguns minutos e acontece uma vez só. Você
pode continuar usando o computador enquanto isso.

**3. Clique onde quer escrever e aperte `Ctrl + Shift + Espaço`.** Fale. Aperte
de novo para terminar. O texto aparece.

Para descartar no meio, aperte `Esc`.

---

## O que ele faz

- **Funciona sem internet.** A transcrição acontece no seu computador — o áudio
  não é enviado para lugar nenhum.
- **Escreve onde você está.** Não é uma janela para copiar e colar depois: o
  texto vai direto para o campo onde o cursor estava.
- **Aprende suas palavras.** Nomes, termos técnicos e siglas que o computador
  erra podem ser cadastrados nas Preferências.
- **Comandos de voz.** Dizer "vírgula", "ponto final" ou "nova linha" faz o que
  se espera, em vez de escrever a palavra.

O Fala.AI vive no ícone ao lado do relógio. Clique nele para abrir as
Preferências, ver o histórico do que você ditou ou trocar o atalho.

---

## Perguntas rápidas

**Preciso pagar?** Não.

**Meu áudio vai para algum servidor?** Não, no modo padrão. A transcrição roda
no seu computador. Existe a opção de usar o Google Gemini, que é mais rápido —
mas aí o áudio sai da máquina, e a tela avisa isso claramente antes.

**Por que o download é tão grande?** Porque o reconhecimento de voz roda offline.
Programas que enviam o áudio para a internet não precisam baixar nada — e mandam
tudo que você fala para fora.

**Funciona no Mac?** Ainda não.

---

<details>
<summary>Para quem quiser compilar o projeto</summary>

Precisa de Node 22+, .NET 8 SDK e Python com Pillow.

```bash
cd app
npm install
npm run helper     # compila o fala-helper.exe (C#)
npm run icons      # gera os ícones
npm run whisper    # baixa os binários do whisper.cpp
npm run build:win  # verifica, compila e gera o instalador em dist/
```

`npm run verify` roda typecheck, checagem de fronteiras entre camadas e a suíte
de testes. A arquitetura e as decisões estão documentadas em
[CLAUDE.md](CLAUDE.md), [PRODUCT.md](PRODUCT.md) e [DESIGN.md](DESIGN.md).

</details>

---

Fala.AI é software proprietário — ver [LICENSE](LICENSE).
Componentes de terceiros e seus avisos em
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
