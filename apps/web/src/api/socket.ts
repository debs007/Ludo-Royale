import { io, type Socket } from 'socket.io-client';
import { ref } from 'vue';
import { PROTOCOL_VERSION, type Ack } from '@ludo/engine';
import { ApiError, refreshSession, tokens } from './http';

const URL = import.meta.env.VITE_SOCKET_URL ?? window.location.origin;

export type SocketStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline';
export const socketStatus = ref<SocketStatus>('idle');

let socket: Socket | null = null;
let heartbeat: ReturnType<typeof setInterval> | null = null;
const listeners = new Map<string, Set<(data: any, env: any) => void>>();
const reconnectHooks = new Set<() => void>();

function dispatch(event: string, env: any) {
  listeners.get(event)?.forEach((fn) => fn(env?.data, env));
}

export function connectSocket() {
  if (socket || !tokens.access) return socket;
  socketStatus.value = 'connecting';
  socket = io(URL, {
    path: '/socket.io',
    transports: ['websocket'],
    auth: (cb) => cb({ token: tokens.access }),
    reconnection: true,
    reconnectionDelay: 600,
    reconnectionDelayMax: 5000,
    timeout: 10000,
  });
  socket.on('connect', () => {
    const wasReconnect = socketStatus.value === 'reconnecting' || socketStatus.value === 'offline';
    socketStatus.value = 'connected';
    if (wasReconnect) reconnectHooks.forEach((fn) => fn());
  });
  socket.on('disconnect', () => {
    socketStatus.value = navigator.onLine ? 'reconnecting' : 'offline';
  });
  socket.on('connect_error', async (err: Error & { data?: { code?: string } }) => {
    socketStatus.value = 'reconnecting';
    if (err.message === 'UNAUTHORIZED' || err.data?.code === 'UNAUTHORIZED') {
      // token expired: rotate and let socket.io retry with the new token (auth callback reads it)
      const ok = await refreshSession();
      if (!ok) disconnectSocket();
    }
  });
  socket.onAny((event, env) => dispatch(event, env));
  heartbeat = setInterval(() => socket?.connected && socket.emit('player:heartbeat', { v: PROTOCOL_VERSION }, () => undefined), 20000);
  return socket;
}

export function disconnectSocket() {
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
  socket?.removeAllListeners();
  socket?.disconnect();
  socket = null;
  socketStatus.value = 'idle';
}

export function onServer<T = any>(event: string, fn: (data: T, env: any) => void) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(fn);
  return () => listeners.get(event)?.delete(fn);
}

export function onReconnect(fn: () => void) {
  reconnectHooks.add(fn);
  return () => reconnectHooks.delete(fn);
}

/** Emit a versioned, uniquely identified action and await the server's ack. */
function waitConnected(s: Socket, ms: number) {
  if (s.connected) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const t = setTimeout(() => (s.off('connect', ok), resolve(false)), ms);
    const ok = () => (clearTimeout(t), resolve(true));
    s.once('connect', ok);
  });
}

export function send<T = any>(event: string, data: Record<string, unknown>, actionId: string = crypto.randomUUID(), timeoutMs = 8000): Promise<T> {
  return new Promise(async (resolve, reject) => {
    const s = connectSocket();
    if (!s) return reject(new ApiError('UNAUTHORIZED', 'Not signed in', 401));
    // Never buffer game actions while offline: a burst of stale actions on reconnect helps nobody.
    if (!(await waitConnected(s, 4000))) return reject(new ApiError('OFFLINE', 'Reconnecting… try again in a moment', 0));
    s.timeout(timeoutMs).emit(event, { v: PROTOCOL_VERSION, actionId, data }, (err: Error | null, ack: Ack<T>) => {
      if (err) return reject(new ApiError('TIMEOUT', 'The server did not respond in time', 0));
      if (!ack.ok) return reject(new ApiError(ack.error.code, ack.error.message, 409));
      resolve(ack.data);
    });
  });
}
