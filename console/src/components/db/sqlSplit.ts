// SQL 语句拆分纯逻辑（不依赖 React）：按分号拆分、忽略引号内分号、只读语句判定。
// 供 DbWorkbench 使用（独立 SQL 终端 SqlTerminal 也可复用）。

export const READ_HEADS = new Set(['select', 'show', 'desc', 'describe', 'explain', 'with'])

/** 某条语句是否为只读（按首个关键字判定）。 */
export function isReadStmt(st: string): boolean {
  return READ_HEADS.has((st.trim().split(/\s+/)[0] || '').toLowerCase())
}

/** 按分号拆分（忽略引号/反引号内的分号）；没有以分号结尾的尾巴视为缺少结尾。
 * Oracle：`/` 单独成行也是语句结束符（SQL*Plus），结尾单独一个 `/` 不算「缺结尾」。 */
export function splitStatements(text: string, dbType?: string): { list: string[]; missingEnd: boolean } {
  const list: string[] = []
  let cur = ''
  let quote: string | null = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      cur += ch
      if (ch === quote && text[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue }
    if (ch === ';') { if (cur.trim()) list.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  let rest = cur.trim()
  if ((dbType || '').toLowerCase() === 'oracle' && rest === '/') rest = ''
  return { list, missingEnd: !!rest }
}
