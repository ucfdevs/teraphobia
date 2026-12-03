import { finishGame } from '../games/results.js'
import type { GameOverPayload } from '../games/results.js'
import { phaseDurationMs } from '../game/phases.js'
import type { GameOver, Outbound } from '../game/engine.js'
import { deleteRoom } from '../rooms/store.js'
import type { Room } from '../rooms/store.js'
import type { Clock } from './clock.js'
import type { ServerEvent } from './schemas.js'

// What a runner needs from the socket server: time, and a way to reach the room or one seat's phone.
export interface RunnerContext {
  clock: Clock
  toRoom(room: Room, event: ServerEvent, payload: unknown): void
  toSeat(room: Room, seatId: string, event: ServerEvent, payload: unknown): void
  // Sends the public room:state, for deaths and status changes.
  broadcastState(room: Room): void
  // Called last, once an abandoned game's room is gone.
  afterAbandon(room: Room, over: GameOver): void
}

// A player away for this many full rounds is removed as if killed. It went from 2 to 3 when #110 shortened the
// rounds, so players still get about as long to rejoin.
export const ROUNDS_AWAY_LIMIT = 3
// A game paused this long without its host screen is abandoned (#117).
export const HOST_AWAY_LIMIT_MS = 5 * 60_000

// Owns the real timer for one room's game: starts each phase, and when its time is up asks the engine to
// resolve it. The engine itself never sees a clock.
export class GameRunner {
  endsAt = 0
  // Ends the current phase or, while paused, abandons the game. Never both.
  private timer: unknown
  // Set while paused (host screen away): how long the current phase had left.
  private remainingMs: number | undefined

  constructor(
    private readonly ctx: RunnerContext,
    private readonly room: Room,
  ) {}

  private get game() {
    return this.room.game!
  }

  start() {
    this.startPhase()
  }

  stop() {
    if (this.timer !== undefined) this.ctx.clock.clearTimeout(this.timer)
    this.timer = undefined
  }

  get paused() {
    return this.remainingMs !== undefined
  }

  // The current phase:start payload (also used for rejoins). While paused, the time left is frozen.
  phaseStart() {
    const now = this.ctx.clock.now()
    const endsAt = this.paused ? now + this.remainingMs! : this.endsAt
    return { phase: this.game.phase, round: this.game.round, endsAt, serverNow: now }
  }

  // Holds the phase until the host screen is back. If it never comes back, the game is abandoned.
  pause() {
    if (this.paused || this.game.over) return
    this.remainingMs = Math.max(0, this.endsAt - this.ctx.clock.now())
    this.schedule(HOST_AWAY_LIMIT_MS, () => this.abandon())
  }

  // Restarts the current phase's timer with the time it had left, and tells everyone the new end time.
  resume() {
    if (!this.paused || this.game.over) return
    const remaining = this.remainingMs!
    this.remainingMs = undefined
    this.endsAt = this.ctx.clock.now() + remaining
    this.schedule(remaining, () => this.endPhase())
    this.send([{ to: 'room', event: 'phase:start', payload: this.phaseStart() }])
  }

  skipPhase() {
    if (this.paused || this.game.over || this.game.phase === 'night') return false
    this.stop()
    this.endPhase()
    return true
  }

  // The host ended the game early. Unlike a skip, this works in any phase.
  endGame() {
    if (this.game.over) return false
    this.stop()
    this.abandon()
    return true
  }

  send(events: Outbound[]) {
    for (const { to, event, payload } of events) {
      if (to === 'room') this.ctx.toRoom(this.room, event as ServerEvent, payload)
      else this.ctx.toSeat(this.room, to.seatId, event as ServerEvent, payload)
    }
  }

  private startPhase() {
    if (this.game.phase === 'night') this.removeAbsentPlayers()
    if (this.game.over) return
    const duration = phaseDurationMs(this.game.phase, this.room.preset)
    this.endsAt = this.ctx.clock.now() + duration
    this.schedule(duration, () => this.endPhase())
    this.send([{ to: 'room', event: 'phase:start', payload: this.phaseStart() }])
  }

  private schedule(ms: number, fn: () => void) {
    this.stop()
    this.timer = this.ctx.clock.setTimeout(fn, ms)
  }

  // The host screen stayed away, or its host ended the game or created another room.
  abandon() {
    this.stop()
    try {
      this.run(() => this.game.abandon())
    } catch (err) {
      // Can run from a timer too, so it can't be allowed to throw (see endPhase).
      console.error(`Game in room ${this.room.code} could not be abandoned`, err)
    }
  }

  private endPhase() {
    this.timer = undefined
    try {
      this.run(() => this.game.endPhase())
      if (!this.game.over) this.startPhase()
    } catch (err) {
      // This runs from a timer, so a throw would crash the server and every other live game with it.
      console.error(`Game in room ${this.room.code} could not end its phase`, err)
    }
  }

  // Runs an engine change and sends its events, then shows deaths on the shared screen and wraps up a
  // finished game.
  run(change: () => Outbound[]) {
    const before = this.lifeStatuses()
    const events = change()
    const gameOver = events.filter((e) => e.event === 'game:over')
    this.send(events.filter((e) => e.event !== 'game:over'))
    if (this.lifeStatuses() !== before) this.ctx.broadcastState(this.room)
    if (this.game.over && gameOver.length > 0) this.finish()
  }

  // Game over: tell the room, save the result in the background (unless abandoned), and free the code.
  private finish() {
    this.stop()
    const { room } = this
    const over = this.game.over!
    if (over.endReason === 'abandoned') this.send([{ to: 'room', event: 'game:over', payload: over }])
    else this.saveResult(over)
    // room:state now shows `ended`.
    this.ctx.broadcastState(room)
    deleteRoom(room.code)
    if (over.endReason === 'abandoned') this.ctx.afterAbandon(room, over)
  }

  // finishGame sends game:over before it starts saving.
  private saveResult(result: GameOverPayload) {
    const { room, game } = this
    const endedAt = new Date(this.ctx.clock.now())
    void finishGame(
      {
        roomCode: room.code,
        hostUserId: room.hostUserId,
        preset: room.preset,
        startedAt: room.startedAt ?? endedAt,
        endedAt,
        seats: game.players.map((player) => {
          const seat = room.seats.find((s) => s.seatId === player.seatId)!
          return {
            seatId: player.seatId,
            displayName: seat.displayName,
            costume: { ...player.costume },
            userId: seat.userId,
            diedRound: player.diedRound,
          }
        }),
        result,
      },
      (payload) => this.send([{ to: 'room', event: 'game:over', payload }]),
    )
  }

  // At each round start: anyone who has been away for ROUNDS_AWAY_LIMIT full rounds is out.
  // Dropping during round k makes k+1 the first full round missed.
  private removeAbsentPlayers() {
    const round = this.game.round
    const gone = this.room.seats.filter(
      (seat) => !seat.connected && seat.awayRound !== undefined && round - (seat.awayRound + 1) >= ROUNDS_AWAY_LIMIT && this.game.alive(seat.seatId),
    )
    if (gone.length > 0) this.run(() => this.game.removePlayers(gone.map((seat) => seat.seatId)))
  }

  private lifeStatuses() {
    return this.game.players.map((p) => p.lifeStatus).join()
  }
}
