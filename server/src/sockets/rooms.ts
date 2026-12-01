// The lobby over socket.io (FR-5, FR-6): phones join by code and name, the host screen sees the live list,
// can kick before Start, and starts the game. Every payload goes through onEvent and emitEvent (schemas.ts).

import type { Server as HttpServer } from 'node:http'
import { Server } from 'socket.io'
import type { Socket } from 'socket.io'
import { GameEngine } from '../game/engine.js'
import type { GameOver } from '../game/engine.js'
import { secureRandom } from '../game/random.js'
import type { Rng } from '../game/random.js'
import { presetAvatar } from '../lib/avatars.js'
import { verifyAccessToken } from '../lib/session.js'
import { User } from '../models/user.js'
import {
  addSeat,
  deleteRoom,
  findRoomByHost,
  getRoom,
  MAX_PLAYERS,
  MIN_PLAYERS,
  nameTaken,
  onRoomCreated,
  onRoomReplaced,
  removeSeat,
} from '../rooms/store.js'
import type { Room, Seat } from '../rooms/store.js'
import { realClock } from './clock.js'
import type { Clock } from './clock.js'
import { emitEvent, onEvent, rejectUnknownEvents, sendError } from './events.js'
import { GameRunner } from './gameRunner.js'
import type { RunnerContext } from './gameRunner.js'
import { registerPlay } from './play.js'
import { REJOIN_TOKEN_TTL_MS, signRejoinToken, verifyRejoinToken } from './rejoin.js'

// A lobby this long without its host screen closes. Longer than mid-game (HOST_AWAY_LIMIT_MS), because a host
// laptop can sleep while players are still arriving.
export const LOBBY_HOST_AWAY_LIMIT_MS = 30 * 60_000

// What the server remembers about each connection.
interface SocketData {
  // Set by the handshake when an access token is sent: by the host screen, or by a signed-in phone that
  // also sends `auth.player: true`.
  userId?: string
  signedInPlayer?: boolean
  // A signed-in phone's profile avatar, read once at connect.
  avatarId?: string | null
  role?: 'host' | 'player'
  code?: string
  seatId?: string
}

interface RoomJoin {
  code: string
  displayName: string
  rejoinToken?: string
}

interface RoomKick {
  seatId: string
}

function channel(code: string) {
  return `room:${code}`
}

export function roomState(room: Room) {
  return {
    code: room.code,
    status: room.game?.over ? 'ended' : room.startedAt ? 'playing' : 'lobby',
    preset: room.preset,
    hostConnected: room.hostConnected,
    seats: room.seats.map((seat) => {
      const player = room.game?.player(seat.seatId)
      return {
        seatId: seat.seatId,
        displayName: seat.displayName,
        connected: seat.connected,
        lifeStatus: player?.lifeStatus ?? 'alive',
        // Costumes are public once dealt at Start.
        costume: player ? { ...player.costume } : null,
        avatarId: seat.avatarId ?? null,
      }
    }),
  }
}

// Everything this player already knows, for a phone that just got its seat back.
function youRejoined(room: Room, seatId: string) {
  const game = room.game
  const you = game?.youRole(seatId) ?? null
  return {
    room: roomState(room),
    phase: room.runner && !game?.over ? room.runner.phaseStart() : null,
    you,
    results: game?.results.get(seatId) ?? [],
    lastCandleTargetId: game?.lastCandleTarget.get(seatId) ?? null,
    // Today's ballot while it's Day, and the latest village action.
    dayOptions: game && game.phase === 'day' && !game.over ? game.dayOptions() : null,
    dayResult: game?.lastDayOutcome ?? null,
    ...(you?.role === 'monster' ? { powerUsed: game!.powerUsed } : {}),
  }
}

// The lobby still works when the database can't be read; the seat just shows no avatar.
async function profileAvatar(userId: string) {
  try {
    const user = await User.findById(userId).select('avatarId').lean()
    return presetAvatar(user?.avatarId)
  } catch {
    return null
  }
}

export interface SocketServerOptions {
  // Seeded in tests (and the balance script) so deals repeat.
  random?: Rng
  // A manual clock in tests.
  clock?: Clock
}

