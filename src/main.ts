/** Electron owns the native window and menu. The open board stays in the renderer. */
import { mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { app, BrowserWindow, clipboard, dialog, Menu, shell } from 'electron'
import { loadTheme } from './theme'
import { type Agent, inspectSchema, safeIssue, AgentIssue } from './agents'
import type { Transport } from './runner/transport'
import { BoardStore } from './board-store'
import { handleFiles } from './bridge/files'
import type { HistoryAction, OpenBoard } from './bridge'
import type { Board } from './board-document'
import { Runner } from './runner'
import { acpx } from './runner/acpx'
import { loginPath } from './runner/ark'
import { demo, scripted } from './runner/scripted'
import { readSettings, editSettings, loadSettings, saveSettings } from './runner/settings'

app.name = 'Tangent'
const hidden = process.env.TANGENT_HIDDEN === '1'
// TANGENT_HOME replaces the boards directory directly. Keep Chromium session
// files isolated as well, including when only the boards override was provided.
const root = process.env.TANGENT_HOME
const profile = process.env.TANGENT_USER_DATA ?? (root && join(root, '.app-data'))
if (profile) {
  mkdirSync(profile, { recursive: true })
  app.setPath('userData', resolve(profile))
  app.setPath('sessionData', resolve(profile))
}
if (hidden && process.platform === 'darwin') app.setActivationPolicy('prohibited')

let window: BrowserWindow | undefined
let theme: ReturnType<typeof loadTheme>
function report(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  window?.webContents.send('board:error', message)
}

const store = new BoardStore(
  resolve(root || join(homedir(), 'Tangent', 'boards')),
  report,
  app.getPath('userData'),
)

// Keep runs alive across board and window changes. The receiving canvas
// subscribes before checking for any results it missed while it was closed.
const fake = process.env.TANGENT_FAKE_AGENTS === '1'
const userData = app.getPath('userData')
// The hidden Electron suite inspects the exact transport input in main.
// Only the fake transport exposes this bounded, in-memory capture.
function fakeTransport() {
  const prompts: { agent: Agent; forkFrom?: string; prompt: string }[] = []
  Object.assign(globalThis, { tangentFakePrompts: prompts })
  return scripted((launch, prompt) => {
    prompts.push({ agent: launch.agent, forkFrom: launch.forkFrom, prompt })
    if (prompts.length > 50) prompts.shift()
    return demo(launch)
  })
}

let transport: Transport
let runner: Runner
let quitting = false
const ready = (fake ? Promise.resolve('') : loginPath()).then((path) => {
  if (quitting) return
  transport = fake ? fakeTransport() : acpx(userData, path)
  runner = new Runner(
    transport,
    readFileSync(join(__dirname, 'preamble.md'), 'utf8'),
    (directory, event) => {
      if (event.type !== 'status') publishRunning()
      if (window && !window.isDestroyed() && store.currentFolder === basename(directory))
        window.webContents.send('runner:event', { folder: basename(directory), event })
    },
  )
})

// Publish one folder key per live run. No closed board's answer or profile
// crosses the bridge, even though its work counts toward the global chip.
function runningFolders() {
  return runner.runningDirectories().map((directory) => basename(directory))
}

function publishRunning() {
  if (window && !window.isDestroyed()) window.webContents.send('runner:running', runningFolders())
}

function historyItem(action: HistoryAction, label: string, accelerator: string) {
  // Native undo would affect only the focused text field, bypassing board history.
  return { label, accelerator, click: () => window?.webContents.send('board:history', action) }
}

function newBoard() {
  // On macOS the File menu survives the last window being closed.
  const win = window ?? openWindow()
  const send = () => win.webContents.send('board:new')
  if (win.webContents.isLoadingMainFrame()) win.webContents.once('did-finish-load', send)
  else send()
}

function openWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 840,
    minHeight: 520,
    title: 'Tangent',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: join(__dirname, 'bridge', 'preload.cjs'),
      backgroundThrottling: !hidden,
    },
  })
  window = win
  const contents = win.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  // Scope listeners to this window. Subframes must never inherit its file access.
  function handle<Args extends unknown[]>(channel: string, run: (...args: Args) => unknown) {
    contents.ipc.handle(channel, async (event, ...args: Args) => {
      if (event.senderFrame !== contents.mainFrame) throw new Error('Invalid board request.')
      try {
        return { value: await run(...args) }
      } catch (error) {
        if (channel.startsWith('agents:') || channel.startsWith('runner:'))
          return { error: safeIssue(error) }
        return { error: error instanceof Error ? error.message : String(error) }
      }
    })
  }
  handleFiles(win, store, handle)
  handle('theme:get', theme.get)
  handle('theme:set', theme.select)
  // Probe lifetime follows this window and its open board, not the lifetime
  // of user turns which can outlive both. An old reply cannot win an ABA switch.
  const probes = new Map<Agent, { id: string; controller: AbortController }>()
  function cancelProbes() {
    for (const probe of probes.values()) probe.controller.abort()
    probes.clear()
  }
  contents.on('destroyed', cancelProbes)
  contents.on('did-start-navigation', cancelProbes)
  function opened(board: Board): OpenBoard {
    cancelProbes()
    const folder = store.currentFolder
    if (!folder) throw new Error('No open board.')
    return { folder, directory: store.directory(folder), board }
  }
  // A flush or external board replacement can block the launch before
  // any provider is involved. Keep paths and raw parser details in main.
  function agentSnapshot(folder: string) {
    if (folder !== store.currentFolder) throw new AgentIssue('This board is no longer open.')
    try {
      return store.snapshot(folder)
    } catch {
      throw new AgentIssue('Cannot read or save board.json. Check the board folder and try again.')
    }
  }
  handle('agents:settings', () => readSettings(userData))
  handle('agents:save', (value: unknown) => {
    cancelProbes()
    return editSettings(userData, value)
  })
  handle('agents:availability', () => transport.availability())
  handle('agents:cancel', (id: unknown) => {
    if (typeof id !== 'string' || id.length !== 36) return
    for (const probe of probes.values()) if (probe.id === id) probe.controller.abort()
  })
  handle('agents:inspect', async (input: unknown) => {
    const parsed = inspectSchema.safeParse(input)
    if (!parsed.success) throw new AgentIssue('Invalid model request.')
    const { agent, folder, login, requestId } = parsed.data
    const { board, directory } = agentSnapshot(folder)
    const cwd = board.workdir ?? directory
    probes.get(agent)?.controller.abort()
    const controller = new AbortController()
    probes.set(agent, { controller, id: requestId })
    try {
      const result = await transport.inspect({ agent, choice: { login }, cwd }, controller.signal)
      controller.signal.throwIfAborted()
      const current = agentSnapshot(folder)
      if (current.board.id !== board.id || (current.board.workdir ?? current.directory) !== cwd)
        throw new AgentIssue('Board changed. Refresh models.')
      return result
    } finally {
      if (probes.get(agent)?.controller === controller) probes.delete(agent)
    }
  })
  handle('agents:profiles', () => transport.profiles())
  handle('runner:running', runningFolders)
  handle('runner:cancel-all', () => runner.cancelAll())
  // One click flushes one snapshot. No await here: all paths, profiles and
  // working directories belong to the same board before a switch or Stop all.
  handle('runner:start', (folder: string, runIds: string[]) => {
    const snapshot = agentSnapshot(folder)
    const settings = loadSettings(userData)
    const lastUsed = runner.validateBatch(snapshot, runIds, settings)
    saveSettings(userData, { ...settings, lastUsed })
    for (const id of runIds) {
      const run = snapshot.board.runs.find((r) => r.id === id)
      if (!run) throw new AgentIssue('Invalid run.')
      try {
        void runner.start({ ...snapshot, runId: run.id })
      } catch {
        // Failure to reserve one output folder must not strand its siblings.
        contents.send('runner:event', {
          folder,
          event: {
            runId: run.id,
            profile: run.profile,
            choice: run.choice,
            origin: { start: 'fresh', startReason: 'did not start' },
            cwd: snapshot.board.workdir ?? snapshot.directory,
            type: 'failed',
            endedAt: new Date().toISOString(),
            error: 'Cannot create the output folder. Check storage and permissions.',
          },
        })
      }
    }
    publishRunning()
  })
  handle('runner:cancel', (folder: string, runId: string) => {
    if (store.currentFolder === folder) runner.cancel(runId, store.directory(folder))
  })
  handle('runner:recover', (folder: string) => {
    const { board, directory } = agentSnapshot(folder)
    return runner.recover(directory, board)
  })
  handle('board:list', () => {
    const entries = store.list()
    return { entries, preferred: store.preferred(entries) }
  })
  handle('board:load', (folder?: string) => opened(store.load(folder)))
  handle('board:create', () => opened(store.create()))
  handle('board:rename', (folder: string, title: string) => store.rename(folder, title))
  handle('board:finder', (folder: string) => shell.showItemInFolder(store.directory(folder)))
  // Copy the displayed snapshot, including edits the store may still be debouncing.
  // The sandbox gets no clipboard read access.
  handle('board:copy-path', (jsonLines: string) => {
    if (typeof jsonLines !== 'string') throw new Error('Expected path text.')
    return clipboard.writeText(jsonLines)
  })
  handle('board:workdir', async (folder: string, action: 'choose' | 'reset') => {
    cancelProbes()
    if (action === 'reset') return store.setWorkdir(folder, null)
    const result = await dialog.showOpenDialog(win, {
      message: 'Choose the folder agents work in for this board',
      properties: ['openDirectory'],
    })
    const path = result.filePaths[0]
    if (result.canceled || !path || win.isDestroyed()) return null
    cancelProbes()
    return store.setWorkdir(folder, path)
  })
  handle('board:trash', async (folder: string) => {
    // Confirm the actual board name in main. The renderer cannot bypass the prompt
    // or redirect Trash to the repository chosen as the working directory.
    const entry = store.list().find((entry) => entry.folder === folder)
    if (!entry || 'error' in entry) throw new Error('Cannot move an unreadable board.')
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      message: `Move “${entry.title}” to the Trash?`,
      detail: 'You can restore the board folder from the Trash in Finder.',
      buttons: ['Cancel', 'Move to Trash'],
      defaultId: 0,
      cancelId: 0,
    })
    if (response !== 1 || win.isDestroyed()) return 'cancelled'
    if (store.currentFolder === folder) cancelProbes()
    await store.trash(folder, (directory) => shell.trashItem(directory))
    return store.currentFolder ? 'removed' : 'closed'
  })
  contents.ipc.on('board:save', (event, board: Board, folder: string) => {
    if (event.senderFrame !== contents.mainFrame || typeof folder !== 'string') return
    try {
      store.save(board, folder)
    } catch (error) {
      report(error)
    }
  })

  // Both the red close button and Cmd+Q take this path. On a failed write keep the
  // board in memory and visible so the owner can recover the text and retry.
  win.on('close', (event) => {
    try {
      store.flush()
    } catch (error) {
      event.preventDefault()
      report(error)
    }
  })
  win.on('closed', () => {
    window = undefined
  })
  if (!hidden) win.once('ready-to-show', () => win.show())
  void win.loadFile(join(__dirname, 'renderer', 'index.html'))
  return win
}

