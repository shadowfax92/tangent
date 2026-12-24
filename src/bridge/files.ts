/** Window-scoped file operations. Only the main process turns board references into OS paths. */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { type BrowserWindow, dialog, protocol, shell } from 'electron'
import type { FileRef } from '../board-document'
import type { BoardStore, ImportSource } from '../board-store'
import type { FileAction, Preview } from './index'

export function handleFiles(
  win: BrowserWindow,
  store: BoardStore,
  handle: <Args extends unknown[]>(channel: string, run: (...args: Args) => unknown) => void,
) {
  // srcdoc inherits the app's script policy. Serve one document under an
  // unrelated scheme so only the sandboxed frame can run inline scripts.
  // The URL is single-use and carries no folder name or file path.
  let pending: { url: string; html: string } | undefined
  protocol.handle('tangent-preview', (request) => {
    if (!pending || request.url !== pending.url) return new Response(null, { status: 404 })
    const { html } = pending
    pending = undefined
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'",
      },
    })
  })
  win.once('closed', () => protocol.unhandle('tangent-preview'))
  win.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && event.url !== pending?.url) event.preventDefault()
  })
  // Key events inside the sandbox never bubble into the parent dialog.
  // Deliver Escape from Electron without giving the frame a messaging API.
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'Escape') return
    const frame = win.webContents.focusedFrame
    if (frame && frame !== win.webContents.mainFrame) {
      event.preventDefault()
      win.webContents.send('board:close-preview')
    }
  })

  handle('board:pick-image', async (folder: string) => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Add image',
      properties: ['openFile'],
      filters: [
        {
          name: 'Images',
          extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico'],
        },
      ],
    })
    const path = result.filePaths[0]
    if (result.canceled || !path || win.isDestroyed()) return null
    return (await store.importFile(folder, path, true)) ?? null
  })
  handle('board:import', (folder: string, source: ImportSource, imagesOnly: boolean) =>
    store.importFile(folder, source, imagesOnly),
  )
  handle('board:preview', async (folder: string, file: FileRef): Promise<Preview> => {
    const path = store.assetPath(folder, file.path)
    if (file.mediaType.startsWith('image/')) {
      const data = await readFile(path, 'base64')
      return { kind: 'image', src: `data:${file.mediaType};base64,${data}` }
    }
    if (file.mediaType === 'text/markdown' || file.mediaType === 'text/x-markdown') {
      return { kind: 'markdown', text: await readFile(path, 'utf8') }
    }
    if (file.mediaType === 'text/html') {
      const url = `tangent-preview://document/${randomUUID()}`
      pending = { url, html: await readFile(path, 'utf8') }
      return { kind: 'html', src: url }
    }
    win.previewFile(path, file.name)
    return { kind: 'quickLook' }
  })
  handle('board:file-action', async (folder: string, file: FileRef, action: FileAction) => {
    const path = store.assetPath(folder, file.path)
    if (action === 'reveal') shell.showItemInFolder(path)
    if (action === 'open') {
      const error = await shell.openPath(path)
      if (error) throw new Error(error)
    }
  })
}
