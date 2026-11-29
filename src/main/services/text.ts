import { createHash } from 'node:crypto'
import { maxFileBytes } from '../../shared/constants'
import type { TextContent } from '../../shared/ipc'
import { FileError } from './errors'

const bom = Buffer.from([0xef, 0xbb, 0xbf])
// eslint-disable-next-line no-control-regex -- Reject binary control bytes while allowing textual whitespace.
const invalidText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
const lineBreak = /\r\n|\r|\n/g
const endings = { crlf: '\r\n', cr: '\r', lf: '\n' } as const

export const revisionOf = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex')

export function decodeText(bytes: Buffer): TextContent {
  if (bytes.length > maxFileBytes) throw new FileError('tooLarge')
  const hasBom = bytes.subarray(0, 3).equals(bom)
  let raw: string
  try {
    raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      hasBom ? bytes.subarray(3) : bytes
    )
  } catch {
    throw new FileError('unsupported')
  }
  if (invalidText.test(raw)) throw new FileError('unsupported')
  const lineEndings: NonNullable<TextContent['lineEndings']> = []
  const kinds = new Set<TextContent['eol']>()
  const text = raw.replace(lineBreak, (match) => {
    const format = match === '\r\n' ? 'crlf' : match === '\r' ? 'cr' : 'lf'
    lineEndings.push(format)
    kinds.add(format)
    return '\n'
  })
  const eol = kinds.size > 1 ? 'mixed' : (lineEndings[0] ?? 'none')
  return {
    text,
    eol,
    encoding: hasBom ? 'utf8-bom' : 'utf8',
    lineEndings: eol === 'mixed' ? lineEndings : undefined
  }
}

export function encodeText(content: TextContent): Buffer {
  if (
    invalidText.test(content.text) ||
    !content.text.isWellFormed() ||
    content.text.includes('\r')
  ) {
    throw new FileError('invalid')
  }
  const { eol, lineEndings } = content
  let index = 0
  const raw = content.text.replace(/\n/g, () => {
    if (eol === 'mixed') {
      const format = lineEndings?.[index++]
      if (!format) throw new FileError('invalid')
      return endings[format]
    }
    return eol === 'none' ? '\n' : endings[eol]
  })
  if (
    (eol === 'mixed' && index !== lineEndings?.length) ||
    (eol !== 'mixed' && lineEndings !== undefined)
  ) {
    throw new FileError('invalid')
  }
  const text = Buffer.from(raw, 'utf8')
  const bytes =
    content.encoding === 'utf8-bom' ? Buffer.concat([bom, text]) : text
  if (bytes.length > maxFileBytes) throw new FileError('tooLarge')
  return bytes
}
