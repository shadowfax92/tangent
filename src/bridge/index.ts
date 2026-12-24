/** Renderer capabilities. File actions take a board key, never an arbitrary target path. */
import type {
  AgentSettings,
  Profile,
  SettingsState,
  SettingsEdit,
  Availability,
  Inspection,
  Catalog,
} from '../agents'
import type { ThemeId } from '../themes'
import type { Board, RunEvent, FileRef } from '../board-document'
import type { BoardEntry, BoardSummary } from '../board-store'

export type HistoryAction = 'undo' | 'redo'
// The absolute directory is for comparing a save's cwd only. Machine
// operations still accept the folder key and resolve it again in main.
export type OpenBoard = { folder: string; directory: string; board: Board }
export type Preview =
  | { kind: 'image' | 'html'; src: string }
  | { kind: 'markdown'; text: string }
  | { kind: 'quickLook' }
export type FileAction = 'open' | 'reveal'

export interface Bridge {
  getTheme(): Promise<ThemeId>
  setTheme(id: ThemeId): Promise<void>
  onTheme(listener: (id: ThemeId) => void): () => void
  list(): Promise<{ entries: BoardEntry[]; preferred?: string }>
  load(folder?: string): Promise<OpenBoard>
  create(): Promise<OpenBoard>
  rename(folder: string, title: string): Promise<BoardSummary>
  workdir(folder: string, action: 'choose' | 'reset'): Promise<BoardSummary | null>
  showInFinder(folder: string): Promise<void>
  trash(folder: string): Promise<'cancelled' | 'closed' | 'removed'>
  pickImage(folder: string): Promise<FileRef | null>
  importFile(folder: string, file: File, imagesOnly: boolean): Promise<FileRef | undefined>
  preview(folder: string, file: FileRef): Promise<Preview>
  fileAction(folder: string, file: FileRef, action: FileAction): Promise<void>
  onClosePreview(listener: () => void): () => void
  copyPath(jsonLines: string): Promise<void>
  save(board: Board, folder: string): void
  agentSettings(): Promise<SettingsState>
  saveAgentSettings(settings: SettingsEdit): Promise<AgentSettings>
  availability(): Promise<Availability>
  inspect(request: Inspection): Promise<Catalog>
  cancelInspection(id: string): Promise<void>
  profiles(): Promise<Profile[]>
  onSettings(listener: () => void): () => void
  startRuns(folder: string, runIds: string[]): Promise<void>
  cancelAll(): Promise<void>
  runningFolders(): Promise<string[]>
  onRunning(listener: (folders: string[]) => void): () => void
  cancelRun(folder: string, runId: string): Promise<void>
  recoverRuns(folder: string): Promise<RunEvent[]>
  onRun(listener: (update: { folder: string; event: RunEvent }) => void): () => void
  onNewBoard(listener: () => void): () => void
  onSaveError(listener: (message: string) => void): () => void
  onHistory(listener: (action: HistoryAction) => void): () => void
}

declare global {
  interface Window {
    tangent: Bridge
  }
}
