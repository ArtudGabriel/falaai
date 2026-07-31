// O sufixo `?url` do vite devolve o caminho do recurso emitido, não o módulo.
//
// É assim que o AudioWorklet é carregado: ele precisa de uma URL de MESMA ORIGEM
// — um `blob:` seria barrado pelo `script-src 'self'` do CSP das duas janelas.

declare module '*?url' {
  const url: string
  export default url
}
