// Schema do banco, como lista de migrações numeradas.
//
// POR QUE MIGRAÇÕES NUMERADAS E NÃO `CREATE TABLE IF NOT EXISTS`
//
// O `IF NOT EXISTS` cria a tabela na primeira execução e depois nunca mais faz
// nada. Adicionar uma coluna meses depois exige um ALTER solto em algum lugar,
// protegido por try/catch, porque não há como saber se ele já rodou. Some dois
// ou três desses e ninguém consegue dizer qual é o schema real de uma instalação
// antiga.
//
// Aqui o `user_version` do SQLite guarda em que ponto a instalação está. Cada
// migração roda uma vez, em ordem, dentro de uma transação. Um banco de qualquer
// idade converge para o mesmo estado, e o estado é legível lendo este arquivo de
// cima a baixo.
//
// REGRA: migração já publicada nunca é editada. Corrige-se com uma nova.
// Migração destrutiva (DROP/rename) segue expand-contract: adiciona, estabiliza,
// remove numa versão posterior — nunca add+drop na mesma.

export interface Migration {
  readonly version: number
  readonly name: string
  readonly sql: string
}

/**
 * Colunas que TODO model carrega. `deleted_at` existe porque a exclusão é sempre
 * lógica: um ditado apagado por engano é irrecuperável de outra forma, e o
 * histórico é a única cópia do que a pessoa falou.
 */
const TIMESTAMPS = `
  created_at TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
  deleted_at TEXT
`

/**
 * SQLite não atualiza `updated_at` sozinho. Um trigger por tabela é o único
 * lugar que não dá para esquecer — deixar isso a cargo de cada repositório
 * garante que o primeiro UPDATE escrito às pressas saia com a data velha.
 *
 * `WHEN old.updated_at = new.updated_at` evita recursão quando o próprio UPDATE
 * já traz a coluna.
 */
