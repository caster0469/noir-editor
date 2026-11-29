import { contextBridge, ipcRenderer } from 'electron'
import { channel, eventNames } from '../shared/channels'
import type {
  EventName,
  Events,
  Input,
  NoirAPI,
  Operation,
  Responses,
  Result
} from '../shared/ipc'

const invoke =
  <K extends Operation>(name: K) =>
  (input: Input<K>): Promise<Result<Responses[K]>> =>
    ipcRenderer.invoke(channel(name), input)

const api: NoirAPI = {
  bootstrap: invoke('bootstrap'),
  project: invoke('project'),
  openFolder: invoke('openFolder'),
  openRecent: invoke('openRecent'),
  openFile: invoke('openFile'),
  list: invoke('list'),
  read: invoke('read'),
  save: invoke('save'),
  saveAs: invoke('saveAs'),
  create: invoke('create'),
  rename: invoke('rename'),
  trash: invoke('trash'),
  watch: invoke('watch'),
  settings: invoke('settings'),
  newWindow: invoke('newWindow'),
  closeDecision: invoke('closeDecision'),
  confirmUnsaved: invoke('confirmUnsaved'),
  on<K extends EventName>(name: K, listener: (payload: Events[K]) => void) {
    if (!eventNames.includes(name)) return () => undefined
    const receive = (_event: Electron.IpcRendererEvent, payload: Events[K]) =>
      listener(payload)
    ipcRenderer.on(channel(name), receive)
    return () => ipcRenderer.removeListener(channel(name), receive)
  }
}

contextBridge.exposeInMainWorld('noir', api)
