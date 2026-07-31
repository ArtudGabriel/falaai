import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

// Só o RENDERER passa por aqui. O main e o preload são empacotados por
// `scripts/build-main.mjs` com esbuild.
//
// POR QUE NÃO `electron-vite`
//
// Ele resolveria os três de uma vez, mas hoje só aceita vite ^5/^6/^7, e o vitest
// 4 desta suíte traz o vite 8. Rebaixar o vitest para caber traria de volta as
// vulnerabilidades que motivaram a subida. Vite direto no renderer + esbuild no
// main custa umas trinta linhas e não amarra a suíte de testes à ferramenta de
// empacotamento.

export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  plugins: [react()],

  // CAMINHO RELATIVO, OBRIGATÓRIO. Empacotado, o HTML é carregado por `file://`
  // de dentro do asar. Com o `/` absoluto do padrão, todo `<script src>` apontaria
  // para a raiz do disco e a janela abriria em branco, sem erro visível.
  base: './',

  build: {
    outDir: resolve(__dirname, 'out/renderer'),
    emptyOutDir: true,
    // O renderer roda num Chromium que nós escolhemos. Não há navegador antigo
    // para atender, então nada de transpilar para trás nem de polyfill.
    target: 'chrome130',

    // NÃO EMBUTIR NADA COMO data: URL.
    //
    // O padrão do vite embute recurso menor que 4 kB, e o `pcm-worklet.js` cai
    // nisso. O `audioWorklet.addModule()` de uma `data:` URL é BARRADO pelo
    // `script-src 'self'` do CSP das janelas — e o sintoma é o microfone não
    // gravar nada, sem erro visível para quem está usando.
    //
    // Zero em vez de uma exceção só para o worklet porque o projeto não tem
    // imagem pequena nenhuma para ganhar com o embutimento.
    assetsInlineLimit: 0,
    sourcemap: true,
    rollupOptions: {
      input: {
        signal: resolve(__dirname, 'src/renderer/signal.html'),
        panel: resolve(__dirname, 'src/renderer/panel.html')
      }
    }
  },

  server: {
    // A porta é fixa porque o main monta a URL de desenvolvimento a partir de
    // `ELECTRON_RENDERER_URL`; uma porta que muda sozinha quebraria a janela.
    port: 5273,
    strictPort: true
  }
})
