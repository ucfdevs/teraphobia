import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seededRandom } from '../src/game/random.js'
import { NORMAL_DURATIONS_MS as MS } from '../src/game/phases.js'
import { signAccessToken } from '../src/lib/session.js'
import { Game } from '../src/models/game.js'
import { GamePlayer } from '../src/models/gamePlayer.js'
import { User } from '../src/models/user.js'
import { clearRooms, createRoom, getRoom } from '../src/rooms/store.js'
import { HOST_AWAY_LIMIT_MS } from '../src/sockets/gameRunner.js'
import { signRejoinToken } from '../src/sockets/rejoin.js'
import { LOBBY_HOST_AWAY_LIMIT_MS } from '../src/sockets/rooms.js'
import { bearer, createUser } from './helpers.js'
import { ManualClock, startGame, startSocketServer } from './socketHelpers.js'
import type { SocketHarness, StartedGame, TestClient } from './socketHelpers.js'

const HOST_ID = '64b000000000000000000001'
const ROUND_MS = MS.night + MS.morning + MS.day + MS.discussion + MS.vote

let harness: SocketHarness
let clock: ManualClock

const hostRoom = () => ({ code: createRoom(HOST_ID, 'normal').code, hostToken: signAccessToken(HOST_ID) })

beforeEach(async () => {
  clearRooms()
  clock = new ManualClock()
  harness = await startSocketServer({ clock, random: seededRandom(31) })
})

afterEach(async () => {
  clearRooms()
  await harness.close()
})

async function tokenOf(phone: TestClient) {
  return (await phone.next('you:joined')).rejoinToken as string
}

async function dropAndWait(game: StartedGame, phone: TestClient) {
  const seatId = game.seatOf(phone)
  phone.close()
  await game.host.next('room:state', (s) => s.seats.some((seat: { seatId: string; connected: boolean }) => seat.seatId === seatId && !seat.connected))
}

function seatState(game: StartedGame, seatId: string) {
  return getRoom(game.code)?.game?.player(seatId)
}

describe('rejoin', () => {
  it('gives each phone its seat id and a rejoin token on join', async () => {
    const game = await startGame(harness, hostRoom, 4)
    for (const phone of game.phones) {
      expect(await phone.next('you:joined')).toEqual({ seatId: game.seatOf(phone), rejoinToken: expect.any(String) })
    }
  })

  it('puts a dropped player back in the same seat with their role and clues', async () => {
    const game = await startGame(harness, hostRoom, 5)
    const [searcher] = game.villagers
    const token = await tokenOf(searcher)
    clock.advance(MS.night + MS.morning)
    await searcher.next('phase:start', (p) => p.phase === 'day')
    await searcher.send('day:submit', { action: 'search' })
    clock.advance(MS.day)
    const result = await searcher.next('you:result')

    await dropAndWait(game, searcher)
    clock.advance(5_000)
    const back = await harness.connect()
    back.emit('room:join', { code: game.code, displayName: 'Anything', rejoinToken: token })

    const rejoined = await back.next('you:rejoined')
    expect(rejoined).toEqual({
      room: expect.objectContaining({ code: game.code, status: 'playing' }),
      phase: { phase: 'discussion', round: 1, endsAt: clock.time + MS.discussion - 5_000, serverNow: clock.time },
      you: game.roles[game.phones.indexOf(searcher)],
      results: [result],
      lastCandleTargetId: null,
      // Day is over, so no ballot; the village's Search names this player.
      dayOptions: null,
      dayResult: { round: 1, action: 'search', blocked: false, searcherId: game.seatOf(searcher) },
    })
    expect(await back.next('you:joined')).toMatchObject({ seatId: game.seatOf(searcher) })
    const state = await game.host.next('room:state', (s) => s.seats.every((seat: { connected: boolean }) => seat.connected))
    expect(state.seats).toHaveLength(5)

    // And can play on from the same seat.
    clock.advance(MS.discussion - 5_000)
    await back.next('phase:start', (p) => p.phase === 'vote')
    await back.send('vote:submit', { targetId: null })
    expect(back.all('error').filter((e: { event: string }) => e.event === 'vote:submit')).toEqual([])
  })

  it('tells a rejoining Monster whether its power is used', async () => {
    const game = await startGame(harness, hostRoom, 4)
    const token = await tokenOf(game.monster)
    await dropAndWait(game, game.monster)
    const back = await harness.connect()
    back.emit('room:join', { code: game.code, displayName: 'M', rejoinToken: token })
    expect(await back.next('you:rejoined')).toMatchObject({ you: { role: 'monster' }, powerUsed: false })
  })

  it('rejects a wrong token, and a token for another room or seat', async () => {
    const game = await startGame(harness, hostRoom, 4)
    const other = createRoom('64b000000000000000000009', 'normal')
    const tokens = ['garbage', signRejoinToken(other.code, game.seatOf(game.phones[0])), signRejoinToken(game.code, 's_unknown')]
    for (const rejoinToken of tokens) {
      const phone = await harness.connect()
      phone.emit('room:join', { code: game.code, displayName: 'Thief', rejoinToken })
      expect(await phone.next('error')).toMatchObject({ code: 'invalid_rejoin_token' })
    }
    // A new phone without a token can't join a started game.
    const late = await harness.connect()
    late.emit('room:join', { code: game.code, displayName: 'Late' })
    expect(await late.next('error')).toMatchObject({ code: 'game_started' })
  })

  it('lets a signed-in player rejoin through their account', async () => {
    const user = await createUser()
    const { code } = hostRoom()
    const host = await harness.connect({ token: signAccessToken(HOST_ID) })
    const phones: TestClient[] = []
    for (let i = 0; i < 4; i += 1) {
      const phone = await harness.connect(i === 0 ? { token: signAccessToken(user.id), player: true } : {})
      phone.emit('room:join', { code, displayName: `P${i}` })
      await host.next('room:state', (s) => s.seats.length === i + 1)
      phones.push(phone)
    }
    // The seat remembers the account, so the game counts toward that player's stats.
    expect(getRoom(code)!.seats[0].userId).toBe(user.id)
    expect(getRoom(code)!.seats[1].userId).toBeUndefined()
    host.emit('room:start', {})
    const role = await phones[0].next('you:role')
    phones[0].close()
    await host.next('room:state', (s) => s.seats.some((seat: { connected: boolean }) => !seat.connected))

    const back = await harness.connect({ token: signAccessToken(user.id), player: true })
    back.emit('room:join', { code, displayName: 'Ignored' })
    expect((await back.next('you:rejoined')).you).toEqual(role)
  })
})

