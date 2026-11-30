import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import { describe, expect, inject, it, vi } from 'vitest'
import { buildIndexes } from '../src/lib/indexes.js'
import { User } from '../src/models/user.js'

describe('buildIndexes', () => {
  it('logs a failed index build instead of throwing', async () => {
    const log = vi.fn()
    const ok = { modelName: 'Game', init: () => Promise.resolve() }
    const broken = { modelName: 'User', init: () => Promise.reject(new Error('E11000 duplicate key')) }

    await expect(buildIndexes([ok, broken], log)).resolves.toEqual(['User'])
    expect(log).toHaveBeenCalledWith('Index build failed for User: E11000 duplicate key')
  })

  // The Nov 29 outage: two accounts without a username broke the unique username index, and the server
  // crashed on every start. It should start anyway and say which index failed.
  it('survives the duplicate username that crashed the live server', async () => {
    const conn = await mongoose.createConnection(inject('mongoUri'), { dbName: `test-${randomUUID()}` }).asPromise()
    try {
      await conn.db!.collection('users').insertMany([{ email: 'a@example.com' }, { email: 'b@example.com' }])
      const users = conn.model('User', User.schema)
      await expect(users.init()).rejects.toThrow(/E11000/)

      const log = vi.fn()
      await expect(buildIndexes([users], log)).resolves.toEqual(['User'])
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/^Index build failed for User: .*E11000/))
    } finally {
      await conn.dropDatabase()
      await conn.close()
    }
  })
})
