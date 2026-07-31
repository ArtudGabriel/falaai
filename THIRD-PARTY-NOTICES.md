# Avisos de terceiros

O instalador do Fala.AI distribui os componentes abaixo. As licenças deles
exigem que estes avisos acompanhem a distribuição — este arquivo cumpre essa
obrigação.

O Fala.AI em si é proprietário; ver [LICENSE](LICENSE).

---

## whisper.cpp

Transcrição de voz. Distribuído como `whisper-server.exe`, `whisper.dll`,
`ggml.dll`, `ggml-base.dll`, `ggml-blas.dll` e as variantes `ggml-cpu-*.dll`
em `resources/whisper/`.

https://github.com/ggml-org/whisper.cpp — licença MIT

```
MIT License

Copyright (c) 2023-2024 The ggml authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## OpenBLAS

Aceleração de álgebra linear usada pelo backend BLAS do whisper.cpp.
Distribuído como `libopenblas.dll`.

https://github.com/OpenMathLib/OpenBLAS — licença BSD 3-Clause

```
Copyright (c) 2011-2014, The OpenBLAS Project
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice,
   this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the OpenBLAS project nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```

---

## Electron

Plataforma do aplicativo. Distribuída como o executável e as bibliotecas na
raiz da pasta de instalação.

https://github.com/electron/electron — licença MIT

O texto integral acompanha o instalador em `LICENSE.electron.txt`, e os avisos
do Chromium e demais componentes embutidos em `LICENSES.chromium.html`, ambos
gerados pelo próprio Electron e incluídos na instalação.

```
Copyright (c) Electron contributors
Copyright (c) 2013-2020 GitHub Inc.
```

---

## React e React DOM

Interface das janelas. Compilados para dentro do pacote do aplicativo.

https://github.com/facebook/react — licença MIT

```
MIT License

Copyright (c) Meta Platforms, Inc. and affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## .NET Runtime

Embutido no `fala-helper.exe`, que registra o atalho global de teclado.

https://github.com/dotnet/runtime — licença MIT

```
The MIT License (MIT)

Copyright (c) .NET Foundation and Contributors
```

---

## Modelo de transcrição

O modelo `ggml-large-v3-turbo.bin` **não acompanha o instalador**: ele é baixado
pelo próprio aplicativo na primeira execução, direto do Hugging Face.

Deriva do Whisper, da OpenAI, publicado sob licença MIT.
https://huggingface.co/ggerganov/whisper.cpp
