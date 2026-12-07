import { describe, it } from 'node:test'
import assert from 'node:assert'
import {
  sanitizeSshSpawnRequest,
  sshSpawnEnv,
} from '../../src/lib/ssh/ssh-spawn-channel'
import { sshFailureMessage } from '../../src/lib/ssh/ssh-failure-message'

describe('SSH spawn request', () => {
  it('keeps askpass variables and drops the rest of the environment', () => {
    assert.deepStrictEqual(
      sshSpawnEnv({
        SSH_ASKPASS: '/Applications/Desktop Plus.app/askpass',
        SSH_ASKPASS_REQUIRE: 'force',
        DISPLAY: '.',
        DESKTOP_PORT: '1234',
        DESKTOP_TRAMPOLINE_TOKEN: 'token',
        PATH: '/usr/bin',
        SSH_AUTH_SOCK: '/tmp/agent',
      }),
      {
        SSH_ASKPASS: '/Applications/Desktop Plus.app/askpass',
        SSH_ASKPASS_REQUIRE: 'force',
        DISPLAY: '.',
        DESKTOP_PORT: '1234',
        DESKTOP_TRAMPOLINE_TOKEN: 'token',
      }
    )
  })

  it('accepts a command the renderer built', () => {
    const request = sanitizeSshSpawnRequest({
      id: 1,
      args: ['-p', '3333', '--', 'yajiang@192.168.6.125', 'true'],
      env: sshSpawnEnv({
        SSH_ASKPASS: '/askpass',
        DISPLAY: '.',
      }),
      encoding: 'utf8',
    })

    assert.deepStrictEqual(request, {
      id: 1,
      args: ['-p', '3333', '--', 'yajiang@192.168.6.125', 'true'],
      env: { SSH_ASKPASS: '/askpass', DISPLAY: '.' },
      encoding: 'utf8',
    })
  })

  it('rejects an environment that tries to replace PATH or the shell', () => {
    assert.strictEqual(
      sanitizeSshSpawnRequest({
        id: 1,
        args: ['--', 'yajiang@192.168.6.125', 'true'],
        env: { PATH: '/tmp', SSH_ASKPASS: '/askpass' },
        encoding: 'utf8',
      }),
      null
    )
  })

  it('rejects a non-positive spawn id', () => {
    assert.strictEqual(
      sanitizeSshSpawnRequest({
        id: 0,
        args: ['true'],
        env: {},
        encoding: 'utf8',
      }),
      null
    )
  })
})

describe('sshFailureMessage', () => {
  const denied =
    'ssh: connect to host 192.168.6.125 port 3333: No route to host'

  it('explains a macOS local-network denial', () => {
    const message = sshFailureMessage(denied, 255, 'darwin')
    assert.match(message, /No route to host/)
    assert.match(message, /Local Network/)
  })

  it('leaves a routing error unchanged on other platforms', () => {
    assert.strictEqual(sshFailureMessage(denied, 255, 'linux'), denied)
  })

  it('does not treat a refused connection as a local-network block', () => {
    const message = sshFailureMessage(
      'ssh: connect to host 192.168.6.125 port 3333: Connection refused',
      255,
      'darwin'
    )
    assert.strictEqual(
      message,
      'The host refused the connection. Check the address and port.'
    )
  })
})
