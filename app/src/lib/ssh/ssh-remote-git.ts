import { spawn, ChildProcess } from 'child_process'
import { createHash } from 'crypto'
import { mkdir } from 'fs/promises'
import { tmpdir } from 'os'
import { join, posix } from 'path'
import { withSshAskpassEnv } from '../trampoline/trampoline-environment'
import { sshFailureMessage } from './ssh-failure-message'
import { findSystemSsh } from './find-system-ssh'
import { deleteMostRecentSSHCredential } from './ssh-credential-storage'
import {
  ISshRemoteLocation,
  buildRemoteCatCommand,
  buildRemoteExistenceCommand,
  buildRemoteFileBundleCommand,
  buildRemoteGitCommand,
  buildRemoteNoFollowDeleteCommand,
  buildRemoteNoFollowReadCommand,
  buildRemoteNoFollowWriteCommand,
  buildRemotePrefixReadCommand,
  buildRemoteRemoveFileCommand,
  buildRemoteStatCommand,
  RemoteFileIsDirectoryExit,
  RemoteFileMissingExit,
  RemoteFileSymlinkExit,
  RemoteFileTempExit,
  buildSshArgs,
  formatSshRemoteLocation,
  normalizeRemotePath,
  parseRemoteFileBundle,
  parseRemoteStat,
  parseSshRemoteLocation,
  resolveRemoteGitDir,
  resolveRemotePath,
  resolveRemoteWorkingTreeFile,
  shellQuote,
} from './ssh-remote-location'

export class SshRemoteError extends Error {
  public constructor(message: string, public readonly exitCode?: number) {
    super(message)
    this.name = 'SshRemoteError'
  }
}

/** The remote path is a symlink. Callers must not follow it. */
export class SshSymlinkError extends SshRemoteError {
  public constructor(path: string) {
    super(`Refusing to follow symbolic link ${path}.`, RemoteFileSymlinkExit)
    this.name = 'SshSymlinkError'
  }
}

/**
 * Run Git on a repository that lives on an SSH host.
 *
 * TODO: intentional gaps are documented in docs/ssh-remote-repositories.md.
 * Desktop's credential helper and hook UI stay on this machine. Git metadata
 * and working-tree bytes are read with the file helpers below.
 */

export type SshRepositoryProbe =
  | { kind: 'bare' }
  | { kind: 'regular'; topLevelWorkingDirectory: string; gitDir: string }
  | { kind: 'unsafe'; path: string }
  | { kind: 'missing'; message: string }

export interface ISshGitExecutionOptions {
  readonly stdin?: string | Buffer
  readonly encoding?: BufferEncoding | 'buffer'
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly processCallback?: (process: ChildProcess) => void
  readonly isBackgroundTask?: boolean
  readonly maxBuffer?: number
}

interface ISshCommandResult {
  readonly stdout: string | Buffer
  readonly stderr: string | Buffer
  readonly exitCode: number
  readonly stderrText: string
}

let controlMasterUnsupported = process.platform === 'win32'

export { findSystemSsh }
export { sshFailureMessage } from './ssh-failure-message'

export async function testSshConnection(
  location: ISshRemoteLocation
): Promise<void> {
  const result = await execRemoteCommand(location, 'true')
  if (result.exitCode !== 0) {
    throw new SshRemoteError(
      sshFailureMessage(result.stderrText, result.exitCode)
    )
  }
}

export async function getRemoteHome(
  location: ISshRemoteLocation
): Promise<string> {
  const result = await execRemoteCommand(location, 'printf %s "$HOME"')
  if (result.exitCode !== 0 || typeof result.stdout !== 'string') {
    throw new SshRemoteError(
      sshFailureMessage(result.stderrText, result.exitCode)
    )
  }

  if (!result.stdout.startsWith('/')) {
    throw new SshRemoteError(
      'The remote home directory is not an absolute POSIX path. A POSIX login shell is required.'
    )
  }

  return result.stdout
}

