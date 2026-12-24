# Tangent

A local Mac canvas for exploring ideas. Use npm and strict TypeScript. Vite builds the React renderer and esbuild bundles the Electron main process and sandboxed preload.

## Commands

- `npm install` installs the pinned tools and libraries locally.
- `npm run dev` builds and opens Tangent with a fresh temporary board folder, an isolated app profile and fake agents. The terminal prints the folder. Set `TANGENT_HIDDEN=1` for a hidden launch check that exits when the canvas is ready.
- `npm run check` runs `npm run typecheck`, `npm run lint`, `npm test` (Vitest), then `npm run test:e2e` (rebuild and run Playwright). Run it before reporting done.
- `npm run dist` builds an unsigned local app under `dist/Tangent-darwin-<arch>/Tangent.app`. On Apple Silicon, run `TANGENT_EXECUTABLE="$PWD/dist/Tangent-darwin-arm64/Tangent.app/Contents/MacOS/Tangent" npx playwright test` to exercise that package with hidden windows.

In normal packaged use the boards root is `~/Tangent/boards`. `TANGENT_HOME` replaces that directory directly. `TANGENT_USER_DATA` selects an isolated Electron profile. Never use the owner's real folders for development or tests. Keep work and commits local. No global installs, publishing, signing or notarization.

## Module map

- **Board document** lives in `src/board-document`. It owns version 1, parsing, serialization, graph invariants and reversible commands. Content revisions advance even on undo. Position changes preserve them. A group arrow makes every current member a parent of its target. Collapse and expansion change only the drawing.
- **Board store** lives in `src/board-store`. It lists folders by document edit time and remembers the last open folder in the app profile. It accepts snapshots only for the open board, debounces atomic writes and flushes before a switch or window close.
- **Bridge** lives in `src/bridge`. The preload exposes the typed `window.tangent` API. `src/main.ts` owns the native window, menu and window-scoped IPC handlers.
- **Canvas** lives in `src/canvas`. It renders blocks and collapsed group cards, translates input to commands and keeps undo history in memory. `drawing.ts` projects the document into visible nodes and arrows and gives expanded groups with arrows a passive frame endpoint. `cardWidth.ts` is the only reader of a saved width, so a card, its arrows and new-card placement agree on its size. `WidthCorners.tsx` owns the width gesture and saves nothing until release. Paths and runs use the full graph. `Boards.tsx` keeps the sidebar mounted and replaces the canvas after a successful switch. Keep colours and sizes in `theme.css`.
- The **runner** in `src/runner` owns agent requests, cancellation and durable results in main. Its **transport seam** isolates acpx and scripted sessions. The renderer applies live and recovered results through the same document command. The **board skill** in `src/runner/preamble.md` ships with the app and starts each new conversation.

## Answer context and compatibility

The board skill asks for one Markdown card by default, up to about 400 words with `## ` headings for longer replies. Ask for separate cards with “break it down”. On an existing reply this asks the agent to split its content without adding to it. Only an explicit request calls for `answer.json`. The skill goes to fresh sessions, so a saved conversation can keep the old instructions until its next fresh start.

All cards from one run share a save. When continuing a multi-card reply, `planRun` repeats the selected card before the new user messages, preserving path numbers and attachments. This includes siblings linked straight to the prompt. A single-card continuation sends just the new messages. Fresh starts and missing-save fallbacks send the full path.

New ordinary arrows from an answer card with linked parts use **Whole answer**. Drag to another block or empty space, or press Tab. Select the arrow or open Path on the destination to choose **This card only**. The choice controls fresh context and Copy. A continuing agent can still remember all parts in its saved session.

Version 1 stores only the opt-in as `parts: true` on the ordinary arrow. Older strict readers refuse boards containing this key. Before downgrading, use this build to switch those arrows to **This card only** or remove them, then close the board to flush it. The switch removes the key and can mark downstream answers as changed above. It leaves historical run inputs intact. Other version-specific keys, including group arrows, still require a compatible reader.

`contextArrows` adds the surviving generated subtree for prompt ordering, continuation checks and cycle detection. `layoutArrows` keeps Auto arrange independent of that projection. Preserve the matching `answer-` and `reply-` IDs and run output order created by `finishRun`. A manually restored link has a new ID and stays ordinary. Group arrows cover their members, and dissolving a group creates ordinary single-card links.

## Card width

Drag either right corner of a card, or focus its top right corner and use the arrow keys, Home or End. Text cards draw between 264 and 856 board units. Dragging back to 264 removes the saved `width`. Images without text keep their own resize handle.

`width` has been optional since the first version 1 boards, so older builds open resized boards and keep the values, though they draw most text cards at 264. Two kinds of saved width predate this gesture. Parts of an older multi-part answer saved 264 or less for their indented columns. They keep that width and their elbow arrows until widened. An image resized before it gained text can hold any width. It draws within the text limits, and the file keeps its value until someone resizes the card.

## Branch visibility

Use the chevron chip on the top edge of a card with outgoing ordinary arrows, or press F with one card selected. `projectBranches` follows `layoutArrows` before projecting groups. An independent open parent or group link keeps a shared block visible. The fold count measures hidden blocks. The arrow’s sent count measures extra agent inputs. Keep Path, Copy, run context and placement aware of the whole document.

A closed branch saves `folded: true` on its block. Opening it or removing its final ordinary child clears the key. Before downgrading to a strict reader without this field, open every fold, including those inside groups or other folds, then close the board to flush it. Other optional fields still require compatible readers.

## Five module rules

1. Every board change goes through `apply(board, command)` in the board document. Use its returned inverse to undo.
2. Keep the board document pure TypeScript, free of React, Electron and file access.
3. The renderer has no Node access. Cross the bridge for everything it needs from the machine.
4. Only the board store writes `board.json`.
5. A block's canvas position never affects what an agent is sent.

## Tests and comments

Test each module through its interface. Use temporary roots and profiles. Launch end-to-end tests with hidden, unfocused windows and `TANGENT_FAKE_AGENTS=1`. Reserve real agent tests for the opt-in `npm run smoke:agents` command. It makes one synthetic request per healthy approved profile. Set the Ark profile name for each selected agent in `TANGENT_SMOKE_CLAUDE`, `TANGENT_SMOKE_CODEX` or `TANGENT_SMOKE_AGY` for that command only. Never commit local profile names or credentials. Append `-- claude`, `-- codex` or `-- agy` to select just one.

Use `npm run smoke:agents -- --answers` for three fresh board prompts per approved profile. Both `plain` and `compare` expect one card of up to 400 words without a manifest. `compare` also requires an attached image. `breakdown` asks “break it down” and expects multiple cards. To repeat one case, append the agent and case name, for example `npm run smoke:agents -- --answers codex breakdown`.

Use `npm run smoke:agents -- --fork` for three synthetic turns per approved profile, one parent and two children. Append an agent to restrict the probe to that profile.

Two opt-in probes drive hidden Electron after `npm run build` or with `TANGENT_EXECUTABLE` pointing at the packaged executable. `npm run smoke:agents -- --stop` stops one counting turn and retries it once per approved profile. Append an agent to limit it. `npm run smoke:agents -- --flow` sends five synthetic turns across Claude and Codex, including two linked answers, continuations and a rerun after an edit. Both probes use temporary board and profile directories.

Give each new module a short docstring explaining its role. Explain process handoffs, ordering, run ID correlation, cancellation, persistence and the invariants that protect them. Leave straightforward code bare.
