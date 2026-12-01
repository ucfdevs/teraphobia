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
import { createUser } from './helpers.js'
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
