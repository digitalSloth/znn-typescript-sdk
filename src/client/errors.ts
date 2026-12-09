import { ZnnSDKException } from "../exception.js";

export class ZnnClientException extends ZnnSDKException {
    public readonly code: number;
    public readonly method?: string;
    public readonly params?: any[];
    public readonly data?: any;
    /**
     * True when the request was sent but no reply arrived: the connection
     * closed, was stopped or was replaced, or `request_timeout` passed. The
     * node may still have processed such a request, so a rejected
     * `ledger.publishRawTransaction` may have published its block.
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