export async function expandRemotePath(
  location: ISshRemoteLocation,
  input: string
): Promise<string> {
  const trimmed = input.trim()
  if (trimmed === '~' || trimmed.startsWith('~/')) {
    const home = await getRemoteHome(location)
    if (trimmed === '~') {
      return home
    }

    return normalizeRemotePath(posix.join(home, trimmed.slice(2)))
  }

  if (!trimmed.startsWith('/')) {
    throw new SshRemoteError(
      'Enter an absolute remote path, or a path starting with ~.'
    )
  }

  return normalizeRemotePath(trimmed)
}

export interface IRemoteDirectoryEntry {
  readonly name: string
  readonly isGitRepository: boolean
}

export interface IRemoteDirectoryListing {
  readonly currentIsGitRepository: boolean
  readonly entries: ReadonlyArray<IRemoteDirectoryEntry>
}

export function parseRemoteDirectoryListing(
  stdout: string
): IRemoteDirectoryListing {
  let currentIsGitRepository = false
  const entries = new Array<IRemoteDirectoryEntry>()

  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine.length === 0) {
      continue
    }

    if (rawLine === '__CUR_GIT__') {
      currentIsGitRepository = true
      continue
    }

    const tabIndex = rawLine.indexOf('\t')
    if (tabIndex === -1) {
      continue
    }

    const marker = rawLine.slice(0, tabIndex)
    const name = rawLine.slice(tabIndex + 1)
    if (name.length === 0 || name === '.' || name === '..' || name === '.git') {
      continue
    }

    entries.push({
      name,
      isGitRepository: marker === '1',
    })
  }

  return { currentIsGitRepository, entries }
}

export async function listRemoteDirectoryEntries(
  location: ISshRemoteLocation,
  directory: string
): Promise<IRemoteDirectoryListing> {
  const script = [
    'cd -- "$1" || exit 1',
    'if [ -e .git ]; then printf "__CUR_GIT__\\n"; fi',
    'ls -1pa | while IFS= read -r entry; do',
    '  case "$entry" in',
    '    ./|../|.git/|"") continue ;;',
    '    */)',
    '      name=${entry%/}',
    '      if [ -e "$name/.git" ]; then',
    '        printf "1\\t%s\\n" "$name"',
    '      else',
    '        printf "0\\t%s\\n" "$name"',
    '      fi',
    '      ;;',
    '  esac',
    'done',
  ].join('\n')

  const result = await execRemoteCommand(
    location,
    `sh -c ${shellQuote(script)} sh ${shellQuote(directory)}`
  )
  if (result.exitCode !== 0 || typeof result.stdout !== 'string') {
    throw new SshRemoteError(
      sshFailureMessage(result.stderrText, result.exitCode)
    )
  }

  return parseRemoteDirectoryListing(result.stdout)
}

export async function listRemoteDirectories(
  location: ISshRemoteLocation,
  directory: string
): Promise<ReadonlyArray<string>> {
  const listing = await listRemoteDirectoryEntries(location, directory)
  return listing.entries.map(entry => entry.name)
}

export async function sshRemoteLocationExists(
  virtualPath: string
): Promise<boolean> {
  const location = parseSshRemoteLocation(virtualPath)
  if (!location) {
    return false
  }

  try {
    const result = await execRemoteCommand(
      location,
      `test -e ${shellQuote(location.remotePath)}`
    )
    return result.exitCode === 0
  } catch (error) {
    log.debug('SSH location check failed', error)
    return false
  }
}

export async function sshRemoteDirectoryExists(
  virtualPath: string
): Promise<boolean> {
  const location = parseSshRemoteLocation(virtualPath)
  if (!location) {
    return false
  }

  try {
    const result = await execRemoteCommand(
      location,
      `test -d ${shellQuote(location.remotePath)}`
    )
    return result.exitCode === 0
  } catch (error) {
    log.debug('SSH directory check failed', error)
    return false
  }
}

