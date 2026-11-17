import { sha3_256 } from "@noble/hashes/sha3";
import { arrayify, BytesLike } from "../utilities/bytes.js";
import { Hash, EMPTY_HASH } from "../model/primitives/hash.js";
import { Settlement as SettlementContract } from "../embedded/index.js";
import { MaxChunkData } from "./constants.js";

// Plasma pricing from go-zenon vm/constants/plasma.go and vm/plasma.go.
const ACCOUNT_BLOCK_BASE_PLASMA = 21000;
const BYTE_DATA_PLASMA = 68;
const EMBEDDED_SIMPLE_PLASMA = 52500;
const PLASMA_PER_FUSION_UNIT = 2100;
const QSR_PER_FUSION_UNIT = 100_000_000n;

/** The most plasma proof of work can supply for one send. */
export const MAX_POW_PLASMA = 94500;

export interface PeripheryPrices {
    znnPerByteOfPayload: bigint;
}

export interface PlannedChunk {
    index: number;
    data: Uint8Array;
    chunkHash: Hash;
    /** Plasma the `ChunkedInputChunk` send needs. */
    plasma: number;
}

export interface ChunkedInputPlan {
    payloadHash: Hash;
    totalSize: bigint;
    chunkCount: number;
    chunks: PlannedChunk[];
    /** ZNN attached to `ChunkedInputFinalize`: `totalSize * znnPerByteOfPayload`. */
    fee: bigint;
    /** `chunkCount + 2`: start, every chunk, finalize. */
    sendCount: number;
    startPlasma: number;
    finalizePlasma: number;
    /** Plasma of the largest chunk send. */
    maxChunkPlasma: number;
    /** QSR (base units) to fuse for one largest-chunk send to be covered by fused plasma. */
    qsrPerChunkInFlight: bigint;
    /** How many of the largest chunk sends the sender's available plasma covers at once. */
    chunksInFlight: number;
    /** `true` when any send exceeds what proof of work can supply. */
    needsFusedPlasma: boolean;
}

/** Plasma a send to Settlement needs: the higher of the method price and the data price. */
export function sendPlasma(dataLength: number): number {
    return Math.max(EMBEDDED_SIMPLE_PLASMA, dataLength * BYTE_DATA_PLASMA + ACCOUNT_BLOCK_BASE_PLASMA);
}

const dataLength = (hex: string) => arrayify(hex).length;

/**
 * Splits a payload into `ChunkedInputChunk` sends and prices the chunked
 * input: the payload fee, the send count and each send's plasma. The
 * domain's max_chunked_payload is not checked here; Settlement checks it
 * at the start's receive.
 */
export function planChunkedInput(
    payload: BytesLike,
    prices: PeripheryPrices,
    availablePlasma: number
): ChunkedInputPlan {
    const bytes = arrayify(payload);

    if (bytes.length === 0) {
        throw new Error("payload must not be empty");
    }
    if (bytes.length > 0xffffffff) {
        throw new Error("payload must be at most 4294967295 bytes");
    }

    const payloadHash = new Hash(Buffer.from(sha3_256(bytes)));
    const chunkCount = Math.ceil(bytes.length / MaxChunkData);

    const chunks: PlannedChunk[] = [];
    for (let index = 0; index < chunkCount; index++) {
        const data = bytes.slice(index * MaxChunkData, (index + 1) * MaxChunkData);
        const chunkHash = new Hash(Buffer.from(sha3_256(data)));
        const encoded = SettlementContract.abi.encodeFunctionData("ChunkedInputChunk", [
            0, payloadHash.getBytes(), index, chunkHash.getBytes(), data,
        ]);
        chunks.push({ index, data, chunkHash, plasma: sendPlasma(dataLength(encoded)) });
    }

    const startPlasma = sendPlasma(dataLength(SettlementContract.abi.encodeFunctionData("ChunkedInputStart", [
        0, EMPTY_HASH.getBytes(), 0n, payloadHash.getBytes(), BigInt(bytes.length), chunkCount,
    ])));
    const finalizePlasma = sendPlasma(dataLength(SettlementContract.abi.encodeFunctionData("ChunkedInputFinalize", [
        0, payloadHash.getBytes(),
    ])));

    const maxChunkPlasma = Math.max(...chunks.map((c) => c.plasma));
    const fusionUnits = BigInt(Math.ceil(maxChunkPlasma / PLASMA_PER_FUSION_UNIT));

    return {
        payloadHash,
        totalSize: BigInt(bytes.length),
        chunkCount,
        chunks,
        fee: BigInt(bytes.length) * prices.znnPerByteOfPayload,
        sendCount: chunkCount + 2,
        startPlasma,
        finalizePlasma,
        maxChunkPlasma,
        qsrPerChunkInFlight: fusionUnits * QSR_PER_FUSION_UNIT,
        chunksInFlight: Math.floor(availablePlasma / maxChunkPlasma),
        needsFusedPlasma: Math.max(startPlasma, finalizePlasma, maxChunkPlasma) > MAX_POW_PLASMA,
    };
}
