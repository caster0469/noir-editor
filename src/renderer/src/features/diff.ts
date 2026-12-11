export type DiffRow = {
  leftLine: number | null
  leftText: string
  leftType: 'context' | 'removed' | 'empty'
  rightLine: number | null
  rightText: string
  rightType: 'context' | 'added' | 'empty'
}

function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/)
}

export function computeSideBySideDiff(
  before: string,
  after: string
): DiffRow[] {
  const left = splitLines(before)
  const right = splitLines(after)

  let prefix = 0
  while (
    prefix < left.length &&
    prefix < right.length &&
    left[prefix] === right[prefix]
  ) {
    prefix++
  }

  let suffix = 0
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix++
  }

  const rows: DiffRow[] = []
  for (let i = 0; i < prefix; i++) {
    rows.push({
      leftLine: i + 1,
      leftText: left[i] ?? '',
      leftType: 'context',
      rightLine: i + 1,
      rightText: right[i] ?? '',
      rightType: 'context'
    })
  }

  const midLeft = left.slice(prefix, left.length - suffix)
  const midRight = right.slice(prefix, right.length - suffix)

  const ops: Array<
    | { kind: 'context'; l: number; r: number }
    | { kind: 'removed'; l: number }
    | { kind: 'added'; r: number }
  > = []

  const n = midLeft.length
  const m = midRight.length

  if (n * m > 2_000_000) {
    for (let i = 0; i < n; i++) ops.push({ kind: 'removed', l: i })
    for (let j = 0; j < m; j++) ops.push({ kind: 'added', r: j })
  } else {
    const dp = new Int32Array((n + 1) * (m + 1))
    const cols = m + 1
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (midLeft[i] === midRight[j]) {
          dp[i * cols + j] = (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1
        } else {
          const down = dp[(i + 1) * cols + j] ?? 0
          const rightVal = dp[i * cols + (j + 1)] ?? 0
          dp[i * cols + j] = down >= rightVal ? down : rightVal
        }
      }
    }

    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (midLeft[i] === midRight[j]) {
        ops.push({ kind: 'context', l: i, r: j })
        i++
        j++
      } else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + (j + 1)] ?? 0)) {
        ops.push({ kind: 'removed', l: i })
        i++
      } else {
        ops.push({ kind: 'added', r: j })
        j++
      }
    }
    while (i < n) {
      ops.push({ kind: 'removed', l: i })
      i++
    }
    while (j < m) {
      ops.push({ kind: 'added', r: j })
      j++
    }
  }

  let idx = 0
  while (idx < ops.length) {
    const op = ops[idx]
    if (!op) break
    if (op.kind === 'context') {
      rows.push({
        leftLine: prefix + op.l + 1,
        leftText: midLeft[op.l] ?? '',
        leftType: 'context',
        rightLine: prefix + op.r + 1,
        rightText: midRight[op.r] ?? '',
        rightType: 'context'
      })
      idx++
      continue
    }

    const removed: number[] = []
    const added: number[] = []
    while (idx < ops.length) {
      const current = ops[idx]
      if (!current || current.kind === 'context') break
      if (current.kind === 'removed') removed.push(current.l)
      else added.push(current.r)
      idx++
    }

    const count = Math.max(removed.length, added.length)
    for (let k = 0; k < count; k++) {
      const l = removed[k]
      const r = added[k]
      rows.push({
        leftLine: l !== undefined ? prefix + l + 1 : null,
        leftText: l !== undefined ? (midLeft[l] ?? '') : '',
        leftType: l !== undefined ? 'removed' : 'empty',
        rightLine: r !== undefined ? prefix + r + 1 : null,
        rightText: r !== undefined ? (midRight[r] ?? '') : '',
        rightType: r !== undefined ? 'added' : 'empty'
      })
    }
  }

  const leftSuffixStart = left.length - suffix
  const rightSuffixStart = right.length - suffix
  for (let i = 0; i < suffix; i++) {
    rows.push({
      leftLine: leftSuffixStart + i + 1,
      leftText: left[leftSuffixStart + i] ?? '',
      leftType: 'context',
      rightLine: rightSuffixStart + i + 1,
      rightText: right[rightSuffixStart + i] ?? '',
      rightType: 'context'
    })
  }

  return rows
}