export async function readSshWorkingTreeFile(
  virtualPath: string,
  relativePath: string
): Promise<Buffer> {
  const location = requireSshLocation(virtualPath)
  const absolute = requireWorkingTreeFile(location, relativePath)
  return readSshAbsoluteFile(location, absolute)
}

export async function sshAbsoluteFileExists(
  location: ISshRemoteLocation,
  absolutePath: string
): Promise<boolean> {
  try {
    const result = await execRemoteCommand(
      location,
      buildRemoteExistenceCommand(absolutePath)
    )
    return result.exitCode === 0
  } catch (error) {
    log.debug('SSH file check failed', error)
    return false
  }
}

export async function readSshTextFile(
  location: ISshRemoteLocation,
  absolutePath: string
): Promise<string> {
  const result = await execRemoteCommand(
    location,
    buildRemoteCatCommand(absolutePath)
  )
  if (result.exitCode !== 0 || typeof result.stdout !== 'string') {
    throw new SshRemoteError(
      sshFailureMessage(result.stderrText, result.exitCode)
    )
  }

  return result.stdout
}

/** Read at most `maxBytes` from the start of an absolute remote file. */
export async function readSshFilePrefix(
  location: ISshRemoteLocation,
  absolutePath: string,
  maxBytes: number
): Promise<Buffer> {
  const result = await execRemoteCommand(
    location,
    buildRemotePrefixReadCommand(absolutePath, maxBytes),
    { encoding: 'buffer' }
  )
  if (result.exitCode !== 0 || !Buffer.isBuffer(result.stdout)) {
    throw new SshRemoteError(
      sshFailureMessage(result.stderrText, result.exitCode)
    )
  }

  if (result.stdout.length > maxBytes) {
    return Buffer.from(result.stdout.subarray(0, maxBytes))
  }

  return result.stdout
}

/**
 * `size` and `mtime` for an absolute remote file. Missing files and
 * connection failures return null so callers can treat them like a local
 * `stat` that threw.
 */
export async function statSshFile(
  location: ISshRemoteLocation,
  absolutePath: string
): Promise<{ size: number; mtime: Date } | null> {
  try {
    const result = await execRemoteCommand(
      location,
      buildRemoteStatCommand(absolutePath)
    )
    if (result.exitCode !== 0 || typeof result.stdout !== 'string') {
      return null
    }

    const parsed = parseRemoteStat(result.stdout)
    if (parsed === null) {
      return null
    }

    return {
      size: parsed.size,
      mtime: new Date(parsed.mtimeSeconds * 1000),
    }
  } catch (error) {
    log.debug('SSH stat failed', error)
    return null
  }
}

export async function readSshFileBundle(
  location: ISshRemoteLocation,
  directory: string,
  relativeFiles: readonly string[]
): Promise<Map<string, Buffer | null>> {
  const result = await execRemoteCommand(
    location,
    buildRemoteFileBundleCommand(directory, relativeFiles),
    { encoding: 'buffer' }
  )
  if (result.exitCode !== 0 || !Buffer.isBuffer(result.stdout)) {
    throw new SshRemoteError(
      sshFailureMessage(result.stderrText, result.exitCode)
    )
  }

  return parseRemoteFileBundle(result.stdout, relativeFiles)
}

/**
 * Read a working-tree text file. A missing file returns null. A symlink throws
 * {@link SshSymlinkError} instead of following it.
 */
export async function readSshTextFileNoFollow(
  virtualPath: string,
  relativePath: string
): Promise<string | null> {
  const location = requireSshLocation(virtualPath)
  const absolute = requireWorkingTreeFile(location, relativePath)
  const result = await execRemoteCommand(
    location,
    buildRemoteNoFollowReadCommand(absolute)
  )
  if (result.exitCode === RemoteFileMissingExit) {
    return null
  }
  assertNoFollowResult(result, absolute)
  if (typeof result.stdout !== 'string') {
    throw new SshRemoteError('SSH did not return text.')
  }
  return result.stdout
}

