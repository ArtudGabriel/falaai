/**
 * Dobra acento e caixa para comparação.
 *
 * Existe como módulo próprio porque três lugares precisam da MESMA definição —
 * comandos de voz, vocabulário e atalhos. Enquanto era copiada, uma correção
 * num deles deixava os outros dois com semântica diferente sem ninguém notar.
 *
 * NFD separa a letra base do diacrítico ("ç" vira "c" + cedilha) e a remoção do
 * diacrítico deixa só a base. Isso NÃO muda a contagem de caracteres base —
 * "ção" e "cao" têm 3 cada — que é o que permite comparar janela a janela por
 * índice no `vocabulary.ts`.
 */
export function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
}

/** `true` quando o caractere não faz parte de uma palavra (ou não existe). */
export function isWordBoundary(char: string | undefined): boolean {
  return char === undefined || !/[\p{L}\p{N}]/u.test(char)
}

/** Escapa metacaracteres para uso literal dentro de uma RegExp. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