function touchTrigger(table: string): string {
  return `
    CREATE TRIGGER trg_${table}_touch AFTER UPDATE ON ${table}
    WHEN old.updated_at = new.updated_at
    BEGIN
      UPDATE ${table} SET updated_at = datetime('now','localtime') WHERE id = new.id;
    END;
  `
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    sql: `
      -- Um ditado concluído. 'text' é o que foi entregue ao usuário; 'raw_text'
      -- é o que o motor devolveu antes do pipeline. Guardar os dois é o que
      -- permite investigar "o app comeu uma palavra" sem pedir para a pessoa
      -- repetir a fala.
      CREATE TABLE dictations (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        text        TEXT    NOT NULL,
        raw_text    TEXT,
        engine      TEXT,
        mode        TEXT    NOT NULL DEFAULT 'dictation',
        target_app  TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        word_count  INTEGER NOT NULL DEFAULT 0,
        wpm         REAL    NOT NULL DEFAULT 0,
        ${TIMESTAMPS}
      );
      -- Índice parcial: toda listagem filtra deleted_at IS NULL, então o índice
      -- só precisa cobrir as linhas vivas. Menor e mais rápido que o completo.
      CREATE INDEX idx_dictations_alive ON dictations (created_at DESC) WHERE deleted_at IS NULL;
      ${touchTrigger('dictations')}

      -- Vocabulário do usuário. 'replacement' vazio = o termo só enviesa o motor
      -- local, sem trocar nada no texto.
      CREATE TABLE vocabulary (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        term           TEXT    NOT NULL,
        replacement    TEXT,
        case_sensitive INTEGER NOT NULL DEFAULT 0,
        source         TEXT    NOT NULL DEFAULT 'user',   -- user | pack
        pack           TEXT,
        enabled        INTEGER NOT NULL DEFAULT 1,
        ${TIMESTAMPS}
      );
      -- Um mesmo termo cadastrado duas vezes aplicaria a troca duas vezes, e a
      -- segunda operaria sobre o resultado da primeira. O índice único torna
      -- isso impossível em vez de deixar para a validação da tela pegar.
      CREATE UNIQUE INDEX idx_vocabulary_term ON vocabulary (lower(term)) WHERE deleted_at IS NULL;
      ${touchTrigger('vocabulary')}

      -- Atalho: a fala INTEIRA vira o conteúdo cadastrado.
      CREATE TABLE snippets (
        id       INTEGER PRIMARY KEY AUTOINCREMENT,
        trigger  TEXT NOT NULL,
        content  TEXT NOT NULL,
        ${TIMESTAMPS}
      );
      CREATE UNIQUE INDEX idx_snippets_trigger ON snippets (lower(trigger)) WHERE deleted_at IS NULL;
      ${touchTrigger('snippets')}

      -- Sessão de modo longo. Existe SEPARADA de dictations porque ela vive
      -- enquanto ainda está sendo gravada: se o app cair no meio de uma reunião
      -- de 40 minutos, os trechos já transcritos têm que estar no disco. Um
      -- registro que só nasce no fim perderia tudo.
      CREATE TABLE sessions (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        title       TEXT,
        engine      TEXT,
        status      TEXT    NOT NULL DEFAULT 'open',   -- open | closed | discarded
        duration_ms INTEGER NOT NULL DEFAULT 0,
        closed_at   TEXT,
        ${TIMESTAMPS}
      );
      CREATE INDEX idx_sessions_alive ON sessions (created_at DESC) WHERE deleted_at IS NULL;
      ${touchTrigger('sessions')}

      CREATE TABLE session_chunks (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        position   INTEGER NOT NULL,
        text       TEXT    NOT NULL,
        offset_ms  INTEGER NOT NULL DEFAULT 0,
        ${TIMESTAMPS}
      );
      CREATE INDEX idx_session_chunks_order ON session_chunks (session_id, position);
      ${touchTrigger('session_chunks')}

      -- Contagem de cota, uma linha por motor. 'window_key' guarda a chave local
      -- ("2026-07-28"); virar o dia é comparar string, não fazer aritmética de
      -- data.
      CREATE TABLE engine_usage (
        engine     TEXT PRIMARY KEY,
        used       INTEGER NOT NULL DEFAULT 0,
        window_key TEXT    NOT NULL,
        updated_at TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
      );

      CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT
      );
    `
  },
  {
    version: 2,
    name: 'quem-falou-no-trecho',
    sql: `
      -- QUEM FALOU CADA TRECHO DA REUNIÃO.
      --
      -- Numa reunião há duas fontes: o microfone (você) e o áudio do sistema (as
      -- outras pessoas, saindo pelos alto-falantes). Sem esta coluna a
      -- transcrição vira um monólogo em que ninguém sabe quem assumiu qual
      -- pendência — e é justamente isso que a estruturação por tópicos precisa.
      --
      -- 'self' é o default porque todo trecho gravado ANTES desta migração veio
      -- do microfone: naquela versão o áudio do sistema nem era capturado. É a
      -- resposta correta para os dados que já existem, não um chute.
      ALTER TABLE session_chunks
        ADD COLUMN speaker TEXT NOT NULL DEFAULT 'self';
    `
  },
  {
    version: 3,
    name: 'presets-e-resumos-de-reuniao',
    sql: `
      -- COMO A IA DEVE LER CADA TIPO DE REUNIÃO.
      --
      -- O preset é o PROMPT. Uma reunião comercial e um feedback pedem coisas
      -- opostas do mesmo texto: uma quer objeção e próximo passo, a outra quer
      -- combinado e ponto a melhorar. Um prompt genérico devolve resumo genérico.
      --
      -- 'builtin' marca os que vêm de fábrica. Eles podem ser editados — quem usa
      -- conhece a própria reunião melhor que nós — e a marca serve para a tela
      -- oferecer "voltar ao original".
      CREATE TABLE presets (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT    NOT NULL,
        instructions TEXT    NOT NULL,
        builtin      INTEGER NOT NULL DEFAULT 0,
        ${TIMESTAMPS}
      );
      ${touchTrigger('presets')}

      -- O TEXTO ESTRUTURADO. Tabela separada, e não coluna em 'sessions', porque
      -- é ARTEFATO DERIVADO: a transcrição crua continua intocada, e refazer a
      -- estruturação com outro preset não pode arriscar o registro original.
      --
      -- Uma linha por sessão: refazer substitui. Guardar histórico de tentativas
      -- seria acumular texto de máquina que ninguém vai reler.
      CREATE TABLE summaries (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id INTEGER NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
        -- Sem chave estrangeira de propósito: apagar o preset não pode apagar
        -- nem invalidar o resumo que ele produziu. O nome fica gravado junto.
        preset_name TEXT   NOT NULL,
        text        TEXT   NOT NULL,
        ${TIMESTAMPS}
      );
      ${touchTrigger('summaries')}

      INSERT INTO presets (name, instructions, builtin) VALUES
        ('Reunião comercial',
         'Organize por: o que o cliente pediu, objeções levantadas, valores e prazos citados, quem decide, e próximos passos com responsável. Se algo não foi dito, escreva "não foi mencionado" em vez de deduzir.',
         1),
        ('Reunião de projeto',
         'Organize por: escopo discutido, decisões tomadas, riscos e bloqueios, prazos com data, e tarefas com responsável. Separe o que foi DECIDIDO do que ficou em aberto.',
         1),
        ('Alinhamento interno',
         'Organize por: assuntos tratados, decisões, divergências que ficaram sem resolver, e quem ficou de fazer o quê. Registre a divergência mesmo quando não houve conclusão.',
         1),
        ('Feedback',
         'Organize por: pontos fortes citados, pontos a melhorar, exemplos concretos mencionados, e combinados para a próxima conversa. Preserve as palavras de quem deu o feedback em vez de suavizar.',
         1);
    `
  }
]