/**
 * Write a working-tree file without following a symlink. `contents` is the
 * process stdin, not part of the remote command.
 */
export async function writeSshWorkingTreeFile(
  virtualPath: string,
  relativePath: string,
  contents: string | Buffer
): Promise<void> {
  const location = requireSshLocation(virtualPath)
  const absolute = requireWorkingTreeFile(location, relativePath)
  const result = await execRemoteCommand(
    location,
    buildRemoteNoFollowWriteCommand(absolute),
    { stdin: contents }
  )
  assertNoFollowResult(result, absolute)
}

/** Delete a working-tree file. A symlink is left in place and reported. */
export async function deleteSshWorkingTreeFileNoFollow(
  virtualPath: string,
  relativePath: string
): Promise<void> {
  const location = requireSshLocation(virtualPath)
  const absolute = requireWorkingTreeFile(location, relativePath)
  const result = await execRemoteCommand(
    location,
    buildRemoteNoFollowDeleteCommand(absolute)
  )
  assertNoFollowResult(result, absolute)
}

function assertNoFollowResult(
  result: ISshCommandResult,
  absolutePath: string
): void {
  if (result.exitCode === 0) {
    return
  }
  if (result.exitCode === RemoteFileSymlinkExit) {
    throw new SshSymlinkError(absolutePath)
  }
  if (result.exitCode === RemoteFileIsDirectoryExit) {
    throw new SshRemoteError(`${absolutePath} is a directory.`, result.exitCode)
  }
  if (result.exitCode === RemoteFileTempExit) {
    throw new SshRemoteError(
      `Could not create a temporary file next to ${absolutePath}.`,
      result.exitCode
    )
  }
  if (result.exitCode === RemoteFileMissingExit) {
    throw new SshRemoteError(
      `No such file or directory: ${absolutePath}`,
      result.exitCode
    )
  }
  throw new SshRemoteError(
    sshFailureMessage(result.stderrText, result.exitCode),
    result.exitCode
  )
}

/** Remove one file inside the remote working tree. Directories are left alone. */
export async function removeSshWorkingTreeFile(
  virtualPath: string,
  relativePath: string
): Promise<void> {
  const location = requireSshLocation(virtualPath)
  const absolute = requireWorkingTreeFile(location, relativePath)
  const result = await execRemoteCommand(
    location,
    buildRemoteRemoveFileCommand(absolute)
  )
  if (result.exitCode !== 0) {
    throw new SshRemoteError(
      sshFailureMessage(result.stderrText, result.exitCode)
    )
  }
}

function requireSshLocation(virtualPath: string): ISshRemoteLocation {
  const location = parseSshRemoteLocation(virtualPath)
  if (!location) {
    throw new SshRemoteError('Not an SSH repository')
  }

  return location
}

function requireWorkingTreeFile(
  location: ISshRemoteLocation,
  relativePath: string
): string {
  const absolute = resolveRemoteWorkingTreeFile(
    location.remotePath,
    relativePath
  )
  if (absolute === null) {
    throw new SshRemoteError('The file path is outside the remote repository.')
  }

  return absolute
}

async function readSshAbsoluteFile(
  location: ISshRemoteLocation,
  absolutePath: string
): Promise<Buffer> {
  const result = await execRemoteCommand(
    location,
    buildRemoteCatCommand(absolutePath),
    { encoding: 'buffer' }
  )
  if (result.exitCode !== 0 || !Buffer.isBuffer(result.stdout)) {
    throw new SshRemoteError(
      sshFailureMessage(result.stderrText, result.exitCode)
    )
  }

  return result.stdout
}

/**
 * Ask the remote Git whether `virtualPath` is a working tree, and return the
 * repository root as another virtual path when it is.
 */
