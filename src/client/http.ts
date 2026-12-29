import { Client as ClientInterface } from "./interfaces.js";
import { ZnnClientException } from "./errors.js";
import { DEFAULT_REQUEST_TIMEOUT } from "./timeout.js";

export interface HttpClientOptions {
    /**
     * Milliseconds a request waits for the node's reply before it rejects.
     * 0 waits without a limit. Defaults to {@link DEFAULT_REQUEST_TIMEOUT}.
     */
    request_timeout?: number;
}

// Error code for a failure on this side: a failed fetch, or a response
// that is not JSON-RPC. It is never a JSON-RPC error the node sent.
const TRANSPORT_ERROR = 7979;

// Node.js's fetch fails with these before a connection exists, so the node
// cannot have seen the request. A browser's fetch rejects with a bare
// TypeError that does not say why, so there every failed fetch counts as
// outcomeUnknown.
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

export class HttpClient implements ClientInterface {
    private readonly requestTimeout: number;
    private nextId = 1;

    constructor(private url: string, options?: HttpClientOptions) {
        this.requestTimeout = options?.request_timeout ?? DEFAULT_REQUEST_TIMEOUT;
    }

    /**
     * Sends a request and resolves with the node's reply. Rejects with a
     * {@link ZnnClientException} when the node returns an error, when no reply
     * arrives within `request_timeout`, or when the connection or the response
     * fails. `outcomeUnknown` is set when the node may have processed the
     * request: look a published block up by hash before sending it again.
     */
    async sendRequest(method: string, parameters: any[] = []): Promise<any> {
        const timeout = this.requestTimeout;
        const id = this.nextId++;
        const fail = (message: string, code: number, data: unknown, outcomeUnknown: boolean) =>
            new ZnnClientException(message, code, method, parameters, data, outcomeUnknown);

        let body: string;
        try {
            // The signal covers reading the body too, and frees the socket
            // of a request that timed out.
            const response = await fetch(this.url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id, method, params: parameters }),
                signal: timeout > 0 ? AbortSignal.timeout(timeout) : undefined,
            });
            body = await response.text();
        } catch (error: any) {
            if (error?.name === "TimeoutError") {
                // -1, as for a WebSocket timeout.
                throw fail(`Request timed out after ${timeout / 1000} seconds`, -1, undefined, true);
            }
            // The node may have processed the request, unless Node.js
            // reports that the connection was never opened.
            throw fail(
                error?.message || "Request failed",
                TRANSPORT_ERROR,
                error,
                !NOT_SENT_CODES.has(error?.cause?.code)
            );
        }

        // A reply that is not JSON-RPC, such as a proxy's error page, says
        // nothing about whether the node processed the request.
        let reply: any;
        try {
            reply = JSON.parse(body);
        } catch {
            throw fail("Bad response format", TRANSPORT_ERROR, body, true);
        }
        // Only a JSON-RPC error with this request's id is the node's own
        // answer. A gateway's {"error": ...} body is not: the node may have
        // processed the request before the gateway gave up.
        const isReply = reply?.id === id;
        if (isReply && typeof reply.error?.code === "number") {
            const { message, code, data } = reply.error;
            throw fail(message || "Unknown error occurred", code, data, false);
        }
        if (!isReply || reply.error || !("result" in reply)) {
            throw fail("Bad response format", TRANSPORT_ERROR, body, true);
        }
        return reply.result;
    }
}
