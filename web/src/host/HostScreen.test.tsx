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
  it('says the host left when its game is abandoned', () => {
    serverSends('room:state', room);
    serverSends('phase:start', phase);
    serverSends('game:over', { ...over, winner: null, endReason: 'abandoned' });
    serverSends('room:state', { ...room, status: 'ended' });
    serverSends('disconnect');

    expect(container.querySelector('h2')!.textContent).toBe('Nobody wins');
    expect(container.textContent).toContain('The host left the game.');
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
