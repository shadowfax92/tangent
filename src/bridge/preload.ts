/** The sandboxed preload translates named operations and drops Electron event objects. */
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { FileRef } from '../board-document'
import type { Bridge } from './index'

function subscribe<T>(channel: string, listener: (value: T) => void) {
  const forward = (_event: Electron.IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, forward)
  return () => {
    ipcRenderer.off(channel, forward)
  }
}

// File → New Board can open a window and send its command at did-finish-load,
// before the initial appearance request lets Boards mount. Count menu actions
// from preload until the first subscriber takes over in this document.
function menuAction(channel: string) {
  let pending = 0
  const stop = process.isMainFrame
    ? subscribe(channel, () => {
        pending++
      })
    : undefined
  return (listener: () => void) => {
    stop?.()
    const unsubscribe = subscribe(channel, listener)
    while (pending > 0) {
      pending--
      listener()
    }
    return unsubscribe
  }
}

// Expected file errors travel as data so a parse message stays readable across IPC.
async function request<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result = await ipcRenderer.invoke(channel, ...args)
  if ('error' in result) throw new Error(result.error)
  return result.value
}

const bridge: Bridge = {
  getTheme: () => request('theme:get'),
  setTheme: (id) => request('theme:set', id),
  onTheme: (listener) => subscribe('theme:changed', listener),
  list: () => request('board:list'),
  load: (folder) => request('board:load', folder),
  create: () => request('board:create'),
  rename: (folder, title) => request('board:rename', folder, title),
  workdir: (folder, action) => request('board:workdir', folder, action),
  showInFinder: (folder) => request('board:finder', folder),
  trash: (folder) => request('board:trash', folder),
  pickImage: (folder) => request('board:pick-image', folder),
  async importFile(folder, file, imagesOnly) {
    // Resolve only a browser-supplied File here. The page cannot pass a string
    // pointing at a local file, and a clipboard image has no native path.
    const source = webUtils.getPathForFile(file) || {
      name: file.name,
      mediaType: file.type,
      bytes: new Uint8Array(await file.arrayBuffer()),
    }
    return request<FileRef | undefined>('board:import', folder, source, imagesOnly)
  },
  preview: (folder, file) => request('board:preview', folder, file),
  fileAction: (folder, file, action) => request('board:file-action', folder, file, action),
  onClosePreview: (listener) => subscribe('board:close-preview', listener),
  copyPath: (jsonLines) => request('board:copy-path', jsonLines),
  save: (board, folder) => ipcRenderer.send('board:save', board, folder),
  agentSettings: () => request('agents:settings'),
  saveAgentSettings: (settings) => request('agents:save', settings),
  availability: () => request('agents:availability'),
  inspect: (value) => request('agents:inspect', value),
  cancelInspection: (id) => request('agents:cancel', id),
  profiles: () => request('agents:profiles'),
  onSettings: menuAction('agents:show'),
  startRuns: (folder, ids) => request('runner:start', folder, ids),
  cancelAll: () => request('runner:cancel-all'),
  runningFolders: () => request('runner:running'),
  onRunning: (listener) => subscribe('runner:running', listener),
  cancelRun: (folder, id) => request('runner:cancel', folder, id),
  recoverRuns: (folder) => request('runner:recover', folder),
  onRun: (listener) => subscribe('runner:event', listener),
  onNewBoard: menuAction('board:new'),
  onSaveError: (listener) => subscribe('board:error', listener),
  onHistory: (listener) => subscribe('board:history', listener),
}

if (process.isMainFrame) contextBridge.exposeInMainWorld('tangent', bridge)