export async function probeSshRepository(
  virtualPath: string
): Promise<SshRepositoryProbe> {
  const location = parseSshRemoteLocation(virtualPath)
  if (!location) {
    return { kind: 'missing', message: 'Invalid SSH repository path.' }
  }

  let result: ISshCommandResult
  try {
    result = await execGitOverSsh(
      virtualPath,
      ['rev-parse', '--is-bare-repository', '--show-cdup', '--git-dir'],
      { encoding: 'utf8' }
    )
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Unable to run git over SSH.'
    return { kind: 'missing', message }
  }

  if (result.stderrText.includes('dubious ownership')) {
    return { kind: 'unsafe', path: location.remotePath }
  }

  if (result.exitCode !== 0 || typeof result.stdout !== 'string') {
    return {
      kind: 'missing',
      message: sshFailureMessage(result.stderrText, result.exitCode),
    }
  }

  if (result.stdout.startsWith('true\n')) {
    return { kind: 'bare' }
  }

  const match = result.stdout.match(/^(true|false)\n(.*)\n([\s\S]*)\n$/)
  if (match === null || match[1] === 'true') {
    return match && match[1] === 'true'
      ? { kind: 'bare' }
      : {
          kind: 'missing',
          message: 'This directory does not appear to be a Git repository.',
        }
  }

  const root = resolveRemotePath(location.remotePath, match[2])
  const gitDir = resolveRemoteGitDir(root, match[3].replace(/\n+$/, ''))
  return {
    kind: 'regular',
    topLevelWorkingDirectory: formatSshRemoteLocation({
      ...location,
      remotePath: root,
    }),
    gitDir,
  }
}

export async function execGitOverSsh(
  virtualPath: string,
  args: ReadonlyArray<string>,
  options: ISshGitExecutionOptions = {}
): Promise<ISshCommandResult> {
  const location = parseSshRemoteLocation(virtualPath)
  if (!location) {
    throw new SshRemoteError('Not an SSH repository')
  }

  const command = buildRemoteGitCommand(location.remotePath, args, options.env)
  log.debug(`SSH ${location.user}@${location.hostname} git ${args.join(' ')}`)
  return execRemoteCommand(location, command, options)
}

async function execRemoteCommand(
  location: ISshRemoteLocation,
  remoteCommand: string,
  options: ISshGitExecutionOptions = {}
): Promise<ISshCommandResult> {
  return withSshAskpassEnv(async (askpassEnv, token) => {
    const controlPath = await getControlPath(location)
    let result = await runSsh(
      location,
      remoteCommand,
      controlPath,
      askpassEnv,
      options
    )

    if (controlPath && isControlMasterUnsupported(result.stderrText)) {
      controlMasterUnsupported = true
      result = await runSsh(location, remoteCommand, null, askpassEnv, options)
    }

    if (isSshAuthFailure(result.stderrText, result.exitCode)) {
      await deleteMostRecentSSHCredential(token)
    }

    if (
      options.maxBuffer !== undefined &&
      options.maxBuffer !== Infinity &&
      byteLength(result.stdout) > options.maxBuffer
    ) {
      throw new SshRemoteError('stdout maxBuffer exceeded')
    }

    return result
  }, options.isBackgroundTask ?? false)
}

async function runSsh(
  location: ISshRemoteLocation,
  remoteCommand: string,
  controlPath: string | null,
  askpassEnv: Record<string, string | undefined>,
  options: ISshGitExecutionOptions
): Promise<ISshCommandResult> {
  const args = [...buildSshArgs(location, controlPath), remoteCommand]
  try {
    // The renderer helper is a nested bundle macOS will not grant Local
    // Network access. Spawn from the main process, which is the app itself.
    if (process.type === 'renderer') {
      const { spawnSshInMainProcess } = await import('./ssh-main-spawn')
      return await spawnSshInMainProcess(args, askpassEnv, options)
    }
    return await spawnSsh(findSystemSsh(), args, askpassEnv, options)
  } catch (error) {
    throw asSshSpawnError(error)
  }
}

