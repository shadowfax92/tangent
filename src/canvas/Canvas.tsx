/** The canvas converts window input and React Flow gestures into reversible document commands. */
import {
  ConnectionMode,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  type OnConnectEnd,
  type SelectionChange,
  SelectionMode,
  useKeyPress,
  useReactFlow,
  useReactFlowStoreApi,
  type XYPosition,
} from '@xyflow/react'
import {
  type CSSProperties,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import { type Agent, type AgentSettings, agentIds, agents as registry } from '../agents'
import type { Board, BoardSettings, Command, FileRef } from '../board-document'
import { ArrowLoop } from '../board-document/graph'
import { canEditInstructions } from '../board-document/instructions'
import { AnswerScope } from './AnswerScope'
import { useDrawing, type Size, type Sizes } from './drawing'
import {
  AnswerMeasure,
  ArrangeMeasure,
  type ArrangeRequest,
  PlacementMeasure,
} from './ArrangeMeasure'
import {
  boundsOf,
  CollapseAction,
  GroupCard,
  GroupFrame,
  type FrameNode,
  GroupOutlines,
} from './Groups'
import { FitMeasure, zoomLimits } from './FitMeasure'
import { AnswerEdge, ArrowHeads, ArrowPreview } from './Arrows'
import { BlockNode, type CanvasNode } from './BlockNode'
import { Toolbar, KeyList } from './Chrome'
import { BranchButton, useBranchLayout } from './BranchButton'
import { savedWidths } from './cardWidth'
import { projectBranches } from './branches'
import { BoardHistory } from './history'
import { useFileImports } from './imports'
import { inInstructions, type Tool, shortcutFor, type ZoomAction } from './keys'
import { PathPanel } from './PathPanel'
import { placeGroupChild } from './answerLayout'
import { expandedHeight, metrics, placementNodes, replyPosition, reveal } from './placement'
import { PreviewSheet } from './Preview'
import { RunControls } from './RunControls'
import { usePlacement } from './usePlacement'
import type { Rect } from './arrange'
import { useRuns, type Launch } from './useRuns'

const edgeTypes = { answer: AnswerEdge }
const nodeTypes = { block: BlockNode, card: GroupCard, frame: GroupFrame }

// Only an explicit gesture opens the source. Keep that change atomic
// with the validated arrow, including a retry with narrower answer scope.
function interactiveLink(command: Command): Command {
  if (command.type !== 'connect') return command
  return {
    type: 'batch',
    commands: [command, { type: 'setFolded', id: command.arrow.from, folded: false }],
  }
}

function selectionChanges(changes: SelectionChange[]) {
  return (previous: Set<string>) => {
    const next = new Set(previous)
    for (const { id, selected } of changes) {
      if (selected) next.add(id)
      else next.delete(id)
    }
    return next
  }
}

type CanvasProps = {
  initial: Board
  expanded?: ReadonlySet<string>
  expand: (id: string) => void
  busy: boolean
  cancelPlacement: RefObject<(() => void) | undefined>
  folder: string
  directory: string
  settings: BoardSettings
  preferences?: AgentSettings
  remember: (agents: Agent[]) => void
  onEdit: (folder: string, count: number) => void
  enqueueImport: (action: () => Promise<void>) => void
}

export function Canvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <Workspace {...props} />
    </ReactFlowProvider>
  )
}

