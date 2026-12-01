import type { Preset } from '../../../shared/generated/SocketEvents';

// How long a round takes with each timer preset. server/test/phases.test.ts checks these against the real timers.
export const PRESET_HINTS: Record<Preset, string> = {
  quick: 'About 1.25 minutes a round',
  normal: 'About 2 minutes a round',
  relaxed: 'About 3 minutes a round',
};
