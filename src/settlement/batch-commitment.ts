import { Buffer } from "buffer";
import { Address } from "../model/primitives/address.js";
import { Hash } from "../model/primitives/hash.js";
import { toBigInt } from "../utilities/bignumber.js";
import { MaxAssetsPerBatch } from "./constants.js";

/** The nine version fields at the start of a BatchCommitment, in wire order. */
export interface BatchCommitmentVersions {
    protocolVersion: number;
    runtimeProfileVersion: number;
    meteringVersion: number;
    serializationVersion: number;
    stateDiffVersion: number;
    executionResultVersion: number;
    receiptVersion: number;
    outboxVersion: number;
    daModeVersion: number;
}

// The only value Phase 1 accepts for each version field.
const VERSIONS: Readonly<BatchCommitmentVersions> = {
    protocolVersion: 1,
    runtimeProfileVersion: 1,
    meteringVersion: 1,
    serializationVersion: 1,
    stateDiffVersion: 1,
    executionResultVersion: 1,
    receiptVersion: 1,
    outboxVersion: 1,
    daModeVersion: 1,
};

export class SettlementBatchCommitmentError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SettlementBatchCommitmentError";
    }
}

export interface BatchCommitmentAssetFlow {
    assetId: Hash;
    depositCredit: bigint;
    withdrawalDebit: bigint;
}

export interface BatchCommitment {
    versions: BatchCommitmentVersions;
    domainId: number;
    batchId: bigint;
    firstInputSeq: bigint;
    lastInputSeq: bigint;
    preStateRoot: Hash;
    postStateRoot: Hash;
    inputRoot: Hash;
    receiptRoot: Hash;
    eventRoot: Hash;
    outboxRoot: Hash;
    daHash: Hash;
    daMode: number;
    executorId: Address;
    submittedAtHeight: bigint;
    assetFlowSummary: BatchCommitmentAssetFlow[];
    proofData: Uint8Array;
}

class BatchCommitmentReader {
    private offset = 0;
    private readonly view: DataView;

    constructor(private readonly data: Uint8Array) {
        this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    }

    private take(length: number): number {
        if (length > this.data.byteLength - this.offset) {
            throw new SettlementBatchCommitmentError("truncated BatchCommitment");
        }
        const start = this.offset;
        this.offset += length;
        return start;
    }

    bytes(length: number): Uint8Array {
        const start = this.take(length);
        return this.data.subarray(start, start + length);
    }

    hash(): Hash {
        return new Hash(Buffer.from(this.bytes(32)));
    }

    u8(): number {
        return this.view.getUint8(this.take(1));
    }

    u16(): number {
        return this.view.getUint16(this.take(2), false);
    }

    u32(): number {
        return this.view.getUint32(this.take(4), false);
    }

    u64(): bigint {
        return this.view.getBigUint64(this.take(8), false);
    }

    end(): void {
        if (this.offset !== this.data.byteLength) {
            throw new SettlementBatchCommitmentError("trailing bytes after BatchCommitment");
        }
    }
}

function decodeAssetFlowSummary(reader: BatchCommitmentReader): BatchCommitmentAssetFlow[] {
    const count = reader.u32();
    if (count > MaxAssetsPerBatch) {
        throw new SettlementBatchCommitmentError("too many asset flow entries");
    }

    const entries: BatchCommitmentAssetFlow[] = [];
    let previous: Buffer | undefined;
    for (let index = 0; index < count; index++) {
        const assetId = reader.hash();
        const assetBytes = assetId.getBytes();
        if (assetBytes.subarray(0, 22).some((byte) => byte !== 0)) {
            throw new SettlementBatchCommitmentError("non-canonical AssetID in asset flow summary");
        }
        const depositCredit = toBigInt(reader.bytes(32));
        const withdrawalDebit = toBigInt(reader.bytes(32));
        if (depositCredit === 0n && withdrawalDebit === 0n) {
            throw new SettlementBatchCommitmentError("asset flow entry has zero deposit and withdrawal amounts");
        }
        if (previous !== undefined && Buffer.compare(previous, assetBytes) >= 0) {
            throw new SettlementBatchCommitmentError("asset flow entries must be in strictly increasing AssetID order");
        }
        entries.push({ assetId, depositCredit, withdrawalDebit });
        previous = assetBytes;
    }
    return entries;
}

/** Parses the canonical Phase 1 wire format, including the empty proof data field. */
export function decodeBatchCommitment(data: Uint8Array): BatchCommitment {
    const reader = new BatchCommitmentReader(data);
    for (const [field, version] of Object.entries(VERSIONS)) {
        if (reader.u16() !== version) {
            throw new SettlementBatchCommitmentError(`unsupported BatchCommitment ${field}`);
        }
    }

    const commitment: BatchCommitment = {
        versions: { ...VERSIONS },
        domainId: reader.u32(),
        batchId: reader.u64(),
        firstInputSeq: reader.u64(),
        lastInputSeq: reader.u64(),
        preStateRoot: reader.hash(),
        postStateRoot: reader.hash(),
        inputRoot: reader.hash(),
        receiptRoot: reader.hash(),
        eventRoot: reader.hash(),
        outboxRoot: reader.hash(),
        daHash: reader.hash(),
        daMode: reader.u8(),
        executorId: Address.fromCore(reader.bytes(20)),
        submittedAtHeight: reader.u64(),
        assetFlowSummary: decodeAssetFlowSummary(reader),
        proofData: new Uint8Array(0),
    };
    if (reader.u32() !== 0) {
        throw new SettlementBatchCommitmentError("BatchCommitment proof data must be empty");
    }
    reader.end();
    return commitment;
}
