// The host flow: Create room, then the live shared screen for that room until Game over, then Play again.
// Self-contained so it can be replaced screen by screen (see screens.tsx) or removed in one revert.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Preset } from '../../../shared/generated/SocketEvents';
import { useHostSocket } from './useHostSocket';
import SkipButton from '../components/SkipButton';
import EndGameButton from './EndGameButton';
import {
  CreateRoom,
  DayScreen,
  DiscussionScreen,
  GameOverScreen,
  Lobby,
  MorningScreen,
  NightScreen,
  PausedOverlay,
  RoomGoneScreen,
  VoteRevealScreen,
} from './screens';
import './host.css';

export interface Session {
  accessToken: string;
  refreshToken: string;
  // When accessToken was issued (ms). Access tokens last 15 minutes.
  issuedAt: number;
}

// Refreshed a little before the 15-minute expiry.
const ACCESS_TOKEN_MAX_AGE_MS = 12 * 60 * 1000;

interface Props {
  session: Session;
  onSessionChange(session: Session): void;
  onExit(): void;
}

export default function HostScreen({ session, onSessionChange, onExit }: Props) {
  const sessionRef = useRef(session);
  const refreshing = useRef<Promise<string> | null>(null);
  const [code, setCode] = useState<string | null>(null);
  // On load the screen first reconnects to the host's live room, if the server still has one (#127): a reload
  // mid-game must not offer Create, which would replace the room and end the game.
  const [resuming, setResuming] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  // Play again opens Create on the preset the last game used.
  const [preset, setPreset] = useState<Preset>('normal');

  // A fresh access token, refreshing first if this one is about to expire (or if `force`, after the server
  // refused it). Refresh tokens rotate, so callers share one refresh in flight, and the new pair goes back to
  // App for the next time.
  const getToken = useCallback(
    async (force = false) => {
      const current = sessionRef.current;
      if (!force && Date.now() - current.issuedAt < ACCESS_TOKEN_MAX_AGE_MS) return current.accessToken;
      refreshing.current ??= (async () => {
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: current.refreshToken }),
        });
        if (!res.ok) throw new Error('Your session expired. Sign in again.');
        const data = await res.json();
        const next = { accessToken: data.accessToken, refreshToken: data.refreshToken, issuedAt: Date.now() };
        sessionRef.current = next;
        onSessionChange(next);
        return next.accessToken;
      })().finally(() => {
        refreshing.current = null;
      });
      return refreshing.current;
    },
    [onSessionChange],
  );

  const createRoom = async (preset: Preset) => {
    setCreating(true);
    setCreateError('');
    try {
      const post = async (token: string) =>
        fetch('/api/rooms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ preset }),
        });
      let res = await post(await getToken());
      // The token can still be refused (clock skew, revoked): refresh once and try again.
      if (res.status === 401) res = await post(await getToken(true));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not create a room');
      setCode(data.code);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Could not create a room');
    } finally {
      setCreating(false);
    }
  };

  const playAgain = (lastPreset: Preset) => {
    setPreset(lastPreset);
    setResuming(false);
    setCode(null);
  };

  if (resuming) {
    return <LiveRoom key="resume" getToken={getToken} onPlayAgain={playAgain} onNoRoom={() => setResuming(false)} />;
  }
  if (!code) return <CreateRoom initialPreset={preset} busy={creating} error={createError} onCreate={createRoom} onExit={onExit} />;
  // Keyed by code, so Play again starts a fresh socket for the new room.
  return <LiveRoom key={code} getToken={getToken} onPlayAgain={playAgain} />;
}

interface LiveRoomProps {
  getToken(): Promise<string>;
  onPlayAgain(preset: Preset): void;
  // Called when the server has no room for this host, so the screen can offer Create instead.
  onNoRoom?(): void;
}

function LiveRoom({ getToken, onPlayAgain, onNoRoom }: LiveRoomProps) {
  const game = useHostSocket(getToken);
  const { room, phase, roomGone, error, clearError } = game;
  // The server no longer has this room. A finished game keeps its Game over screen.
  const lostRoom = roomGone && !game.gameOver;

  useEffect(() => {
    // Only when there was never a room here. Losing one shows RoomGoneScreen instead.
    if (roomGone && !room) onNoRoom?.();
  }, [roomGone, room, onNoRoom]);

  // Errors fade after a few seconds; most are one-off refusals like "needs 4 players".
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(clearError, 5000);
    return () => clearTimeout(timer);
  }, [error, clearError]);

  // vote:reveal arrives just before Night's phase:start, so the reveal waits for Night and shows inside it (#108).
  // Only a vote that ends the game gets the reveal as its own screen, before Game over.
  const revealing = game.vote && game.showingVote ? game.vote : null;

  let screen;
  if (lostRoom && (room || !onNoRoom)) {
    screen = <RoomGoneScreen onNewRoom={() => onPlayAgain(room?.preset ?? 'normal')} />;
  } else if (!room) {
    screen = <p className="host-lead" role="status">Connecting to the game server...</p>;
  } else if (revealing && game.gameOver) {
    screen = <VoteRevealScreen room={room} vote={revealing} />;
  } else if (game.gameOver) {
    screen = (
      <GameOverScreen
        room={room}
        result={game.gameOver}
        endedByHost={game.endRequested}
        onPlayAgain={() => onPlayAgain(room.preset)}
      />
    );
  } else if (room.status === 'lobby') {
    screen = <Lobby room={room} onKick={game.kick} onStart={game.start} />;
  } else if (!phase) {
    // A reconnecting host gets room:state just before the current phase:start; don't flash the Lobby's Start.
    screen = <p className="host-lead" role="status">Rejoining the game...</p>;
  } else if (phase.phase === 'night') {
    screen = <NightScreen phase={phase} clockOffsetMs={game.clockOffsetMs} reveal={revealing && { room, vote: revealing }} />;
  } else if (phase.phase === 'morning') {
    screen = <MorningScreen room={room} phase={phase} morning={game.morning} clockOffsetMs={game.clockOffsetMs} />;
  } else if (phase.phase === 'day') {
    screen = <DayScreen room={room} phase={phase} clockOffsetMs={game.clockOffsetMs} dayProgress={game.dayProgress} dayResult={game.dayResult} />;
  } else {
    screen = <DiscussionScreen room={room} phase={phase} clockOffsetMs={game.clockOffsetMs} dayResult={game.dayResult} />;
  }

  return (
    <div className="host-root">
      {error && (
        <div className="alert-error host-toast" role="alert">
          {error.message}
          <button type="button" className="btn-link" onClick={clearError} aria-label="Dismiss">×</button>
        </div>
      )}
      {room?.status === 'playing' && !game.gameOver && !lostRoom && (
        <EndGameButton onEnd={game.endGame} disabled={!game.connected} />
      )}
      {screen}
      {phase && phase.phase !== 'night' && room?.status === 'playing' && !game.gameOver && !lostRoom && (
        <div className="host-skip-action">
          <SkipButton onSkip={game.skipPhase} ready={game.canSkip} disabled={!game.connected} />
        </div>
      )}
      {!game.connected && room?.status === 'playing' && !game.gameOver && !lostRoom && <PausedOverlay />}
    </div>
  );
}
