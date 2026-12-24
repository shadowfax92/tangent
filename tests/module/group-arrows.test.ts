/** Check logical group links through the disk, history and context interfaces. */
import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { BoardHistory } from '../../src/canvas/history'
import { note } from '../fixtures'
import { expect, test } from 'vitest'
import {
  apply,
  changedAbove,
  parse,
  pathOf,
  serialize,
  type Board,
  type Command,
} from '../../src/board-document'
import { expectedIds, groupBoard, members, transcript } from '../group-fixture'

test('a group contributes every member and upstream note once in causal order', () => {
  const board = parse(serialize(groupBoard()))
  const expected = {
    messages: transcript(),
    inputs: expectedIds.map((blockId, i) => ({ blockId, rev: i + 1 })),
  }
  expect(pathOf(board, 'T')).toEqual(expected)
  board.arrows.push({ id: 'direct', from: 'm18', to: 'T' })
  board.arrows.reverse()
  board.blocks.reverse()
  expect(pathOf(board, 'T')).toEqual(expected)
})

function step(board: Board, command: Command) {
  const next = apply(board, command)
  const saved = parse(serialize(next.board))
  expect(saved).toEqual(next.board)
  const back = apply(saved, next.undo)
  expect(back.board).toEqual(board)
  expect(apply(back.board, back.undo).board).toEqual(saved)
  return saved
}
const feed = { type: 'connectGroup', group: 'G', arrow: { id: 'feed', to: 'T' } } as const

test('logical and effective refusals agree during editing and on reopen', () => {
  const board = step(groupBoard(false), feed)
  const group = board.groups[0]
  if (!group) throw Error('Missing fixture group')
  for (const [arrow, message] of [
    [{ id: 'feed', to: 'side' }, /Duplicate arrow id/],
    [{ id: 'a0', to: 'side' }, /Duplicate arrow id/],
    [{ id: 'again', to: 'T' }, /already exists/],
    [{ id: 'bad', to: 'missing' }, /missing block/],
    [{ id: 'own', to: 'm18' }, /own blocks/],
    [{ id: 'cycle', to: 'root' }, /loop/],
  ] as const) {
    expect(() => apply(board, { ...feed, arrow })).toThrow(message)
    const groups = [{ ...group, arrows: [feed.arrow, arrow] }]
    expect(() => parse(JSON.stringify({ ...board, groups }))).toThrow(message)
  }
  expect(() => apply(board, { ...feed, group: 'absent' })).toThrow(/Missing group/)
  for (const [arrow, message] of [
    [{ id: 'back', from: 'T', to: 'm01' }, /loop/],
    [{ id: 'feed', from: 'T', to: 'side' }, /Duplicate arrow id/],
  ] as const) {
    expect(() => apply(board, { type: 'connect', arrow })).toThrow(message)
    expect(() => parse(JSON.stringify({ ...board, arrows: [...board.arrows, arrow] }))).toThrow(
      message,
    )
  }
  for (const damaged of [
    { arrows: [] },
    { blockIds: [] },
    { arrows: [{ ...feed.arrow, from: 'm01' }] },
  ])
    expect(() => parse(JSON.stringify({ ...board, groups: [{ ...group, ...damaged }] }))).toThrow()
  const other = step(board, { ...feed, arrow: { id: 'second', to: 'down' } })
  expect(step(other, { type: 'disconnect', id: 'feed' }).groups[0]?.arrows).toEqual([
    { id: 'second', to: 'down' },
  ])
  expect(step(board, { type: 'disconnect', id: 'feed' })).toEqual(groupBoard(false))
})

test('deleting targets, members and whole cards removes exactly the incident links', () => {
  const board = groupBoard()
  expect(step(board, { type: 'remove', id: 'T' }).groups[0]?.arrows).toBeUndefined()
  const smaller = step(board, { type: 'remove', id: 'm20' })
  expect(pathOf(smaller, 'T').inputs).toHaveLength(21)
  const empty = step(board, {
    type: 'batch',
    commands: members.map((id) => ({ type: 'remove', id })),
  })
  expect(empty.groups).toEqual([])
  expect(pathOf(empty, 'T').inputs).toHaveLength(1)
})