function spawnSsh(
  sshPath: string,
  args: string[],
  askpassEnv: Record<string, string | undefined>,
  options: ISshGitExecutionOptions
): Promise<ISshCommandResult> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (result: ISshCommandResult) => {
      if (settled) {
        return
      }
      settled = true
      resolve(result)
    }
    const fail = (error: unknown) => {
      if (settled) {
        return
      }
      settled = true
      reject(asSshSpawnError(error))
    }

    let child: ChildProcess
    try {
      child = spawn(sshPath, args, {
        env: spawnEnvironment(askpassEnv),
        windowsHide: true,
      })
    } catch (error) {
      fail(error)
      return
    }

    const encoding =
      options.encoding === 'buffer' ? null : options.encoding ?? 'utf8'
    if (encoding) {
      child.stdout?.setEncoding(encoding)
      child.stderr?.setEncoding(encoding)
    }

    const stdoutChunks: Array<Buffer | string> = []
    const stderrChunks: Array<Buffer | string> = []

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdoutChunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(chunk)
    })

    options.processCallback?.(child)

    child.on('error', error => {
      fail(error)
    })
    child.on('close', code => {
      const stdout = joinChunks(stdoutChunks, encoding)
      const stderr = joinChunks(stderrChunks, encoding)
      finish({
        stdout,
        stderr,
        exitCode: code ?? 1,
        stderrText: coerceChunkText(stderr),
      })
    })

    if (!child.stdin) {
      return
    }

    if (options.stdin === undefined) {
      child.stdin.end()
    } else {
      child.stdin.end(options.stdin)
    }
  })
}

function joinChunks(
  chunks: ReadonlyArray<Buffer | string>,
  encoding: BufferEncoding | null
): string | Buffer {
  if (encoding === null) {
    return Buffer.concat(chunks.map(chunk => Buffer.from(chunk)))
  }

  return chunks.join('')
}

function coerceChunkText(value: string | Buffer): string {
  return typeof value === 'string' ? value : value.toString('utf8')
}

function byteLength(value: string | Buffer): number {
  return typeof value === 'string' ? Buffer.byteLength(value) : value.length
}

function spawnEnvironment(
  extra: Record<string, string | undefined>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value
    }
  }

  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) {
      delete env[key]
    } else {
      env[key] = value
    }
  }

  return env
}

async function getControlPath(
  location: ISshRemoteLocation
): Promise<string | null> {
  if (controlMasterUnsupported) {
    return null
  }

  const directory = join(tmpdir(), 'dplus-ssh')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const hash = createHash('sha256')
    .update(
      `${location.user}\0${location.hostname}\0${location.port ?? ''}\0${
        location.identityFile ?? ''
      }`
    )
    .digest('hex')
    .slice(0, 16)
  const socket = join(directory, hash)
  // macOS sun_path is short. Fall back to a new connection when the path
  // would be rejected by ssh.
  if (socket.length > 100) {
    return null
  }

  return socket
}

function isControlMasterUnsupported(stderr: string): boolean {
  return (
    (/unsupported option/i.test(stderr) && /controlmaster/i.test(stderr)) ||
    /Bad configuration option: controlmaster/i.test(stderr)
  )
}

function isSshAuthFailure(stderr: string, exitCode: number): boolean {
  if (exitCode === 0) {
    return false
  }

  return (
    /Permission denied/i.test(stderr) ||
    /Authentication failed/i.test(stderr) ||
    /Too many authentication failures/i.test(stderr)
  )
}

function asSshSpawnError(error: unknown): Error {
  if (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  ) {
    return new SshRemoteError(
      'The system OpenSSH client (ssh) was not found. Install OpenSSH and make sure ssh is on PATH.'
    )
  }

  return error instanceof Error
    ? error
    : new SshRemoteError('Failed to start ssh')
}
