import { ChildProcess, spawn } from 'child_process'
import { WebContents } from 'electron'

import {
  ISshSpawnFailure,
  ISshSpawnRequest,
  asSshStdin,
  isSshSpawnId,
  sanitizeSshSpawnRequest,
} from '../lib/ssh/ssh-spawn-channel'
import { findSystemSsh } from '../lib/ssh/find-system-ssh'
import * as ipcMain from './ipc-main'
import * as ipcWebContents from './ipc-webcontents'

/**
 * Runs `ssh` inside the main process.
 *
 * macOS attributes Local Network privacy to the bundle that opens the
 * socket. The renderer helper bundle is not registered with LaunchServices,
 * so connections it starts are dropped and the permission prompt never
 * appears. The main executable is the Desktop Plus app the system can
 * authorize.
 */

type SshOutputChunk = string | Buffer

interface ISshSession {
  readonly id: number
  readonly sender: WebContents
  readonly senderId: number
  readonly child: ChildProcess
  stdout: SshOutputChunk[]
  stderr: SshOutputChunk[]
  ready: boolean
  closed: boolean
  finished: boolean
  exitCode: number | null
  spawnError: ISshSpawnFailure | null
}

const sessions = new Map<string, ISshSession>()
const trackedSenders = new Set<number>()
let installed = false

export function installSshSpawnHandlers(): void {
  if (installed) {
    return
  }
  installed = true

  ipcMain.handle('ssh-spawn', async (event, request) => {
    const parsed = sanitizeSshSpawnRequest(request)
    if (parsed === null) {
      throw new Error('Invalid SSH spawn request')
    }
    return startSsh(event.sender, parsed)
  })

  ipcMain.on('ssh-spawn-start-io', (event, id, stdin) => {
    if (!isSshSpawnId(id)) {
      return
    }
    const session = sessions.get(sessionKey(event.sender.id, id))
    if (session === undefined) {
      return
    }
    startIo(session, asSshStdin(stdin) ?? Buffer.alloc(0))
  })

  ipcMain.on('ssh-spawn-kill', (event, id) => {
    if (!isSshSpawnId(id)) {
      return
    }
    const session = sessions.get(sessionKey(event.sender.id, id))
    session?.child.kill()
  })
}

function startSsh(
  sender: WebContents,
  request: ISshSpawnRequest
): number | null {
  trackSender(sender)

  const key = sessionKey(sender.id, request.id)
  if (sessions.has(key)) {
    throw new Error('SSH spawn id is already in use')
  }

  const child = spawn(findSystemSsh(), request.args, {
    env: spawnEnvironment(request.env),
    windowsHide: true,
  })

  const session: ISshSession = {
    id: request.id,
    sender,
    senderId: sender.id,
    child,
    stdout: [],
    stderr: [],
    ready: false,
    closed: false,
    finished: false,
    exitCode: null,
    spawnError: null,
  }
  sessions.set(key, session)

  if (request.encoding !== 'buffer') {
    child.stdout?.setEncoding(request.encoding)
    child.stderr?.setEncoding(request.encoding)
  }

  child.stdout?.on('data', (chunk: SshOutputChunk) => {
    onOutput(session, 'stdout', chunk)
  })
  child.stderr?.on('data', (chunk: SshOutputChunk) => {
    onOutput(session, 'stderr', chunk)
  })
  child.on('error', error => {
    session.spawnError = {
      message: error.message,
      code: errnoCode(error),
    }
  })
  child.on('close', code => {
    session.closed = true
    session.exitCode = code ?? 1
    if (session.ready) {
      finish(session)
    }
  })

  return child.pid ?? null
}

function startIo(session: ISshSession, stdin: Buffer): void {
  if (session.ready || session.finished) {
    return
  }
  // Buffer output until stdin is closed. `ready` stays false across this
  // synchronous write so chunks cannot be emitted ahead of the earlier ones.
  writeStdin(session, stdin)
  session.ready = true

  const stdout = session.stdout.splice(0)
  const stderr = session.stderr.splice(0)
  for (const chunk of stdout) {
    emitOutput(session, 'stdout', chunk)
  }
  for (const chunk of stderr) {
    emitOutput(session, 'stderr', chunk)
  }

  if (session.closed) {
    finish(session)
  }
}

function writeStdin(session: ISshSession, stdin: Buffer): void {
  const input = session.child.stdin
  if (input === null || session.closed) {
    return
  }

  input.on('error', error => {
    log.debug('SSH stdin closed', error)
  })
  if (stdin.length > 0) {
    input.write(stdin)
  }
  input.end()
}

function onOutput(
  session: ISshSession,
  stream: 'stdout' | 'stderr',
  chunk: SshOutputChunk
): void {
  if (session.finished) {
    return
  }
  if (!session.ready) {
    if (stream === 'stdout') {
      session.stdout.push(chunk)
    } else {
      session.stderr.push(chunk)
    }
    return
  }
  emitOutput(session, stream, chunk)
}

function emitOutput(
  session: ISshSession,
  stream: 'stdout' | 'stderr',
  chunk: SshOutputChunk
): void {
  if (session.finished || session.sender.isDestroyed()) {
    return
  }
  ipcWebContents.send(
    session.sender,
    'ssh-spawn-output',
    session.id,
    stream,
    chunk
  )
}

function finish(session: ISshSession): void {
  if (session.finished) {
    return
  }
  session.finished = true
  sessions.delete(sessionKey(session.senderId, session.id))
  if (session.sender.isDestroyed()) {
    return
  }
  ipcWebContents.send(
    session.sender,
    'ssh-spawn-exit',
    session.id,
    session.exitCode ?? 1,
    session.spawnError
  )
}

function trackSender(sender: WebContents): void {
  if (trackedSenders.has(sender.id)) {
    return
  }
  trackedSenders.add(sender.id)
  sender.once('destroyed', () => {
    trackedSenders.delete(sender.id)
    for (const [key, session] of sessions) {
      if (session.senderId !== sender.id) {
        continue
      }
      sessions.delete(key)
      session.finished = true
      session.child.kill()
    }
  })
}

function spawnEnvironment(
  extra: Readonly<Record<string, string>>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  for (const [key, value] of Object.entries(extra)) {
    env[key] = value
  }
  return env
}

function sessionKey(senderId: number, id: number): string {
  return `${senderId}:${id}`
}

function errnoCode(error: Error): string | null {
  if (
    'code' in error &&
    typeof (error as NodeJS.ErrnoException).code === 'string'
  ) {
    return (error as NodeJS.ErrnoException).code ?? null
  }
  return null
}
