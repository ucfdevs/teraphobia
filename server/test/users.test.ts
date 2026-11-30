import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../src/app.js'
import { User } from '../src/models/user.js'
import { bearer, createUser, expiredBearer } from './helpers.js'

const app = createApp()

describe.each([
  ['GET', () => request(app).get('/api/users/me')],
  ['PATCH', () => request(app).patch('/api/users/me').send({ displayName: 'X' })],
])('%s /api/users/me auth', (_method, call) => {
  it('returns 401 with no token', async () => {
    const res = await call()
    expect(res.status).toBe(401)
    expect(res.body.error).toEqual(expect.any(String))
  })

  it('returns 401 with a bad token', async () => {
    expect((await call().set('Authorization', 'Bearer not-a-jwt')).status).toBe(401)
  })

  it('returns 401 with an expired token', async () => {
    const user = await createUser()
    expect((await call().set('Authorization', expiredBearer(user))).status).toBe(401)
  })
})

describe('GET /api/users/me', () => {
  it('returns the profile and stats without secrets', async () => {
    const user = await createUser({ googleId: 'google-123', avatarId: 'monster-witch' })
    const res = await request(app).get('/api/users/me').set('Authorization', bearer(user))

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      avatarId: 'monster-witch',
      emailVerified: false,
      signInMethods: ['password', 'google'],
      stats: { gamesPlayed: 0, villagerWins: 0, monsterWins: { vampire: 0, witch: 0, werewolf: 0 } },
    })
    expect(res.body.createdAt).toEqual(expect.any(String))
    expect(res.body).not.toHaveProperty('passwordHash')
    expect(res.body).not.toHaveProperty('googleId')
  })

  // Before #114 the iOS app saved its own ids, so old accounts read back as the matching preset.
  it.each([
    ['villager', 'villager-lantern'],
    ['vampire', 'monster-vampire'],
    ['witch', 'monster-witch'],
    ['werewolf', 'monster-werewolf'],
  ])('reads the old iOS avatar %s as %s', async (stored, avatarId) => {
    const user = await createUser({ avatarId: stored })
    const res = await request(app).get('/api/users/me').set('Authorization', bearer(user))
    expect(res.body.avatarId).toBe(avatarId)
  })

  it('reads an unknown avatar as none', async () => {
    const user = await createUser({ avatarId: 'bat' })
    const res = await request(app).get('/api/users/me').set('Authorization', bearer(user))
    expect(res.body.avatarId).toBeNull()
  })
})

describe('PATCH /api/users/me', () => {
  it('updates displayName and avatarId and ignores other fields', async () => {
    const user = await createUser()
    const res = await request(app)
      .patch('/api/users/me')
      .set('Authorization', bearer(user))
      .send({ displayName: '  Night Owl  ', avatarId: 'villager-watchman', email: 'hacker@example.com', emailVerified: true })

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ displayName: 'Night Owl', avatarId: 'villager-watchman', email: user.email, emailVerified: false })
    const saved = await User.findById(user.id)
    expect(saved).toMatchObject({ displayName: 'Night Owl', avatarId: 'villager-watchman', email: user.email, emailVerified: false })
  })

  it.each([[''], ['   '], ['x'.repeat(33)], [42]])('rejects displayName %j with 400', async (displayName) => {
    const user = await createUser()
    const res = await request(app).patch('/api/users/me').set('Authorization', bearer(user)).send({ displayName })
    expect(res.status).toBe(400)
    expect((await User.findById(user.id))!.displayName).toBe(user.displayName)
  })

  it.each([[''], ['owl'], [42]])('rejects avatarId %j with 400', async (avatarId) => {
    const user = await createUser({ avatarId: 'monster-witch' })
    const res = await request(app).patch('/api/users/me').set('Authorization', bearer(user)).send({ avatarId })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Avatar must be one of the preset avatars' })
    expect((await User.findById(user.id))!.avatarId).toBe('monster-witch')
  })

  // An iOS build from before #114 still sends its own ids.
  it('saves an old iOS avatar id as its preset', async () => {
    const user = await createUser()
    const res = await request(app).patch('/api/users/me').set('Authorization', bearer(user)).send({ avatarId: 'vampire' })
    expect(res.body.avatarId).toBe('monster-vampire')
    expect((await User.findById(user.id))!.avatarId).toBe('monster-vampire')
  })
})

describe('PATCH /api/users/me username', () => {
  it('rejects a name someone else has with 409', async () => {
    await createUser({ displayName: 'Taken' })
    const user = await createUser()
    const res = await request(app).patch('/api/users/me').set('Authorization', bearer(user)).send({ displayName: 'taken' })
    expect(res.status).toBe(409)
    expect((await User.findById(user.id))!.displayName).toBe(user.displayName)
  })
})
