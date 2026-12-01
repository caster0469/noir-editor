// Buffer complete lines per stream so split UTF-8, URLs and escape sequences stay together.
export class LocalUrls {
  private lines = { stdout: '', stderr: '' }
  private urls = new Set<string>()

  resetStream(stream: 'stdout' | 'stderr') {
    this.lines[stream] = ''
  }

  push(stream: 'stdout' | 'stderr', text: string): string[] {
    const parts = (this.lines[stream] + text).split(/[\r\n]/)
    this.lines[stream] = (parts.pop() ?? '').slice(-8192)
    for (const line of parts) {
      // Terminal control sequences are untrusted log data, not commands.
      const clean = line.replace(
        // eslint-disable-next-line no-control-regex
        /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g,
        ''
      )
      // eslint-disable-next-line no-control-regex
      for (const match of clean.matchAll(/https?:\/\/[^\s<>"'\x00-\x1f]+/gi)) {
        const candidate = match[0].replace(/[),;}]+$/, '')
        try {
          const url = new URL(candidate)
          const host = url.hostname
          if (
            candidate.length <= 4096 &&
            this.urls.size < 32 &&
            !url.username &&
            !url.password &&
            (host === 'localhost' ||
              host === '[::1]' ||
              /^127(?:\.\d{1,3}){3}$/.test(host))
          )
            this.urls.add(url.href)
        } catch {
          /* Ignore malformed log text. */
        }
      }
    }
    return [...this.urls]
  }
}