describe('3-round removal', () => {
  it('removes a player gone for 3 full rounds as if killed', async () => {
    const game = await startGame(harness, hostRoom, 6)
    const [gone] = game.villagers
    // Drops during round 1, so rounds 2, 3 and 4 are the full rounds missed.
    await dropAndWait(game, gone)

    clock.advance(ROUND_MS * 3)
    await game.host.next('phase:start', (p) => p.phase === 'night' && p.round === 4)
    expect(seatState(game, game.seatOf(gone))!.lifeStatus).toBe('alive')

    clock.advance(ROUND_MS)
    const state = await game.host.next('room:state', (s) =>
      s.seats.some((seat: { seatId: string; lifeStatus: string }) => seat.seatId === game.seatOf(gone) && seat.lifeStatus === 'dead'),
    )
    expect(state.status).toBe('playing')
    await game.host.next('phase:start', (p) => p.phase === 'night' && p.round === 5)
    expect(seatState(game, game.seatOf(gone))).toMatchObject({ lifeStatus: 'dead', diedRound: 5 })
  })

  it('a reconnect resets the count', async () => {
    const game = await startGame(harness, hostRoom, 6)
    const [gone] = game.villagers
    const token = await tokenOf(gone)
    await dropAndWait(game, gone)
    clock.advance(ROUND_MS * 3)
    const back = await harness.connect()
    back.emit('room:join', { code: game.code, displayName: 'x', rejoinToken: token })
    await back.next('you:rejoined')
    back.close()
    await game.host.next('room:state', (s) => s.seats.some((seat: { connected: boolean }) => !seat.connected))
    // Without the reconnect, this is when the player would be removed.
    clock.advance(ROUND_MS)
    await game.host.next('phase:start', (p) => p.phase === 'night' && p.round === 5)
    expect(seatState(game, game.seatOf(gone))!.lifeStatus).toBe('alive')
  })

  it('a missing Monster forfeits', async () => {
    const game = await startGame(harness, hostRoom, 5)
    await dropAndWait(game, game.monster)
    clock.advance(ROUND_MS * 4)
    const over = await game.host.next('game:over')
    expect(over).toMatchObject({ winner: 'villagers', endReason: 'forfeit', rounds: 5, monster: { seatId: game.seatOf(game.monster) } })
    expect(getRoom(game.code)).toBeUndefined()
  })
})

