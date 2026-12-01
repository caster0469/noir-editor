import { describe, expect, it } from 'vitest'
import { LocalUrls } from '../../src/renderer/src/features/localUrls'

describe('local server URL detection', () => {
  it('handles split ANSI and URLs across streams and deduplicates', () => {
    const detector = new LocalUrls()
    expect(detector.push('stdout', '\x1b[3')).toEqual([])
    expect(detector.push('stdout', '2mLocal: http://local')).toEqual([])
    expect(detector.push('stderr', 'http://127.0.0.1:8787\n')).toEqual([
      'http://127.0.0.1:8787/'
    ])
    expect(detector.push('stdout', 'host:5173/\x1b[0m\n')).toEqual([
      'http://127.0.0.1:8787/',
      'http://localhost:5173/'
    ])
    expect(detector.push('stdout', 'http://localhost:5173/\n')).toHaveLength(2)
  })
  it('rejects non-loopback and credentials', () => {
    const detector = new LocalUrls()
    expect(
      detector.push(
        'stdout',
        'https://example.com http://localhost.evil.test http://user@localhost:3000 http://0.0.0.0:3000\n'
      )
    ).toEqual([])
    expect(detector.push('stdout', 'ready http://[::1]:4321/\n')).toEqual([
      'http://[::1]:4321/'
    ])
  })
})
