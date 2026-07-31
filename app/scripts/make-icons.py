# Gera os ícones do aplicativo e da bandeja.
#
# É código e não um .ico versionado de propósito: a marca do Fala.AI é a onda, e
# a onda é matemática. Um binário no repositório vira algo que ninguém sabe mais
# como refazer quando a cor mudar.
#
# Uso:  python scripts/make-icons.py
# Saída: resources/icon.ico  (instalador e janela)
#        resources/tray.ico  (bandeja)

from PIL import Image, ImageDraw
import math
import os

MARCA = (0x25, 0x80, 0xC1, 255)   # --marca, o mesmo #2580c1 do sinal
BRANCO = (0xFF, 0xFF, 0xFF, 255)

# O Windows escolhe o tamanho conforme o DPI e o contexto (barra de tarefas,
# Alt+Tab, painel de controle). Faltar um tamanho faz ele reduzir o maior por
# conta própria, e o resultado embaralha traço fino.
TAMANHOS_APP = [256, 128, 64, 48, 32, 24, 16]
TAMANHOS_BANDEJA = [32, 24, 20, 16]


def onda(draw, cx, cy, largura, altura, cor, espessura):
    """A mesma forma do sinal: uma senoide com envelope que zera nas pontas."""
    pontos = []
    n = 96
    for i in range(n):
        t = i / (n - 1)
        envelope = math.sin(math.pi * t)
        y = cy - math.sin(t * math.pi * 4) * (altura / 2) * envelope
        pontos.append((cx - largura / 2 + t * largura, y))
    draw.line(pontos, fill=cor, width=espessura, joint='curve')


def quadro(tamanho, fundo, cor_onda):
    # Desenha 8x e reduz: o Pillow não tem antialiasing em `line`, e sem isto a
    # onda sai serrilhada em 16px — justamente o tamanho mais visto.
    escala = 8
    lado = tamanho * escala
    img = Image.new('RGBA', (lado, lado), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    if fundo is not None:
        raio = int(lado * 0.22)
        draw.rounded_rectangle([0, 0, lado - 1, lado - 1], radius=raio, fill=fundo)

    espessura = max(escala, int(lado * 0.075))
    onda(draw, lado / 2, lado / 2, lado * 0.66, lado * 0.44, cor_onda, espessura)

    return img.resize((tamanho, tamanho), Image.LANCZOS)


def salvar(caminho, tamanhos, fundo, cor_onda):
    quadros = [quadro(t, fundo, cor_onda) for t in tamanhos]
    # `append_images` é o que põe TODAS as resoluções dentro do mesmo .ico. Sem
    # isso o arquivo carrega uma só e o Windows redimensiona na marra.
    quadros[0].save(caminho, format='ICO', sizes=[(t, t) for t in tamanhos],
                    append_images=quadros[1:])
    print(f'  {caminho}  {os.path.getsize(caminho)} bytes  {tamanhos}')


raiz = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
destino = os.path.join(raiz, 'resources')
os.makedirs(destino, exist_ok=True)

# Ícone do app: fundo da marca, onda branca. É o que aparece no instalador e no
# atalho da área de trabalho.
salvar(os.path.join(destino, 'icon.ico'), TAMANHOS_APP, MARCA, BRANCO)

# Bandeja: SEM fundo. O tema da barra de tarefas muda de cor, e um quadrado
# opaco ali fica com aparência de adesivo colado. A onda na cor da marca tem
# contraste suficiente contra o claro e o escuro do Windows 11.
salvar(os.path.join(destino, 'tray.ico'), TAMANHOS_BANDEJA, None, MARCA)
