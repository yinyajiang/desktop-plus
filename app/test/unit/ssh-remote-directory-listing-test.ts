import assert from 'node:assert'
import { describe, it } from 'node:test'
import { parseRemoteDirectoryListing } from '../../src/lib/ssh/ssh-remote-git'

describe('parseRemoteDirectoryListing', () => {
  it(
    'distinguishes Git repositories from plain directories and skips .git',
    () => {
    const stdout = [
      '__CUR_GIT__',
      '0\t.',
      '0\t..',
      '0\t.git',
      '1\tmy-repo',
      '0\tdocs',
      '1\tproject with spaces',
    ].join('\n')

    const parsed = parseRemoteDirectoryListing(stdout)

    assert.strictEqual(parsed.currentIsGitRepository, true)
    assert.deepStrictEqual(parsed.entries, [
      { name: 'my-repo', isGitRepository: true },
      { name: 'docs', isGitRepository: false },
      { name: 'project with spaces', isGitRepository: true },
    ])
  })

  it('handles empty directory listings without __CUR_GIT__', () => {
    const parsed = parseRemoteDirectoryListing('')

    assert.strictEqual(parsed.currentIsGitRepository, false)
    assert.deepStrictEqual(parsed.entries, [])
  })
})
