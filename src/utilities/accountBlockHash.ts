import { Buffer } from "buffer";
import { Hash } from "../model/primitives/hash.js";
import type { Address } from "../model/primitives/address.js";
import type { HashHeight } from "../model/primitives/hashHeight.js";
import type { TokenStandard } from "../model/primitives/tokenStandard.js";
import type { BigNumberish } from "./bignumber.js";
import { numberToBytes, zeroPad } from "./bytes.js";
import { numberOrStringToBytes } from "./bignumber.js";
import { ZnnAccountBlockException, type ZnnAccountBlockExceptionStage } from "./errors.js";

/**
 * The account block fields that make up the hash preimage.
 * `AccountBlockTemplate` satisfies this interface as-is.
 */
export interface AccountBlockHashInput {
    version: number;
    chainIdentifier: number;
    blockType: number;
    previousHash: Hash;
    height: number;
    momentumAcknowledged: HashHeight;
    address: Address;
    toAddress: Address;
    amount: BigNumberish;
    tokenStandard: TokenStandard;
    fromBlockHash: Hash;
    data: Buffer;
    fusedPlasma: number;
    difficulty: number;
    nonce: string;
    /**
     * Blocks a contract receive produced, in order. Their hashes make up
     * the descendant slot of the preimage. User blocks and contract sends
     * have none; `AccountBlock` from the node carries them.
     */
    descendantBlocks?: ReadonlyArray<{ hash: Hash }>;
}

const MAX_AMOUNT = (1n << 256n) - 1n;
const NONCE_PATTERN = /^[0-9a-f]{0,16}$/i;
const AMOUNT_STRING_PATTERN = /^(0x[0-9a-f]+|[0-9]+)$/i;

/**
 * Internal. Computes the account block hash without validating its input.
 * `prepareBlock` uses it directly; public callers go through
 * {@link computeAccountBlockHashBytes}.
 */
export function getTxHash(transaction: AccountBlockHashInput): Hash {
    // SHA3-256 of the concatenated descendant hashes; with none, the hash
    // of empty input.
    const descendantsHash = Hash.digest(
        Buffer.concat((transaction.descendantBlocks ?? []).map((block) => block.hash.getBytes()))
    );
    const dataHash = Hash.digest(transaction.data);

    const source = Buffer.concat([
        numberToBytes(transaction.version, 8),
        numberToBytes(transaction.chainIdentifier, 8),
        numberToBytes(transaction.blockType, 8),
        transaction.previousHash.getBytes(),
        numberToBytes(transaction.height, 8),
        transaction.momentumAcknowledged.getBytes(),
        transaction.address.getBytes(),
        transaction.toAddress.getBytes(),
        numberOrStringToBytes(transaction.amount),
        transaction.tokenStandard.getBytes(),
        transaction.fromBlockHash.getBytes(),
        descendantsHash.getBytes(),
        dataHash.getBytes(),
        numberToBytes(transaction.fusedPlasma, 8),
        numberToBytes(transaction.difficulty, 8),
        Buffer.from(zeroPad(Buffer.from(transaction.nonce, "hex"), 8))
    ]);

    return Hash.digest(source);
}

/**
 * Internal. Checks that `amount` is a value the serializer encodes exactly
 * (a bigint, an integer number, or a decimal or 0x-hex string) within
 * 0..2^256-1, and returns it as a bigint.
 */
export function normalizeAccountBlockAmount(
    amount: BigNumberish,
    stage: ZnnAccountBlockExceptionStage
): bigint {
    const inDomain =
        typeof amount === "bigint" ||
        (typeof amount === "number" && Number.isInteger(amount)) ||
        (typeof amount === "string" && AMOUNT_STRING_PATTERN.test(amount));
    if (!inDomain) {
        throw new ZnnAccountBlockException(
            "amount must be a bigint, an integer number, or a decimal or 0x-hex string",
            "INVALID_TEMPLATE",
            stage
        );
    }
    // BigInt() rather than toBigInt(): toBigInt rejects numbers above 2^53,
    // which the serializer encodes exactly.
    const value = BigInt(amount);
    if (value < 0n || value > MAX_AMOUNT) {
        throw new ZnnAccountBlockException("amount must be between 0 and 2^256-1", "INVALID_TEMPLATE", stage);
    }
    return value;
}

/**
 * Internal. True when `value` is a primitive (Hash, Address, TokenStandard)
 * with a byte core of exactly `size` bytes.
 */
export function hasCore(value: unknown, size: number): boolean {
    const primitive = value as { core?: unknown; getBytes?: unknown } | null | undefined;
    return primitive?.core instanceof Uint8Array && primitive.core.length === size &&
        typeof primitive.getBytes === "function";
}

function invalid(message: string): ZnnAccountBlockException {
    return new ZnnAccountBlockException(message, "INVALID_TEMPLATE", "hash");
}

function validateHashInput(block: AccountBlockHashInput): void {
    const integers: Array<[string, unknown]> = [
        ["version", block.version],
        ["chainIdentifier", block.chainIdentifier],
        ["blockType", block.blockType],
        ["height", block.height],
        ["fusedPlasma", block.fusedPlasma],
        ["difficulty", block.difficulty],
        ["momentumAcknowledged.height", block.momentumAcknowledged?.height],
    ];
    for (const [name, value] of integers) {
        if (!Number.isSafeInteger(value) || (value as number) < 0) {
            throw invalid(`${name} must be a non-negative safe integer`);
        }
    }

    const cores: Array<[string, unknown, number]> = [
        ["previousHash", block.previousHash, 32],
        ["fromBlockHash", block.fromBlockHash, 32],
        ["momentumAcknowledged.hash", block.momentumAcknowledged?.hash, 32],
        ["address", block.address, 20],
        ["toAddress", block.toAddress, 20],
        ["tokenStandard", block.tokenStandard, 10],
    ];
    for (const [name, value, size] of cores) {
        if (!hasCore(value, size)) {
            throw invalid(`${name} must have a ${size}-byte core`);
        }
    }

    if (typeof block.momentumAcknowledged.getBytes !== "function") {
        throw invalid("momentumAcknowledged must be a HashHeight");
    }

    if (!Buffer.isBuffer(block.data)) {
        throw invalid("data must be a Buffer");
    }

    if (block.descendantBlocks !== undefined &&
        (!Array.isArray(block.descendantBlocks) ||
            !block.descendantBlocks.every((descendant) => hasCore(descendant?.hash, 32)))) {
        throw invalid("descendantBlocks must be an array of blocks with 32-byte hashes");
    }

    normalizeAccountBlockAmount(block.amount, "hash");

    if (typeof block.nonce !== "string" || !NONCE_PATTERN.test(block.nonce) || block.nonce.length % 2 !== 0) {
        throw invalid("nonce must be an even-length hex string of at most 16 characters");
    }
}

/**
 * Validates the block's preimage fields and returns its 32-byte hash as a
 * fresh copy. Throws `ZnnAccountBlockException` (`INVALID_TEMPLATE` /
 * `hash`) for a field the serializer would encode incorrectly.
 */
export function computeAccountBlockHashBytes(block: AccountBlockHashInput): Uint8Array {
    validateHashInput(block);
    return Uint8Array.from(getTxHash(block).getBytes());
}

/**
 * Validates the block's preimage fields and returns its hash.
 * See {@link computeAccountBlockHashBytes}.
 */
export function computeAccountBlockHash(block: AccountBlockHashInput): Hash {
    return new Hash(Buffer.from(computeAccountBlockHashBytes(block)));
}
