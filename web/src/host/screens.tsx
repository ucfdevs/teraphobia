// The shared screen, one component per PRD screen. Each takes plain props, so a finished design for any one
// screen (#13, #30, #31) can replace it without touching the others or the socket code.
// The shared screen never shows private info: no roles, no Day results, no Monster until Game over.

import { useEffect, useState } from 'react';
import QRCode from 'react-qr-code';
import { getAvatarById } from '../lib/avatars';
import { PRESET_HINTS } from './presetHints';

import type {
  Costume,
  DayProgress,
  DayResult,
  GameOver,
  MorningReveal,
  PhaseStart,
  Preset,
  PublicSeat,
  RoomState,
  VoteReveal,
} from '../../../shared/generated/SocketEvents';

export const MIN_PLAYERS = 4;
export const MAX_PLAYERS = 8;

function nameOf(room: RoomState, seatId: string | null) {
  if (seatId === null) return 'Skip';
  return room.seats.find((s) => s.seatId === seatId)?.displayName ?? 'Someone';
}

export function Countdown({ endsAt, clockOffsetMs }: { endsAt: number; clockOffsetMs: number }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const updateNow = () => setNow(Date.now());

    updateNow();
    const timer = window.setInterval(updateNow, 250);
    return () => window.clearInterval(timer);
  }, [endsAt, clockOffsetMs]);

  const seconds = Math.max(0, Math.ceil((endsAt - (now + clockOffsetMs)) / 1000));

  return (
    <div className="host-countdown" role="timer" aria-live="off" aria-label={`${seconds} seconds left`}>
      {seconds}
    </div>
  );
}

const PRESETS: { value: Preset; label: string; hint: string }[] = [
  { value: 'quick', label: 'Quick', hint: PRESET_HINTS.quick },
  { value: 'normal', label: 'Normal', hint: PRESET_HINTS.normal },
  { value: 'relaxed', label: 'Relaxed', hint: PRESET_HINTS.relaxed },
];

export function CreateRoom({ initialPreset = 'normal', busy, error, onCreate, onExit }: {
  initialPreset?: Preset;
  busy: boolean;
  error: string;
  onCreate(preset: Preset): void;
  onExit(): void;
}) {
  const [preset, setPreset] = useState<Preset>(initialPreset);
  return (
    <section className="host-card" aria-labelledby="create-title">
      <h2 id="create-title" className="host-title">Create a room</h2>
      {error && <div className="alert-error" role="alert">{error}</div>}
      <fieldset className="host-presets">
        <legend className="form-label">Timer preset</legend>
        {PRESETS.map((p) => (
          <label key={p.value} className={`host-preset${preset === p.value ? ' is-selected' : ''}`}>
            <input type="radio" name="preset" value={p.value} checked={preset === p.value} onChange={() => setPreset(p.value)} />
            <span className="host-preset-label">{p.label}</span>
            <span className="host-muted">{p.hint}</span>
          </label>
        ))}
      </fieldset>
      <div className="host-actions">
        <button type="button" className="btn-secondary" onClick={onExit}>Back</button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => onCreate(preset)}>
          {busy ? 'Creating...' : 'Create room'}
        </button>
      </div>
    </section>
  );
}

