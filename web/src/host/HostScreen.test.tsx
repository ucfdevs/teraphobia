// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameOver, PhaseStart, RoomState } from '../../../shared/generated/SocketEvents';
import HostScreen from './HostScreen';

// The real HostScreen and useHostSocket, with a fake socket the tests send server events through.
class FakeSocket {
  handlers = new Map<string, (payload?: unknown) => void>();
  on = (event: string, handler: (payload?: unknown) => void) => this.handlers.set(event, handler);
  emit = vi.fn();
  close = vi.fn();
}

const sockets = vi.hoisted((): unknown[] => []);
vi.mock('socket.io-client', () => ({
  io: () => {
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket;
  },
}));

const room: RoomState = { code: 'ABCD', hostConnected: true, preset: 'quick', seats: [], status: 'playing' };
const phase: PhaseStart = { phase: 'day', round: 1, serverNow: 0, endsAt: 30_000 };
const over: GameOver = {
  winner: 'villagers',
  endReason: 'banished',
  rounds: 1,
  monster: { seatId: 's1', monsterType: 'witch' },
  hunches: [],
};

let container: HTMLElement;
let root: Root;

function serverSends(event: string, payload?: unknown) {
  const socket = sockets.at(-1) as FakeSocket;
  act(() => socket.handlers.get(event)!(payload));
}

const roomNotFound = () => serverSends('error', { code: 'room_not_found', message: 'Create a room first' });

// The host's connection drops, and by the time it's back the server has no room for it.
function dropAndLoseRoom() {
  serverSends('disconnect');
  serverSends('connect');
  roomNotFound();
  serverSends('disconnect');
}

async function click(label: string) {
  const button = [...container.querySelectorAll('button')].find((b) => b.textContent === label);
  await act(async () => button!.click());
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom can't open or close dialogs. The browser's own focus and Escape handling isn't covered here.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  sockets.length = 0;
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  const session = { accessToken: 'access', refreshToken: 'refresh', issuedAt: Date.now() };
  act(() => root.render(<HostScreen session={session} onSessionChange={() => {}} onExit={() => {}} />));
  serverSends('connect');
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('a host whose room is gone', () => {
  // A server restart closes rooms too, even in the lobby, so the screen can't say why this one closed.
  it.each(['lobby', 'playing'] as const)('only says the room closed (%s)', (status) => {
    serverSends('room:state', { ...room, status });
    if (status === 'playing') serverSends('phase:start', phase);
    dropAndLoseRoom();

    expect(container.querySelector('h2')!.textContent).toBe('This room has closed');
    expect(container.textContent).not.toMatch(/5 minutes|away|winner|saved/);
    // Nothing from the old game stays on top of it.
    expect(container.querySelector('.host-paused')).toBeNull();
    expect(container.querySelector('.host-skip-action')).toBeNull();
    expect(container.querySelector('.host-toast')).toBeNull();
  });

  it('opens Create on the same preset from New room', async () => {
    serverSends('room:state', room);
    dropAndLoseRoom();
    await click('New room');

    expect(container.querySelector('h2')!.textContent).toBe('Create a room');
    expect(container.querySelector<HTMLInputElement>('input:checked')!.value).toBe('quick');
  });

  it('keeps Game over on screen after a finished game', () => {
    serverSends('room:state', room);
    serverSends('phase:start', phase);
    serverSends('game:over', over);
    dropAndLoseRoom();

    expect(container.querySelector('h2')!.textContent).toBe('The Villagers win!');
  });

  // The host created a new room in another tab, so this one was never away.
  it('says the host ended or left when its game is abandoned', () => {
    serverSends('room:state', room);
    serverSends('phase:start', phase);
    serverSends('game:over', { ...over, winner: null, endReason: 'abandoned' });
    serverSends('room:state', { ...room, status: 'ended' });
    serverSends('disconnect');

    expect(container.querySelector('h2')!.textContent).toBe('Nobody wins');
    expect(container.textContent).toContain('The host ended or left the game.');
    expect(container.textContent).not.toContain('away for too long');
    expect(container.querySelector('.host-paused')).toBeNull();
  });

  it('goes straight to Create when there was no room to resume', () => {
    roomNotFound();

    expect(container.querySelector('h2')!.textContent).toBe('Create a room');
  });

  it('says so when a new room is gone before it ever loads', async () => {
    roomNotFound();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 'WXYZ' })));
    await click('Create room');
    expect(sockets).toHaveLength(2);
    roomNotFound();

    expect(container.querySelector('h2')!.textContent).toBe('This room has closed');
  });
});