test('dissolving only connects leaving sinks, skipping existing pairs and occupied ids', () => {
  const board = groupBoard()
  board.arrows.push({ id: 'feed:m09', from: 'm19', to: 'T' })
  const plain = step(board, { type: 'ungroup', id: 'G' })
  expect(plain.arrows.slice(board.arrows.length)).toEqual([
    { id: 'feed:m20', from: 'm20', to: 'T' },
    { id: 'feed:m18', from: 'm18', to: 'T' },
    { id: 'feed:m09:', from: 'm09', to: 'T' },
  ])
  expect(pathOf(plain, 'T')).toEqual(pathOf(board, 'T'))
  const open = step(board, { type: 'setGroup', id: 'G', collapsed: false })
  const split = step(open, { type: 'group', id: 'split', blockIds: ['m20', 'm01', 'lone'] })
  expect(split.arrows.slice(board.arrows.length)).toEqual([
    { id: 'feed:m20', from: 'm20', to: 'T' },
  ])
  expect(split.groups[0]?.arrows).toEqual([feed.arrow])
  expect(split.groups[1]?.arrows).toBeUndefined()
  expect(pathOf(split, 'T')).toEqual(pathOf(board, 'T'))
})

test('whole groups hand over their title and arrows unless a target is inside or upstream', () => {
  const open = step(groupBoard(), {
    type: 'setGroup',
    id: 'G',
    collapsed: false,
    title: 'Keep this',
  })
  const regroup = (extra: string[]) => ({
    type: 'group' as const,
    id: 'new',
    blockIds: [...members, ...extra],
  })
  const larger = step(open, regroup(['lone']))
  expect(larger.groups[0]).toMatchObject({ title: 'Keep this', arrows: [feed.arrow] })
  expect(pathOf(larger, 'T').inputs).toHaveLength(23)
  const linked = step(open, { type: 'connect', arrow: { id: 'after', from: 'T', to: 'lone' } })
  for (const extra of ['T', 'lone']) {
    const fallback = step(linked, regroup([extra]))
    expect(fallback.groups[0]?.arrows).toBeUndefined()
    expect(pathOf(fallback, 'T')).toEqual(pathOf(open, 'T'))
  }
  open.groups.push({
    id: 'second',
    blockIds: ['side', 'lone'],
    collapsed: false,
    title: 'Other',
    arrows: [
      { id: 'both', to: 'T' },
      { id: 'another', to: 'down' },
    ],
  })
  const merged = step(open, regroup(['side', 'lone']))
  expect(merged.groups[0]?.arrows).toEqual([feed.arrow, { id: 'another', to: 'down' }])
  for (const id of ['T', 'down']) expect(pathOf(merged, id).inputs).toHaveLength(24)
})

const choice = { login: { kind: 'native' } } as const
function reserve(board: Board, blockId: string) {
  return apply(board, {
    type: 'startRun',
    agent: 'claude',
    choice,
    id: blockId,
    blockId,
    slot: 0,
    startedAt: '2026-12-23T00:00:00Z',
  }).board
}
function finish(runId: string): Command {
  return {
    type: 'finishRun',
    position: { x: 0, y: 0 },
    result: {
      runId,
      choice,
      profile: '',
      cwd: '',
      endedAt: '2026-12-23T00:01:00Z',
      type: 'done',
      sessionId: 'save',
      text: 'Reply',
    },
  }
}

test.each([true, false])('answers join a feeding group at landing, collapsed=%s', (collapsed) => {
  const starting = reserve(groupBoard(), 'T')
  const answered = apply(starting, finish('T')).board
  const live = reserve(answered, 'm01')
  const before = apply(live, { type: 'setGroup', id: 'G', collapsed }).board
  const { board, undo } = apply(before, finish('m01'))
  expect(board.groups[0]?.blockIds).toContain('answer-m01')
  expect(pathOf(parse(serialize(board)), 'T').inputs).toHaveLength(23)
  expect(changedAbove(board, 'answer-T')?.id).toBe('answer-m01')
  expect(board.runs[0]).toEqual(answered.runs[0])
  const back = apply(board, undo)
  expect(back.board.groups).toEqual(before.groups)
  expect(apply(back.board, back.undo).board).toEqual(board)
  const collision = apply(before, { ...feed, arrow: { id: 'reply-m01', to: 'lone' } }).board
  expect(() => apply(collision, finish('m01'))).toThrow(/Duplicate answer/)
})

