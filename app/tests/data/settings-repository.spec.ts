import { beforeEach, describe, expect, it } from 'vitest'
import { createSettingsRepository, type SettingsRepository } from '../../src/data/settings-repository'
import { createTestDatabase } from '../helpers/test-database'

let repo: SettingsRepository

beforeEach(() => {
  repo = createSettingsRepository(createTestDatabase())
})

describe('get e set', () => {
  it('grava e lê', () => {
    repo.set('toggleShortcut', 'ctrl+shift+space')
    expect(repo.get('toggleShortcut')).toBe('ctrl+shift+space')
  })

  it('chave inexistente devolve null', () => {
    expect(repo.get('nao existe')).toBeNull()
  })

  it('set na mesma chave sobrescreve, não duplica', () => {
    repo.set('engine', 'local')
    repo.set('engine', 'gemini')
    expect(repo.get('engine')).toBe('gemini')
    expect(Object.keys(repo.all())).toHaveLength(1)
  })
})

describe('getBoolean', () => {
  it('"true" e "false" viram booleano', () => {
    repo.set('openAtLogin', true)
    expect(repo.getBoolean('openAtLogin', false)).toBe(true)
    repo.set('openAtLogin', false)
    expect(repo.getBoolean('openAtLogin', true)).toBe(false)
  })

  it('a string "false" NÃO é verdadeira', () => {
    // O bug clássico: toda string não vazia é truthy em JavaScript, então
    // `Boolean("false")` é true e a opção que o usuário desligou continua ligada.
    repo.set('openAtLogin', 'false')
    expect(repo.getBoolean('openAtLogin', true)).toBe(false)
  })

  it('valor corrompido cai no fallback em vez de virar true', () => {
    repo.set('openAtLogin', 'talvez')
    expect(repo.getBoolean('openAtLogin', false)).toBe(false)
    expect(repo.getBoolean('openAtLogin', true)).toBe(true)
  })

  it('chave ausente devolve o fallback', () => {
    expect(repo.getBoolean('nunca gravado', true)).toBe(true)
  })
})

describe('getNumber', () => {
  it('converte texto numérico', () => {
    repo.set('pageSize', 25)
    expect(repo.getNumber('pageSize', 20)).toBe(25)
  })

  it.each([
    ['texto', 'abc'],
    ['vazio', ''],
    ['Infinity', 'Infinity']
  ])('valor não numérico (%s) cai no fallback', (_rotulo, valor) => {
    repo.set('pageSize', valor)
    expect(repo.getNumber('pageSize', 20)).toBe(20)
  })

  it('zero é valor válido, não ausência', () => {
    repo.set('delay', 0)
    expect(repo.getNumber('delay', 99)).toBe(0)
  })
})

describe('getString', () => {
  it('devolve o fallback quando não há valor', () => {
    expect(repo.getString('theme', 'system')).toBe('system')
    repo.set('theme', 'dark')
    expect(repo.getString('theme', 'system')).toBe('dark')
  })
})

describe('remove e all', () => {
  it('remove apaga de verdade — ajuste não é histórico', () => {
    repo.set('temp', 'x')
    expect(repo.remove('temp')).toBe(true)
    expect(repo.get('temp')).toBeNull()
    expect(repo.remove('temp')).toBe(false)
  })

  it('all devolve tudo ordenado por chave', () => {
    repo.set('zeta', '1')
    repo.set('alfa', '2')
    expect(Object.keys(repo.all())).toEqual(['alfa', 'zeta'])
  })

  it('all em banco vazio devolve objeto vazio', () => {
    expect(repo.all()).toEqual({})
  })
})
