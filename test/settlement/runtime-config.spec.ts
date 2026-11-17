import { expect } from "chai";
import {
    RuntimeConfig,
    RuntimeConfigSize,
    SettlementRuntimeConfigError,
    StorageFees,
    decodeRuntimeConfig,
    encodeRuntimeConfig,
} from "../../src/settlement/index.js";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

// The config and encoding of go-zenon's runtimeConfigA in
// definition/settlement_sdk_fixture_test.go.
const config: RuntimeConfig = {
    maxCallPayload: 8192,
    maxInputGas: 100_000_000n,
    maxReturnData: 4096,
    maxExecutionResult: 32768,
    maxStateValueSize: 16384,
    maxEventsPerExecution: 64,
    maxEventDataSize: 1024,
    maxTopicsPerEvent: 4,
    maxOutboxPerExecution: 32,
    maxChunkedPayload: 262144,
    storageFees: StorageFees.SETTLEMENT_QUOTA,
};
const configHex = "0001" + "00002000" + "0000000005f5e100" + "00001000" + "00008000" + "00004000"
    + "0040" + "00000400" + "04" + "0020" + "00040000" + "00";

describe("settlement runtimeConfig codec", () => {
    it("encodes the go-zenon fixture config", () => {
        const bytes = encodeRuntimeConfig(config);
        expect(bytes).to.have.length(RuntimeConfigSize);
        expect(hex(bytes)).to.equal(configHex);
    });

    it("decodes the go-zenon fixture encoding", () => {
        expect(decodeRuntimeConfig(Buffer.from(configHex, "hex"))).to.deep.equal(config);
        expect(decodeRuntimeConfig("0x" + configHex)).to.deep.equal(config);
    });

    it("round-trips a config with every field at its maximum", () => {
        const max: RuntimeConfig = {
            maxCallPayload: 0xffffffff,
            maxInputGas: 0xffffffffffffffffn,
            maxReturnData: 0xffffffff,
            maxExecutionResult: 0xffffffff,
            maxStateValueSize: 0xffffffff,
            maxEventsPerExecution: 0xffff,
            maxEventDataSize: 0xffffffff,
            maxTopicsPerEvent: 0xff,
            maxOutboxPerExecution: 0xffff,
            maxChunkedPayload: 0xffffffff,
            storageFees: 0xff,
        };
        expect(decodeRuntimeConfig(encodeRuntimeConfig(max))).to.deep.equal(max);
    });

    it("accepts a config of zeros", () => {
        const bytes = new Uint8Array(RuntimeConfigSize);
        bytes[1] = 1;
        expect(decodeRuntimeConfig(bytes).maxInputGas).to.equal(0n);
    });

    describe("decodeRuntimeConfig rejects", () => {
        const good = Buffer.from(configHex, "hex");
        const withVersion = (v: number) => {
            const b = Buffer.from(good);
            b.writeUInt16BE(v, 0);
            return b;
        };
        const cases: [string, Uint8Array | string][] = [
            ["39 bytes", good.subarray(0, 39)],
            ["41 bytes", Buffer.concat([good, Buffer.of(0)])],
            ["version 0", withVersion(0)],
            ["version 2", withVersion(2)],
            ["an empty array", new Uint8Array()],
            ["an empty string", ""],
        ];
        for (const [name, input] of cases) {
            it(name, () => {
                expect(() => decodeRuntimeConfig(input)).to.throw(SettlementRuntimeConfigError);
            });
        }
    });

    describe("encodeRuntimeConfig throws RangeError for", () => {
        const cases: [string, Partial<RuntimeConfig>][] = [
            ["maxCallPayload 2^32", { maxCallPayload: 2 ** 32 }],
            ["maxInputGas 2^64", { maxInputGas: 1n << 64n }],
            ["maxEventsPerExecution 65536", { maxEventsPerExecution: 65536 }],
            ["maxTopicsPerEvent 256", { maxTopicsPerEvent: 256 }],
            ["storageFees 256", { storageFees: 256 }],
            ["a negative number", { maxReturnData: -1 }],
            ["a fractional number", { maxChunkedPayload: 1.5 }],
        ];
        for (const [name, patch] of cases) {
            it(name, () => {
                expect(() => encodeRuntimeConfig({ ...config, ...patch })).to.throw(RangeError);
            });
        }
    });
});
