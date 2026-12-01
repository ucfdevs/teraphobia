import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { PhaseStart, RoomState, VoteReveal } from '../../../shared/generated/SocketEvents';
import { NightScreen } from './screens';

const phase: PhaseStart = { phase: 'night', round: 2, serverNow: 0, endsAt: 20_000 };
const room: RoomState = { code: 'ABCD', hostConnected: true, preset: 'quick', seats: [], status: 'playing' };
const vote: VoteReveal = { round: 1, banishedId: null, votes: [{ voterId: 's1', targetId: null }] };
const INSTRUCTION = 'Everyone, look at your phone';

describe('NightScreen', () => {
  // The reveal takes 8 of Night's 20 seconds (13.4 on Quick), and a long one can fill the screen.
  it('puts the instruction above the vote reveal', () => {
    const html = renderToStaticMarkup(<NightScreen phase={phase} clockOffsetMs={0} reveal={{ room, vote }} />);

    expect(html.split(INSTRUCTION)).toHaveLength(2);
    expect(html).toContain('Nobody was banished');
    expect(html.indexOf(INSTRUCTION)).toBeLessThan(html.indexOf('host-reveal-panel'));
  });

  it('shows the instruction once without a reveal', () => {
    const html = renderToStaticMarkup(<NightScreen phase={phase} clockOffsetMs={0} />);

    expect(html.split(INSTRUCTION)).toHaveLength(2);
    expect(html).not.toContain('host-reveal-panel');
  });
});
