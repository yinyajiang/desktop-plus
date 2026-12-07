import { ChildProcess } from 'child_process'
import { EventEmitter } from 'events'
import { PassThrough, Writable } from 'stream'

import * as ipcRenderer from '../ipc-renderer'
import {
  resolveSshSpawnEncoding,
  sshSpawnEnv,
  SshSpawnEncoding,
} from './ssh-spawn-channel'

interface ISshMainSpawnOptions {
  readonly stdin?: string | Buffer
  readonly encoding?: BufferEncoding | 'buffer'
  readonly processCallback?: (process: ChildProcess) => void
}

interface ISshMainSpawnResult {
  readonly stdout: string | Buffer
  readonly stderr: string | Buffer
  readonly exitCode: number
  readonly stderrText: string
}

let nextSshSpawnId = 0

/**
 * Ask the main process to run `ssh` and present the child as a local
 * process so progress callbacks can still read its output.
 */
export async function spawnSshInMainProcess(
  args: readonly string[],
  askpassEnv: Readonly<Record<string, string | undefined>>,
  options: ISshMainSpawnOptions
): Promise<ISshMainSpawnResult> {
  const id = ++nextSshSpawnId
  const encoding: SshSpawnEncoding = resolveSshSpawnEncoding(options.encoding)
  const binary = encoding === 'buffer'
  // Narrow away `'buffer'` so stream text encoding stays a BufferEncoding.
  const textEncoding: BufferEncoding = encoding === 'buffer' ? 'utf8' : encoding
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  if (!binary) {
    stdout.setEncoding(textEncoding)
    stderr.setEncoding(textEncoding)
  }

  const stdoutChunks: Array<Buffer | string> = []
  const stderrChunks: Array<Buffer | string> = []
  stdout.on('data', (chunk: Buffer | string) => {
    stdoutChunks.push(chunk)
  })
  stderr.on('data', (chunk: Buffer | string) => {
    stderrChunks.push(chunk)
  })

  const stdinChunks: Buffer[] = []
  const stdin = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      stdinChunks.push(Buffer.from(chunk))
      callback()
    },
  })
  stdin.on('error', () => {})

  const proxy = new EventEmitter() as EventEmitter & {
    stdout: PassThrough
    stderr: PassThrough
    stdin: Writable
    exitCode: number | null
    signalCode: NodeJS.Signals | null
    pid: number | undefined
    kill: () => boolean
  }
  proxy.stdout = stdout
  proxy.stderr = stderr
  proxy.stdin = stdin
  proxy.exitCode = null
  proxy.signalCode = null
  proxy.pid = undefined
  proxy.kill = () => {
    ipcRenderer.send('ssh-spawn-kill', id)
    return true
  }

  let settled = false
  let completed = false
  let resolveResult: (result: ISshMainSpawnResult) => void = () => {}
  let rejectResult: (error: Error) => void = () => {}
  const done = new Promise<ISshMainSpawnResult>((resolve, reject) => {
    resolveResult = resolve
    rejectResult = reject
  })

  const finish = (
    exitCode: number,
    spawnError: { message: string; code: string | null } | null
  ) => {
    if (settled) {
      return
    }
    settled = true
    proxy.exitCode = exitCode
    proxy.emit('exit', exitCode, null)
    stdout.push(null)
    stderr.push(null)
    proxy.emit('close', exitCode, null)

    if (spawnError) {
      const error = new Error(spawnError.message) as NodeJS.ErrnoException
      if (spawnError.code) {
        error.code = spawnError.code
      }
      rejectResult(error)
      return
    }

    const stdoutResult = joinChunks(stdoutChunks, binary ? null : textEncoding)
    const stderrResult = joinChunks(stderrChunks, binary ? null : textEncoding)
    resolveResult({
      stdout: stdoutResult,
      stderr: stderrResult,
      exitCode,
      stderrText: coerceChunkText(stderrResult),
    })
  }

  const onOutput = (
    _event: unknown,
    outputId: number,
    stream: 'stdout' | 'stderr',
    chunk: string | Buffer | Uint8Array
  ) => {
    if (outputId !== id) {
      return
    }
    const target = stream === 'stdout' ? stdout : stderr
    target.push(toStreamChunk(chunk, binary))
  }
  const onExit = (
    _event: unknown,
    outputId: number,
    exitCode: number,
    spawnError: { message: string; code: string | null } | null
  ) => {
    if (outputId !== id) {
      return
    }
    finish(exitCode, spawnError)
  }

  ipcRenderer.on('ssh-spawn-output', onOutput)
  ipcRenderer.on('ssh-spawn-exit', onExit)

  try {
    const pid = await ipcRenderer.invoke('ssh-spawn', {
      id,
      args,
      env: sshSpawnEnv(askpassEnv),
      encoding,
    })
    if (typeof pid === 'number') {
      proxy.pid = pid
    }

    try {
      options.processCallback?.(proxy as unknown as ChildProcess)
    } finally {
      if (!stdin.writableEnded) {
        if (options.stdin === undefined) {
          stdin.end()
        } else {
          stdin.end(options.stdin)
        }
      }
      ipcRenderer.send('ssh-spawn-start-io', id, Buffer.concat(stdinChunks))
    }

    const result = await done
    completed = true
    return result
  } catch (error) {
    if (!completed) {
      ipcRenderer.send('ssh-spawn-kill', id)
    }
    throw error
  } finally {
    ipcRenderer.removeListener('ssh-spawn-output', onOutput)
    ipcRenderer.removeListener('ssh-spawn-exit', onExit)
  }
}

function toStreamChunk(
  chunk: string | Buffer | Uint8Array,
  binary: boolean
): string | Buffer {
  if (!binary) {
    return typeof chunk === 'string'
      ? chunk
      : Buffer.from(chunk).toString('utf8')
  }
  if (typeof chunk === 'string') {
    return Buffer.from(chunk)
  }
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
}

function joinChunks(
  chunks: ReadonlyArray<Buffer | string>,
  encoding: BufferEncoding | null
): string | Buffer {
  if (encoding === null) {
    return Buffer.concat(
      chunks.map(chunk =>
        typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      )
    )
  }

  return chunks.map(chunk => coerceChunkText(chunk)).join('')
}

function coerceChunkText(value: string | Buffer): string {
  return typeof value === 'string' ? value : value.toString('utf8')
}
