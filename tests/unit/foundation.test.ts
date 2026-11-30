import { describe, expect, it } from 'vitest'
import { schemas } from '../../src/shared/ipc'

describe('IPC and workspace permissions', () => {
  it('validates types, limits and unexpected fields', () => {
    expect(schemas.read.safeParse('/folder/file').success).toBe(true)
    expect(schemas.read.safeParse('/folder/\0file').success).toBe(false)
    expect(
      schemas.create.safeParse({
        parent: '/folder',
        name: 'app.js',
        kind: 'file',
        extra: true
      }).success
    ).toBe(false)
    expect(schemas.settings.safeParse({ tabSize: 0 }).success).toBe(false)
    expect(schemas.settings.parse({ wrap: true })).toEqual({ wrap: true })
    expect(
      schemas.watch.safeParse({
        directories: [],
        files: new Array(1001).fill('/folder')
      }).success
    ).toBe(false)
  })
})
