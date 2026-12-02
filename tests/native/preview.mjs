// Only used in the temporary workspace created by linux_smoke.py --preview-only.
import { createServer } from 'node:http'
import { appendFileSync } from 'node:fs'
import { URL } from 'node:url'
import { stdout } from 'node:process'
const record = (value) =>
  appendFileSync('observed.jsonl', JSON.stringify(value) + '\n')
const other = createServer((request, response) => {
  record({ unexpected: request.url })
  response.end('Other origin')
})
other.listen(0, '127.0.0.1', () => {
  const origin = 'http://127.0.0.1:' + other.address().port
  const server = createServer((request, response) => {
    if (request.url === '/redirect') {
      record({ redirect: true })
      response.writeHead(302, { Location: origin + '/redirected' }).end()
    } else if (request.url.startsWith('/observed?')) {
      record(Object.fromEntries(new URL(request.url, origin).searchParams))
      response.end()
    } else {
      response.writeHead(200, {
        'Content-Type': 'text/html',
        'Cache-Control': 'no-store'
      })
      response.end(`<!doctype html><title>Noir fixture</title><script>
        async function report(values) { await fetch('/observed?' + new URLSearchParams(values)) }
        onresize = () => report({ width: innerWidth })
        onload = async () => {
          let ipc = 'unavailable'
          if (window.__TAURI_INTERNALS__) {
            try {
              await window.__TAURI_INTERNALS__.invoke('noir', { request: { operation: 'bootstrap' } })
              ipc = 'allowed'
            } catch { ipc = 'denied' }
          }
          const visits = Number(localStorage.visits || 0) + 1
          localStorage.visits = visits
          await report({ ipc, visits, width: innerWidth })
          window.open('${origin}/popup')
          location.assign('/redirect')
        }
      </script>`)
    }
  })
  server.listen(0, '127.0.0.1', () => {
    stdout.write('http://127.0.0.1:' + server.address().port + '/\n')
  })
})