describe('host pause', () => {
  it('pauses timers while the host screen is away and resumes with the time left', async () => {
    const game = await startGame(harness, hostRoom, 4)
    clock.advance(10_000)
    game.host.close()
    await game.phones[0].next('room:state', (s) => !s.hostConnected)

    // The server keeps running, but Night doesn't end. This is the last moment the host can come back.
    clock.advance(5 * 60_000 - 1)
    await game.phones[0].flush()
    expect(game.phones[0].all('phase:start')).toHaveLength(1)

    const host = await harness.connect({ token: signAccessToken(HOST_ID) })
    expect(await host.next('room:state')).toMatchObject({ hostConnected: true, status: 'playing' })
    const resumed = await game.phones[0].next('phase:start', (p) => p.serverNow === clock.time)
    expect(resumed).toEqual({ phase: 'night', round: 1, endsAt: clock.time + MS.night - 10_000, serverNow: clock.time })
    expect(await host.next('phase:start')).toEqual(resumed)

    clock.advance(MS.night - 10_000 - 1)
    await game.phones[0].flush()
    expect(game.phones[0].all('morning:reveal')).toEqual([])
    clock.advance(1)
    await game.phones[0].next('morning:reveal')
  })

  it('sends the current phase to a new host tab that takes over without a pause (#127)', async () => {
    const game = await startGame(harness, hostRoom, 4)
    clock.advance(10_000)

    // The old tab is still connected, so the timers never pause and resume() sends nothing.
    const tab = await harness.connect({ token: signAccessToken(HOST_ID) })
    expect(await tab.next('room:state')).toMatchObject({ hostConnected: true, status: 'playing' })
    expect(await tab.next('phase:start')).toEqual({ phase: 'night', round: 1, endsAt: clock.time + MS.night - 10_000, serverNow: clock.time })

    // Only the new tab gets it; phones keep their one phase:start for Night 1.
    await game.phones[0].flush()
    expect(game.phones[0].all('phase:start')).toHaveLength(1)
  })
})

