import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NORMAL_DURATIONS_MS as MS } from '../src/game/phases.js'
import { seededRandom } from '../src/game/random.js'
import { signAccessToken } from '../src/lib/session.js'
import { Game } from '../src/models/game.js'
import { clearRooms, createRoom, getRoom } from '../src/rooms/store.js'
import { ManualClock, startGame, startSocketServer } from './socketHelpers.js'
import type { SocketHarness } from './socketHelpers.js'

const HOST_ID = '64b000000000000000000001'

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

describe('host ends the game early', () => {
  it('tells the host and every phone that nobody won, then disconnects them', async () => {
    const game = await startGame(harness, hostRoom, 4)
    game.host.emit('game:end', {})

    for (const client of [game.host, ...game.phones]) {
      expect(await client.next('game:over')).toEqual({
        winner: null,
        endReason: 'abandoned',
        rounds: 1,
        monster: { seatId: game.seatOf(game.monster), monsterType: expect.any(String) },
        hunches: [],
      })
      await client.next('room:state', (s) => s.status === 'ended')
      await client.next('disconnect')
      expect(client.log.at(-1)).toEqual({ event: 'disconnect', payload: null })
    }
  })

  const phases: [string, number][] = [
    ['night', 0],
    ['morning', MS.night],
    ['day', MS.night + MS.morning],
    ['discussion', MS.night + MS.morning + MS.day],
    ['vote', MS.night + MS.morning + MS.day + MS.discussion],
  ]
  it.each(phases)('works during %s, frees the code and leaves no timer running', async (phase, elapsed) => {
    const game = await startGame(harness, hostRoom, 4)
    clock.advance(elapsed)
    expect(getRoom(game.code)!.game!.phase).toBe(phase)
    game.host.emit('game:end', {})

    expect(await game.phones[0].next('game:over')).toMatchObject({ winner: null, endReason: 'abandoned' })
    expect(getRoom(game.code)).toBeUndefined()
    expect(clock.pending()).toBe(0)
  })

  it('tells a phone that was offline why its game ended', async () => {
    const game = await startGame(harness, hostRoom, 4)
    const [away, online] = game.phones
    const rejoinToken = (await away.next('you:joined')).rejoinToken
    away.close()
    await online.next('room:state', (s) => s.seats.some((seat: { connected: boolean }) => !seat.connected))
    game.host.emit('game:end', {})
    const over = await online.next('game:over')

    const back = await harness.connect()
    back.emit('room:join', { code: game.code, displayName: 'Anything', rejoinToken })
    expect(await back.next('game:over')).toEqual(over)
  })

  it('saves no history', async () => {
    // A save starts in the same tick as game:over, so a call to create is the earliest sign of one.
    const create = vi.spyOn(Game, 'create')
    try {
      const game = await startGame(harness, hostRoom, 4)
      game.host.emit('game:end', {})
      await game.phones[0].next('game:over')
      expect(create).not.toHaveBeenCalled()
    } finally {
      create.mockRestore()
    }
  })

  it('lets the host open a new room right away', async () => {
    const game = await startGame(harness, hostRoom, 4)
    game.host.emit('game:end', {})
    await game.host.next('disconnect')

    const { code, hostToken } = hostRoom()
    const host = await harness.connect({ token: hostToken })
    expect(await host.next('room:state')).toMatchObject({ code, status: 'lobby', hostConnected: true, seats: [] })
  })

  it('refuses a phone, and the game goes on', async () => {
    const game = await startGame(harness, hostRoom, 4)
    await game.phones[0].send('game:end', {})
    expect(await game.phones[0].next('error', (e) => e.event === 'game:end')).toMatchObject({ code: 'not_host' })

    clock.advance(MS.night)
    expect(await game.host.next('phase:start', (p) => p.phase === 'morning')).toMatchObject({ round: 1 })
    expect(game.host.all('game:over')).toEqual([])
  })

  it('refuses to end a game that has not started', async () => {
    const { code, hostToken } = hostRoom()
    const host = await harness.connect({ token: hostToken })
    await host.send('game:end', {})
    expect(await host.next('error', (e) => e.event === 'game:end')).toMatchObject({ code: 'wrong_phase' })
    expect(getRoom(code)).toBeDefined()
  })
})