export const TARGET_VERSION: number = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0

/**
 * Interface mínima do driver. Tomada como parâmetro em vez de importada para o
 * teste poder rodar contra `node:sqlite` e a produção contra `better-sqlite3`
 * sem que este módulo conheça nenhum dos dois — e para `data/` não arrastar uma
 * dependência nativa só para validar SQL.
 */
export interface MigrationDriver {
  pragma(statement: string, options?: { simple?: boolean }): unknown
  exec(sql: string): void
  transaction(fn: () => void): () => void
}

export interface MigrationOutcome {
  readonly from: number
  readonly to: number
  readonly applied: string[]
}

/**
 * Confere a lista de migrações. Roda no boot: uma lista malformada tem que
 * falhar subindo o app, não depois de meio schema aplicado.
 */
export function validateMigrations(migrations: readonly Migration[] = MIGRATIONS): string[] {
  const problems: string[] = []
  const seen = new Set<number>()
  let previous = 0

  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version < 1) {
      problems.push(`versão inválida: ${migration.version}`)
    }
    if (seen.has(migration.version)) problems.push(`versão ${migration.version} duplicada`)
    if (migration.version <= previous) {
      problems.push(`versão ${migration.version} fora de ordem (veio depois de ${previous})`)
    }
    if (!migration.name) problems.push(`migração ${migration.version} sem nome`)
    if (!migration.sql?.trim()) problems.push(`migração ${migration.version} sem SQL`)
    seen.add(migration.version)
    previous = migration.version
  }
  return problems
}

/** Aplica o que falta. */
export function migrate(
  driver: MigrationDriver,
  migrations: readonly Migration[] = MIGRATIONS
): MigrationOutcome {
  const problems = validateMigrations(migrations)
  if (problems.length > 0) {
    throw new Error(`migrações inválidas:\n  - ${problems.join('\n  - ')}`)
  }

  const from = Number(driver.pragma('user_version', { simple: true })) || 0
  const pending = migrations.filter((migration) => migration.version > from)
  const applied: string[] = []

  for (const migration of pending) {
    // Uma transação por migração, e não uma envolvendo todas: se a de número 5
    // falhar, as de 1 a 4 continuam válidas e gravadas. Voltar tudo deixaria o
    // usuário sem app até alguém corrigir a 5.
    driver.transaction(() => {
      driver.exec(migration.sql)
      driver.pragma(`user_version = ${migration.version}`)
    })()
    applied.push(`${migration.version}: ${migration.name}`)
  }

  return { from, to: pending[pending.length - 1]?.version ?? from, applied }
}