describe('abandoned game (#117)', () => {
  async function dropHost(game: StartedGame, host = game.host) {
    host.close()
    await game.phones[0].next('room:state', (s) => !s.hostConnected)
  }

  it('ends the game 5 minutes after the host screen drops, and frees the code', async () => {
    const game = await startGame(harness, hostRoom, 4)
    clock.advance(10_000)
    await dropHost(game)

    clock.advance(5 * 60_000 - 1)
    await game.phones[0].flush()
    expect(game.phones[0].all('game:over')).toEqual([])
    expect(getRoom(game.code)).toBeDefined()

    clock.advance(1)
    for (const phone of game.phones) {
      expect(await phone.next('game:over')).toEqual({
        winner: null,
        endReason: 'abandoned',
        rounds: 1,
        monster: { seatId: game.seatOf(game.monster), monsterType: expect.any(String) },
        hunches: [],
      })
      await phone.next('room:state', (s) => s.status === 'ended')
      // Then the server lets the phone go, which is what gets an iOS build that can't read `abandoned` back to Join.
      await phone.next('disconnect')
      expect(phone.log.at(-1)).toEqual({ event: 'disconnect', payload: null })
    }
    expect(getRoom(game.code)).toBeUndefined()
    expect(clock.pending()).toBe(0)

    // Too late: a host who comes back now is told the room is gone.
    const host = await harness.connect({ token: signAccessToken(HOST_ID) })
    expect(await host.next('error')).toMatchObject({ code: 'room_not_found' })
  })

  it('tells a phone that was offline why its game ended', async () => {
    const game = await startGame(harness, hostRoom, 4)
    const [away, online] = game.phones
    const token = await tokenOf(away)
    await dropAndWait(game, away)
    game.host.close()
    await online.next('room:state', (s) => !s.hostConnected)
    clock.advance(HOST_AWAY_LIMIT_MS)
    const over = await online.next('game:over')

    const back = await harness.connect()
    back.emit('room:join', { code: game.code, displayName: 'Anything', rejoinToken: token })
    await back.next('error')
    // The error still follows, for iOS builds that can't read `abandoned`.
    expect(back.log).toEqual([
      { event: 'game:over', payload: over },
      { event: 'error', payload: expect.objectContaining({ code: 'room_not_found', event: 'room:join' }) },
    ])
    expect(over).toMatchObject({ winner: null, endReason: 'abandoned' })
  })

  it('tells only the players of the abandoned game', async () => {
    const game = await startGame(harness, hostRoom, 4)
    await dropHost(game)
    clock.advance(HOST_AWAY_LIMIT_MS)
    await game.phones[0].next('game:over')

    // No token, a made-up one, and one for a seat that was never in this game.
    for (const rejoinToken of [undefined, 'garbage', signRejoinToken(game.code, 's_unknown')]) {
      const phone = await harness.connect()
      phone.emit('room:join', { code: game.code, displayName: 'Stranger', rejoinToken })
      expect(await phone.next('error')).toMatchObject({ code: 'room_not_found' })
      expect(phone.all('game:over')).toEqual([])
    }
  })

  it('gives a host who returned a full 5 minutes the next time it drops', async () => {
    const game = await startGame(harness, hostRoom, 4)
    await dropHost(game)
    clock.advance(HOST_AWAY_LIMIT_MS - 1)
    const host = await harness.connect({ token: signAccessToken(HOST_ID) })
    await host.next('phase:start')

    // The first countdown is gone: passing its end changes nothing.
    clock.advance(1)
    await game.phones[0].flush()
    expect(game.phones[0].all('game:over')).toEqual([])

    await dropHost(game, host)
    clock.advance(HOST_AWAY_LIMIT_MS - 1)
    await game.phones[0].flush()
    expect(game.phones[0].all('game:over')).toEqual([])
    clock.advance(1)
    expect(await game.phones[0].next('game:over')).toMatchObject({ endReason: 'abandoned' })
  })

  it.each([false, true])('ends right away when the host creates a new room (host screen away: %s)', async (hostAway) => {
    const create = vi.spyOn(Game, 'create')
    try {
      const game = await startGame(harness, hostRoom, 5)
      const [away, ...online] = game.phones
      const token = await tokenOf(away)
      await dropAndWait(game, away)
      clock.advance(10_000)
      if (hostAway) {
        game.host.close()
        await online[0].next('room:state', (s) => !s.hostConnected)
      }

      const { code, hostToken } = hostRoom()
      for (const client of hostAway ? online : [game.host, ...online]) {
        expect(await client.next('game:over')).toMatchObject({ winner: null, endReason: 'abandoned', rounds: 1 })
        await client.next('room:state', (s) => s.status === 'ended')
        await client.next('disconnect')
      }
      expect(getRoom(game.code)).toBeUndefined()
      expect(create).not.toHaveBeenCalled()

      // Only the new room's countdown is left, with its full 30 minutes.
      expect(clock.pending()).toBe(1)
      clock.advance(LOBBY_HOST_AWAY_LIMIT_MS - 1)
      expect(getRoom(code)).toMatchObject({ hostConnected: false })
      const tab = await harness.connect({ token: hostToken })
      expect(await tab.next('room:state')).toMatchObject({ code, hostConnected: true, status: 'lobby' })
      expect(clock.pending()).toBe(0)

      // A phone that was offline still learns why.
      const back = await harness.connect()
      back.emit('room:join', { code: game.code, displayName: 'Anything', rejoinToken: token })
      expect(await back.next('game:over')).toMatchObject({ endReason: 'abandoned' })
    } finally {
      create.mockRestore()
    }
  })

  it('saves no history or stats', async () => {
    // A save starts in the same tick as game:over, so a call to create is the earliest sign of one.
    const create = vi.spyOn(Game, 'create')
    try {
      const user = await createUser()
      const game = await startGame(harness, hostRoom, 4)
      getRoom(game.code)!.seats[0].userId = user.id
      await dropHost(game)
      clock.advance(HOST_AWAY_LIMIT_MS)
      await game.phones[0].next('game:over')

      expect(create).not.toHaveBeenCalled()
      // Only this game's: an earlier test's background save can still land here.
      expect(await Game.countDocuments({ roomCode: game.code })).toBe(0)
      expect(await GamePlayer.countDocuments({ userId: user.id })).toBe(0)
      expect((await User.findById(user.id))!.stats.gamesPlayed).toBe(0)
    } finally {
      create.mockRestore()
    }
  })
})