export function createSocketServer(httpServer: HttpServer, options: SocketServerOptions = {}) {
  const random = options.random ?? secureRandom
  const io = new Server(httpServer, { path: '/socket.io', serveClient: false })
  // The socket in each seat and the host screen of each room, so a kick can disconnect the right phone
  // and an old host tab closing doesn't mark a newer one as gone.
  const seatSockets = new Map<string, Socket>()
  const hostSockets = new Map<string, Socket>()
  // Each seat of an abandoned game, so a phone that was offline when it ended still learns why (#117).
  // Kept as long as a rejoin token lasts. A server restart forgets them, like the rooms.
  const abandonedSeats = new Map<string, { over: GameOver; at: number }>()

  function broadcast(room: Room) {
    emitEvent(io.to(channel(room.code)), 'room:state', roomState(room))
  }

  // How game runners reach the room and each seat's phone.
  const clock = options.clock ?? realClock
  const runnerContext: RunnerContext = {
    clock,
    toRoom: (room, event, payload) => emitEvent(io.to(channel(room.code)), event, payload),
    toSeat: (_room, seatId, event, payload) => {
      const phone = seatSockets.get(seatId)
      if (phone) emitEvent(phone, event, payload)
    },
    broadcastState: (room) => broadcast(room),
    afterAbandon: (room, over) => {
      const now = clock.now()
      for (const [seatId, { at }] of abandonedSeats) {
        if (now - at >= REJOIN_TOKEN_TTL_MS) abandonedSeats.delete(seatId)
      }
      for (const { seatId } of room.seats) abandonedSeats.set(seatId, { over, at: now })
      hostSockets.delete(room.code)
      // iOS builds from before #117 can't read this game:over and would stay on their game screen.
      // Closing their socket sends them back to Join. Newer builds have already left by then.
      io.in(channel(room.code)).disconnectSockets(true)
    },
  }

  // A new room has no host screen yet, so its countdown starts right away.
  onRoomCreated(waitForHost)
  // A host has one room at a time, so a new one ends the old one's lobby or game.
  onRoomReplaced((room) => {
    if (room.runner) room.runner.abandon()
    else closeLobby(room)
  })

  // A bad token is refused before connecting, so the host screen sees connect_error instead of joining as a phone.
  io.use(async (socket, next) => {
    const token: unknown = socket.handshake.auth?.token
    if (token === undefined) return next()
    const userId = typeof token === 'string' ? verifyAccessToken(token) : null
    if (!userId) {
      // A phone's access token can expire mid-game, and socket.io resends it on every reconnect.
      // The phone comes in as a guest and its rejoin token still gets the seat back.
      if (socket.handshake.auth?.player === true) return next()
      return next(new Error('Invalid or expired token'))
    }
    const data = socket.data as SocketData
    data.userId = userId
    data.signedInPlayer = socket.handshake.auth?.player === true
    if (data.signedInPlayer) data.avatarId = await profileAvatar(userId)
    next()
  })

  io.on('connection', (socket) => {
    const data = socket.data as SocketData
    rejectUnknownEvents(socket)
    registerPlay(socket)

    if (data.userId && !data.signedInPlayer) connectHost(socket, data)

    onEvent<RoomJoin>(socket, 'room:join', ({ code, displayName, rejoinToken }) => {
      if (data.role) return sendError(socket, 'not_allowed', 'Already in a room', 'room:join')
      const claim = rejoinToken === undefined ? null : verifyRejoinToken(rejoinToken)
      // The usual error still follows, because iOS builds from before #117 can't read this game:over.
      const abandoned = claim ? abandonedSeats.get(claim.seatId) : undefined
      if (abandoned) emitEvent(socket, 'game:over', abandoned.over)

      const room = getRoom(code)
      if (!room) return sendError(socket, 'room_not_found', 'No room with that code', 'room:join')

      // Back to an existing seat, even after Start: guests by rejoin token, signed-in players by account.
      if (rejoinToken !== undefined) {
        const seat = claim?.code === room.code ? room.seats.find((s) => s.seatId === claim.seatId) : undefined
        if (!seat) return sendError(socket, 'invalid_rejoin_token', 'That seat is no longer yours', 'room:join')
        return takeSeat(socket, data, room, seat, true)
      }
      const accountSeat = data.signedInPlayer ? room.seats.find((s) => s.userId === data.userId) : undefined
      if (accountSeat) {
        accountSeat.avatarId = data.avatarId
        return takeSeat(socket, data, room, accountSeat, true)
      }

      if (room.startedAt) return sendError(socket, 'game_started', 'Game already started', 'room:join')
      if (room.seats.length >= MAX_PLAYERS) return sendError(socket, 'room_full', 'This room is full', 'room:join')
      if (nameTaken(room, displayName)) return sendError(socket, 'name_taken', 'That name is taken in this room', 'room:join')

      const seat = addSeat(room, displayName)
      // Signed-in players' results count toward their stats (#37).
      if (data.signedInPlayer) {
        seat.userId = data.userId
        seat.avatarId = data.avatarId
      }
      takeSeat(socket, data, room, seat, false)
    })

    onEvent<RoomKick>(socket, 'room:kick', ({ seatId }) => {
      const room = hostRoom(socket, data, 'room:kick')
      if (!room) return
      if (room.startedAt) return sendError(socket, 'game_started', 'Players can only be kicked before Start', 'room:kick')
      if (!removeSeat(room, seatId)) return sendError(socket, 'invalid_target', 'No player in that seat', 'room:kick')

      const kicked = seatSockets.get(seatId)
      seatSockets.delete(seatId)
      if (kicked) {
        // Cleared first (the same object its handlers hold), so its disconnect handler does nothing more.
        Object.assign(kicked.data as SocketData, { role: undefined, code: undefined, seatId: undefined })
        kicked.disconnect(true)
      }
      broadcast(room)
    })

    onEvent(socket, 'room:start', () => {
      const room = hostRoom(socket, data, 'room:start')
      if (!room) return
      if (room.startedAt) return sendError(socket, 'game_started', 'Game already started', 'room:start')
      if (room.seats.length < MIN_PLAYERS) {
        return sendError(socket, 'not_enough_players', `At least ${MIN_PLAYERS} players are needed to start`, 'room:start')
      }
      // From here the runner handles a missing host screen.
      room.cancelHostWait?.()
      // Closes the code to new phones, deals costumes, and picks the Monster.
      room.startedAt = new Date()
      room.game = new GameEngine(room.seats.map((seat) => seat.seatId), random)
      broadcast(room)
      // Each phone learns only its own role; only the Monster's includes monsterType.
      for (const seat of room.seats) {
        const phone = seatSockets.get(seat.seatId)
        if (phone) emitEvent(phone, 'you:role', room.game.youRole(seat.seatId))
      }
      room.runner = new GameRunner(runnerContext, room)
      room.runner.start()
    })

    onEvent(socket, 'phase:skip', () => {
      const room = hostRoom(socket, data, 'phase:skip')
      if (!room) return
      if (!room.game || room.game.over) {
        return sendError(socket, 'wrong_phase', 'The game is over or has not started', 'phase:skip')
      }
      if (!room.runner || room.runner.paused) {
        return sendError(socket, 'wrong_phase', 'The game is paused', 'phase:skip')
      }
      if (room.game.phase === 'night') {
        return sendError(socket, 'wrong_phase', 'Night cannot be skipped', 'phase:skip')
      }
      if (!room.runner.skipPhase()) {
        return sendError(socket, 'wrong_phase', 'The current phase cannot be skipped', 'phase:skip')
      }
    })

    onEvent(socket, 'game:end', () => {
      const tooEarlyOrLate = () => sendError(socket, 'wrong_phase', 'The game is over or has not started', 'game:end')
      // A finished game's room is already gone, so hostRoom would tell its host not_host.
      if (data.role === 'host' && data.code && !getRoom(data.code)) return tooEarlyOrLate()
      const room = hostRoom(socket, data, 'game:end')
      if (!room) return
      if (!room.runner?.endGame()) tooEarlyOrLate()
    })

    socket.on('disconnect', () => {
      const room = data.code ? getRoom(data.code) : undefined
      if (!room) return

      if (data.role === 'host') {
        if (hostSockets.get(room.code) !== socket) return
        hostSockets.delete(room.code)
        room.hostConnected = false
        // The game keeps running on the server, but its timers wait for the host screen.
        // A lobby starts counting down to closing.
        if (room.runner) room.runner.pause()
        else waitForHost(room)
      } else if (data.role === 'player' && data.seatId) {
        seatSockets.delete(data.seatId)
        // Before Start a phone that leaves frees its seat. After Start the seat stays for rejoining (#29).
        if (!room.startedAt) removeSeat(room, data.seatId)
        else {
          const seat = room.seats.find((s) => s.seatId === data.seatId)
          if (seat) {
            seat.connected = false
            seat.awayRound = room.game?.round
          }
        }
      }
      broadcast(room)
    })
  })

  // Closes the lobby unless its host screen connects in time.
  function waitForHost(room: Room) {
    room.cancelHostWait?.()
    const timer = clock.setTimeout(() => closeLobby(room), LOBBY_HOST_AWAY_LIMIT_MS)
    room.cancelHostWait = () => {
      clock.clearTimeout(timer)
      room.cancelHostWait = undefined
    }
  }

  // Its host screen stayed away, or its host created another room. An old host tab still in it is closed too,
  // so it can't reconnect by itself and take over the new room.
  function closeLobby(room: Room) {
    // Deleted first, so the disconnect handlers find no room and do nothing more.
    deleteRoom(room.code)
    hostSockets.delete(room.code)
    for (const { seatId } of room.seats) seatSockets.delete(seatId)
    try {
      sendError(io.to(channel(room.code)), 'room_not_found', 'This room has closed')
      // iOS builds that don't act on that error go back to Join when their socket closes.
      io.in(channel(room.code)).disconnectSockets(true)
    } catch (err) {
      // This can run from a timer, so a throw would crash the server and every live game with it.
      console.error(`Lobby ${room.code} could not be closed`, err)
    }
  }

  // The host screen joins its own room as the screen, not a seat.
  function connectHost(socket: Socket, data: SocketData) {
    const room = findRoomByHost(data.userId!)
    if (!room) {
      sendError(socket, 'room_not_found', 'Create a room first')
      socket.disconnect(true)
      return
    }
    // A newer host tab replaces an older one. The new one is recorded first, so the old one's disconnect is ignored.
    const previous = hostSockets.get(room.code)
    hostSockets.set(room.code, socket)
    previous?.disconnect(true)
    Object.assign(data, { role: 'host', code: room.code })
    room.cancelHostWait?.()
    room.hostConnected = true
    socket.join(channel(room.code))
    broadcast(room)
    // Timers paused while the host screen was away pick up where they stopped, and resume() tells the room.
    // A tab that took over from a still-connected one never paused them, so it gets the current phase itself.
    const { runner } = room
    if (runner?.paused) runner.resume()
    else if (runner && !room.game?.over) emitEvent(socket, 'phase:start', runner.phaseStart())
  }

  // Puts this socket in the seat, taking it from an older connection if there is one, and gives the phone
  // its rejoin token. A rejoining phone also gets everything it already knew.
  function takeSeat(socket: Socket, data: SocketData, room: Room, seat: Seat, rejoining: boolean) {
    const previous = seatSockets.get(seat.seatId)
    seatSockets.set(seat.seatId, socket)
    if (previous && previous !== socket) {
      // Cleared first, so its disconnect handler leaves the seat alone.
      Object.assign(previous.data as SocketData, { role: undefined, code: undefined, seatId: undefined })
      previous.disconnect(true)
    }
    seat.connected = true
    seat.awayRound = undefined
    Object.assign(data, { role: 'player', code: room.code, seatId: seat.seatId })
    socket.join(channel(room.code))
    emitEvent(socket, 'you:joined', { seatId: seat.seatId, rejoinToken: signRejoinToken(room.code, seat.seatId) })
    if (rejoining) emitEvent(socket, 'you:rejoined', youRejoined(room, seat.seatId))
    broadcast(room)
  }

  function hostRoom(socket: Socket, data: SocketData, event: string) {
    const room = data.role === 'host' && data.code ? getRoom(data.code) : undefined
    if (!room || room.hostUserId !== data.userId) {
      sendError(socket, 'not_host', 'Only the host can do that', event)
      return undefined
    }
    return room
  }

  return io
}
