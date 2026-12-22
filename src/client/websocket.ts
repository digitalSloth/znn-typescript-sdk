import { ErrorCode, Logger } from "../utilities/logger.js";
import { getChainIdentifier } from "../config.js";
import { Client as ClientInterface } from "./interfaces.js";
import { ZnnClientException } from "./errors.js";
import { DEFAULT_REQUEST_TIMEOUT, requestTimeoutDelay } from "./timeout.js";
import { Client as WebSocketClient } from "rpc-websockets";

const logger = Logger.globalLogger();
const webSocket = WebSocketClient;

export enum WebsocketStatus {
    Uninitialized,
    Connecting,
    Running,
    Stopped,
}

export interface WsClientOptions {
    autoconnect?: boolean;
    reconnect?: boolean;
    reconnect_interval?: number;
    max_reconnects?: number;
    /**
     * Milliseconds a request waits for the node's reply before it rejects.
     * 0 or Infinity waits without a limit. Defaults to {@link DEFAULT_REQUEST_TIMEOUT}.
     * `Zenon.initialize` applies it to HTTP connections too.
     */
    request_timeout?: number;
}


type WSSubscriptionCallback = (data: any[]) => void;

class WSSubscriptions {
    callbacks: Map<string, WSSubscriptionCallback>;

    constructor() {
        this.callbacks = new Map<string, WSSubscriptionCallback>();
    }

    setCallback(id: string, callback: WSSubscriptionCallback) {
        this.callbacks.set(id, callback);
    }

    handleGlobalNotification(data: any) {
        const id = data.subscription;
        if (this.callbacks.has(id)) {
            const callback = this.callbacks.get(id);
            if (callback) {
                callback(data.result);
            }
        }
    }

    newUpdateStream(jsonResponse: string) {
        // jsonResponse is just the ID actually
        return new WSUpdateStream(jsonResponse, this);
    }
}

export class WSUpdateStream {
    id: string;
    wsSubscribers: WSSubscriptions;

    constructor(id: string, wsSubscribers: WSSubscriptions) {
        this.id = id;
        this.wsSubscribers = wsSubscribers;
    }

    onNotification(callback: WSSubscriptionCallback) {
        this.wsSubscribers.setCallback(this.id, callback);
    }
}

export type WsCloseListener = (code: number, reason: string) => void;

export class WsClient implements ClientInterface {
    _wsRpc2Client?: any;
    _websocketIntendedState: WebsocketStatus = WebsocketStatus.Uninitialized;
    url: string;
    subscriptions: WSSubscriptions;
    private closeListeners = new Set<WsCloseListener>();
    private pendingConnect?: { reject: (reason: Error) => void; timer: ReturnType<typeof setTimeout> };
    private requestTimeout = DEFAULT_REQUEST_TIMEOUT;
    // The options of the last initialize(), which restart() reuses.
    private lastOptions?: WsClientOptions;
    // rpc-websockets keeps a request in flight across a dropped socket and
    // never settles it, so the client rejects in-flight requests itself.
    private pendingRequests = new Set<(reason: Error) => void>();

    constructor(url: string) {
        this.url = url;
        this._websocketIntendedState = WebsocketStatus.Uninitialized;
        this.subscriptions = new WSSubscriptions();
    }

