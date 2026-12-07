const MaxSshArgs = 256
const MaxSshArgLength = 32 * 1024 * 1024
const MaxSshEnvValueLength = 1024 * 1024

const SshSpawnEnvAllowList = [
  'SSH_ASKPASS',
  'SSH_ASKPASS_REQUIRE',
  'DISPLAY',
  'DESKTOP_PORT',
  'DESKTOP_TRAMPOLINE_TOKEN',
  'GIT_SSH_COMMAND',
] as const

const SshSpawnEncodings = [
  'buffer',
  'ascii',
  'utf8',
  'utf-8',
  'utf16le',
  'ucs2',
  'ucs-2',
  'base64',
  'base64url',
  'latin1',
  'binary',
  'hex',
] as const

export type SshSpawnEncoding = typeof SshSpawnEncodings[number]

/** Arguments the renderer asks the main process to pass to `ssh`. */
export interface ISshSpawnRequest {
  readonly id: number
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly encoding: SshSpawnEncoding
}

export interface ISshSpawnFailure {
  readonly message: string
  readonly code: string | null
}

const encodingSet = new Set<string>(SshSpawnEncodings)
const envAllowSet = new Set<string>(SshSpawnEnvAllowList)

export function isSshSpawnId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function isSshSpawnEncoding(value: unknown): value is SshSpawnEncoding {
  return typeof value === 'string' && encodingSet.has(value)
}

/**
 * Map a Node `BufferEncoding` (or `'buffer'`) onto the encodings the SSH
 * spawn IPC channel accepts. Unknown aliases fall back to utf8.
 */
export function resolveSshSpawnEncoding(
  encoding: BufferEncoding | 'buffer' | undefined
): SshSpawnEncoding {
  if (encoding === undefined) {
    return 'utf8'
  }
  if (encoding === 'buffer') {
    return 'buffer'
  }

  // Node's BufferEncoding includes the `utf-16le` alias; our channel list
  // only accepts the canonical `utf16le` spelling.
  const normalized = encoding === 'utf-16le' ? 'utf16le' : encoding
  return isSshSpawnEncoding(normalized) ? normalized : 'utf8'
}

/**
 * Keep only the askpass variables the renderer computed. The main process
 * supplies `PATH`, `HOME`, and `SSH_AUTH_SOCK` from the app itself.
 */
export function sshSpawnEnv(
  env: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const picked: Record<string, string> = {}
  for (const key of SshSpawnEnvAllowList) {
    const value = env[key]
    if (typeof value === 'string') {
      picked[key] = value
    }
  }
  return picked
}

export function sanitizeSshSpawnRequest(
  value: unknown
): ISshSpawnRequest | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }

  const request = value as Record<string, unknown>
  if (!isSshSpawnId(request.id)) {
    return null
  }
  if (
    typeof request.encoding !== 'string' ||
    !encodingSet.has(request.encoding)
  ) {
    return null
  }

  const args = sanitizeArgs(request.args)
  const env = sanitizeEnv(request.env)
  if (args === null || env === null) {
    return null
  }

  return {
    id: request.id,
    args,
    env,
    encoding: request.encoding as SshSpawnEncoding,
  }
}

export function asSshStdin(value: unknown): Buffer | null {
  if (Buffer.isBuffer(value)) {
    return value
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value)
  }
  return null
}

function sanitizeArgs(value: unknown): readonly string[] | null {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MaxSshArgs
  ) {
    return null
  }

  const args: string[] = []
  for (const arg of value) {
    if (typeof arg !== 'string' || arg.length > MaxSshArgLength) {
      return null
    }
    args.push(arg)
  }
  return args
}

function sanitizeEnv(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }

  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!envAllowSet.has(key)) {
      return null
    }
  }

  const picked: Record<string, string> = {}
  for (const key of SshSpawnEnvAllowList) {
    const entry = record[key]
    if (entry === undefined) {
      continue
    }
    if (typeof entry !== 'string' || entry.length > MaxSshEnvValueLength) {
      return null
    }
    picked[key] = entry
  }
  return picked
}
