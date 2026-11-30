import { describe, expect, it } from 'vitest'
import { serverCommit } from '../src/lib/version.js'

describe('serverCommit (#126)', () => {
  it('reads the checkout this server runs from', () => {
    expect(serverCommit({})).toMatch(/^[0-9a-f]{40}$/)
  })

  it('prefers GIT_COMMIT', () => {
    expect(serverCommit({ GIT_COMMIT: 'abc123' }, () => 'from-git')).toBe('abc123')
  })

  it('says unknown instead of failing when git is missing', () => {
    const noGit = () => {
      throw new Error('spawn git ENOENT')
    }
    expect(serverCommit({}, noGit)).toBe('unknown')
    expect(serverCommit({}, () => '')).toBe('unknown')
  })
})
