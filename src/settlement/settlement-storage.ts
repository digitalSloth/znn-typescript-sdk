import { sha3_256 } from "@noble/hashes/sha3";
import { concat } from "../utilities/bytes.js";
import { Address, Hash, SETTLEMENT_ADDRESS } from "../model/primitives/index.js";
import type { LedgerApi } from "../api/ledger.js";
import { Settlement as SettlementContract } from "../embedded/index.js";
import { SmtProofError, verifyAbsence, verifyProof } from "../state/smt.js";
import { MomentumHeaderError, NodeHeaderSource } from "../state/headers.js";
import { LightClientError } from "../state/light.js";
import type { MomentumHeaderSource } from "../state/headers.js";

const u32 = (v: number) => {
    if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) {
        throw new RangeError(`${v} does not fit in a u32`);
    }
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, v);
    return out;
};
const u64 = (v: bigint | number) => {
    if (BigInt(v) < 0n || BigInt(v) > 0xffffffffffffffffn) {
        throw new RangeError(`${v} does not fit in a u64`);
    }
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, BigInt(v));
    return out;
};
const nameHash = (name: string) => sha3_256(new TextEncoder().encode(name));
const key = (prefix: number, ...parts: Uint8Array[]) => concat([Uint8Array.of(prefix), ...parts]);

/**
 * Settlement storage keys, one builder per entry of the go-zenon prefix
 * table (`0x01` domain record to `0x26` last input momentum). These
 * are contract-local keys; {@link stateTreeKey}
 * turns one into the key of the L1 state tree.
 */
export const SettlementKeys = {
    domainRecord: (domainId: number) => key(0x01, u32(domainId)),
    batchEntry: (domainId: number, batchId: bigint) => key(0x02, u32(domainId), u64(batchId)),
    inputSequenceCursor: (domainId: number) => key(0x03, u32(domainId)),
    receivedInputCounter: () => key(0x04),
    rotationChangedHeight: () => key(0x05),
    cumulativeDepositTotal: (domainId: number, assetId: Hash) => key(0x06, u32(domainId), assetId.getBytes()),
    conservationCounters: (domainId: number, assetId: Hash) => key(0x07, u32(domainId), assetId.getBytes()),
    releaseQueueEntry: (domainId: number, registrationIndex: bigint) =>
        key(0x08, u32(domainId), u64(registrationIndex)),
    releaseQueueMeta: (domainId: number) => key(0x09, u32(domainId)),
    chunkedInputRecord: (domainId: number, caller: Address, payloadHash: Hash) =>
        key(0x0a, u32(domainId), caller.getBytes(), payloadHash.getBytes()),
    processedOutbox: (outboxId: Hash) => key(0x0b, outboxId.getBytes()),
    executorSetMember: (pillarName: string) => key(0x0c, nameHash(pillarName)),
    peripheryConfig: () => key(0x0d),
    assetRegistry: (domainId: number, assetId: Hash) => key(0x0e, u32(domainId), assetId.getBytes()),
    messageState: (outboxId: Hash) => key(0x0f, outboxId.getBytes()),
    validityKeyRegistry: (verifyingKeyId: Hash) => key(0x11, verifyingKeyId.getBytes()),
    globalPauseState: () => key(0x12),
    domainPauseState: (domainId: number) => key(0x13, u32(domainId)),
    domainConfig: (domainId: number) => key(0x15, u32(domainId)),
    assetConfig: (domainId: number, assetId: Hash) => key(0x16, u32(domainId), assetId.getBytes()),
    approvedDAModeSet: (domainId: number) => key(0x17, u32(domainId)),
    domainCounter: () => key(0x18),
    pendingFee: (epoch: bigint, pillarName: string) => key(0x19, u64(epoch), nameHash(pillarName)),
    feeEpoch: (epoch: bigint) => key(0x1a, u64(epoch)),
    feeCounters: () => key(0x1b),
    chunkedInputChunk: (
        domainId: number,
        caller: Address,
        payloadHash: Hash,
        startHeight: bigint,
        chunkIndex: number
    ) => key(0x1c, u32(domainId), caller.getBytes(), payloadHash.getBytes(), u64(startHeight), u32(chunkIndex)),
    chunkedInputStartQueueEntry: (queueIndex: bigint) => key(0x1d, u64(queueIndex)),
    chunkedInputStartQueueMeta: () => key(0x1e),
    domainInputCounter: (domainId: number) => key(0x1f, u32(domainId)),
    domainInputOrdinal: (domainId: number, ordinal: bigint) => key(0x20, u32(domainId), u64(ordinal)),
    releaseRateLimit: (domainId: number) => key(0x21, u32(domainId)),
    batchWithdrawalTotal: (domainId: number, batchId: bigint, assetId: Hash) =>
        key(0x22, u32(domainId), u64(batchId), assetId.getBytes()),
    inputChainHead: (domainId: number) => key(0x23, u32(domainId)),
    settlementChallenge: (scope: string) => key(0x24, nameHash(scope)),
    peakMaxOutbox: (domainId: number) => key(0x25, u32(domainId)),
    lastInputMomentum: (domainId: number) => key(0x26, u32(domainId)),
} as const;

/** The state-tree key of a Settlement storage key: `0x03 || SettlementContract || 0x04 || key`. */
export function stateTreeKey(storageKey: Uint8Array): Uint8Array {
    return concat([Uint8Array.of(0x03), SETTLEMENT_ADDRESS.getBytes(), Uint8Array.of(0x04), storageKey]);
}

/** Thrown when a state proof fails a check; the message names the check. */
export class SettlementProofError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SettlementProofError";
    }
}

/**
 * A read of one Settlement storage entry, proven against a momentum's
 * StateRoot.
 */
