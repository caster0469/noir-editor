import { net, protocol } from 'electron'
import type { Session } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const scheme = 'noir'
const host = 'app'
export const packagedRendererUrl = `${scheme}://${host}/index.html`

protocol.registerSchemesAsPrivileged([
  {
    scheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      codeCache: true
    }
  }
])

export function registerRendererProtocol(session: Session, directory: string) {
  session.protocol.handle(scheme, (request) => {
    const url = new URL(request.url)
    if (
      request.method !== 'GET' ||
      url.host !== host ||
      url.username ||
      url.password ||
      url.search
    ) {
      return new Response(null, { status: 403 })
    }

    if (
      url.pathname !== '/index.html' &&
      !/^\/assets\/[\w-]+\.(?:js|css)$/.test(url.pathname)
    ) {
      return new Response(null, { status: 404 })
    }

    return net.fetch(pathToFileURL(join(directory, url.pathname.slice(1))).href)
  })
}
