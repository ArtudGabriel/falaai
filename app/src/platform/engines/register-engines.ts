// Monta o registro com os motores que o app oferece.
//
// Um lugar só. Somar um motor novo é acrescentar uma linha aqui — a tela de
// configurações, o roteamento de áudio e a etiqueta de privacidade saem da
// definição dele, sem tocar em mais nada.
//
// `validateFallbacks` roda no fim de propósito: a cadeia só pode ser conferida
// depois que todos se registraram, porque um motor pode declarar fallback para
// outro que ainda não existe. Um alvo inexistente ou um ciclo A→B→A travariam o
// ditado num laço, e é melhor descobrir subindo o app.

import { createEngineRegistry, type EngineRegistry } from '../../core/engines/engine-registry'
import { createLocalEngine, type LocalEngineOptions } from './local-engine'
import { createGeminiEngine, type GeminiOptions } from './gemini-engine'

export interface EngineSetup {
  readonly local?: LocalEngineOptions
  readonly gemini?: GeminiOptions
}

export function registerEngines(setup: EngineSetup = {}): EngineRegistry {
  const registry = createEngineRegistry()

  // A ordem importa para a tela: é nela que as opções aparecem. O local vem
  // primeiro porque é o padrão e o que não exige configuração.
  registry.register(createLocalEngine(setup.local ?? {}))
  registry.register(createGeminiEngine(setup.gemini ?? {}))

  const problems = registry.validateFallbacks()
  if (problems.length > 0) {
    throw new Error(`cadeia de fallback inválida:\n  - ${problems.join('\n  - ')}`)
  }

  return registry
}
