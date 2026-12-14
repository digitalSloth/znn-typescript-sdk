import { Buffer } from "buffer";
import { arrayify, BytesLike } from "../utilities/bytes.js";
import { Address } from "../model/primitives/address.js";
import { Hash } from "../model/primitives/hash.js";
import { MaxAssetsPerBatch } from "./constants.js";

const PROTOCOL_VERSION = 2;
const OUTBOX_VERSION = 1;
const DA_MODE_VERSION = 1;
const SUMMARY_OFFSET = 223;
const SUMMARY_BODY = 227;
const TAIL_SIZE = 36;
const MIN_SIZE = SUMMARY_BODY + TAIL_SIZE;
const ENTRY_SIZE = 96;

export class SettlementCommitmentError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SettlementCommitmentError";
    }
}

export interface AssetFlowEntry {
    assetId: Hash;
    depositCredit: bigint;
    withdrawalDebit: bigint;
}

/** A protocol_version 2 batch commitment, as SubmitBatch carries it. */
export interface BatchCommitment {
    protocolVersion: number;
    outboxVersion: number;
    daModeVersion: number;
    domainId: number;
    batchId: bigint;
    firstInputSeq: bigint;
    lastInputSeq: bigint;
    preStateRoot: Hash;
    postStateRoot: Hash;
    receiptRoot: Hash;
    outboxRoot: Hash;
    daHash: Hash;
    daMode: number;
    executorId: Address;
    submittedAtHeight: bigint;
    assetFlowSummary: AssetFlowEntry[];
    feeTotal: bigint;
}

const readUint = (bytes: Uint8Array): bigint => {
    let value = 0n;
    for (const b of bytes) {
        value = (value << 8n) | BigInt(b);
    }
    return value;
};

const hashAt = (raw: Uint8Array, offset: number) => new Hash(Buffer.from(raw.subarray(offset, offset + 32)));

/**
 * Decodes a protocol_version 2 batch commitment with the checks of
 * go-zenon decodeBatchCommitment and decodeAssetFlowSummary. Layout,
 * big-endian: protocol_version, outbox_version, damode_version (u16
 * each) || domainId(4) || batchId(8) || firstInputSeq(8) ||
 * lastInputSeq(8) || five 32-byte hashes (pre state, post state,
 * receipt, outbox, DA) || daMode(1) || executorId(20) ||
 * submittedAtHeight(8) || asset flow summary (count u32, then
 * assetId(32) || depositCredit(32) || withdrawalDebit(32) per entry) ||
 * feeTotal(32) || proofData length u32, which must be 0.
 */
export function decodeBatchCommitment(bytes: BytesLike): BatchCommitment {
    let raw: Uint8Array;
    try {
        raw = arrayify(bytes);
    } catch {
        throw new SettlementCommitmentError("batch commitment is not a byte string");
    }
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);

    if (raw.length < 2 || view.getUint16(0) !== PROTOCOL_VERSION) {
        throw new SettlementCommitmentError(`batch commitment protocol_version is not ${PROTOCOL_VERSION}`);
    }
    if (raw.length < 6 || view.getUint16(2) !== OUTBOX_VERSION || view.getUint16(4) !== DA_MODE_VERSION) {
        throw new SettlementCommitmentError("batch commitment outbox_version or damode_version is not 1");
    }
    if (raw.length < MIN_SIZE) {
        throw new SettlementCommitmentError(
            `batch commitment must be at least ${MIN_SIZE} bytes, got ${raw.length}`
        );
    }

    const count = view.getUint32(SUMMARY_OFFSET);
    if (count > MaxAssetsPerBatch) {
        throw new SettlementCommitmentError(`asset flow summary has ${count} entries, above ${MaxAssetsPerBatch}`);
    }
    if (raw.length - SUMMARY_BODY < count * ENTRY_SIZE) {
        throw new SettlementCommitmentError("asset flow summary runs past the end of the commitment");
    }

    const assetFlowSummary: AssetFlowEntry[] = [];
    let previous: Uint8Array | null = null;
    for (let i = 0; i < count; i++) {
        const start = SUMMARY_BODY + i * ENTRY_SIZE;
        const assetId = raw.subarray(start, start + 32);
        if (!assetId.subarray(0, 22).every((b) => b === 0)) {
            throw new SettlementCommitmentError(`asset flow entry ${i} has a non-canonical asset id`);
        }
        if (previous !== null && Buffer.compare(assetId, previous) <= 0) {
            throw new SettlementCommitmentError(`asset flow entry ${i} is not above the previous asset id`);
        }
        const depositCredit = readUint(raw.subarray(start + 32, start + 64));
        const withdrawalDebit = readUint(raw.subarray(start + 64, start + 96));
        if (depositCredit === 0n && withdrawalDebit === 0n) {
            throw new SettlementCommitmentError(`asset flow entry ${i} has no amount`);
        }
        assetFlowSummary.push({ assetId: hashAt(raw, start), depositCredit, withdrawalDebit });
        previous = assetId;
    }

    const tail = SUMMARY_BODY + count * ENTRY_SIZE;
    if (raw.length - tail !== TAIL_SIZE) {
        throw new SettlementCommitmentError("batch commitment has trailing or missing bytes after the summary");
    }
    if (view.getUint32(tail + 32) !== 0) {
        throw new SettlementCommitmentError("batch commitment proofData must be empty");
    }

    return {
        protocolVersion: view.getUint16(0),
        outboxVersion: view.getUint16(2),
        daModeVersion: view.getUint16(4),
        domainId: view.getUint32(6),
        batchId: view.getBigUint64(10),
        firstInputSeq: view.getBigUint64(18),
        lastInputSeq: view.getBigUint64(26),
        preStateRoot: hashAt(raw, 34),
        postStateRoot: hashAt(raw, 66),
        receiptRoot: hashAt(raw, 98),
        outboxRoot: hashAt(raw, 130),
        daHash: hashAt(raw, 162),
        daMode: raw[194],
        executorId: Address.fromCore(Buffer.from(raw.subarray(195, 215))),
        submittedAtHeight: view.getBigUint64(215),
        assetFlowSummary,
        feeTotal: readUint(raw.subarray(tail, tail + 32)),
    };
}
