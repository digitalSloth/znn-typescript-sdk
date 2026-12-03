import { ZnnSDKException } from "../exception.js";

export class ZnnBlockUtilitiesException extends ZnnSDKException {
    constructor(message: string) {
        super(message);
        this.name = "ZnnBlockUtilitiesException";
    }
}

export type ZnnAccountBlockExceptionStage =
    | "input" | "autofill" | "plasma" | "pow" | "hash" | "attach";

export type ZnnAccountBlockExceptionCode =
    | "INVALID_IDENTITY"
    | "INVALID_TEMPLATE"
    | "RECEIVE_BLOCK_INVALID"
    | "INVALID_PLASMA"
    | "INVALID_NONCE"
    | "HASH_MISMATCH"
    | "SIGNATURE_INVALID";

/**
 * Raised by unsigned account block preparation, hashing and signature
 * attachment. `code` names the failure; `stage` names where it happened.
 */
export class ZnnAccountBlockException extends ZnnSDKException {
    constructor(
        message: string,
        public readonly code: ZnnAccountBlockExceptionCode,
        public readonly stage: ZnnAccountBlockExceptionStage
    ) {
        super(message);
        this.name = "ZnnAccountBlockException";
    }
}