export function Lobby({ room, onKick, onStart }: { room: RoomState; onKick(seatId: string): void; onStart(): void }) {
  const count = room.seats.length;
  const full = count >= MAX_PLAYERS;
  const canStart = count >= MIN_PLAYERS;
  return (
    <section className="host-card host-lobby" aria-labelledby="lobby-title">
      <h2 id="lobby-title" className="host-muted">Join on your phone with code</h2>
      <div className="host-join-row">
        <p className="host-code" aria-label={`Room code ${room.code.split('').join(' ')}`}>
          {room.code}
        </p>
        <div
          className="host-qr-box"
          role="img"
          aria-label={`Join lobby ${room.code}`}
        >
          <QRCode
            size={120}
            value={`https://teraphobia.com/join/${room.code}`}
            title={`Join lobby ${room.code}`}
          />
        </div>
      </div>
      <p className="host-muted">Open the Teraphobia app, enter the code and your name. Preset: {room.preset}.</p>

      <h3 className="host-subtitle">
        Players {count}/{MAX_PLAYERS} {full && <span className="host-badge">Room full</span>}
      </h3>
      {count === 0 ? (
        <p className="host-muted">Waiting for players...</p>
      ) : (
        <ul className="host-players">
          {room.seats.map((seat) => {
            const avatar = getAvatarById(seat.avatarId);
            return (
              <li key={seat.seatId} className="host-player">
                <span className="host-player-identity">
                  <span
                    className={`host-player-avatar${avatar ? '' : ' is-guest'}`}
                    aria-hidden="true"
                    title={avatar ? avatar.label : 'Guest'}
                  >
                    {avatar ? avatar.badge : '👤'}
                  </span>
                  <span>
                    {seat.displayName}
                    {!seat.connected && <span className="host-muted"> (away)</span>}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => onKick(seat.seatId)}
                  aria-label={`Kick ${seat.displayName}`}
                >
                  Kick
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <button type="button" className="btn-primary host-start" disabled={!canStart} onClick={onStart}>
        {canStart ? 'Start' : `Start (needs ${MIN_PLAYERS - count} more)`}
      </button>
    </section>
  );
}

function PhaseHeader({ title, phase, clockOffsetMs }: { title: string; phase: PhaseStart; clockOffsetMs: number }) {
  return (
    <header className="host-phase-header">
      <div>
        <p className="host-muted">Round {phase.round}</p>
        <h2 className="host-title">{title}</h2>
      </div>
      <Countdown endsAt={phase.endsAt} clockOffsetMs={clockOffsetMs} />
    </header>
  );
}

// Night starts the moment Vote ends, so the vote reveal shows here as a panel (#108). The title and countdown stay
// visible while the Monster is already choosing, and the instruction goes above the panel, so a long list of votes
// can't push it off the screen while players should be picking.
export function NightScreen({ phase, clockOffsetMs, reveal }: {
  phase: PhaseStart;
  clockOffsetMs: number;
  reveal?: { room: RoomState; vote: VoteReveal } | null;
}) {
  const instruction = <p className="host-lead">Everyone, look at your phone. The Monster is choosing a victim...</p>;

  return (
    <section className="host-stage host-night" aria-labelledby="phase-title">
      <PhaseHeader title="Night falls on the manor" phase={phase} clockOffsetMs={clockOffsetMs} />

      {reveal && instruction}
      {reveal ? (
        <VoteRevealPanel room={reveal.room} vote={reveal.vote} />
      ) : (
        <div className="host-night-scene" aria-hidden="true">
          <div className="host-moon" />
          <svg
            className="host-manor"
            viewBox="0 0 640 180"
            width="100%"
            height="180"
            preserveAspectRatio="xMidYMax meet"
          >
            <path
              fill="var(--color-bg)"
              d="M0 180V140H70V95L120 55L170 95V140H205V85L250 40L295 85V140H330V105L375 65L420 105V140H465V75L520 20L575 75V140H640V180Z"
            />
          </svg>
        </div>
      )}
      {!reveal && instruction}
    </section>
  );
}

export function MorningScreen({ room, phase, morning, clockOffsetMs }: {
  room: RoomState;
  phase: PhaseStart;
  morning: MorningReveal | null;
  clockOffsetMs: number;
}) {
  const deadIds = morning?.round === phase.round ? morning.deadIds : null;

  return (
    <section className="host-stage" aria-labelledby="phase-title">
      <PhaseHeader title="Morning" phase={phase} clockOffsetMs={clockOffsetMs} />
      <p className="host-reveal" role="status">
        {deadIds === null
          ? 'The sun is rising...'
          : deadIds.length === 0
            ? 'Everyone survived the night'
            : `${deadIds.map((id) => nameOf(room, id)).join(' and ')} did not survive the night`}
      </p>
    </section>
  );
}

// Costumes use the #78 sprites in public/sprites. They all share one 128x128 canvas, so stacking
// base, mask, hat, then item draws the whole figure, in the same order as iOS CostumeView.
function CostumeSprite({ costume, small = false }: { costume: Costume; small?: boolean }) {
  return (
    <div className={`host-costume${small ? ' is-small' : ''}`} aria-hidden="true">
      {['base', costume.mask, costume.hat, costume.item].map((name) => (
        <img key={name} src={`/sprites/${name}.png`} alt="" />
      ))}
    </div>
  );
}

// Names stay as text (#30), so a trait is never told apart by the picture alone.
function CostumeTraits({ costume }: { costume: Costume }) {
  const traits = [
    { slot: 'hat', label: 'Hat' },
    { slot: 'mask', label: 'Mask' },
    { slot: 'item', label: 'Item' },
  ] as const;

  return (
    <ul className="host-traits">
      {traits.map(({ slot, label }) => (
        <li key={slot}>
          <strong>{label}:</strong> {costume[slot].replace('-', ' ')}
        </li>
      ))}
    </ul>
  );
}

function SeatCard({ seat }: { seat: PublicSeat }) {
  const out = seat.lifeStatus !== 'alive';
  const statusLabel =
    seat.lifeStatus === 'alive' ? 'Alive' : seat.lifeStatus === 'banished' ? 'Banished' : 'Dead';

  return (
    <li className={`host-seat${out ? ' is-out' : ''}`}>
      <p className="host-seat-name">
        {seat.displayName}
        <span className="host-badge">{statusLabel}</span>
        {!seat.connected && !out && <span className="host-muted"> (away)</span>}
      </p>
      {seat.costume && (
        <>
          <CostumeSprite costume={seat.costume} />
          <CostumeTraits costume={seat.costume} />
        </>
      )}
    </li>
  );
}

function SeatRoster({ seats }: { seats: PublicSeat[] }) {
  const livingSeats = seats.filter((s) => s.lifeStatus === 'alive');
  const outSeats = seats.filter((s) => s.lifeStatus !== 'alive');

  return (
    <>
      <ul className="host-grid">
        {livingSeats.map((seat) => (
          <SeatCard key={seat.seatId} seat={seat} />
        ))}
      </ul>
      {outSeats.length > 0 && (
        <div className="host-out-row" aria-label="Out players">
          <span className="host-out-label">Out</span>
          <ul className="host-out-list">
            {outSeats.map((seat) => {
              const statusLabel = seat.lifeStatus === 'banished' ? 'Banished' : 'Dead';
              return (
                <li key={seat.seatId} className="host-out-item">
                  <span>{seat.displayName}</span>
                  <span className="host-badge">{statusLabel}</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}

// "skull-mask" reads as "Skull Mask" on the shared screen.
function formatTraitOption(option: string): string {
  return option
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function DayResultBanner({
  room,
  dayResult,
}: {
  room: RoomState;
  dayResult: DayResult;
}) {
  if (dayResult.blocked) {
    return (
      <section className="host-card host-day-result is-blocked" aria-live="polite">
        <span className="host-badge">Today&apos;s Group Action</span>
        <h3 className="host-day-result-title">The Monster blocked today&apos;s action</h3>
        <p className="host-subtle">
          No clue was uncovered and no candle was lit.
        </p>
      </section>
    );
  }

  if (dayResult.action === 'search') {
    const searcherName = dayResult.searcherId
      ? nameOf(room, dayResult.searcherId)
      : 'A villager';
    return (
      <section className="host-card host-day-result" aria-live="polite">
        <span className="host-badge">Today&apos;s Group Action: Search</span>
        <h3 className="host-day-result-title">
          {searcherName} searched the crime scene
        </h3>
        <p className="host-subtle">
          They uncovered a private clue about the Monster&apos;s costume.
        </p>
      </section>
    );
  }

  if (dayResult.action === 'commune' && dayResult.trait) {
    const traitLabel = formatTraitOption(dayResult.trait.option);
    return (
      <section className="host-card host-day-result is-commune" aria-live="polite">
        <span className="host-badge">Today&apos;s Group Action: Commune</span>
        <div className="host-day-result-trait">
          <div className="host-day-result-sprite-box" aria-hidden="true">
            {(dayResult.trait.slot === 'mask' || dayResult.trait.slot === 'item') && (
              <img
                className="host-day-result-sprite is-base"
                data-slot={dayResult.trait.slot}
                src="/sprites/base.png"
                alt=""
              />
            )}
            <img
              className="host-day-result-sprite"
              data-slot={dayResult.trait.slot}
              src={`/sprites/${dayResult.trait.option}.png`}
              alt=""
            />
          </div>
          <div>
            <h3 className="host-day-result-title">
              The Monster does NOT have: <strong>{traitLabel}</strong>
            </h3>
            <p className="host-subtitle">
              The spirits ruled out this costume trait for everyone.
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (dayResult.action === 'candle') {
    return (
      <section className="host-card host-day-result" aria-live="polite">
        <span className="host-badge">Today&apos;s Group Action: Candle</span>
        <h3 className="host-day-result-title">A protective candle was lit</h3>
        <p className="host-subtle">
          One villager is shielded from tonight&apos;s attack.
        </p>
      </section>
    );
  }

  return (
    <section className="host-card host-day-result" aria-live="polite">
      <span className="host-badge">Today&apos;s Group Action</span>
      <h3 className="host-day-result-title">No group action was taken</h3>
      <p className="host-subtle">
        The village took no action before dusk fell.
      </p>
    </section>
  );
}

export function DayScreen({
  room,
  phase,
  clockOffsetMs,
  dayProgress,
  dayResult,
}: {
  room: RoomState;
  phase: PhaseStart;
  clockOffsetMs: number;
  dayProgress: DayProgress | null;
  dayResult: DayResult | null;
}) {
  const livingVoters = room.seats.filter((s) => s.lifeStatus === 'alive').length;
  const votedCount = dayProgress?.voted ?? 0;
  const totalVoters = dayProgress?.voters ?? livingVoters;

  return (
    <section className="host-stage" aria-labelledby="phase-title">
      <PhaseHeader title="Day" phase={phase} clockOffsetMs={clockOffsetMs} />

      <div className="host-day-status">
        <p className="host-lead">
          {dayResult
            ? 'Day votes are in.'
            : 'Everyone: Search, Commune, or light a Candle on your phone.'}
        </p>
        {!dayResult && (
          <div className="host-badge host-day-progress" aria-live="polite">
            {votedCount} of {totalVoters} voted
          </div>
        )}
      </div>

      {dayResult && <DayResultBanner room={room} dayResult={dayResult} />}

      <SeatRoster seats={room.seats} />
    </section>
  );
}

export function DiscussionScreen({
  room,
  phase,
  clockOffsetMs,
  dayResult,
}: {
  room: RoomState;
  phase: PhaseStart;
  clockOffsetMs: number;
  dayResult: DayResult | null;
}) {
  const voting = phase.phase === 'vote';
  return (
    <section className="host-stage" aria-labelledby="phase-title">
      <PhaseHeader
        title={voting ? 'Vote' : 'Discussion'}
        phase={phase}
        clockOffsetMs={clockOffsetMs}
      />
      {dayResult && <DayResultBanner room={room} dayResult={dayResult} />}
      <p className="host-lead">
        {voting
          ? 'Vote on your phone: banish a player, or Skip.'
          : 'Share your clues, or lie about them. Who is the Monster?'}
      </p>
      <SeatRoster seats={room.seats} />
    </section>
  );
}

function revealHeadline(room: RoomState, vote: VoteReveal) {
  return vote.banishedId ? `${nameOf(room, vote.banishedId)} is banished` : 'Nobody was banished';
}

// One row per player who got votes, plus Skip, most votes first. Ties keep seat order, with Skip last.
function voteRows(room: RoomState, vote: VoteReveal) {
  const order = (id: string | null) => (id === null ? room.seats.length : room.seats.findIndex((s) => s.seatId === id));
  const rows = new Map<string | null, string[]>();
  for (const v of vote.votes) rows.set(v.targetId, [...(rows.get(v.targetId) ?? []), v.voterId]);
  return [...rows]
    .map(([targetId, voterIds]) => ({ targetId, voterIds }))
    .sort((a, b) => b.voterIds.length - a.voterIds.length || order(a.targetId) - order(b.targetId));
}

// Who voted for whom, as the voters' costumes under each target (#107), so the room reads it from across it.
// Every voter's name stays as text next to the sprite.
function VoteTally({ room, vote }: { room: RoomState; vote: VoteReveal }) {
  return (
    <ul className="host-tally">
      {voteRows(room, vote).map(({ targetId, voterIds }) => {
        const target = nameOf(room, targetId);
        const banished = targetId !== null && targetId === vote.banishedId;
        return (
          <li key={targetId ?? 'skip'} className={`host-tally-row${banished ? ' is-banished' : ''}`}>
            <p className="host-tally-target">
              <strong>{target}</strong>
              <span className="host-badge">{voterIds.length} {voterIds.length === 1 ? 'vote' : 'votes'}</span>
            </p>
            <ul className="host-tally-voters" aria-label={`Votes for ${target}`}>
              {voterIds.map((id) => {
                const costume = room.seats.find((s) => s.seatId === id)?.costume;
                return (
                  <li key={id} className="host-tally-voter">
                    {costume && <CostumeSprite costume={costume} small />}
                    <span>{nameOf(room, id)}</span>
                  </li>
                );
              })}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}

// Full screen, for the vote that ends the game. Otherwise the reveal shows on the Night screen.
export function VoteRevealScreen({ room, vote }: { room: RoomState; vote: VoteReveal }) {
  return (
    <section className="host-stage" aria-labelledby="reveal-title">
      <h2 id="reveal-title" className="host-title">The votes are in</h2>
      <p className="host-reveal" role="status">{revealHeadline(room, vote)}</p>
      <VoteTally room={room} vote={vote} />
    </section>
  );
}

function VoteRevealPanel({ room, vote }: { room: RoomState; vote: VoteReveal }) {
  return (
    <section className="host-reveal-panel" aria-labelledby="reveal-panel-title">
      <h3 id="reveal-panel-title" className="host-muted">The votes are in</h3>
      <p className="host-reveal is-compact" role="status">{revealHeadline(room, vote)}</p>
      <VoteTally room={room} vote={vote} />
    </section>
  );
}

const END_REASONS = {
  banished: 'The Monster was banished.',
  outnumbered: 'Only one Villager was left.',
  forfeit: 'The Monster left the game.',
  abandoned: 'The host screen was away for too long.',
} as const;

const WINNER_TITLES = {
  villagers: 'The Villagers win!',
  monster: 'The Monster wins!',
} as const;

interface GameOverScreenProps {
  room: RoomState;
  result: GameOver;
  // The host chose End game. Only used for an abandoned game: a normal ending can still get in first.
  endedByHost?: boolean;
  onPlayAgain(): void;
}

export function GameOverScreen({ room, result, endedByHost = false, onPlayAgain }: GameOverScreenProps) {
  const reason = result.endReason === 'abandoned' && endedByHost ? 'The host ended the game.' : END_REASONS[result.endReason];
  return (
    <section className="host-stage" aria-labelledby="over-title">
      <h2 id="over-title" className="host-title">{result.winner ? WINNER_TITLES[result.winner] : 'Nobody wins'}</h2>
      <p className="host-reveal">
        The Monster was <strong>{nameOf(room, result.monster.seatId)}</strong>, a {result.monster.monsterType}.
      </p>
      <p className="host-muted">{reason} The game lasted {result.rounds} round{result.rounds === 1 ? '' : 's'}.</p>

      <h3 className="host-subtitle">Night hunches</h3>
      {result.hunches.length === 0 ? (
        <p className="host-muted">Nobody named a suspect.</p>
      ) : (
        <ul className="host-votes">
          {result.hunches.map((h) => (
            <li key={`${h.seatId}-${h.round}`}>
              Night {h.round}: <strong>{nameOf(room, h.seatId)}</strong> suspected <strong>{nameOf(room, h.suspectId)}</strong>
              {h.suspectId === result.monster.seatId && ' ✓'}
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="btn-primary host-start" onClick={onPlayAgain}>Play again</button>
    </section>
  );
}

export function PausedOverlay() {
  return (
    <div className="host-paused" role="alert">
      <h2 className="host-title">Paused</h2>
      <p>The host screen lost its connection. Timers are paused and will pick up where they stopped.</p>
      <p>If it's away for 5 minutes, the game ends.</p>
    </div>
  );
}

// Shown when the host screen reconnects and its room no longer exists. The game may have been abandoned (#117),
// but a server restart closes rooms too, even in the lobby, so this doesn't say why.
export function RoomGoneScreen({ onNewRoom }: { onNewRoom(): void }) {
  return (
    <section className="host-stage" aria-labelledby="gone-title" role="alert">
      <h2 id="gone-title" className="host-title">This room has closed</h2>
      <p className="host-muted">Create a new room to keep playing.</p>
      <button type="button" className="btn-primary host-start" onClick={onNewRoom}>New room</button>
    </section>
  );
}