// Replay mixed edits and asynchronous run events through the actual history.
// Seeded sequences make a failure reproducible without logging board contents.
test.each([21, 64, 101, 300, 515, 900])(
  'history preserves context and round trips (seed %i)',
  (seed) => {
    const history = new BoardHistory(groupBoard(), () => {})
    let state = seed
    const random = (n: number) => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0
      return Math.floor((state / 2 ** 32) * n)
    }
    const pick = <T>(items: T[]) => items[random(items.length)]
    function action(board: Board, id: string): Command | 'undo' | 'redo' | undefined {
      const ids = board.blocks.map((b) => b.id)
      const target = pick(ids)
      const group = pick(board.groups)
      const link = pick([...board.arrows, ...board.groups.flatMap((g) => g.arrows ?? [])])
      if (!target || ids.length < 4) return { type: 'insert', block: { ...note, id } }
      switch (random(16)) {
        case 0:
          return 'undo'
        case 1:
          return 'redo'
        case 2:
          return { type: 'connect', arrow: { id, from: pick(ids) ?? target, to: target } }
        case 3:
          return link && { type: 'disconnect', id: link.id }
        case 4:
          return group && { type: 'setGroup', id: group.id, collapsed: !group.collapsed }
        case 5:
          return group && { type: 'ungroup', id: group.id }
        case 6:
          return { type: 'remove', id: target }
        case 7:
          return {
            type: 'batch',
            commands: [
              ...(link ? [{ type: 'disconnect' as const, id: link.id }] : []),
              ...(group?.collapsed ? group.blockIds : [target]).map((id) => ({
                type: 'remove' as const,
                id,
              })),
            ],
          }
        case 8: {
          const prompt = pick(board.blocks.filter((b) => b.author === 'user'))
          return (
            prompt && {
              type: 'startRun',
              id,
              slot: 0,
              choice,
              agent: 'claude',
              blockId: prompt.id,
              startedAt: note.createdAt,
            }
          )
        }
        case 9: {
          const run = pick(board.runs.filter((r) => r.status === 'running'))
          if (!run) return
          if (random(3) && ids.includes(run.blockId)) return finish(run.id)
          return {
            type: 'finishRun',
            result: {
              type: 'cancelled',
              runId: run.id,
              choice,
              cwd: '',
              profile: '',
              endedAt: note.createdAt,
            },
          }
        }
        case 10:
        case 11:
          if (group) return { ...feed, group: group.id, arrow: { id, to: target } }
          return
        case 12:
        case 13:
        case 14: {
          if (group?.collapsed) return { type: 'setGroup', id: group.id, collapsed: false }
          const visible = ids.filter(
            (id) => !board.groups.some((g) => g.collapsed && g.blockIds.includes(id)),
          )
          const selected = new Set(group && random(2) ? group.blockIds : [])
          for (let n = 0; n < 4; n++) {
            const next = pick(visible)
            if (next) selected.add(next)
          }
          if (selected.size >= 2) return { type: 'group', id, blockIds: [...selected] }
          return
        }
        default:
          return { type: 'insert', block: { ...note, id } }
      }
    }
    const paths = (board: Board) =>
      new Map(
        board.blocks.map((b) => [b.id, pathOf(board, b.id).inputs.map((input) => input.blockId)]),
      )
    for (let i = 0; i < 120; i++) {
      const before = history.current
      const move = action(before, `step${i}`)
      if (!move) continue
      const replay = move === 'undo' || move === 'redo'
      const update =
        !replay &&
        (move.type === 'startRun' ||
          (move.type === 'finishRun' && move.result.type === 'cancelled'))
      try {
        if (replay) history.replay(move)
        else if (update) history.update(move)
        else history.dispatch(move)
      } catch (error) {
        if (replay || (move.type !== 'connect' && move.type !== 'connectGroup')) throw error
        match(String(error), /loop|already exists|own blocks|point to itself/)
        equal(history.current, before)
        continue
      }
      const after = history.current
      if (after === before) continue
      const saved = serialize(after)
      deepStrictEqual(parse(saved), JSON.parse(JSON.stringify(after)))
      const now = paths(after)
      for (const path of now.values()) equal(new Set(path).size, path.length)
      if (replay || update) continue
      if (move.type !== 'finishRun') deepStrictEqual(before.runs, after.runs)
      if (move.type === 'setGroup' || move.type === 'ungroup' || move.type === 'group') {
        const old = paths(before)
        const fresh = move.type === 'group' ? after.groups.find((g) => g.id === move.id) : undefined
        const additions = fresh?.blockIds.flatMap((id) => old.get(id) ?? []) ?? []
        for (const [id, path] of old) {
          if (fresh?.arrows?.some((a) => path.includes(a.to)))
            deepStrictEqual(new Set(now.get(id)), new Set([...path, ...additions]))
          else deepStrictEqual(now.get(id), path)
        }
      }
      // Undo removes answer blocks but keeps the durable completion receipt.
      history.replay('undo')
      equal(serialize(history.current), serialize({ ...before, runs: after.runs }))
      history.replay('redo')
      equal(serialize(history.current), saved)
    }
  },
)
