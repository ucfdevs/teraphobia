// The host screen's socket: connects with the host's access token, follows the room, and exposes what the
// shared screen needs. Event payloads use the types generated from shared/schemas.

import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import type {
  DayProgress,
  DayResult,
  GameOver,
  MorningReveal,
  PhaseStart,
  RoomState,
  ServerError,
  VoteReveal,
} from '../../../shared/generated/SocketEvents';

// How long the vote reveal stays up. Night starts the moment Vote ends, so the reveal shows over its first seconds.
const VOTE_REVEAL_MS = 8000;

// Skip stays off this long into each phase. phase:start can arrive between the two clicks of a double-click, and
// the second one would skip the new phase too.
const SKIP_DELAY_MS = 1000;

export interface HostGame {
  connected: boolean;
  room: RoomState | null;
  phase: PhaseStart | null;
  // Server time minus local time, so countdowns follow the server clock.
  clockOffsetMs: number;
  morning: MorningReveal | null;
  dayProgress: DayProgress | null;
  dayResult: DayResult | null;
  vote: VoteReveal | null;
  // True for a few seconds after vote:reveal.
  showingVote: boolean;
  gameOver: GameOver | null;
  // The server has no room for this host, and has closed the socket for good.
  roomGone: boolean;
  // False for the first second of each phase, and from a skip until the next phase:start.
  canSkip: boolean;
  // This screen asked to end the game.
  endRequested: boolean;
  error: ServerError | null;
  kick(seatId: string): void;
  start(): void;
  skipPhase(): void;
  endGame(): void;
  clearError(): void;
}

// getToken is called on every connect and reconnect, so a long game never connects with an expired token.
export function useHostSocket(getToken: () => Promise<string>): HostGame {
  const socketRef = useRef<Socket | null>(null);
  const getTokenRef = useRef(getToken);
  const [connected, setConnected] = useState(false);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [phase, setPhase] = useState<PhaseStart | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [morning, setMorning] = useState<MorningReveal | null>(null);
  const [dayProgress, setDayProgress] = useState<DayProgress | null>(null);
  const [dayResult, setDayResult] = useState<DayResult | null>(null);
  const [vote, setVote] = useState<VoteReveal | null>(null);
  const [showingVote, setShowingVote] = useState(false);
  const [gameOver, setGameOver] = useState<GameOver | null>(null);
  const [roomGone, setRoomGone] = useState(false);
  const [canSkip, setCanSkip] = useState(false);
  const [endRequested, setEndRequested] = useState(false);
  const [error, setError] = useState<ServerError | null>(null);

  useEffect(() => {
    getTokenRef.current = getToken;
  }, [getToken]);

  useEffect(() => {
    const socket = io({
      transports: ['websocket'],
      // An empty token on failure makes the server refuse the connection, instead of seating us as a phone.
      auth: (cb) => {
        getTokenRef.current().then(
          (token) => cb({ token }),
          () => cb({ token: '' }),
        );
      },
    });
    socketRef.current = socket;
    let voteTimer: ReturnType<typeof setTimeout> | undefined;
    let skipTimer: ReturnType<typeof setTimeout> | undefined;

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('connect_error', (err) => setError({ code: 'internal', message: `Can't reach the game server: ${err.message}` }));
    socket.on('room:state', (state: RoomState) => setRoom(state));
    socket.on("phase:start", (next: PhaseStart) => {
      setPhase(next);
      setClockOffsetMs(next.serverNow - Date.now());
      // A reconnect gets a phase:start too, so a skip that was lost can be sent again.
      setCanSkip(false);
      clearTimeout(skipTimer);
      skipTimer = setTimeout(() => setCanSkip(true), SKIP_DELAY_MS);
      if (next.phase === "day") {
        setDayProgress(null);
        setDayResult(null);
      } else if (next.phase === "night") {
        setDayResult(null);
      }
    });
    socket.on("morning:reveal", (reveal: MorningReveal) => setMorning(reveal));
    socket.on("day:progress", (progress: DayProgress) => setDayProgress(progress));
    socket.on("day:result", (result: DayResult) => setDayResult(result));
    socket.on('vote:reveal', (reveal: VoteReveal) => {
      setVote(reveal);
      setShowingVote(true);
      clearTimeout(voteTimer);
      voteTimer = setTimeout(() => setShowingVote(false), VOTE_REVEAL_MS);
    });
    socket.on('game:over', (result: GameOver) => setGameOver(result));
    socket.on('error', (err: ServerError) => {
      if (err.code === 'room_not_found') setRoomGone(true);
      else setError(err);
    });

    return () => {
      clearTimeout(voteTimer);
      clearTimeout(skipTimer);
      socket.close();
      socketRef.current = null;
    };
  }, []);

  return {
    connected,
    room,
    phase,
    clockOffsetMs,
    morning,
    dayProgress,
    dayResult,
    vote,
    showingVote,
    gameOver,
    roomGone,
    canSkip,
    endRequested,
    error,
    kick: (seatId) => socketRef.current?.emit('room:kick', { seatId }),
    start: () => socketRef.current?.emit('room:start', {}),
    skipPhase: () => {
      if (!canSkip) return;
      setCanSkip(false);
      socketRef.current?.emit('phase:skip', {});
    },
    endGame: () => {
      setEndRequested(true);
      socketRef.current?.emit('game:end', {});
    },
    clearError: () => setError(null),
  };
}
