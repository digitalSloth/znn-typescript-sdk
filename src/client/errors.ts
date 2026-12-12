import { ZnnSDKException } from "../exception.js";

export class ZnnClientException extends ZnnSDKException {
    public readonly code: number;
    public readonly method?: string;
    public readonly params?: any[];
    public readonly data?: any;
    /**
     * True when the request may have reached the node but no reply arrived:
     * `request_timeout` passed, or the connection closed, was stopped or was
     * replaced (WebSocket), or the HTTP connection failed or the response was
     * not a JSON-RPC reply (HTTP). The node may still have processed such a
     * request, so a rejected `ledger.publishRawTransaction` may have published
     * its block. False when the node replied with an error, or when the
     * request could not have been sent. Over HTTP, only Node.js reports that
     * a connection was never opened; in a browser every failed fetch sets it.
     */
    public readonly outcomeUnknown: boolean;

    constructor(message: string, code: number, method?: string, params?: any[], data?: any, outcomeUnknown = false) {
        super(message);
        this.name = "ZnnClientException";
        this.code = code;
        this.method = method;
        this.params = params;
        this.data = data;
        this.outcomeUnknown = outcomeUnknown;
    }

    toString(): string {
        let errorMsg = `${this.name} [${this.code}]: ${this.message}`;
        if (this.method) {
            errorMsg += `\n  Method: ${this.method}`;
        }
        if (this.params) {
            errorMsg += `\n  Params: ${JSON.stringify(this.params)}`;
        }
        if (this.data) {
            errorMsg += `\n  Data: ${JSON.stringify(this.data)}`;
        }
        return errorMsg;
    }
}
