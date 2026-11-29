import { randomUUID } from 'node:crypto'
import { link, open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export async function writeAtomic(
  destination: string,
  data: string | Buffer,
  options: {
    mode?: number
    exclusive?: boolean
    validate?: () => Promise<void>
  } = {}
) {
  const temp = join(dirname(destination), `.noir-${randomUUID()}.tmp`)
  const handle = await open(temp, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(data)
      if (options.mode !== undefined && process.platform !== 'win32')
        await handle.chmod(options.mode)
      await handle.sync()
    } finally {
      await handle.close()
    }
    await options.validate?.()
    if (options.exclusive) await link(temp, destination)
    else await rename(temp, destination)
  } finally {
    await unlink(temp).catch(() => undefined)
  }
}
