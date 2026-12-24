/** acpx 0.27.1 prints malformed stdout lines verbatim, before its message
 * observer runs. Its runtime and fork helper expose no quiet flag. Filter
 * only the ACP pipe, leaving terminal tool output and process ownership alone. */
import { spawn, type SpawnOptions } from 'node:child_process'
import { Transform } from 'node:stream'

export function privateProtocol(argv: string[]) {
  return (command: string, args: string[], options: SpawnOptions) => {
    const child = spawn(command, args, options)
    const source = child.stdout
    if (
      !source ||
      command !== argv[0] ||
      args.length !== argv.length - 1 ||
      args.some((arg, i) => arg !== argv[i + 1])
    )
      return child
    // Match the pinned client's default 64 MiB frame bound. Accumulate bytes
    // across chunk boundaries so split UTF-8 and multiple replies stay intact.
    let parts: Buffer[] = []
    let size = 0
    const messages = new Transform({
      transform(chunk: Buffer, _, done) {
        let from = 0
        while (from < chunk.length) {
          const at = chunk.indexOf(10, from)
          const part = chunk.subarray(from, at < 0 ? chunk.length : at)
          size += part.length
          if (size > 64 * 1024 * 1024) {
            source.destroy()
            child.kill()
            this.push(null)
            return done()
          }
          parts.push(part)
          if (at < 0) break
          const line = Buffer.concat(parts, size)
          parts = []
          size = 0
          from = at + 1
          try {
            JSON.parse(line.toString('utf8').trim())
          } catch {
            continue
          }
          this.push(line)
          this.push('\n')
        }
        done()
      },
    })
    source.on('error', () => messages.end())
    child.stdout = source.pipe(messages)
    return child
  }
}
