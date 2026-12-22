import { HTTPTransport, Client as OpenRpcClient, RequestManager } from "@open-rpc/client-js";
import { Client as ClientInterface } from "./interfaces.js";
import { ZnnClientException } from "./errors.js";
import { DEFAULT_REQUEST_TIMEOUT, requestTimeoutDelay } from "./timeout.js";

export interface HttpClientOptions {
    /**
     * Milliseconds a request waits for the node's reply before it rejects.
     * 0 or Infinity waits without a limit. Defaults to {@link DEFAULT_REQUEST_TIMEOUT}.
     */
    request_timeout?: number;
}

// open-rpc's own error code for a failed fetch or a response that is not
// JSON. It marks a failure on this side, never a JSON-RPC error the node sent.
const OPEN_RPC_UNKNOWN = 7979;

// Rejection reason of the request timer.
const REQUEST_TIMED_OUT = Symbol("request timed out");

// Node.js's fetch fails with these before a connection exists, so the node
// cannot have seen the request. A browser's fetch rejects with a bare
// TypeError that does not say why, so there every failed fetch counts as
// outcomeUnknown.
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

export class HttpClient implements ClientInterface {
    private _client: OpenRpcClient;
    private readonly requestTimeout: number;

    constructor(private url: string, options?: HttpClientOptions) {
        const timeout = requestTimeoutDelay(options?.request_timeout ?? DEFAULT_REQUEST_TIMEOUT);
        this.requestTimeout = timeout;
        // The signal also aborts reading the response body, and frees the
        // socket of a request that timed out.
        const fetcher: typeof fetch = (input, init) =>
            fetch(input, timeout > 0 ? { ...init, signal: AbortSignal.timeout(timeout) } : init);
        this._client = new OpenRpcClient(new RequestManager([new HTTPTransport(url, { fetcher })]));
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
        // The timer also covers a response that is JSON but not JSON-RPC,
        // which open-rpc never settles. open-rpc's own timeout is not used:
        // it is not cleared when a request fails, so it would later reject
        // a promise that nothing handles.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timedOut = new Promise<never>((_, reject) => {
            if (timeout > 0) timer = setTimeout(() => reject(REQUEST_TIMED_OUT), timeout);
        });
        try {
            return await Promise.race([this._client.request({ method, params: parameters }), timedOut]);
        } catch (error: any) {
            if (error === REQUEST_TIMED_OUT || error?.data?.name === "TimeoutError") {
                // -1, as for a WebSocket timeout.
                throw new ZnnClientException(
                    `Request timed out after ${timeout / 1000} seconds`,
                    -1,
                    method,
                    parameters,
                    undefined,
                    true
                );
            }

            const code = error?.code ?? -1;
            const message = error?.message || error?.toString() || "Unknown error occurred";
            const data = error?.data;
            // A failed fetch or a response that is not JSON: the node may have
            // processed the request, unless Node.js reports that the
            // connection was never opened.
            const outcomeUnknown = code === OPEN_RPC_UNKNOWN && !NOT_SENT_CODES.has(data?.cause?.code);

            throw new ZnnClientException(message, code, method, parameters, data, outcomeUnknown);
        } finally {
            clearTimeout(timer);
        }
    }
}
