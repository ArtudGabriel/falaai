import { contextBridge, ipcRenderer } from 'electron'
import { buildApi, type Transport } from './build-api'
import { BRIDGE_KEY } from '../shared/ipc-contract'

// A única porta entre os dois processos.
//
// FINO DE PROPÓSITO: a montagem da API está em `build-api.ts`, que não importa
// `electron` e por isso é testada — inclusive a garantia de que todo canal do
// contrato é usado, e nenhum outro.
//
// Aqui só se liga o transporte ao IPC real.

const transport: Transport = {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),

  send: (channel, ...args) => ipcRenderer.send(channel, ...args),

  subscribe: (channel, handler) => {
    // O handler exposto NÃO recebe o `event` do Electron. Ele carrega
    // `sender`, e entregá-lo ao renderer daria a qualquer script da página um
    // caminho de volta para o processo principal — furando justamente o
    // isolamento que o contextBridge existe para manter.
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown): void => handler(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  }
}

contextBridge.exposeInMainWorld(BRIDGE_KEY, buildApi(transport))