export interface SettlementRead {
    height: number;
    /** The momentum whose StateRoot the proof verified against. */
    momentumHash: Hash;
    root: Hash;
    present: boolean;
    /** `null` when `present` is false. */
    value: Uint8Array | null;
    /** See BoundHeader.verified. */
    verified: boolean;
}

/** Settlement's entry for one batch, read at a momentum height. */
export interface SettlementBatchRead {
    height: number;
    momentumHash: Hash;
    verified: boolean;
    preStateRoot: Hash;
    postStateRoot: Hash;
    receiptRoot: Hash;
    outboxRoot: Hash;
    daHash: Hash;
    finalizeAtHeight: bigint;
    /**
     * height >= finalizeAtHeight, as go-zenon BatchEntry.IsFinalized.
     */
    isFinalized: boolean;
}

const PROCESSED_OUTBOX_MARKER = 0x01;

const hashOf = (value: unknown): Hash => Hash.parse(String(value).replace(/^0x/, ""));

/**
 * Reads Settlement storage through `ledger.getProof`, verifying every
 * proof against the StateRoot of a header from a MomentumHeaderSource.
 * Point lookups only: a proof cannot enumerate a prefix.
 */
export class SettlementStorage {
    constructor(
        private readonly ledger: LedgerApi,
        private readonly headers: MomentumHeaderSource = new NodeHeaderSource(ledger)
    ) {}

    /**
     * Reads `storageKey` at momentum `height`. The height must hold a
     * version-3 momentum (`StateRootSpork` active) the node still retains.
     */
    async read(height: number, storageKey: Uint8Array): Promise<SettlementRead> {
        try {
            const { header, verified } = await this.headers.headerAt(height);
            const headerRoot = header.stateRoot;
            if (headerRoot.getBytes().every((b) => b === 0)) {
                throw new SettlementProofError(`momentum ${height} carries no StateRoot`);
            }

            const treeKey = stateTreeKey(storageKey);
            const response = await this.ledger.getProof(height, treeKey);
            if (!response.root.getBytes().equals(headerRoot.getBytes())) {
                throw new SettlementProofError("proof root does not match the momentum StateRoot");
            }

            const base = { height, momentumHash: header.hash, root: headerRoot, verified };
            if (response.value === null) {
                if (!verifyAbsence(headerRoot, treeKey, response.proof)) {
                    throw new SettlementProofError("absence proof does not verify");
                }
                return { ...base, present: false, value: null };
            }
            if (!verifyProof(headerRoot, treeKey, response.value, response.proof)) {
                throw new SettlementProofError("inclusion proof does not verify");
            }
            return { ...base, present: true, value: new Uint8Array(response.value) };
        } catch (e) {
            if (e instanceof SmtProofError || e instanceof MomentumHeaderError || e instanceof LightClientError) {
                throw new SettlementProofError(e.message);
            }
            throw e;
        }
    }

    /**
     * Settlement's entry for the batch at `height`, or at the source's
     * latest header when `height` is omitted; null when absent.
     */
    async readBatch(domainId: number, batchId: bigint, height?: number): Promise<SettlementBatchRead | null> {
        const at = height ?? (await this.latestHeight());
        const result = await this.read(at, SettlementKeys.batchEntry(domainId, batchId));
        if (result.value === null) {
            return null;
        }
        const entry = SettlementContract.decodeVariable("batchEntry", result.value);
        const finalizeAtHeight = BigInt(entry.finalizeAtHeight.toString());
        return {
            height: at,
            momentumHash: result.momentumHash,
            verified: result.verified,
            preStateRoot: hashOf(entry.preStateRoot),
            postStateRoot: hashOf(entry.postStateRoot),
            receiptRoot: hashOf(entry.receiptRoot),
            outboxRoot: hashOf(entry.outboxRoot),
            daHash: hashOf(entry.daHash),
            finalizeAtHeight,
            isFinalized: BigInt(at) >= finalizeAtHeight,
        };
    }

    private async latestHeight(): Promise<number> {
        try {
            return (await this.headers.latest()).header.height;
        } catch (e) {
            if (e instanceof MomentumHeaderError || e instanceof LightClientError) {
                throw new SettlementProofError(e.message);
            }
            throw e;
        }
    }

    /**
     * Reads `storageKey` and decodes it as the named Settlement variable.
     * Returns `null` when the entry is absent.
     */
    async readVariable(
        height: number,
        storageKey: Uint8Array,
        variable: string
    ): Promise<Record<string, any> | null> {
        const result = await this.read(height, storageKey);
        return result.value === null ? null : SettlementContract.decodeVariable(variable, result.value);
    }

    /** Processed-outbox membership is the literal byte `0x01`, not an ABI blob. */
    async isOutboxProcessed(height: number, outboxId: Hash): Promise<boolean> {
        const result = await this.read(height, SettlementKeys.processedOutbox(outboxId));
        return result.value !== null && result.value.length === 1 && result.value[0] === PROCESSED_OUTBOX_MARKER;
    }

    /**
     * The pending challenge of one scope, such as "SetDomainConfig/3",
     * or null when none is stored.
     */
    async readSettlementChallenge(
        height: number,
        scope: string
    ): Promise<{ scope: string; paramsHash: Hash; startHeight: bigint; delay: bigint } | null> {
        const result = await this.read(height, SettlementKeys.settlementChallenge(scope));
        if (result.value === null || result.value.length === 0) {
            return null;
        }
        const decoded = SettlementContract.decodeVariable("settlementChallenge", result.value);
        return {
            scope: decoded.scope,
            paramsHash: Hash.parse(String(decoded.paramsHash).replace(/^0x/, "")),
            startHeight: BigInt(decoded.startHeight.toString()),
            delay: BigInt(decoded.delay.toString()),
        };
    }
}
