/** One differing stretch: items [fromA, toA) of the old sequence became items [fromB, toB) of the new one. */
export interface DiffChunk { fromA: number; toA: number; fromB: number; toB: number }

/** Largest LCS table (old × new items between the common prefix and suffix) before the middle is reported as one chunk. */
const MAX_CELLS = 1_000_000

/** Common prefix and suffix are trimmed first, so a local edit in a long file stays cheap. Display only. */
export function diffSequences(a: readonly string[], b: readonly string[], maxCells = MAX_CELLS): DiffChunk[] {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length, endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }
  const rows = endA - start, cols = endB - start
  if (!rows && !cols) return []
  if (!rows || !cols || (rows + 1) * (cols + 1) > maxCells) return [{ fromA: start, toA: endA, fromB: start, toB: endB }]
  const width = cols + 1, lengths = new Uint32Array((rows + 1) * width)
  for (let i = rows - 1; i >= 0; i--) for (let j = cols - 1; j >= 0; j--) {
    lengths[i * width + j] = a[start + i] === b[start + j] ? 1 + lengths[(i + 1) * width + j + 1]!
      : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!)
  }
  const chunks: DiffChunk[] = []
  let i = 0, j = 0, open: DiffChunk | null = null
  const close = (): void => { if (open) { chunks.push(open); open = null } }
  while (i < rows || j < cols) {
    if (i < rows && j < cols && a[start + i] === b[start + j]) { close(); i++; j++; continue }
    open ??= { fromA: start + i, toA: start + i, fromB: start + j, toB: start + j }
    if (i < rows && (j === cols || lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!)) open.toA = start + ++i
    else open.toB = start + ++j
  }
  close()
  return chunks
}

/** Words, runs of spaces and single punctuation marks; each CJK character is its own token so Chinese diffs stay readable. */
export function wordTokens(text: string): string[] {
  return text.match(/[A-Za-z0-9_À-ɏ]+|\s+|[㐀-鿿豈-﫿]|[^\sA-Za-z0-9_À-ɏ㐀-鿿豈-﫿]/g) ?? []
}

export interface WordPiece { kind: 'same' | 'removed' | 'added'; text: string }

/** Old and new text as one sequence of pieces, removed before added inside each changed stretch. */
/** Two edits with only spaces between them read as one phrase change ("previous methods" -> "the baseline"). */
function joinAcrossSpaces(chunks: DiffChunk[], a: string[]): DiffChunk[] {
  const joined: DiffChunk[] = []
  for (const chunk of chunks) {
    const last = joined[joined.length - 1]
    const gap = last ? a.slice(last.toA, chunk.fromA) : []
    if (last && gap.length > 0 && gap.every(token => /^\s+$/.test(token))) joined[joined.length - 1] = { ...last, toA: chunk.toA, toB: chunk.toB }
    else joined.push(chunk)
  }
  return joined
}

export function wordDiff(before: string, after: string): WordPiece[] {
  const a = wordTokens(before), b = wordTokens(after), pieces: WordPiece[] = []
  const push = (kind: WordPiece['kind'], text: string): void => {
    if (!text) return
    const last = pieces[pieces.length - 1]
    if (last?.kind === kind) last.text += text
    else pieces.push({ kind, text })
  }
  let ia = 0
  for (const chunk of joinAcrossSpaces(diffSequences(a, b), a)) {
    push('same', a.slice(ia, chunk.fromA).join(''))
    push('removed', a.slice(chunk.fromA, chunk.toA).join(''))
    push('added', b.slice(chunk.fromB, chunk.toB).join(''))
    ia = chunk.toA
  }
  push('same', a.slice(ia).join(''))
  return pieces
}