void Promise.all([app.whenReady(), ready]).then(() => {
  if (quitting) return
  theme = loadTheme(userData, (id) => {
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send('theme:changed', id)
  })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        role: 'appMenu',
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          {
            label: 'Settings…',
            accelerator: 'CmdOrCtrl+,',
            click: () => window?.webContents.send('agents:show'),
          },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      {
        label: 'File',
        submenu: [
          {
            label: 'New Board',
            accelerator: 'CmdOrCtrl+N',
            click: newBoard,
          },
        ],
      },
      {
        label: 'Edit',
        submenu: [
          historyItem('undo', 'Undo', 'CmdOrCtrl+Z'),
          historyItem('redo', 'Redo', 'Shift+CmdOrCtrl+Z'),
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
      { label: 'View', submenu: [theme.menu, { role: 'togglefullscreen' }] },
      { role: 'windowMenu' },
    ]),
  )
  openWindow()
  app.on('activate', () => {
    if (!window && !hidden) openWindow()
  })
})
// Unlike closing a Mac window, quitting must stop child work. Bound the
// cleanup wait in case an adapter never acknowledges cancellation.
app.once('will-quit', (event) => {
  // Cmd+Q can arrive before the login shell returns and the runner exists.
  quitting = true
  const stopping = runner?.shutdown()
  if (!stopping) return
  event.preventDefault()
  const timeout = setTimeout(() => app.quit(), 3000)
  void stopping.then(() => {
    clearTimeout(timeout)
    // An already-resolved stop can settle inside will-quit. Electron ignores
    // a second quit until the prevented native event has returned.
    setImmediate(() => app.quit())
  })
})
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || hidden) app.quit()
})
