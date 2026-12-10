import { Buffer } from "buffer";
import { Crypto } from "../crypto/crypto.js";
import { AccountBlockTemplate } from "../model/nom/accountBlock.js";
import { Address } from "../model/primitives/address.js";
import { Hash } from "../model/primitives/hash.js";
import { HashHeight } from "../model/primitives/hashHeight.js";
import { TokenStandard } from "../model/primitives/tokenStandard.js";
import type { KeyPair } from "../wallet/keyPair.js";
import { computeAccountBlockHashBytes, hasCore } from "./accountBlockHash.js";
import { ZnnAccountBlockException, type ZnnAccountBlockExceptionStage } from "./errors.js";

/** Internal. Not re-exported from src/index.ts. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && Buffer.compare(a, b) === 0;
}

/** Internal. The bech32 form of an address, or null when it cannot be encoded. */
export function addressString(address: Address): string | null {
    try {
        return address.toString();
    } catch {
        return null;
    }
}

function isAllZero(bytes: Uint8Array): boolean {
    return bytes.every((byte) => byte === 0);
}

/**
 * The account that pays for and authorizes a block: a single-signer account
 * identified by its Ed25519 public key, or a multisig account identified by
 * its address. Holds no private key. Every accessor returns a fresh copy, so
 * nothing a caller does to a returned value reaches the identity.
 */
export class AccountBlockPayerIdentity {
    readonly #address: Address;
    readonly #publicKey: Buffer;

    private constructor(address: Address, publicKey: Buffer) {
        this.#address = address;
        this.#publicKey = publicKey;
    }

    get address(): Address {
        return new Address(this.#address.hrp, Buffer.from(this.#address.core));
    }

    /** The payer's public key; empty for a multisig account. */
    get publicKey(): Uint8Array {
        return Uint8Array.from(this.#publicKey);
    }

    /**
     * Derives the payer's address from a 32-byte Ed25519 public key. When
     * `expectedAddress` is given, also asserts the key belongs to it.
     * Throws `ZnnAccountBlockException` (`INVALID_IDENTITY` / `input`).
     */
    static fromPublicKey(publicKey: Uint8Array, expectedAddress?: Address): AccountBlockPayerIdentity {
        if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32) {
            throw new ZnnAccountBlockException("publicKey must be 32 bytes", "INVALID_IDENTITY", "input");
        }
        const copy = Buffer.from(publicKey);
        const address = Address.fromPublicKey(copy);
        if (expectedAddress !== undefined && addressString(expectedAddress) !== address.toString()) {
            throw new ZnnAccountBlockException(
                `publicKey belongs to ${address.toString()}, not the expected address`,
                "INVALID_IDENTITY",
                "input"
            );
        }
        return new AccountBlockPayerIdentity(address, copy);
    }

    /**
     * A multisig account. Its blocks carry no public key: the signers'
     * signatures go in `multisigAuth`, attached with `attachMultisigAuth`.
     * Throws `ZnnAccountBlockException` (`INVALID_IDENTITY` / `input`) for
     * an address that is not a multisig account.
     */
    static fromMultisigAddress(address: Address): AccountBlockPayerIdentity {
        if (!hasCore(address, 20) || addressString(address) === null || !Address.isMultisigAddress(address)) {
            throw new ZnnAccountBlockException(
                "address must be a multisig account",
                "INVALID_IDENTITY",
                "input"
            );
        }
        return new AccountBlockPayerIdentity(new Address(address.hrp, Buffer.from(address.core)), Buffer.alloc(0));
    }
}

let isPrepared: (value: unknown) => value is PreparedUnsignedAccountBlock;
let constructPrepared: (
    snapshot: AccountBlockTemplate,
    hashBytes: Uint8Array,
    payer: AccountBlockPayerIdentity
) => PreparedUnsignedAccountBlock;

/**
 * An account block that is autofilled, has its Plasma or PoW set, and is
 * hashed, but is not signed. Sign `hash` with the payer's key, then pass
 * the signature to `attachAccountBlockSignature`. For a multisig payer,
 * each signer signs with `signBlock`, then `attachMultisigAuth` attaches
 * the signatures.
 *
 * Every accessor returns a fresh copy, so the hash always matches the
 * fields it was computed from.
 */
export class PreparedUnsignedAccountBlock {
    readonly #snapshot: AccountBlockTemplate;
    readonly #hashBytes: Uint8Array;
    readonly #payer: AccountBlockPayerIdentity;

