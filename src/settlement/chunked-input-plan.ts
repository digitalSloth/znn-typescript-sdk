import { Buffer } from "buffer";
import { sha3_256 } from "@noble/hashes/sha3";
import { arrayify, BytesLike } from "../utilities/bytes.js";
import { Hash, EMPTY_HASH } from "../model/primitives/hash.js";
import { Settlement as SettlementContract } from "../embedded/index.js";
import { MaxChunkData } from "./constants.js";

// Plasma pricing from go-zenon vm/constants/plasma.go and vm/plasma.go.
export const BYTE_DATA_PLASMA = 68;
export const EMBEDDED_SIMPLE_PLASMA = 52500;
export const PLASMA_PER_FUSION_UNIT = 2100;
export const QSR_PER_FUSION_UNIT = 100_000_000n;

/** The ABI method selector, which the method price covers. */
const SELECTOR_BYTES = 4;

/**
 * The most plasma the plan expects proof of work to supply for one
 * send: a practical cap, not a protocol limit. Dynamic Plasma admits
 * far more, at a difficulty a user's machine cannot reach in time.
 */
export const MAX_POW_PLASMA = 94500; // go-zenon EmbeddedWDoubleResponse

export interface PeripheryPrices {
    znnPerByteOfPayload: bigint;
}

export interface PlannedChunk {
    index: number;
    data: Uint8Array;
    chunkHash: Hash;
    /**
     * Base plasma the `ChunkedInputChunk` send needs at the floor
     * price (go-zenon `dp.MinResourcePrice`). Dynamic Plasma scales it
     * up by the momentum's work or fusion price, so a block above the
     * floor price needs proportionally more.
     */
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
    /** Base plasma of the start send, at the floor price. */
    startPlasma: number;
    /** Base plasma of the finalize send, at the floor price. */
    finalizePlasma: number;
    /** Base plasma of the largest chunk send, at the floor price. */
    maxChunkPlasma: number;
    /**
     * QSR (base units) whose fused plasma covers one largest chunk
     * send at the floor fusion price.
     */
    qsrPerChunkInFlight: bigint;
    /**
     * How many largest chunk sends `availablePlasma` covers at once
     * at the floor price.
     */
    chunksInFlight: number;
    /** The proof-of-work cap this plan assumes: `MAX_POW_PLASMA`. */
    powPlasmaCap: number;
    /** `true` when any send needs more plasma than `powPlasmaCap`. */
    needsFusedPlasma: boolean;
}

/**
 * Base plasma a send to Settlement needs at the floor price under
 * Dynamic Plasma: the method price plus the data price of every byte
 * after the selector (go-zenon `EmbeddedSendBasePlasma`).
 */
export function sendPlasma(dataLength: number): number {
    return EMBEDDED_SIMPLE_PLASMA + Math.max(0, dataLength - SELECTOR_BYTES) * BYTE_DATA_PLASMA;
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
        powPlasmaCap: MAX_POW_PLASMA,
        needsFusedPlasma: Math.max(startPlasma, finalizePlasma, maxChunkPlasma) > MAX_POW_PLASMA,
    };
}
