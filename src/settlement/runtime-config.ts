import { arrayify, BytesLike } from "../utilities/bytes.js";

/** A domain's version-1 runtimeConfig (go-zenon definition.RuntimeConfig). */
export interface RuntimeConfig {
    maxCallPayload: number;        // u32
    maxInputGas: bigint;           // u64
    maxReturnData: number;         // u32
    maxExecutionResult: number;    // u32
    maxStateValueSize: number;     // u32
    maxEventsPerExecution: number; // u16
    maxEventDataSize: number;      // u32
    maxTopicsPerEvent: number;     // u8
    maxOutboxPerExecution: number; // u16
    maxChunkedPayload: number;     // u32
    storageFees: number;           // u8, a StorageFees value
}

/** Length in bytes of a version-1 runtimeConfig. */
export const RuntimeConfigSize = 40;

const RUNTIME_CONFIG_VERSION = 1;

export class SettlementRuntimeConfigError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SettlementRuntimeConfigError";
    }
}

const checkWidth = (name: string, value: number | bigint, bits: number): bigint => {
    if (typeof value === "number" && !Number.isInteger(value)) {
        throw new RangeError(`${name} must be an integer, got ${value}`);
    }
    const v = BigInt(value);
    if (v < 0n || v >= 1n << BigInt(bits)) {
        throw new RangeError(`${name} does not fit in a u${bits}`);
    }
    return v;
};

/**
 * The canonical version-1 encoding, big-endian: version(u16) ||
 * maxCallPayload(u32) || maxInputGas(u64) || maxReturnData(u32) ||
 * maxExecutionResult(u32) || maxStateValueSize(u32) ||
 * maxEventsPerExecution(u16) || maxEventDataSize(u32) ||
 * maxTopicsPerEvent(u8) || maxOutboxPerExecution(u16) ||
 * maxChunkedPayload(u32) || storageFees(u8). Throws RangeError for a
 * field outside its width.
 */
export function encodeRuntimeConfig(config: RuntimeConfig): Uint8Array {
    const c = {
        maxCallPayload: checkWidth("maxCallPayload", config.maxCallPayload, 32),
        maxInputGas: checkWidth("maxInputGas", config.maxInputGas, 64),
        maxReturnData: checkWidth("maxReturnData", config.maxReturnData, 32),
        maxExecutionResult: checkWidth("maxExecutionResult", config.maxExecutionResult, 32),
        maxStateValueSize: checkWidth("maxStateValueSize", config.maxStateValueSize, 32),
        maxEventsPerExecution: checkWidth("maxEventsPerExecution", config.maxEventsPerExecution, 16),
        maxEventDataSize: checkWidth("maxEventDataSize", config.maxEventDataSize, 32),
        maxTopicsPerEvent: checkWidth("maxTopicsPerEvent", config.maxTopicsPerEvent, 8),
        maxOutboxPerExecution: checkWidth("maxOutboxPerExecution", config.maxOutboxPerExecution, 16),
        maxChunkedPayload: checkWidth("maxChunkedPayload", config.maxChunkedPayload, 32),
        storageFees: checkWidth("storageFees", config.storageFees, 8),
    };
    const out = new Uint8Array(RuntimeConfigSize);
    const view = new DataView(out.buffer);
    view.setUint16(0, RUNTIME_CONFIG_VERSION);
    view.setUint32(2, Number(c.maxCallPayload));
    view.setBigUint64(6, c.maxInputGas);
    view.setUint32(14, Number(c.maxReturnData));
    view.setUint32(18, Number(c.maxExecutionResult));
    view.setUint32(22, Number(c.maxStateValueSize));
    view.setUint16(26, Number(c.maxEventsPerExecution));
    view.setUint32(28, Number(c.maxEventDataSize));
    view.setUint8(32, Number(c.maxTopicsPerEvent));
    view.setUint16(33, Number(c.maxOutboxPerExecution));
    view.setUint32(35, Number(c.maxChunkedPayload));
    view.setUint8(39, Number(c.storageFees));
    return out;
}

/**
 * Decodes a version-1 runtimeConfig. Rejects any length but 40 and any
 * version but 1; field bounds are not checked.
 */
export function decodeRuntimeConfig(bytes: BytesLike): RuntimeConfig {
    let raw: Uint8Array;
    try {
        raw = arrayify(bytes);
    } catch {
        throw new SettlementRuntimeConfigError("runtimeConfig is not a byte string");
    }
    if (raw.length !== RuntimeConfigSize) {
        throw new SettlementRuntimeConfigError(
            `runtimeConfig must be ${RuntimeConfigSize} bytes, got ${raw.length}`
        );
    }
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const version = view.getUint16(0);
    if (version !== RUNTIME_CONFIG_VERSION) {
        throw new SettlementRuntimeConfigError(`runtimeConfig version ${version} is not ${RUNTIME_CONFIG_VERSION}`);
    }
    return {
        maxCallPayload: view.getUint32(2),
        maxInputGas: view.getBigUint64(6),
        maxReturnData: view.getUint32(14),
        maxExecutionResult: view.getUint32(18),
        maxStateValueSize: view.getUint32(22),
        maxEventsPerExecution: view.getUint16(26),
        maxEventDataSize: view.getUint32(28),
        maxTopicsPerEvent: view.getUint8(32),
        maxOutboxPerExecution: view.getUint16(33),
        maxChunkedPayload: view.getUint32(35),
        storageFees: view.getUint8(39),
    };
}
