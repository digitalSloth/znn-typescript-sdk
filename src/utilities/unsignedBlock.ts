import { Buffer } from "buffer";
import type { AccountBlockTemplate } from "../model/nom/accountBlock.js";
import type { Momentum } from "../model/nom/momentum.js";
import { Hash } from "../model/primitives/hash.js";
import type { Zenon } from "../zenon.js";
import { computeAccountBlockHashBytes, hasCore, normalizeAccountBlockAmount } from "./accountBlockHash.js";
import {
    AccountBlockPayerIdentity,
    type PreparedUnsignedAccountBlock,
    addressString,
    bytesEqual,
    cloneAccountBlockTemplate,
    createPreparedUnsignedAccountBlock
} from "./accountBlockSigning.js";
import { checkAndSetFields, isReceiveBlock, setDifficulty } from "./block.js";
import { ZnnAccountBlockException, ZnnBlockUtilitiesException, ZnnPlasmaException } from "./errors.js";

// go-zenon decodes the nonce only from exactly 8 bytes of hex.
const NONCE_PATTERN = /^[0-9a-f]{16}$/i;

function invalidInput(message: string): ZnnAccountBlockException {
    return new ZnnAccountBlockException(message, "INVALID_TEMPLATE", "input");
}

function invalidNonce(): ZnnAccountBlockException {
    return new ZnnAccountBlockException("PoW nonce must be 16 hex characters", "INVALID_NONCE", "pow");
}

function isEmptyBytes(value: unknown): boolean {
    return value instanceof Uint8Array && value.length === 0;
}

// Read-only checks on the caller's template, before it is copied.
function checkTemplate(template: AccountBlockTemplate, payer: AccountBlockPayerIdentity): void {
    if (!(payer instanceof AccountBlockPayerIdentity)) {
        throw new ZnnAccountBlockException(
            "payer must be an AccountBlockPayerIdentity",
            "INVALID_IDENTITY",
            "input"
        );
    }
    if (typeof template !== "object" || template === null) {
        throw invalidInput("template must be an AccountBlockTemplate");
    }
    // The copy below would replace a missing value with a default.
    for (const value of [template.version, template.chainIdentifier]) {
        if (!Number.isSafeInteger(value) || value < 0) {
            throw invalidInput("version and chainIdentifier must be non-negative safe integers");
        }
    }
    // Core sizes first: address.toString() below throws a bare Error on a bad core.
    if (!hasCore(template.address, 20) || !hasCore(template.toAddress, 20) || !hasCore(template.tokenStandard, 10)) {
        throw invalidInput("address, toAddress or tokenStandard has the wrong core size");
    }
    if (!hasCore(template.hash, 32) || template.hash.core.some((byte) => byte !== 0)) {
        throw invalidInput("template already has a hash");
    }
    if (!isEmptyBytes(template.signature)) {
        throw invalidInput("template is already signed");
    }
    if (template.address.core.some((byte) => byte !== 0) &&
        addressString(template.address) !== payer.address.toString()) {
        throw invalidInput("template address does not match the payer");
    }
    if (!(template.publicKey instanceof Uint8Array)) {
        throw invalidInput("template publicKey must be a Buffer");
    }
    if (template.publicKey.length !== 0 && !bytesEqual(template.publicKey, payer.publicKey)) {
        throw invalidInput("template publicKey does not match the payer");
    }
    if (template.difficulty > 0 && template.nonce === "") {
        throw invalidInput("nonce is required when difficulty is set");
    }
    // Checked by bytes before copying, so the result does not depend on
    // how block.ts compares fromBlockHash with EMPTY_HASH.
    if (isReceiveBlock(template.blockType) &&
        hasCore(template.fromBlockHash, 32) && template.fromBlockHash.core.every((byte) => byte === 0)) {
        throw new ZnnAccountBlockException(
            "fromBlockHash cannot be empty for receive blocks",
            "RECEIVE_BLOCK_INVALID",
            "autofill"
        );
    }
}

// Checks on the values the node and the PoW provider filled in.
function checkPlasmaAndPow(block: AccountBlockTemplate): void {
    for (const value of [block.fusedPlasma, block.difficulty]) {
        if (!Number.isSafeInteger(value) || value < 0) {
            throw new ZnnAccountBlockException(
                "node returned an invalid Plasma or difficulty value",
                "INVALID_PLASMA",
                "plasma"
            );
        }
    }
    if (typeof block.nonce !== "string" || !NONCE_PATTERN.test(block.nonce)) {
        throw invalidNonce();
    }
}

/**
 * Internal; the public entry point is `Zenon.prepareUnsigned`.
 *
 * Autofills a copy of `template` for `payer`, sets Plasma or generates PoW
 * exactly as `prepareBlock` does, and hashes it, without signing. The
 * caller's template is never modified, and the prepared block's `amount`
 * is always a bigint.
 */
export async function prepareUnsigned(
    zenonInstance: Zenon,
    template: AccountBlockTemplate,
    payer: AccountBlockPayerIdentity
): Promise<PreparedUnsignedAccountBlock> {
    checkTemplate(template, payer);

    let working: AccountBlockTemplate;
    try {
        working = cloneAccountBlockTemplate(template);
    } catch {
        throw invalidInput("template has a missing or malformed field");
    }
    working.amount = normalizeAccountBlockAmount(working.amount, "input");

    let frontierMomentum: Momentum;
    try {
        frontierMomentum = await checkAndSetFields(zenonInstance, working, payer.address, Buffer.from(payer.publicKey));
    } catch (error) {
        if (error instanceof ZnnBlockUtilitiesException) {
            throw new ZnnAccountBlockException(error.message, "RECEIVE_BLOCK_INVALID", "autofill");
        }
        throw error;
    }

    try {
        working = await setDifficulty(zenonInstance, working, frontierMomentum);
    } catch (error) {
        if (error instanceof ZnnPlasmaException) {
            throw new ZnnAccountBlockException(error.message, "INVALID_PLASMA", "plasma");
        }
        // Every other exception setDifficulty raises itself comes from
        // the PoW nonce check.
        if (error instanceof ZnnBlockUtilitiesException) {
            throw new ZnnAccountBlockException(error.message, "INVALID_NONCE", "pow");
        }
        throw error;
    }

    checkPlasmaAndPow(working);

    const hashBytes = computeAccountBlockHashBytes(working);
    working.hash = new Hash(Buffer.from(hashBytes));
    return createPreparedUnsignedAccountBlock(working, hashBytes, payer);
}
