import { ZnnSDKException } from "../exception.js";

export class ZnnBlockUtilitiesException extends ZnnSDKException {
    constructor(message: string) {
        super(message);
        this.name = "ZnnBlockUtilitiesException";
    }
}

/**
 * Raised when the node's Plasma quote and the frontier momentum's fusion
 * price cannot fund a block without PoW. Internal: it lets prepareUnsigned
 * tell Plasma failures apart from PoW nonce failures.
 */
export class ZnnPlasmaException extends ZnnBlockUtilitiesException {}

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