function Workspace({
  initial,
  expanded,
  expand,
  busy,
  cancelPlacement,
  folder,
  directory,
  settings,
  onEdit,
  enqueueImport,
  preferences,
  remember,
}: CanvasProps) {
  const [board, setBoard] = useState(initial)
  const [blocks, selectBlocks] = useState(new Set<string>())
  const [arrows, selectArrows] = useState(new Set<string>())
  const [editing, setEditing] = useState<string>()
  const [tool, setTool] = useState<Tool>('select')
  const [pathOpen, setPathOpen] = useState(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [preview, setPreview] = useState<FileRef>()
  const runMenu = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLElement>(null)
  const focusedNode = useRef<string | undefined>(undefined)
  const flow = useReactFlow<CanvasNode | FrameNode>()
  const { optionsStore, connectionStore } = useReactFlowStoreApi()
  const panning = useKeyPress('Space')
  const selecting = tool === 'select' && !panning
  const [sizes, setSizes] = useState<Sizes>(() => new Map())
  const rememberSize = useCallback(
    (id: string, size: Size) =>
      setSizes((previous) => new Map(previous).set(id, { ...previous.get(id), ...size })),
    [],
  )
  const [measuring, setMeasuring] = useState<string>()

  const [history] = useState(
    () =>
      new BoardHistory(initial, (next) => {
        // Hand off before React paints. The store owns the debounce and the quit flush.
        // Unmounting a focused node drops focus to the body without a blur
        // event. Remember its owner while the previous drawing still exists.
        focusedNode.current =
          document.activeElement?.closest<HTMLElement>('.react-flow__node')?.dataset.id
        window.tangent.save(next, folder)
        onEdit(folder, next.blocks.length)
        setBoard(next)
        setError(undefined)
        setEditing((id) => (next.blocks.some((block) => block.id === id) ? id : undefined))
      }),
  )

  const { title, workdir } = settings
  useLayoutEffect(() => {
    setBoard(history.syncSettings({ title, workdir }))
  }, [history, title, workdir])

  const finish = useCallback(() => {
    history.finish()
    setEditing(undefined)
    setTool('select')
  }, [history])

  const selectBlock = useCallback((id: string) => {
    selectBlocks(new Set([id]))
    selectArrows(new Set())
  }, [])

  // Visiting a hidden input is explicit and durable. Compose the shortest
  // opening route, target group and camera into one undoable gesture.
  const visit = useCallback(
    (id: string, center = false) => {
      const current = history.current
      const target = current.blocks.find((block) => block.id === id)
      if (!target) return
      finish()
      const commands: Command[] = projectBranches(current)
        .openFor(id)
        .map((id) => ({ type: 'setFolded', id, folded: false }))
      const group = current.groups.find((g) => g.collapsed && g.blockIds.includes(id))
      if (group) commands.push({ type: 'setGroup', id: group.id, collapsed: false })
      const area = canvas.current
      if (area) {
        const { zoom } = current.view
        const size = metrics()
        const width = savedWidths(current.runs, size)(target)
        const view = center
          ? {
              x: area.clientWidth / 2 - (target.x + width / 2) * zoom,
              y: area.clientHeight / 2 - (target.y + size.height / 2) * zoom,
              zoom,
            }
          : reveal(area, target, current.view, width)
        commands.push({ type: 'view', view })
      }
      history.dispatch({ type: 'batch', commands })
      selectBlock(id)
    },
    [history, finish, selectBlock],
  )
  const visitChange = useCallback((id: string) => visit(id, true), [visit])
  const toggleBranch = useCallback(
    (id: string) => {
      if (!selecting || busy || connectionStore.getState().connection.inProgress) return
      const current = history.current
      const owner = projectBranches(current).controls.get(id)
      if (!owner || current.groups.some((g) => g.collapsed && g.blockIds.includes(id))) return
      finish()
      history.dispatch({ type: 'setFolded', id, folded: !owner.folded })
    },
    [selecting, busy, history, finish, connectionStore],
  )

  const {
    nodes,
    flowNodes,
    frames,
    edges,
    path,
    answers,
    answerLinks,
    selectedLink,
    byRun,
    cardId,
    cards,
    memberToCard,
    branches,
    concealedBlockIds,
    outlines,
    moves,
    map,
    cardHeight,
    labelHeight,
    compact,
    blockData,
  } = useDrawing({
    board,
    expanded,
    expand,
    selected: blocks,
    selectedArrows: arrows,
    editing,
    measuring,
    sizes,
    rememberSize,
    history,
    finish,
    panning,
    folder,
    preview: setPreview,
    visitChange,
    toggleBranch,
  })
  useBranchLayout(canvas, nodes, board.view.zoom)

  // Undo, deletion and collapse can remove nodes and edges from the drawing.
  // Never let an invisible selection turn the next Delete into a hidden edit.
  useLayoutEffect(() => {
    const activeNodes = nodes.filter((node) => node.selected)
    const activeEdges = edges.filter((edge) => edge.selected)
    if (activeNodes.length !== blocks.size) selectBlocks(new Set(activeNodes.map((n) => n.id)))
    if (activeEdges.length !== arrows.size) selectArrows(new Set(activeEdges.map((e) => e.id)))
    if (editing && concealedBlockIds.has(editing)) finish()
    const connection = connectionStore.getState().connection
    if (connection.inProgress && !nodes.some((node) => node.id === connection.fromNode.id))
      optionsStore.getState().cancelConnection()
  }, [
    nodes,
    edges,
    blocks,
    arrows,
    editing,
    concealedBlockIds,
    finish,
    connectionStore,
    optionsStore,
  ])

  useLayoutEffect(() => {
    const id = focusedNode.current
    if (!id || nodes.some((n) => n.id === id)) return
    focusedNode.current = undefined
    const owner = branches.openFor(id)[0] ?? id
    const target = memberToCard.get(owner) ?? owner
    const host = canvas.current?.querySelector<HTMLElement>(
      `.react-flow__node[data-id="${CSS.escape(target)}"]`,
    )
    const button = host?.querySelector<HTMLElement>('.branch-button,.expand-group')
    const next = button ?? host ?? canvas.current
    next?.focus({ preventScroll: true })
  }, [nodes, branches, memberToCard])

  const selected = nodes.filter((node) => node.selected)
  const [arranging, setArranging] = useState<ArrangeRequest>()
  const arrangeSelection = selected.length > 1 || selected[0]?.type === 'card'
  function autoArrange() {
    finish()
    const ids = arrangeSelection
      ? selected.flatMap((node) => cards.get(node.id)?.group.blockIds ?? [node.id])
      : []
    setArranging({ board: history.current, ids: new Set(ids) })
  }
  const finishArrange = useCallback((message?: string) => {
    setArranging(undefined)
    if (message) setNotice(message)
  }, [])
  useLayoutEffect(() => {
    // A run can land while previews load. Never publish measurements of
    // an older graph over that answer or a newly opened board.
    if (busy) setArranging(undefined)
    else if (arranging && board !== arranging.board)
      finishArrange('Board changed. Try Auto arrange again.')
  }, [arranging, busy, board, finishArrange])
  const canCollapse = selected.length > 1 && selected.every((node) => node.type === 'block')
  const collapse = useCallback(() => {
    if (!canCollapse) return
    const existing = board.groups.find(
      (group) =>
        group.blockIds.length === blocks.size && group.blockIds.every((id) => blocks.has(id)),
    )
    const id = existing?.id ?? crypto.randomUUID()
    const result = history.dispatch(
      existing
        ? { type: 'setGroup', id, collapsed: true }
        : { type: 'group', id, blockIds: [...blocks] },
    )
    if (result?.dissolved) {
      setNotice(
        history.current.arrows.length > board.arrows.length
          ? 'The group arrow was not moved. The blocks you took now point at its target themselves.'
          : 'The group arrow was not moved. The blocks you took still feed its target.',
      )
    }
    selectBlock(cardId(id))
  }, [canCollapse, board.groups, board.arrows, blocks, history, selectBlock, cardId])

  const [fitting, setFitting] = useState<{
    action: 'fit' | 'fitSelection'
    board: Board
    selection: Set<string>
    editing?: string
  }>()
  // Keep the target identity fixed, but render the latest nodes so More
  // can change their height while images load. A pan, selection change or
  // board switch cancels the pending measurement by unmounting it.
  useLayoutEffect(() => {
    if (
      fitting &&
      (busy ||
        fitting.board !== board ||
        fitting.selection !== blocks ||
        fitting.editing !== editing)
    )
      setFitting(undefined)
  }, [board, blocks, editing, busy, fitting])
  const finishFit = useCallback((message?: string) => {
    setFitting(undefined)
    if (message) setNotice(message)
  }, [])
  const zoom = useCallback(
    (action: ZoomAction) => {
      if (action === 'fitSelection' || action === 'fit') {
        const targets = action === 'fit' ? nodes : selected
        if (targets.length) setFitting({ action, board, selection: blocks, editing })
        else if (action === 'fitSelection') setNotice('Select a block or group to zoom in.')
        return
      }
      if (action === 'resetZoom') void flow.zoomTo(1)
      if (action === 'in') void flow.zoomIn()
      if (action === 'out') void flow.zoomOut()
    },
    [flow, selected, nodes, board, blocks, editing],
  )

  const startEditing = useCallback(
    (id: string) => {
      selectBlock(id)
      setEditing(id)
    },
    [selectBlock],
  )

  const togglePath = useCallback(() => setPathOpen((open) => !open), [])

  const imports = useFileImports({
    canvas,
    folder,
    view: board.view,
    history,
    busy,
    editing,
    enqueue: enqueueImport,
    select: (ids) => {
      selectBlocks(ids)
      selectArrows(new Set())
      setTool('select')
    },
    notice: setNotice,
  })

  // Projected node IDs never enter the document. Both a direct drop and
  // creation of a connected block resolve the source the same way.
  const connect = useCallback(
    (from: string, to: string): Command => {
      const group = cards.get(from)?.group
      const id = crypto.randomUUID()
      return group
        ? { type: 'connectGroup', group: group.id, arrow: { id, to } }
        : {
            type: 'connect',
            arrow: { id, from, to, ...(answers.below(from).length && { parts: true }) },
          }
    },
    [cards, answers],
  )

  function changeParts(id: string, parts: boolean) {
    try {
      history.dispatch({ type: 'setParts', id, parts })
    } catch (error) {
      setNotice(
        error instanceof ArrowLoop
          ? 'Whole answer would create a loop. This arrow still sends this card only.'
          : 'Could not change this arrow.',
      )
    }
  }

  const create = useCallback(
    (point: XYPosition, from?: string) => {
      const id = crypto.randomUUID()
      const commands: Command[] = [
        {
          type: 'insert',
          block: {
            id,
            author: 'user',
            text: '',
            ...point,
            files: [],
            rev: 0,
            createdAt: new Date().toISOString(),
          },
        },
      ]
      if (from) {
        commands.push(interactiveLink(connect(from, id)))
        if (canvas.current)
          commands.push({ type: 'view', view: reveal(canvas.current, point, board.view) })
      }
      history.dispatch({ type: 'batch', commands })
      startEditing(id)
      setTool('block')
    },
    [board.view, history, startEditing, connect],
  )

  const { intent, begin, cancel, claim } = usePlacement(
    { board, folder, blocks, arrows, preferences },
    nodes,
    busy || !!editing,
    setNotice,
  )
  useLayoutEffect(() => {
    cancelPlacement.current = cancel
    return () => {
      cancelPlacement.current = undefined
    }
  }, [cancelPlacement, cancel])

  useEffect(() => window.tangent.onSaveError(setError), [])
  useEffect(
    () =>
      window.tangent.onHistory((action) => {
        cancel()
        if (
          !busy &&
          !preview &&
          !document.querySelector('dialog[open], .model-details:popover-open') &&
          !(document.activeElement instanceof HTMLInputElement)
        )
          history.replay(
            action,
            inInstructions(document.activeElement) ? 'setInstructions' : undefined,
          )
      }),
    [history, busy, preview, cancel],
  )
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(undefined), 2400)
    return () => clearTimeout(timer)
  }, [notice])

  const selectedId =
    selected.length === 1 && selected[0]?.type === 'block' ? selected[0].id : undefined
  const runs = useRuns({
    folder,
    directory,
    busy,
    board,
    history,
    notify: setNotice,
    preferences,
    remember,
    // The floating arrow inspector needs no launch predictions. In particular
    // it must not query automatic login profiles just to preview a link.
    path: selectedLink && !pathOpen ? undefined : path,
  })
  // RunCard follows the last formatted height at overview zoom. Keep
  // the interactive and inert measurements on the same anchor, including
  // when a compact edit makes the prompt shorter than its old cache.
  const rememberHeight = useCallback(
    (id: string, height?: number) => {
      if (height) rememberSize(id, { fullHeight: height })
    },
    [rememberSize],
  )
  const finishAndMeasure = useCallback(
    (id: string) => {
      // Tab and Run need the formatted parent before ResizeObserver can report
      // it. Temporarily render just this block in full at overview zoom.
      // Return the unscaled height now as the cache updates on the next render.
      flushSync(() => {
        finish()
        if (compact) setMeasuring(id)
      })
      const node = canvas.current?.querySelector<HTMLElement>(
        `.react-flow__node[data-id="${CSS.escape(id)}"] .block`,
      )
      const height = node ? expandedHeight(node) : undefined
      setMeasuring(undefined)
      rememberHeight(id, height)
      return height
    },
    [finish, compact, rememberHeight],
  )
  const commitLaunch = useCallback(
    (request: Launch, height?: number, obstacles?: Rect[]) => {
      runs.start(request, height, obstacles)
      selectBlocks(new Set())
      selectArrows(new Set())
    },
    [runs],
  )
  const launch = useCallback(
    (request: Launch) => {
      const { id, choices } = request
      if (
        busy ||
        !preferences ||
        !choices.length ||
        !nodes.some((n) => n.id === id && n.type === 'block' && n.data.block.author === 'user')
      )
        return
      runMenu.current?.hidePopover()
      if (concealedBlockIds.size) {
        finish()
        begin({ ...request, kind: 'run' })
      } else commitLaunch(request, finishAndMeasure(id))
    },
    [busy, nodes, preferences, concealedBlockIds, finish, begin, commitLaunch, finishAndMeasure],
  )
  const reply = useCallback(
    (parent: CanvasNode) => {
      if (parent.type === 'card' || concealedBlockIds.size) {
        finish()
        begin({ kind: 'reply', id: parent.id })
        return
      }
      const fullHeight = finishAndMeasure(parent.id) ?? parent.fullHeight
      create(
        replyPosition({ ...parent, fullHeight }, placementNodes(flow.getNodes()), history.current),
        parent.id,
      )
    },
    [create, flow, history, finish, finishAndMeasure, concealedBlockIds, begin],
  )

  function placeMeasured(obstacles: Rect[], height?: number) {
    // A receipt may have won the race. Leave a live request mounted so
    // the next render measures that board before claiming the intent.
    if (!intent || history.current !== board || !claim()) return
    const parent = nodes.find((n) => n.id === intent.id)
    if (!parent) return
    rememberHeight(parent.id, height)
    const spacing = metrics()
    for (const node of nodes) {
      if (node.type === 'card')
        obstacles.push({
          ...node.position,
          width: node.width ?? spacing.width,
          height: Math.max(cardHeight, node.measured?.height ?? 0),
        })
    }
    if (intent.kind === 'run') {
      commitLaunch(intent, height, obstacles)
    } else if (intent.kind === 'drop' || parent.type === 'card') {
      const start =
        intent.kind === 'drop'
          ? intent.drop
          : { x: parent.position.x, y: parent.position.y + cardHeight + spacing.rowGap }
      create(placeGroupChild(start, obstacles, spacing, labelHeight), parent.id)
    } else {
      create(replyPosition({ ...parent, fullHeight: height }, nodes, board, obstacles), parent.id)
    }
  }
  const single = selected.length === 1 && !arrows.size ? selected[0] : undefined
  const disclosure = single?.type === 'block' ? single.data.branch : undefined
  const activity = single?.type === 'card' ? single.data.activity : disclosure?.activity
  // The first C can arrive as soon as the canvas paints. Install shortcuts before
  // paint so the first click cannot reach the pane with the default tool still active.
  useLayoutEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        busy ||
        preview ||
        document.querySelector('dialog[open], .model-details:popover-open') ||
        event.target instanceof HTMLInputElement ||
        document.querySelector(
          '.board-settings:popover-open, .zoom-menu:popover-open, #theme-menu:popover-open',
        )
      )
        return
      // Tab through toolbar and answer controls without creating a reply.
      if (
        event.key === 'Tab' &&
        event.target instanceof Element &&
        event.target.closest('header, .answer-scope, .branch-tools')
      )
        return
      if (inInstructions(event.target)) {
        // Keep IME, text selection, Tab and button activation native. Boards
        // still handles app-wide shortcuts independently of the canvas.
        const action = shortcutFor(event, true)
        if (action === 'undo' || action === 'redo') {
          event.preventDefault()
          history.replay(action, 'setInstructions')
        } else if (action === 'finish' && event.target instanceof HTMLElement) {
          event.target.blur()
        }
        return
      }
      const action = shortcutFor(event, Boolean(editing))
      // Boards owns app-wide shortcuts, even while switching canvases.
      if (!action || action === 'newBoard' || action === 'stop' || action === 'settings') return
      if (event.repeat && (action === 'child' || action === 'run')) return
      cancel()
      if (action === 'child') {
        const id = editing ?? (blocks.size === 1 && blocks.values().next().value)
        const parent = id && flow.getNode(id)
        if (parent && parent.type !== 'frame') {
          event.preventDefault()
          if (!event.repeat) reply(parent)
        }
        return
      }
      // In particular, don't let Chromium undo a second time inside the textarea.
      event.preventDefault()
      switch (action) {
        case 'run':
          if (!event.repeat && selectedId) launch({ id: selectedId, choices: runs.picked })
          return
        case 'undo':
        case 'redo':
          history.replay(action)
          return
        case 'fold':
          if (selectedId && !arrows.size) toggleBranch(selectedId)
          return
        case 'collapse':
          if (!event.repeat) collapse()
          return
        case 'expand':
          history.dispatch({
            type: 'batch',
            commands: [...cards]
              .filter(([id]) => blocks.has(id))
              .map(([, { group }]) => ({ type: 'setGroup', id: group.id, collapsed: false })),
          })
          return
        case 'in':
        case 'out':
        case 'resetZoom':
        case 'fit':
        case 'fitSelection':
          zoom(action)
          return
        case 'all':
          selectBlocks(new Set(nodes.map((b) => b.id)))
          selectArrows(new Set(edges.map((a) => a.id)))
          return
        case 'finish':
          optionsStore.getState().cancelConnection()
          if (!editing) {
            selectBlocks(new Set())
            selectArrows(new Set())
          }
          finish()
          return
        case 'help':
          dialog.current?.showModal()
          return
        case 'image':
          if (!event.repeat) imports.pick()
          return
        case 'preview':
          if (blocks.size === 1)
            setPreview(board.blocks.find((block) => blocks.has(block.id))?.files[0])
          return
        case 'path':
          if (!event.repeat) togglePath()
          return
        case 'select':
        case 'hand':
        case 'block':
        case 'arrow':
          setTool(action)
          return
        case 'remove':
          // Disconnect explicit edges first. Removing a block also removes every
          // incident arrow, including any outside the selection rectangle.
          history.dispatch({
            type: 'batch',
            commands: [
              ...edges
                .filter((e) => e.selected)
                .map(({ id }) => ({ type: 'disconnect' as const, id })),
              ...nodes
                .filter((n) => n.selected)
                .flatMap(({ id }) => cards.get(id)?.group.blockIds ?? [id])
                .map((id) => ({ type: 'remove' as const, id })),
            ],
          })
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [
    history,
    editing,
    blocks,
    arrows,
    nodes,
    edges,
    cards,
    collapse,
    zoom,
    finish,
    flow,
    optionsStore,
    busy,
    board.blocks,
    imports,
    launch,
    runs.picked,
    reply,
    selectedId,
    toggleBranch,
    cancel,
    preview,
    togglePath,
  ])

  // A click can beat React Flow's viewport setup on first paint. The section
  // and controlled view already define the full screen-to-board transform.
  function placeAt(event: { clientX: number; clientY: number }, from?: Pick<CanvasNode, 'id'>) {
    const bounds = canvas.current?.getBoundingClientRect()
    if (!bounds) return
    const { x, y, zoom } = board.view
    // A new arrow points at the middle of the top edge. C places the top left corner.
    // The new card has the default width, however wide its parent is.
    const width = from ? metrics().width : 0
    const point = {
      x: (event.clientX - bounds.left - x) / zoom - width / 2,
      y: (event.clientY - bounds.top - y) / zoom,
    }
    if (from && (cards.has(from.id) || concealedBlockIds.size)) {
      // Treat a pending drop like Tab. Selection changes, Escape and a
      // board switch must all cancel it while hidden images are decoding.
      finish()
      begin({ kind: 'drop', id: from.id, drop: point })
    } else create(point, from?.id)
  }

  const dropArrow: OnConnectEnd = (event, { fromNode }) => {
    // A document mouseup can outlive Esc, a board switch or undo of the origin.
    if (
      busy ||
      !connectionStore.getState().connection.inProgress ||
      !fromNode ||
      !flow.getNode(fromNode.id) ||
      !('clientX' in event)
    )
      return
    // The whole block accepts a drop, even if no React Flow handle
    // snapped. Only a release on the board may create a new block.
    const hit = document.elementFromPoint(event.clientX, event.clientY)
    const to = hit?.closest<HTMLElement>('.react-flow__node')?.dataset.id
    if (to === fromNode.id && cards.has(to)) return
    if (to && cards.has(to)) {
      setNotice('Expand the group to connect a block.')
    } else if (to) {
      try {
        const command = connect(fromNode.id, to)
        try {
          history.dispatch(interactiveLink(command))
        } catch (reason) {
          // A drop on a new block cannot close a loop. For existing targets,
          // retry only an implicit opt-in. A real back edge still fails.
          if (!(reason instanceof ArrowLoop) || command.type !== 'connect' || !command.arrow.parts)
            throw reason
          const { id, from } = command.arrow
          history.dispatch(interactiveLink({ type: 'connect', arrow: { id, from, to } }))
          setNotice('Connected this card only. Whole answer would create a loop.')
        }
      } catch (reason) {
        setNotice(reason instanceof Error ? reason.message : 'Cannot connect those blocks.')
      }
    } else if (hit?.closest('.react-flow') && !hit.closest('.react-flow__panel, .group-header')) {
      placeAt(event, fromNode)
    }
  }

  const changeView = useCallback(
    (view: Board['view']) => {
      history.dispatch({ type: 'view', view }, 'view')
    },
    [history],
  )

  return (
    <main
      inert={busy}
      onPointerDownCapture={({ target }) => {
        // Expanding text and resizing cards only change the rectangles.
        // Let the existing placement measure the new geometry before commit.
        // Resizing an unselected card still withdraws it by selecting that card.
        if (target instanceof Element && target.closest('.more, .resize-image, .width-corner'))
          return
        cancel()
      }}
    >
      <Toolbar
        board={board}
        zoom={zoom}
        tool={tool}
        arrange={autoArrange}
        arranging={!!arranging}
        arrangeSelection={arrangeSelection}
        choose={(name) => (name === 'image' ? imports.pick() : setTool(name))}
        pathOpen={pathOpen}
        togglePath={togglePath}
        showKeys={() => dialog.current?.showModal()}
      />
      <KeyList dialog={dialog} />
      {preview && (
        <PreviewSheet folder={folder} file={preview} close={() => setPreview(undefined)} />
      )}
      <section
        ref={canvas}
        tabIndex={-1}
        data-overview={compact}
        aria-label="Canvas"
        onDragOver={imports.onDragOver}
        onDrop={imports.onDrop}
        style={
          {
            '--pan-x': `${board.view.x}px`,
            '--pan-y': `${board.view.y}px`,
            '--zoom': board.view.zoom,
          } as CSSProperties
        }
        data-tool={panning ? 'pan' : tool}
        data-dim={pathOpen && !!path}
        data-creating={tool === 'block' && !editing}
        onDoubleClick={(event) => {
          // Box selection delivers pane clicks on pointerup, without a click count.
          if (event.target instanceof Element && event.target.matches('.react-flow__pane')) {
            placeAt(event)
          }
        }}
      >
        {fitting && (
          <FitMeasure
            key={fitting.action}
            nodes={fitting.action === 'fit' ? nodes : selected}
            runs={fitting.action === 'fit' ? fitting.board.runs : undefined}
            finish={finishFit}
          />
        )}
        {intent && (
          <PlacementMeasure
            source={{
              block: intent.kind === 'drop' || cards.has(intent.id) ? undefined : intent.id,
              group: cards.get(intent.id)?.group.id,
              retry: intent.kind === 'run' ? intent.retry : undefined,
            }}
            board={board}
            blockData={blockData}
            sizes={sizes}
            measured={placeMeasured}
            failed={() => {
              if (history.current === board && claim())
                setNotice('Unable to measure this board. Try again.')
            }}
          />
        )}
        {arranging && !busy && board === arranging.board && (
          <ArrangeMeasure
            request={arranging}
            blockData={blockData}
            sizes={sizes}
            history={history}
            finish={finishArrange}
          />
        )}
        {runs.answer && (
          <AnswerMeasure
            key={runs.answer.runId}
            result={runs.answer}
            board={board}
            blockData={blockData}
            history={history}
            sizes={sizes}
          />
        )}
        <ArrowHeads />
        <ReactFlow<CanvasNode | FrameNode>
          onError={(code, message) => console.warn(`RF ${code} ${message}`)}
          nodes={flowNodes}
          edges={edges}
          onlyRenderVisibleElements
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={(changes) => {
            const selection = changes.getByType('select').filter((change) => !frames.has(change.id))
            if (selection.length) selectBlocks(selectionChanges(selection))
            const resized = changes
              .getByType('dimensions')
              .filter((change) => !frames.has(change.id))
            if (!resized.length) return
            setSizes((previous) => {
              const next = new Map(previous)
              for (const { id, dimensions } of resized) {
                const fullHeight =
                  compact || editing === id ? previous.get(id)?.fullHeight : dimensions?.height
                next.set(id, { ...dimensions, fullHeight })
              }
              return next
            })
          }}
          onEdgesChange={(changes) => {
            const selection = changes.getByType('select')
            if (selection.length) selectArrows(selectionChanges(selection))
          }}
          connectionMode={ConnectionMode.Loose}
          connectionLineComponent={ArrowPreview}
          connectOnClick={false}
          autoPanOnConnect={false}
          connectionRadius={0}
          onConnectStart={() => setNotice(undefined)}
          onConnectEnd={dropArrow}
          elementsSelectable={selecting}
          nodesDraggable={selecting}
          nodeDragThreshold={0}
          autoPanOnNodeDrag={false}
          autoPanOnSelection={false}
          selectionOnDrag={selecting}
          selectionMode={SelectionMode.Partial}
          multiSelectionKeyCode="Shift"
          deleteKeyCode={null}
          selectionKeyCode={null}
          disableKeyboardA11y
          onPaneClick={(event) => {
            if (tool === 'block' && !editing) {
              placeAt(event)
            }
          }}
          onNodeContextMenu={(event, node) => {
            if (node.type !== 'block' || node.data.block.author !== 'user') return
            event.preventDefault()
            finish()
            selectBlock(node.id)
            const menu = runMenu.current
            if (!menu) return
            menu.showPopover()
            menu.style.left = `${Math.min(event.clientX, window.innerWidth - menu.offsetWidth)}px`
            menu.style.top = `${Math.min(event.clientY, window.innerHeight - menu.offsetHeight)}px`
          }}
          onNodeClick={(event, node) => {
            if (node.type === 'frame') return
            if (node.type === 'block' && node.data.block.unread)
              history.update({ type: 'unread', id: node.id, value: false })
            // React Flow retains a selection while dragging any one member.
            // A plain click without a drag should return to just that block.
            if (selecting && !event.shiftKey && (blocks.size > 1 || arrows.size)) {
              selectBlock(node.id)
            }
          }}
          onNodeDoubleClick={(_event, node) => {
            if (!selecting || node.type === 'frame') return
            if (node.type === 'card') {
              history.dispatch({ type: 'setGroup', id: node.data.group.id, collapsed: false })
            } else startEditing(node.id)
          }}
          onNodeDrag={(_event, origin, moving) =>
            nodes.some((n) => n.id === origin.id) &&
            history.dispatch(
              {
                type: 'batch',
                commands: moving.filter((n) => nodes.some((v) => v.id === n.id)).flatMap(moves),
              },
              'move',
            )
          }
          onNodeDragStop={() => history.finish()}
          viewport={board.view}
          defaultViewport={initial.view}
          onViewportChange={changeView}
          onMoveEnd={() => history.finish()}
          panOnScroll
          panOnScrollSpeed={1}
          panOnDrag={tool === 'hand'}
          panActivationKeyCode="Space"
          zoomOnDoubleClick={false}
          zoomOnPinch
          zoomActivationKeyCode="Meta"
          {...zoomLimits}
          proOptions={{ hideAttribution: true }}
        >
          <MiniMap
            nodeClassName={(node) => (node.type === 'frame' ? 'frame' : '')}
            {...map}
            ariaLabel="Board map"
            pannable
            nodeBorderRadius={0}
            maskStrokeWidth={1}
            onClick={(_event, point) =>
              void flow.setCenter(point.x, point.y, { zoom: board.view.zoom })
            }
          />
          <GroupOutlines outlines={outlines} history={history} />
          <RunControls
            controls={{ ...runs, start: launch }}
            nodes={nodes}
            runs={board.runs}
            selected={!editing && selecting ? selectedId : undefined}
            reply={reply}
          />
        </ReactFlow>
        {selecting && !editing && (disclosure || !!activity?.length) && (
          <div className="branch-tools" role="toolbar" aria-label="Selected branch">
            {disclosure && single?.type === 'block' && (
              <BranchButton toolbar block={single.data.block} branch={disclosure} />
            )}
            {activity?.map(({ kind, id }) => (
              <button type="button" key={kind} onClick={() => visit(id)}>
                Show {kind}
              </button>
            ))}
          </div>
        )}
        {canCollapse && (
          <CollapseAction
            count={selected.length}
            view={board.view}
            collapse={collapse}
            bounds={boundsOf(
              selected.map(({ position, measured }) => ({
                ...position,
                width: measured?.width ?? 0,
                height: measured?.height ?? 0,
              })),
            )}
          />
        )}
        <div popover="auto" ref={runMenu} className="run-menu" role="menu">
          {agentIds.map((agent) => (
            <button
              key={agent}
              type="button"
              role="menuitem"
              disabled={!preferences}
              onClick={() => selectedId && launch({ id: selectedId, choices: [agent] })}
            >
              <span className="agent" data-agent={agent}>
                Run {registry[agent].name}
              </span>
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            disabled={!preferences}
            onClick={() => selectedId && launch({ id: selectedId, choices: agentIds })}
          >
            Run all agents
          </button>
        </div>
        {!board.blocks.length && (
          <div className="empty">
            {tool === 'block' ? (
              'Click to place a block'
            ) : (
              <>
                Press <kbd>C</kbd> and click, or double-click to add a block
              </>
            )}
          </div>
        )}
        {!pathOpen && selectedLink && (
          <div className="arrow-inspector">
            <AnswerScope link={selectedLink} change={changeParts} />
          </div>
        )}
        {notice && <div role="status">{notice}</div>}
        {error && <div role="alert">Unable to save this board. {error}</div>}
      </section>
      {pathOpen && (
        <PathPanel
          instructions={board.instructions ?? ''}
          readOnly={!canEditInstructions(board)}
          beginEdit={editing ? finish : undefined}
          edit={(text) => history.dispatch({ type: 'setInstructions', text }, 'instructions')}
          finishEdit={() => history.finish()}
          clear={() => {
            history.finish()
            history.dispatch({ type: 'setInstructions', text: '' })
          }}
          path={path}
          answerLinks={answerLinks}
          changeParts={changeParts}
          starts={runs.starts}
          blocks={board.blocks}
          reached={branches.reached}
          grouped={memberToCard}
          byRun={byRun}
          selectionCount={selected.filter((node) => node.type === 'block').length}
          select={visit}
          notify={setNotice}
        />
      )}
    </main>
  )
}