describe('the Skip button', () => {
  const skipButton = () => container.querySelector<HTMLButtonElement>('.host-skip')!;
  const skipsSent = () => (sockets.at(-1) as FakeSocket).emit.mock.calls.filter(([event]) => event === 'phase:skip').length;
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  beforeEach(() => {
    vi.useFakeTimers();
    serverSends('room:state', room);
    serverSends('phase:start', { ...phase, phase: 'morning' });
    wait(1000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends one skip however often it is clicked while the next phase is slow to start', async () => {
    await click('Skip');
    await click('Skip');
    wait(5000);
    await click('Skip');

    expect(skipsSent()).toBe(1);
  });

  it('ignores the second half of a double-click when the next phase has already started', async () => {
    await click('Skip');
    serverSends('phase:start', phase);
    wait(300);
    await click('Skip');

    expect(skipsSent()).toBe(1);
  });

  it('skips again a second after the next phase starts', async () => {
    await click('Skip');
    serverSends('phase:start', phase);
    wait(1000);
    await click('Skip');

    expect(skipsSent()).toBe(2);
  });

  it('works again in the same phase after a reconnect, in case the skip was lost', async () => {
    await click('Skip');
    serverSends('disconnect');
    serverSends('connect');
    serverSends('phase:start', { ...phase, phase: 'morning' });
    wait(1000);
    await click('Skip');

    expect(skipsSent()).toBe(2);
  });

  it('shows it is off without losing keyboard focus', async () => {
    skipButton().focus();
    expect(skipButton().getAttribute('aria-disabled')).toBe('false');
    await click('Skip');

    expect(skipButton().getAttribute('aria-disabled')).toBe('true');
    // A disabled button would drop focus, and the host would have to tab back to it every phase.
    expect(skipButton().disabled).toBe(false);
    expect(document.activeElement).toBe(skipButton());
  });
});

describe('the End game button', () => {
  const endButton = () => container.querySelector<HTMLButtonElement>('.host-end-game');
  const dialog = () => container.querySelector('dialog');
  const endsSent = () => (sockets.at(-1) as FakeSocket).emit.mock.calls.filter(([event]) => event === 'game:end').length;
  const clickEndButton = () => act(() => endButton()!.click());
  const clickInDialog = (label: string) =>
    act(() => [...dialog()!.querySelectorAll('button')].find((b) => b.textContent === label)!.click());

  const startPlaying = () => {
    serverSends('room:state', room);
    serverSends('phase:start', phase);
  };

  it.each(['night', 'morning', 'day', 'discussion', 'vote'] as const)('shows during %s', (name) => {
    serverSends('room:state', room);
    serverSends('phase:start', { ...phase, phase: name });

    expect(endButton()!.textContent).toBe('End game');
  });

  it('is not in the lobby', () => {
    serverSends('room:state', { ...room, status: 'lobby' });

    expect(endButton()).toBeNull();
  });

  it('is gone at Game over', () => {
    startPlaying();
    serverSends('game:over', over);

    expect(endButton()).toBeNull();
  });

  it('is gone once the room is lost', () => {
    startPlaying();
    dropAndLoseRoom();

    expect(endButton()).toBeNull();
  });

  it('asks first, and sends nothing yet', () => {
    startPlaying();
    expect(dialog()!.open).toBe(false);
    clickEndButton();

    expect(dialog()!.open).toBe(true);
    expect(dialog()!.textContent).toContain('End the game for everyone?');
    expect(endsSent()).toBe(0);
  });

  it('sends nothing when the host keeps playing', () => {
    startPlaying();
    clickEndButton();
    clickInDialog('Keep playing');

    expect(dialog()!.open).toBe(false);
    expect(endsSent()).toBe(0);
  });

  it('ends the game once confirmed', () => {
    startPlaying();
    clickEndButton();
    clickInDialog('End game');

    expect(dialog()!.open).toBe(false);
    expect(endsSent()).toBe(1);
  });

  it('keeps the question open when the phase changes', () => {
    startPlaying();
    clickEndButton();
    serverSends('phase:start', { ...phase, phase: 'discussion' });

    expect(dialog()!.open).toBe(true);
  });

  it('closes the question and turns off while disconnected, so nothing is sent on reconnect', () => {
    startPlaying();
    clickEndButton();
    serverSends('disconnect');

    expect(dialog()!.open).toBe(false);
    expect(endButton()!.disabled).toBe(true);
    serverSends('connect');
    expect(dialog()!.open).toBe(false);
    expect(endButton()!.disabled).toBe(false);
  });

  it('stays on Game over, which fits ending or leaving a game, after the server disconnects it', () => {
    startPlaying();
    clickEndButton();
    clickInDialog('End game');
    serverSends('game:over', { ...over, winner: null, endReason: 'abandoned' });
    serverSends('room:state', { ...room, status: 'ended' });
    serverSends('disconnect');

    expect(container.querySelector('h2')!.textContent).toBe('Nobody wins');
    expect(container.textContent).toContain('The host ended or left the game.');
    expect(container.querySelector('.host-paused')).toBeNull();
  });

  it('shows the real result when the game finished just before', () => {
    startPlaying();
    clickEndButton();
    clickInDialog('End game');
    serverSends('game:over', over);

    expect(container.textContent).toContain('The Monster was banished.');
    expect(container.textContent).not.toContain('The host ended or left the game.');
  });
});
