/**
 * Default `request_timeout`, in milliseconds: how long a WebSocket or HTTP
 * request waits for the node's reply before it rejects.
 */
export const DEFAULT_REQUEST_TIMEOUT = 30000;

// The longest delay setTimeout can hold, about 24.8 days. It fires at once
// for a longer one, Infinity included.
const MAX_TIMER_DELAY = 2 ** 31 - 1;

/**
 * Internal. The timer delay for a `request_timeout`, where 0 means no limit.
 * A delay longer than a timer can hold counts as no limit too. A fraction is
 * rounded up, because AbortSignal.timeout only takes whole milliseconds.
 */
export function requestTimeoutDelay(requestTimeout: number): number {
    const delay = Math.ceil(requestTimeout);
    return delay > MAX_TIMER_DELAY ? 0 : delay;
}
