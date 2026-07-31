# Product

## Register

product

## Users

Quem escreve muito no Windows e digita mais devagar do que pensa: desenvolvedores,
redatores, gente de suporte e de vendas. O contexto é sempre o mesmo — as mãos já
estão no teclado, dentro de outro aplicativo (VS Code, Chrome, Slack, Word, WhatsApp
Web), no meio de uma frase. O trabalho a ser feito não é "usar o Fala.AI": é terminar
o parágrafo. O Fala.AI é o caminho, nunca o destino.

Consequência de projeto: **toda tela do Fala.AI é uma interrupção**. A pílula
interrompe o app onde a pessoa está; as Preferências interrompem o trabalho. As duas
são medidas pelo tempo até sumir, não pelo tempo de permanência.

## Product Purpose

Transformar fala em texto no campo onde o cursor já está, rápido o bastante para não
quebrar o raciocínio. Dois motores: local (o áudio nunca sai da máquina) e em nuvem
(mais rápido, o áudio sai). A escolha é do usuário e precisa estar legível na hora de
escolher, não em letra miúda depois.

Sucesso: a pessoa dita, o texto aparece certo, e ela não olha para o Fala.AI nenhuma
vez durante o processo.

## Brand Personality

**Presença mínima.** Aparece, ouve, some. A confirmação de que funcionou é o texto
surgindo no campo — não um aviso, não um número, não uma etiqueta de motor.

Voz: direta, em português, sem entusiasmo de produto. "Chave salva" e não "Tudo
pronto! 🎉". Quando algo falha, diz o que aconteceu e o que foi preservado.

Três palavras: **discreto, exato, honesto**.

## Anti-references

- **A pílula preta arredondada com equalizador.** É o que Wispr Flow, Superwhisper e o
  Dita Aí fazem, e o Dita Aí clonou a paleta do Wispr explicitamente. Um retângulo
  arredondado escuro flutuando no canto não é design, é a forma padrão da categoria.
- **Near-black neutro de croma zero** como identidade. É a paleta de toda ferramenta
  de dev de 2024–2026. Sem cor própria, o produto não tem rosto.
- **Dark mode por reflexo.** "É ferramenta técnica, então é escuro" é a primeira
  resposta do treino, não uma decisão. O app vive por cima do Word e do Chrome, que
  são claros, num Windows que vem claro de fábrica.
- **Jargão visual de IA**: gradiente roxo, faísca, partícula, brilho pulsante,
  `background-clip: text`. O produto transcreve voz. Não é um chatbot.
- **Números na cara do usuário durante a fala.** Latência, nível de sinal em dB,
  contador de palavras ao vivo. Nada disso ajuda quem está falando; tudo isso rouba
  o olho de volta para a ferramenta.

## Design Principles

1. **O sinal não pode assumir o fundo.** A pílula desenha por cima de aplicativo
   claro e escuro sem saber qual. Toda cor que aparece ali é escolhida para
   sobreviver nos dois extremos, e isso é verificado por cálculo de contraste, não
   por olhar.
2. **Silêncio é estado válido.** Nenhuma superfície fala quando não tem o que dizer.
   Um app que precisa avisar que está funcionando não está funcionando.
3. **A privacidade é rótulo de primeira classe.** Todo motor declara se o áudio sai
   da máquina, e a interface mostra isso antes da escolha — nunca depois, nunca
   menor que o resto.
4. **Reformatação só quando pedida.** O sistema não adivinha lista, não adivinha
   parágrafo, não corrige o que não foi mandado corrigir. Depois de colado no campo
   do usuário, não existe desfazer.
5. **Errar deve custar pouco.** Cancelar um ditado curto é uma tecla. Cancelar uma
   reunião de quarenta minutos exige um caminho explícito. A gravidade do gesto
   acompanha a gravidade da perda.

## Accessibility & Inclusion

- **WCAG 2.2 nível AA.** Texto corrido ≥ 4,5:1; objeto gráfico e borda de controle
  ≥ 3:1. Verificado por cálculo no repositório, não estimado a olho.
- **`prefers-reduced-motion`** com alternativa real em toda animação — corte seco ou
  fade, nunca só reduzir a duração.
- **Foco de teclado sempre visível.** O app já é usado sem tirar as mãos do teclado;
  remover contorno de foco aqui é pior que na web.
- **Cor nunca é o único portador de significado.** Estado de erro carrega texto além
  do tom; a barra de cota carrega número além do preenchimento.
- **Tema segue o sistema operacional**, com paridade real entre claro e escuro — não
  um tema principal e outro tolerado.