    /**
     * Opens a websocket to `url` and resolves once it is open. Replaces any
     * socket this client already holds. On timeout, or when stop() runs
     * first, the attempt rejects and the socket stops reconnecting.
     */
    initialize(url: string, timeout = 30000, options?: WsClientOptions): Promise<void> {
        this.closeSocket(new Error("Connection replaced by a new initialize()"));
        this.url = url;
        this.lastOptions = options ? { ...options } : undefined;
        this._websocketIntendedState = WebsocketStatus.Connecting;

        // request_timeout is the SDK's own option, so it is not passed to the socket.
        const { request_timeout: requestTimeout, ...socketOptions } = options ?? {};
        this.requestTimeout = requestTimeoutDelay(requestTimeout ?? DEFAULT_REQUEST_TIMEOUT);

        // Merge default options with user-provided options
        const wsOptions = {
            autoconnect: true,
            reconnect: true,
            reconnect_interval: 1000,
            max_reconnects: 0, // 0 = unlimited reconnects
            ...socketOptions
        };

        let socket: any;
        try {
            socket = new webSocket(this.url, wsOptions);
        } catch (err: any) {
            logger.warn(`Error connecting to node. ${err}`);
            this._websocketIntendedState = WebsocketStatus.Stopped;
            return Promise.reject(err);
        }
        this._wsRpc2Client = socket;

        logger.info(
            `Initializing websocket connection to:${this.url} on chainIdentifier ${getChainIdentifier()}`
        );

        // register listeners on subscribe events
        socket.on(
            "ledger.subscription",
            this.subscriptions.handleGlobalNotification.bind(this.subscriptions)
        );
        socket.on("close", (code: number, reason: string) => {
            if (this._wsRpc2Client !== socket) return;
            // Replies to requests sent on this socket can no longer arrive.
            this.rejectPendingRequests(new Error(`Connection closed before the node replied (code ${code})`));
            for (const listener of this.closeListeners) listener(code, reason);
        });

        return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingConnect = undefined;
                this.closeSocket();
                this._websocketIntendedState = WebsocketStatus.Stopped;
                reject(new Error(`Timeout after ${timeout / 1000} seconds`));
            }, timeout);
            this.pendingConnect = { reject, timer };

            socket.once("open", () => {
                if (this._wsRpc2Client !== socket) return;
                clearTimeout(timer);
                this.pendingConnect = undefined;
                this._websocketIntendedState = WebsocketStatus.Running;
                logger.info("Websocket connection successfully established");
                resolve();
            });
        });
    }

    /**
     * Calls `listener` each time an open connection closes, including drops
     * the client then reconnects from. A close from stop() or initialize()
     * is not reported. Returns a function that removes the listener.
     */
    onClose(listener: WsCloseListener): () => void {
        this.closeListeners.add(listener);
        return () => {
            this.closeListeners.delete(listener);
        };
    }

    // used to register new subscription handlers after a subscribe call has been made
    newSubscription(id: string): WSUpdateStream {
        return this.subscriptions.newUpdateStream(id);
    }

    status(): WebsocketStatus {
        return this._websocketIntendedState;
    }

    /**
     * Reconnects when the client should be running but its socket is not
     * open. Without `options`, it reuses the options of the last
     * initialize(), `request_timeout` included.
     */
    async restart(options?: WsClientOptions): Promise<void> {
        if (this._websocketIntendedState != WebsocketStatus.Running) {
            return;
        }
        if (this._wsRpc2Client != null && this._wsRpc2Client.ready !== true) {
            logger.info("Restarting websocket connection ...");
            await this.initialize(this.url!, 30000, options ?? this.lastOptions);
            logger.info("Websocket connection successfully restarted");
        }
    }

    /**
     * Closes the connection for good: rejects a pending initialize() and any
     * request still waiting for a reply, cancels any scheduled reconnect, and
     * drops subscription callbacks.
     */
    stop(): void {
        this._websocketIntendedState = WebsocketStatus.Stopped;
        this.subscriptions.callbacks.clear();

        if (!this._wsRpc2Client) {
            logger.info("Websocket client is already closed");
            return;
        }

        logger.info("Closing websocket connection...");
        this.closeSocket(new Error("Connection stopped"));
        logger.info("Websocket client is now closed");
    }

    /**
     * Detaches and closes the current socket, and rejects a pending
     * initialize() and every request still waiting for a reply with
     * `reason`. rpc-websockets' close() only reaches a socket that exists,
     * and an unreachable node leaves none between retries, only a scheduled
     * reconnect. Turning reconnect off and clearing that timer is what stops
     * the retry loop.
     */
    private closeSocket(reason?: Error): void {
        const pending = this.pendingConnect;
        this.pendingConnect = undefined;
        if (pending) {
            clearTimeout(pending.timer);
            if (reason) pending.reject(reason);
        }

        this.rejectPendingRequests(reason ?? new Error("Connection closed"));

        const socket = this._wsRpc2Client;
        if (!socket) return;
        this._wsRpc2Client = undefined;
        try {
            socket.setAutoReconnect(false);
            // rpc-websockets keeps the scheduled reconnect in a private field
            // and has no public way to cancel it.
            clearTimeout(socket.reconnect_timer_id);
            socket.close();
        } catch (err) {
            logger.warn("Error closing websocket:", err);
        }
    }

    private rejectPendingRequests(reason: Error): void {
        const pending = [...this.pendingRequests];
        this.pendingRequests.clear();
        for (const reject of pending) reject(reason);
    }

    /**
     * Sends a request and resolves with the node's reply. Rejects with a
     * {@link ZnnClientException} when the node returns an error, when no reply
     * arrives within `request_timeout`, or when the connection closes or is
     * stopped first. When no reply arrives, the exception has `outcomeUnknown`
     * set: a rejected `ledger.publishRawTransaction` does not mean the node
     * refused the block, so look it up by hash before sending it again.
     */
    async sendRequest(method: string, parameters?: any[]): Promise<any> {
        const socket = this._wsRpc2Client;
        if (!socket) {
            logger.throwError("No connection to the Zenon node", ErrorCode.NETWORK_ERROR)
        }

        const timeout = this.requestTimeout;
        let abort!: (reason: Error) => void;
        let abortReason: Error | undefined;
        const aborted = new Promise<never>((_, reject) => {
            abort = (reason) => {
                if (abortReason === undefined) abortReason = reason;
                reject(reason);
            };
        });
        this.pendingRequests.add(abort);
        const timer = timeout > 0
            ? setTimeout(() => abort(new Error(`Request timed out after ${timeout / 1000} seconds`)), timeout)
            : undefined;

        try {
            // The timeout passed on lets rpc-websockets forget the request too.
            return await Promise.race([
                socket.call(method, parameters, timeout > 0 ? timeout : undefined),
                aborted,
            ]);
        } catch (error: any) {
            // Extract error details from the WebSocket RPC error
            const code = error?.code ?? -1;
            const message = error?.message || error?.toString() || "Unknown error occurred";
            const data = error?.data;
            // Only an abort leaves a sent request without a reply.
            const outcomeUnknown = abortReason !== undefined && error === abortReason;

            throw new ZnnClientException(message, code, method, parameters, data, outcomeUnknown);
        } finally {
            clearTimeout(timer);
            this.pendingRequests.delete(abort);
        }
    }
}
