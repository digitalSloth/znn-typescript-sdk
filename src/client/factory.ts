import type { Client } from "./interfaces.js";
import { HttpClient, type HttpClientOptions } from "./http.js";
import { WsClient } from "./websocket.js";

const newHTTPClient = (url: string, options?: HttpClientOptions): Client => {
    return new HttpClient(url, options);
};

const newWSClient = (url: string): WsClient => {
    // Note: consumer must call initialize on the returned WsClient before using sendRequest
    return new WsClient(url);
};

/**
 * Creates a client for `url`. `options` apply to HTTP clients; a WebSocket
 * client takes its options in `initialize`.
 */
export const newClient = (url: string, options?: HttpClientOptions): Client => {
    const scheme = url.split(":")[0];
    switch (scheme) {
        case "ws":
        case "wss":
            return newWSClient(url);
        case "http":
        case "https":
            return newHTTPClient(url, options);
        default:
            throw new Error("Unknown URL scheme: " + scheme);
    }
};