    static {
        constructPrepared = (snapshot, hashBytes, payer) =>
            new PreparedUnsignedAccountBlock(snapshot, hashBytes, payer);
        isPrepared = (value) => typeof value === "object" && value !== null && #snapshot in value;
    }

    private constructor(snapshot: AccountBlockTemplate, hashBytes: Uint8Array, payer: AccountBlockPayerIdentity) {
        this.#snapshot = snapshot;
        this.#hashBytes = hashBytes;
        this.#payer = payer;
    }

    /** The 32-byte block hash: the exact message to sign. */
    get hash(): Uint8Array {
        return Uint8Array.from(this.#hashBytes);
    }

    /** The block hash as 64 lowercase hex characters. */
    get hashHex(): string {
        return Buffer.from(this.#hashBytes).toString("hex");
    }

    get address(): Address {
        return this.#payer.address;
    }

    get publicKey(): Uint8Array {
        return this.#payer.publicKey;
    }

    /** A copy of the unsigned block, with `hash` set. Safe to serialize with `toJson()`. */
    get block(): AccountBlockTemplate {
        return cloneAccountBlockTemplate(this.#snapshot);
    }
}

/** Internal. Not re-exported from src/index.ts. */
export function createPreparedUnsignedAccountBlock(
    snapshot: AccountBlockTemplate,
    hashBytes: Uint8Array,
    payer: AccountBlockPayerIdentity
): PreparedUnsignedAccountBlock {
    return constructPrepared(cloneAccountBlockTemplate(snapshot), Uint8Array.from(hashBytes), payer);
}

function copyHash(hash: Hash): Hash {
    return new Hash(Buffer.from(hash.core));
}

/**
 * Internal. Not re-exported from src/index.ts. Copies every field of a
 * template, including every byte core, so the copy shares no mutable state
 * with the original. Validates nothing.
 */
export function cloneAccountBlockTemplate(block: AccountBlockTemplate): AccountBlockTemplate {
    return new AccountBlockTemplate({
        version: block.version,
        chainIdentifier: block.chainIdentifier,
        blockType: block.blockType,
        hash: copyHash(block.hash),
        previousHash: copyHash(block.previousHash),
        height: block.height,
        momentumAcknowledged: new HashHeight(
            copyHash(block.momentumAcknowledged.hash),
            block.momentumAcknowledged.height
        ),
        address: new Address(block.address.hrp, Buffer.from(block.address.core)),
        toAddress: new Address(block.toAddress.hrp, Buffer.from(block.toAddress.core)),
        amount: block.amount,
        tokenStandard: new TokenStandard(Buffer.from(block.tokenStandard.core)),
        fromBlockHash: copyHash(block.fromBlockHash),
        data: Buffer.from(block.data),
        fusedPlasma: block.fusedPlasma,
        difficulty: block.difficulty,
        nonce: block.nonce,
        publicKey: Buffer.from(block.publicKey),
        signature: Buffer.from(block.signature),
        multisigAuth: block.multisigAuth
            ? { signatures: block.multisigAuth.signatures.map((signature) => Buffer.from(signature)) }
            : undefined,
    });
}

/**
 * Checks a signed account block the way a node does: the public key must
 * belong to `address`, `hash` must match the recomputed hash of the block's
 * fields, and the signature must verify over that hash.
 *
 * Returns false for any failure or malformed input; never throws.
 */
export function verifyAccountBlockSignature(block: AccountBlockTemplate): boolean {
    try {
        if (block.publicKey.length !== 32 || block.signature.length !== 64) {
            return false;
        }
        if (Address.fromPublicKey(block.publicKey).toString() !== block.address.toString()) {
            return false;
        }
        const recomputedHash = computeAccountBlockHashBytes(block);
        if (!bytesEqual(recomputedHash, block.hash.getBytes())) {
            return false;
        }
        return Crypto.verify(block.signature, recomputedHash, block.publicKey);
    } catch {
        return false;
    }
}

function attachError(
    message: string,
    code: "INVALID_TEMPLATE" | "INVALID_IDENTITY" = "INVALID_TEMPLATE"
): ZnnAccountBlockException {
    return new ZnnAccountBlockException(message, code, "attach");
}

function checkHashAndCores(source: AccountBlockTemplate, stage: ZnnAccountBlockExceptionStage): void {
    if (!hasCore(source.hash, 32) || isAllZero(source.hash.core)) {
        throw new ZnnAccountBlockException("block has no hash", "INVALID_TEMPLATE", stage);
    }
    if (!hasCore(source.address, 20) || !hasCore(source.toAddress, 20) || !hasCore(source.tokenStandard, 10)) {
        throw new ZnnAccountBlockException(
            "address, toAddress or tokenStandard has the wrong core size",
            "INVALID_TEMPLATE",
            stage
        );
    }
}

/**
 * The hash of a template received from outside the process (for example
 * via `AccountBlockTemplate.fromJson`), after checking that the block's
 * fields reproduce it.
 */
function verifiedTemplateHash(source: AccountBlockTemplate, stage: ZnnAccountBlockExceptionStage): Uint8Array {
    checkHashAndCores(source, stage);
    if (!bytesEqual(computeAccountBlockHashBytes(source), source.hash.core)) {
        throw new ZnnAccountBlockException("block fields do not match its hash", "HASH_MISMATCH", stage);
    }
    return Uint8Array.from(source.hash.core);
}

function copyTemplate(source: AccountBlockTemplate): AccountBlockTemplate {
    try {
        return cloneAccountBlockTemplate(source);
    } catch {
        throw attachError("block has a missing or malformed field");
    }
}

/**
 * Resolves a template received from outside the process (for example via
 * `AccountBlockTemplate.fromJson`). Every check runs before the copy so a
 * malformed field surfaces as a typed exception.
 */
function resolveTemplate(source: AccountBlockTemplate): {
    block: AccountBlockTemplate;
    message: Uint8Array;
    publicKey: Uint8Array;
} {
    if (!(source.signature instanceof Uint8Array) || source.signature.length !== 0) {
        throw attachError("block is already signed");
    }
    if (source.multisigAuth !== undefined) {
        throw attachError("block carries multisig signatures");
    }
    checkHashAndCores(source, "attach");
    if (!(source.publicKey instanceof Uint8Array) || source.publicKey.length !== 32) {
        throw attachError("publicKey must be 32 bytes", "INVALID_IDENTITY");
    }
    if (Address.fromPublicKey(source.publicKey).toString() !== addressString(source.address)) {
        throw attachError("publicKey does not belong to the block address", "INVALID_IDENTITY");
    }

    const block = copyTemplate(source);
    return {
        block,
        message: Uint8Array.from(source.hash.core),
        publicKey: Uint8Array.from(block.publicKey),
    };
}

/**
 * Attaches a detached Ed25519 signature to a prepared block and returns the
 * signed block, ready for `zenon.ledger.publishRawTransaction`.
 *
 * `source` is either the handle returned by `zenon.prepareUnsigned`, or an
 * unsigned template rebuilt from `handle.block.toJson()` in another process.
 * The signature must verify over the block hash under the payer's key, and
 * the block's fields must still reproduce that hash.
 *
 * Throws `ZnnAccountBlockException` with stage `attach`, or `INVALID_TEMPLATE`
 * / `hash` for a template field the serializer would encode incorrectly.
 */
export function attachAccountBlockSignature(
    source: PreparedUnsignedAccountBlock | AccountBlockTemplate,
    signature: Uint8Array
): AccountBlockTemplate {
    if (!(signature instanceof Uint8Array) || signature.length !== 64) {
        throw new ZnnAccountBlockException("signature must be 64 bytes", "SIGNATURE_INVALID", "attach");
    }

    if (typeof source !== "object" || source === null) {
        throw attachError("source must be a prepared block or an account block template");
    }
    // A brand check rather than instanceof, which a forged prototype passes.
    const { block, message, publicKey } = isPrepared(source)
        ? { block: source.block, message: source.hash, publicKey: source.publicKey }
        : resolveTemplate(source as AccountBlockTemplate);

    if (publicKey.length === 0) {
        throw attachError("the payer is a multisig account: attach its signatures with attachMultisigAuth", "INVALID_IDENTITY");
    }
    if (!Crypto.verify(signature, message, publicKey)) {
        throw new ZnnAccountBlockException(
            "signature does not verify over the block hash",
            "SIGNATURE_INVALID",
            "attach"
        );
    }

    block.signature = Buffer.from(signature);

    if (!bytesEqual(computeAccountBlockHashBytes(block), message)) {
        throw new ZnnAccountBlockException(
            "block fields no longer match the signed hash",
            "HASH_MISMATCH",
            "attach"
        );
    }

    return block;
}

/**
 * Signs a prepared block's hash with one signer's key and returns the
 * 64-byte Ed25519 signature. Each signer of a multisig account calls this
 * once; `attachMultisigAuth` then attaches the signatures.
 *
 * A template rebuilt with `AccountBlockTemplate.fromJson` is checked
 * first: its fields must reproduce its hash, so a signer never signs a
 * hash other than the one of the block it was shown.
 *
 * Throws `ZnnAccountBlockException` with stage `hash`.
 */
export function signBlock(source: PreparedUnsignedAccountBlock | AccountBlockTemplate, keyPair: KeyPair): Buffer {
    if (typeof source !== "object" || source === null) {
        throw new ZnnAccountBlockException(
            "source must be a prepared block or an account block template",
            "INVALID_TEMPLATE",
            "hash"
        );
    }
    const message = isPrepared(source) ? source.hash : verifiedTemplateHash(source as AccountBlockTemplate, "hash");
    return keyPair.sign(Buffer.from(message));
}

// A block a multisig account can publish: its own address, no public key,
// no single signature and no signatures attached yet.
function checkMultisigBlock(block: AccountBlockTemplate): void {
    if (!Address.isMultisigAddress(block.address)) {
        throw attachError("block address is not a multisig account", "INVALID_IDENTITY");
    }
    if (!(block.publicKey instanceof Uint8Array) || block.publicKey.length !== 0) {
        throw attachError("a multisig block carries no public key", "INVALID_IDENTITY");
    }
    if (!(block.signature instanceof Uint8Array) || block.signature.length !== 0) {
        throw attachError("block is already signed");
    }
    if (block.multisigAuth !== undefined) {
        throw attachError("block already carries multisig signatures");
    }
}

/**
 * Attaches the signatures collected with `signBlock` to a prepared
 * multisig block and returns the block, ready for
 * `zenon.ledger.publishRawTransaction`. `source` is not modified.
 *
 * `source` is either the handle returned by `zenon.prepareUnsigned` for a
 * multisig payer, or that block rebuilt from `handle.block.toJson()`.
 * Pass exactly the threshold of the account's active policy, in any
 * order: the node matches each signature against a different signer and
 * rejects any other count. The SDK does not know the policy, so it checks
 * only that each signature is 64 bytes and that none repeats.
 *
 * Throws `ZnnAccountBlockException` with stage `attach`.
 */
export function attachMultisigAuth(
    source: PreparedUnsignedAccountBlock | AccountBlockTemplate,
    signatures: readonly Uint8Array[]
): AccountBlockTemplate {
    if (!Array.isArray(signatures) || signatures.length === 0) {
        throw new ZnnAccountBlockException("at least one signature is required", "SIGNATURE_INVALID", "attach");
    }
    if (!signatures.every((signature) => signature instanceof Uint8Array && signature.length === 64)) {
        throw new ZnnAccountBlockException("every signature must be 64 bytes", "SIGNATURE_INVALID", "attach");
    }
    if (new Set(signatures.map((signature) => Buffer.from(signature).toString("hex"))).size !== signatures.length) {
        throw new ZnnAccountBlockException("signatures must not repeat", "SIGNATURE_INVALID", "attach");
    }
    if (typeof source !== "object" || source === null) {
        throw attachError("source must be a prepared block or an account block template");
    }

    let block: AccountBlockTemplate;
    if (isPrepared(source)) {
        block = source.block;
        checkMultisigBlock(block);
    } else {
        const template = source as AccountBlockTemplate;
        verifiedTemplateHash(template, "attach");
        checkMultisigBlock(template);
        block = copyTemplate(template);
    }

    block.multisigAuth = { signatures: signatures.map((signature) => Buffer.from(signature)) };
    return block;
}
