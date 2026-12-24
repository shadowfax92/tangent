/** Identical field notes in each theme so a changed color cannot hide a layout change. */
import type { Agent } from '../../src/agents'
import { apply, type Block, type Command, type Run } from '../../src/board-document'
import { BoardStore } from '../../src/board-store'

export function dawn(root: string) {
  const store = new BoardStore(root, (error) => {
    throw error
  })
  const board = store.create()
  const createdAt = '2026-12-20T06:30:00Z'
  const choice = { login: { kind: 'native' as const } }
  const commands: Command[] = [
    {
      type: 'setInstructions',
      text: 'Use local times. Label each recording with the site and microphone pair.',
    },
    { type: 'view', view: { x: 0, y: 0, zoom: 1 } },
  ]
  function receipt(run: Run) {
    commands.push({ type: 'setRun', id: run.id, run })
  }
  const ref = (blockId: string) => ({ blockId, rev: 1 })
  function note(
    id: string,
    x: number,
    y: number,
    title: string,
    text: string,
    from?: string,
    agent?: Agent,
  ) {
    const block: Block = {
      id,
      author: agent ? 'ai' : 'user',
      x,
      y,
      title,
      text,
      rev: 1,
      files: [],
      createdAt,
    }
    if (from && agent) {
      block.runId = `run-${id}`
      receipt({
        id: block.runId,
        blockId: from,
        agent,
        profile: '',
        choice,
        cwd: root,
        slot: 0,
        start: 'fresh',
        inputs: [ref(from)],
        outputs: [ref(id)],
        status: 'done',
        startedAt: createdAt,
        endedAt: createdAt,
        models: { session: { id: agent === 'claude' ? 'Sonnet' : 'Studio', source: 'config' } },
      })
    }
    commands.push({ type: 'insert', block })
    if (from) commands.push({ type: 'connect', arrow: { id: `${from}-${id}`, from, to: id } })
  }
  note('plan', 188, 32, 'Field session 04', 'Which spots give us a clean recording before sunrise?')
  note(
    'levels',
    38,
    176,
    'Listening posts',
    '| Site | Start | Peak |\n| --- | --- | --- |\n| Marsh | 05:10 | −12 dB |\n| Pines | 05:35 | −9 dB |\n\nLeave **five minutes** of room tone at each stop.',
    'plan',
    'claude',
  )
  note(
    'files',
    338,
    176,
    'File naming',
    'Keep the raw takes together. Add the location and take number before export.\n\n`marsh_0510_01.wav`\n\n> Keep both channels intact.',
    'plan',
    'codex',
  )
  note('route', 638, 32, 'North trail', 'Can we reach the hide without crossing the causeway?')
  receipt({
    id: 'route-check',
    blockId: 'route',
    agent: 'agy',
    choice,
    profile: '',
    cwd: root,
    slot: 0,
    inputs: [ref('route')],
    outputs: [],
    startedAt: createdAt,
    endedAt: createdAt,
    start: 'fresh',
    status: 'failed',
    error: 'The trail map was unavailable.',
  })
  note(
    'follow',
    38,
    498,
    'At the marsh',
    'Check wind direction. Point the pair away from the footbridge.',
    'levels',
  )
  note(
    'bag',
    338,
    498,
    'Packing list',
    '- Stereo pair and spare cable\n- Windscreens and dry bag\n- Two charged batteries',
    'files',
  )
  note('backup', 638, 393, 'Alternate route', 'Use the east gate if the path floods.')
  note(
    'timing',
    638,
    542,
    'From the east gate',
    'Allow **18 minutes** on foot. Leave the car park by `04:45`.',
    'backup',
    'agy',
  )
  note(
    'gain',
    38,
    635,
    'Recorder settings',
    'Set peaks below `−6 dBFS`. Avoid automatic gain control.',
    'follow',
    'codex',
  )
  note('takes', 938, 32, 'Previous takes', 'Listen for handling noise.')
  note('soundcheck', 938, 180, 'Equipment check', 'Bring a second stand.', 'takes')
  note('notes', 938, 390, 'Mix notes', 'Cut the first ten seconds from the bridge recording.')
  note('delivery', 938, 540, 'Final export', 'Stereo WAV, 48 kHz, 24 bit.', 'notes')

  commands.push(
    { type: 'group', id: 'past', blockIds: ['takes', 'soundcheck'] },
    { type: 'setGroup', id: 'past', title: 'Previous sessions', collapsed: true },
    { type: 'connectGroup', group: 'past', arrow: { id: 'sessions-notes', to: 'notes' } },
  )
  store.save(apply(board, { type: 'batch', commands }).board)
  store.flush()
  store.rename(board.id, 'Dawn chorus')
  return board.id
}
