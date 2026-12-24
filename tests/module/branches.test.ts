/** Independent path enumeration checks branch visibility on small graphs exhaustively. */
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { projectBranches } from '../../src/canvas/branches'
import { note } from '../fixtures'

const ids = [...'ABCDE']
const pairs = ids.flatMap((from, i) => ids.slice(i + 1).map((to) => ({ id: from + to, from, to })))

test.each([undefined, false, true])(
  'every five-block DAG and fold mask, group collapsed = %s',
  (collapsed) => {
    const groups =
      collapsed === undefined
        ? []
        : [
            {
              id: 'B',
              title: 'Pair',
              blockIds: ['B', 'C'],
              collapsed,
              arrows: [{ id: 'G', to: 'D' }],
            },
          ]
    for (let e = 0; e < 1024; e++) {
      const arrows = pairs.filter((_, i) => e & (1 << i))
      // Enumerate paths as lists of ordinary owners. A group route skips its
      // member's fold even when an ordinary link is present alongside it.
      function paths(id: string): string[][] {
        const routes = arrows
          .filter((a) => a.to === id)
          .flatMap((a) => paths(a.from).map((p) => [...p, a.from]))
        if (groups.length && id === 'D') routes.push(...paths('B'), ...paths('C'))
        return routes.length ? routes : [[]]
      }
      const all = ids.map((id) => ({ id, paths: paths(id) }))
      for (let mask = 0; mask < 32; mask++) {
        const blocks = ids.map((id, i) => ({ ...note, id, folded: Boolean(mask & (1 << i)) }))
        const folds = new Set(blocks.filter((b) => b.folded).map((b) => b.id))
        const { reached, controls, openFor } = projectBranches({ blocks, arrows, groups })
        const reversed = projectBranches({
          blocks: blocks.toReversed(),
          arrows: arrows.toReversed(),
          groups,
        })
        const hidden = new Set([...controls.values()].flatMap((c) => [...c.hidden]))
        for (const target of all) {
          const min = Math.min(...target.paths.map((p) => p.filter((id) => folds.has(id)).length))
          const open = openFor(target.id)
          assert.equal(reached.has(target.id), min === 0)
          assert.equal(hidden.has(target.id), min > 0)
          assert.equal(open.length, min)
          assert.equal(open.join(), reversed.openFor(target.id).join())
          assert(!open.includes(target.id))
          if (!min) continue
          const next = projectBranches({
            blocks: blocks.map((b) => (open.includes(b.id) ? { ...b, folded: false } : b)),
            arrows,
            groups,
          })
          assert(next.reached.has(target.id))
          for (const id of reached) assert(next.reached.has(id))
        }
      }
    }
  },
  20000,
)
