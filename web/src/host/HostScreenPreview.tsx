import { useState } from 'react';
import type { DayProgress, DayResult, MorningReveal, PhaseStart, RoomState, VoteReveal } from '../../../shared/generated/SocketEvents';
import { DayScreen, DiscussionScreen, MorningScreen, NightScreen, VoteRevealScreen } from './screens';

const mockRoom: RoomState = {
    code: 'MOCK',
    hostConnected: true,
    preset: 'normal',
    status: 'playing',
    seats: [
        {
            seatId: 'seat-1',
            displayName: 'Mina',
            connected: true,
            lifeStatus: 'alive',
            costume: { hat: 'top-hat', mask: 'domino-mask', item: 'lantern' },
            avatarId: null,
        },
        {
            seatId: 'seat-2',
            displayName: 'Theo',
            connected: true,
            lifeStatus: 'dead',
            costume: { hat: 'jester-cap', mask: 'pumpkin-mask', item: 'pitchfork' },
            avatarId: null,
        },
        {
            seatId: 'seat-3',
            displayName: 'Raven',
            connected: true,
            lifeStatus: 'alive',
            costume: { hat: 'crown', mask: 'skull-mask', item: 'raven' },
            avatarId: null,
        },
        {
            seatId: 'seat-4',
            displayName: 'Salem',
            connected: true,
            lifeStatus: 'banished',
            costume: { hat: 'horned-helmet', mask: 'beak-mask', item: 'umbrella' },
            avatarId: null,
        },
    ],
};

function makeMockPhaseStart(phase: PhaseStart['phase']): PhaseStart {
    const serverNow = Date.now();
    return { phase, round: 1, serverNow, endsAt: serverNow + 60_000 };
}

const SAMPLE_DAY_PROGRESS: DayProgress = {
    round: 1,
    voted: 2,
    voters: 3,
};

const SAMPLE_DAY_RESULT: DayResult = {
    round: 1,
    action: 'commune',
    blocked: false,
    trait: { slot: 'hat', option: 'top-hat' },
};

// A tie between Mina and Raven, with Skip ahead of both.
const SAMPLE_VOTE: VoteReveal = {
    round: 1,
    banishedId: null,
    votes: [
        { voterId: 'seat-1', targetId: 'seat-3' },
        { voterId: 'seat-3', targetId: 'seat-1' },
        { voterId: 'seat-2', targetId: null },
        { voterId: 'seat-4', targetId: null },
    ],
};

export function HostScreenPreview() {
    const [phase, setPhase] = useState<PhaseStart>(() => makeMockPhaseStart('day'));
    const [morning, setMorning] = useState<MorningReveal>(() => ({
        round: 1,
        deadIds: ['seat-2'],
    }));
    const [showDayResult, setShowDayResult] = useState(false);
    const [reveal, setReveal] = useState<'none' | 'night' | 'screen'>('none');

    const selectPhase = (nextPhase: PhaseStart['phase']) => {
        setPhase(makeMockPhaseStart(nextPhase));
    };

    const toggleMorningReveal = () => {
        setMorning((current) => ({
            round: 1,
            deadIds: current.deadIds.length === 0 ? ['seat-2'] : [],
        }));
    };

    return (
        <div className="host-root">
            <div className="host-preview-controls" role="group" aria-label="Preview game screens">
                {(['night', 'morning', 'day', 'discussion'] as const).map((nextPhase) => (
                    <button
                        key={nextPhase}
                        type="button"
                        className="btn-secondary"
                        aria-pressed={phase.phase === nextPhase}
                        onClick={() => selectPhase(nextPhase)}
                    >
                        {nextPhase[0].toUpperCase() + nextPhase.slice(1)}
                    </button>
                ))}
                <button type="button" className="btn-secondary" onClick={toggleMorningReveal}>
                    {morning.deadIds.length === 0 ? 'Preview a death' : 'Preview everyone survived'}
                </button>
                <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setShowDayResult((prev) => !prev)}
                >
                    {showDayResult ? 'Preview Day voting' : 'Preview Day result'}
                </button>
                <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                        setPhase(makeMockPhaseStart('night'));
                        setReveal((prev) => (prev === 'night' ? 'none' : 'night'));
                    }}
                >
                    {reveal === 'night' ? 'Hide vote reveal' : 'Preview vote reveal at Night'}
                </button>
                <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setReveal((prev) => (prev === 'screen' ? 'none' : 'screen'))}
                >
                    {reveal === 'screen' ? 'Hide game-ending vote' : 'Preview game-ending vote'}
                </button>
            </div>

            {reveal === 'screen' ? (
                <VoteRevealScreen room={mockRoom} vote={SAMPLE_VOTE} />
            ) : phase.phase === 'night' ? (
                <NightScreen phase={phase} clockOffsetMs={0} reveal={reveal === 'night' ? { room: mockRoom, vote: SAMPLE_VOTE } : null} />
            ) : phase.phase === 'morning' ? (
                <MorningScreen room={mockRoom} phase={phase} morning={morning} clockOffsetMs={0} />
            ) : phase.phase === 'day' ? (
                <DayScreen
                    room={mockRoom}
                    phase={phase}
                    clockOffsetMs={0}
                    dayProgress={SAMPLE_DAY_PROGRESS}
                    dayResult={showDayResult ? SAMPLE_DAY_RESULT : null}
                />
            ) : (
                <DiscussionScreen
                    room={mockRoom}
                    phase={phase}
                    clockOffsetMs={0}
                    dayResult={SAMPLE_DAY_RESULT}
                />
            )}
        </div>
    );
}

export default HostScreenPreview;