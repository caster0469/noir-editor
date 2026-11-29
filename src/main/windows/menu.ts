import { BrowserWindow, Menu } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import type { Command } from '../../shared/ipc'
import { nativeStrings } from '../../shared/menu'
import type { Preferences } from '../../shared/settings'
import type { WindowSession } from './session'

export function installMenu(
  locale: Preferences['locale'],
  sessions: Map<number, WindowSession>,
  newWindow: () => void
) {
  const words = nativeStrings[locale]
  const mac = process.platform === 'darwin'
  const command = (
    name: Command,
    accelerator?: string
  ): MenuItemConstructorOptions => ({
    label: words[name],
    ...(accelerator && !mac
      ? {
          accelerator,
          registerAccelerator: false,
          acceleratorWorksWhenHidden: false
        }
      : {}),
    click: () => {
      const window = BrowserWindow.getFocusedWindow()
      if (window) sessions.get(window.webContents.id)?.send('command', name)
      else if (name === 'newWindow') newWindow()
    }
  })
  const separator = { type: 'separator' } as const
  const template: MenuItemConstructorOptions[] = [
    {
      label: words.file,
      submenu: [
        command('newWindow', 'CommandOrControl+Shift+N'),
        separator,
        command('openFile', 'CommandOrControl+O'),
        command('openFolder', 'CommandOrControl+Shift+O'),
        separator,
        command('save', 'CommandOrControl+S'),
        command('saveAs', 'CommandOrControl+Shift+S'),
        command('saveAll', 'CommandOrControl+Alt+S'),
        separator,
        command('closeTab', 'CommandOrControl+W'),
        { role: 'close', accelerator: mac ? 'Command+Shift+W' : 'Alt+F4' }
      ]
    },
    {
      label: words.edit,
      submenu: [
        command('undo', 'CommandOrControl+Z'),
        command('redo', mac ? 'Command+Shift+Z' : 'Ctrl+Y'),
        separator,
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        separator,
        command('find', 'CommandOrControl+F'),
        command('replace', mac ? 'Command+Alt+F' : 'Ctrl+H')
      ]
    },
    {
      label: words.view,
      submenu: [
        command('toggleSidebar', 'CommandOrControl+B'),
        command('preferences', 'CommandOrControl+,'),
        separator,
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' }
      ]
    }
  ]
  if (mac) template.unshift({ role: 'appMenu' })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