describe('closed lobby', () => {
  async function openLobby() {
    const { code, hostToken } = hostRoom()
    const host = await harness.connect({ token: hostToken })
    await host.next('room:state')
    return { code, host }
  }

  async function joinLobby(code: string, displayName: string) {
    const phone = await harness.connect()
    phone.emit('room:join', { code, displayName })
    await phone.next('room:state')
    return phone
  }

  async function dropHost(host: TestClient, phone: TestClient) {
    host.close()
    await phone.next('room:state', (s) => !s.hostConnected)
  }

  it('closes 30 minutes after the host screen drops, and frees the code', async () => {
    const { code, host } = await openLobby()
    const phones = [await joinLobby(code, 'Tera'), await joinLobby(code, 'Lili')]
    const token = await tokenOf(phones[0])
    for (const phone of phones) phone.clear()
    host.close()
    for (const phone of phones) await phone.next('room:state', (s) => !s.hostConnected)
    expect(clock.pending()).toBe(1)

    clock.advance(30 * 60_000 - 1)
    await phones[0].flush()
    expect(phones[0].all('disconnect')).toEqual([])
    expect(getRoom(code)).toBeDefined()

    clock.advance(1)
    for (const phone of phones) {
      await phone.next('disconnect')
      // The error says why, then the disconnect gets an iOS build that doesn't know this error back to Join.
      expect(phone.log.slice(-2)).toEqual([
        { event: 'error', payload: { code: 'room_not_found', message: 'This room has closed' } },
        { event: 'disconnect', payload: null },
      ])
      expect(phone.all('game:over')).toEqual([])
    }
    expect(getRoom(code)).toBeUndefined()
    expect((await fetch(`${harness.url}/api/rooms/${code}`)).status).toBe(404)
    expect(clock.pending()).toBe(0)

    // Too late: the host screen is told the room is gone, and so is a phone that was offline when it closed.
    const late = await harness.connect({ token: signAccessToken(HOST_ID) })
    expect(await late.next('error')).toMatchObject({ code: 'room_not_found' })
    await late.next('disconnect')
    const back = await harness.connect()
    back.emit('room:join', { code, displayName: 'Tera', rejoinToken: token })
    expect(await back.next('error')).toMatchObject({ code: 'room_not_found', event: 'room:join' })
  })

  it('closes a room created over REST whose host screen never connects', async () => {
    const user = await createUser({ emailVerified: true })
    const res = await fetch(`${harness.url}/api/rooms`, { method: 'POST', headers: { Authorization: bearer(user) } })
    expect(res.status).toBe(201)
    const { code } = (await res.json()) as { code: string }
    expect(clock.pending()).toBe(1)
    // A phone joining doesn't extend the wait.
    clock.advance(LOBBY_HOST_AWAY_LIMIT_MS - 1)
    const phone = await joinLobby(code, 'Tera')
    expect(getRoom(code)).toBeDefined()

    clock.advance(1)
    expect(await phone.next('error')).toMatchObject({ code: 'room_not_found' })
    await phone.next('disconnect')
    expect(getRoom(code)).toBeUndefined()
    expect(clock.pending()).toBe(0)
  })

  it('gives a host who returned a full 30 minutes the next time it drops', async () => {
    const { code, host } = await openLobby()
    expect(clock.pending()).toBe(0)
    const phone = await joinLobby(code, 'Tera')
    await dropHost(host, phone)
    clock.advance(LOBBY_HOST_AWAY_LIMIT_MS - 1)
    const back = await harness.connect({ token: signAccessToken(HOST_ID) })
    expect(await back.next('room:state')).toMatchObject({ hostConnected: true, status: 'lobby' })
    expect(clock.pending()).toBe(0)

    // The first countdown is gone: passing its end changes nothing.
    clock.advance(1)
    expect(getRoom(code)).toBeDefined()

    await dropHost(back, phone)
    expect(clock.pending()).toBe(1)
    clock.advance(LOBBY_HOST_AWAY_LIMIT_MS - 1)
    await phone.flush()
    expect(getRoom(code)).toBeDefined()
    clock.advance(1)
    await phone.next('disconnect')
    expect(getRoom(code)).toBeUndefined()
    expect(clock.pending()).toBe(0)
  })

  it('does not count down when a new host tab takes over', async () => {
    const { code, host } = await openLobby()
    const tab = await harness.connect({ token: signAccessToken(HOST_ID) })
    await tab.next('room:state')
    await host.next('disconnect')
    await tab.flush()
    expect(clock.pending()).toBe(0)
    clock.advance(LOBBY_HOST_AWAY_LIMIT_MS)
    expect(getRoom(code)).toBeDefined()
  })

  it('leaves only the phase timer after Start, even for a lobby that had counted down', async () => {
    const { code, host } = await openLobby()
    const phones: TestClient[] = []
    for (let i = 0; i < 4; i += 1) phones.push(await joinLobby(code, `P${i}`))
    await dropHost(host, phones[0])
    const back = await harness.connect({ token: signAccessToken(HOST_ID) })
    await back.next('room:state')
    back.emit('room:start', {})
    await back.next('phase:start')
    expect(clock.pending()).toBe(1)

    // From here the mid-game limit applies: one timer, and it ends the game as abandoned.
    await dropHost(back, phones[0])
    expect(clock.pending()).toBe(1)
    clock.advance(HOST_AWAY_LIMIT_MS)
    expect(await phones[0].next('game:over')).toMatchObject({ endReason: 'abandoned' })
    expect(clock.pending()).toBe(0)
  })

  it('leaves no timer for a replaced room', async () => {
    const first = hostRoom()
    expect(clock.pending()).toBe(1)
    clock.advance(1000)
    const second = hostRoom()
    expect(getRoom(first.code)).toBeUndefined()
    expect(clock.pending()).toBe(1)

    // The new room gets its own full wait.
    clock.advance(LOBBY_HOST_AWAY_LIMIT_MS - 1)
    expect(getRoom(second.code)).toBeDefined()
    clock.advance(1)
    expect(getRoom(second.code)).toBeUndefined()
    expect(clock.pending()).toBe(0)
  })

  it('closes a replaced lobby for its phones and its old host tab', async () => {
    const user = await createUser({ emailVerified: true })
    const create = async () => {
      const res = await fetch(`${harness.url}/api/rooms`, { method: 'POST', headers: { Authorization: bearer(user) } })
      return ((await res.json()) as { code: string }).code
    }
    const oldCode = await create()
    const oldTab = await harness.connect({ token: signAccessToken(user.id) })
    await oldTab.next('room:state')
    const phones = [await joinLobby(oldCode, 'Tera'), await joinLobby(oldCode, 'Lili')]
    const other = await openLobby()
    const otherPhone = await joinLobby(other.code, 'Cameron')

    const newCode = await create()
    for (const client of [oldTab, ...phones]) {
      await client.next('disconnect')
      expect(client.log.slice(-2)).toEqual([
        { event: 'error', payload: { code: 'room_not_found', message: 'This room has closed' } },
        { event: 'disconnect', payload: null },
      ])
    }
    expect(getRoom(oldCode)).toBeUndefined()

    // The old tab leaving doesn't touch the new room, which still waits its full 30 minutes.
    expect(getRoom(newCode)).toMatchObject({ hostConnected: false, seats: [] })
    expect(clock.pending()).toBe(1)
    clock.advance(LOBBY_HOST_AWAY_LIMIT_MS - 1)
    expect(getRoom(newCode)).toBeDefined()
    const newTab = await harness.connect({ token: signAccessToken(user.id) })
    expect(await newTab.next('room:state')).toMatchObject({ code: newCode, hostConnected: true })
    expect(clock.pending()).toBe(0)

    // Another host's lobby is left alone.
    for (const client of [other.host, otherPhone]) {
      await client.flush()
      expect(client.all('disconnect')).toEqual([])
      expect(client.all('error').filter((e) => e.code === 'room_not_found')).toEqual([])
    }
  })

  it('sends nothing when clearRooms closes a lobby', async () => {
    const { code, host } = await openLobby()
    const phone = await joinLobby(code, 'Tera')
    clearRooms()
    for (const client of [host, phone]) {
      await client.flush()
      expect(client.all('disconnect')).toEqual([])
      expect(client.all('error').filter((e) => e.code === 'room_not_found')).toEqual([])
    }
  })

  it('leaves no timer after clearRooms', () => {
    hostRoom()
    createRoom('64b000000000000000000009', 'normal')
    expect(clock.pending()).toBe(2)
    clearRooms()
    expect(clock.pending()).toBe(0)
  })
})
