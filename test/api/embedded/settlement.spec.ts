import { expect } from "chai";
import { readFileSync } from "node:fs";
import { sha3_256 } from "@noble/hashes/sha3";
import { SettlementApi } from "../../../src/api/embedded/settlement.js";
import {
    Address,
    Hash,
    SETTLEMENT_ADDRESS,
    TokenStandard,
    ZNN_ZTS,
} from "../../../src/model/primitives/index.js";
import {
    MaxCallPayload,
    MaxChunkData,
    MaxInputGas,
    MaxOnChainCommitmentSize,
    StorageFees,
    computeStfSpecHash,
    encodeRuntimeConfig,
    settlementChallengeKey,
    settlementParamsHash,
} from "../../../src/settlement/index.js";

const fixture = JSON.parse(
    readFileSync(new URL("../../fixtures/settlement-go.json", import.meta.url), "utf8")
) as {
    calls: { method: string; data: string }[];
    paramsHashes: Record<string, string>;
};

const sha3Hash = (data: Uint8Array) => new Hash(Buffer.from(sha3_256(data)));
const hashOf = (text: string) => sha3Hash(Buffer.from(text));

const ZERO_ADDRESS = Address.parse("z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f");

// The encoding of go-zenon's runtimeConfigA in the fixture dumper.
const runtimeConfig = Buffer.from(encodeRuntimeConfig({
    maxCallPayload: 8192, maxInputGas: 100_000_000n, maxReturnData: 4096, maxExecutionResult: 32768,
    maxStateValueSize: 16384, maxEventsPerExecution: 64, maxEventDataSize: 1024, maxTopicsPerEvent: 4,
    maxOutboxPerExecution: 32, maxChunkedPayload: 262144, storageFees: StorageFees.SETTLEMENT_QUOTA,
}));

const hashA = hashOf("a");
const hashB = hashOf("b");
const bytesA = Uint8Array.of(0x01, 0x02, 0x03, 0xff);
const big1 = 123456789n * 1_000_000_000_000n;
const big2 = 42n;

const goData = (method: string): string => {
    const call = fixture.calls.find((c) => c.method === method);
    if (!call) throw new Error(`no fixture for ${method}`);
    return call.data;
};

const dataOf = (block: { data: Buffer | Uint8Array }) => Buffer.from(block.data).toString("hex");

describe("SettlementApi block builders", () => {
    const api = new SettlementApi();

    describe("calldata matches go-zenon ABISettlement.PackMethod", () => {
        const cases: [string, () => { data: Buffer | Uint8Array }][] = [
            ["Update", () => api.update()],
            ["CollectReward", () => api.collectReward()],
            ["ReleaseWithdrawals", () => api.releaseWithdrawals(7)],
            ["RegisterExecutor", () => api.registerExecutor(ZERO_ADDRESS)],
            ["SetPeripheryConfig", () => api.setPeripheryConfig(big1, big2, 60n)],
            ["RegisterDomain", () => api.registerDomain({
                domainId: 3, domainClass: 0, runtimeKind: 0, genesisStateRoot: hashA, runtimeConfig,
                inputSource: 0, execProfile: 2, foreignProfile: 0,
                profileConfig: bytesA, chainBinding: new Uint8Array(),
                proposerPolicy: 0,
                finalityModel: 2, status: 0,
                withdrawalDelay: 100800n, runtimeUpgradeDelay: 201600n,
            })],
            ["SetDomainConfig", () => api.setDomainConfig(3, 100800n, 201600n)],
            ["SetAssetConfig", () => api.setAssetConfig(3, hashB, big1)],
            ["SetApprovedDAModes", () => api.setApprovedDAModes(3, [0])],
            ["Pause", () => api.pause(3, true, 1, false)],
            ["Deposit", () => api.deposit(3, hashA, 500000n, ZNN_ZTS, 1n)],
            ["RelayMessage", () => api.relayMessage(3, 9n, bytesA, bytesA)],
            ["ChunkedInputStart", () => api.chunkedInputStart(3, hashA, 500000n, hashB, 40000n, 3)],
            ["ChunkedInputChunk", () => api.chunkedInputChunk(3, hashB, 2, sha3Hash(bytesA), bytesA)],
            ["ChunkedInputFinalize", () => api.chunkedInputFinalize(3, hashB, 5n)],
            ["CallL2", () => api.callL2(3, hashA, 500000n, bytesA)],
            ["BuyStorage", () => api.buyStorage(3, hashA, 1024n, 5n)],
        ];

        for (const [method, build] of cases) {
            it(method, () => {
                const block = build();
                expect(dataOf(block)).to.equal(goData(method));
            });
        }

        it("has a calldata case for every method go-zenon's dumper writes", () => {
            expect(cases.map(([method]) => method).sort())
                .to.deep.equal(fixture.calls.map((c) => c.method).sort());
        });
    });

    describe("block shape", () => {
        it("targets the Settlement contract", () => {
            const block = api.update();
            expect(block.toAddress.toString()).to.equal(SETTLEMENT_ADDRESS.toString());
        });

        it("attaches the deposited token and amount", () => {
            const zts = TokenStandard.parse("zts1qsrxxxxxxxxxxxxxmrhjll");
            const block = api.deposit(3, hashA, 1n, zts, 99n);
            expect(block.tokenStandard.toString()).to.equal(zts.toString());
            expect(BigInt(block.amount.toString())).to.equal(99n);
        });

        it("attaches the fee as ZNN on finalize and buyStorage", () => {
            for (const block of [
                api.chunkedInputFinalize(3, hashA, 77n),
                api.buyStorage(3, hashA, 1n, 77n),
            ]) {
                expect(block.tokenStandard.toString()).to.equal(ZNN_ZTS.toString());
                expect(BigInt(block.amount.toString())).to.equal(77n);
            }
        });

        it("attaches no value on chunkedInputStart and chunkedInputChunk", () => {
            for (const block of [
                api.chunkedInputStart(3, hashA, 1n, hashB, 1n, 1),
                api.chunkedInputChunk(3, hashA, 0, sha3Hash(bytesA), bytesA),
            ]) {
                expect(BigInt(block.amount.toString())).to.equal(0n);
            }
        });

        it("defaults callL2 to no deposit", () => {
            const block = api.callL2(3, hashA, 1n, bytesA);
            expect(BigInt(block.amount.toString())).to.equal(0n);
        });
    });

    describe("local validation", () => {
        const gasCeiling = 0x7fffffffffffffffn;

        it("accepts a plasmaLimit above MaxInputGas up to the gas bound", () => {
            for (const limit of [MaxInputGas + 1n, gasCeiling - 1n]) {
                expect(() => api.deposit(3, hashA, limit, ZNN_ZTS, 1n)).to.not.throw();
                expect(() => api.callL2(3, hashA, limit, bytesA)).to.not.throw();
            }
        });

        it("rejects a plasmaLimit at the gas bound", () => {
            expect(() => api.deposit(3, hashA, gasCeiling, ZNN_ZTS, 1n)).to.throw();
            expect(() => api.callL2(3, hashA, gasCeiling, bytesA)).to.throw();
            expect(() => api.chunkedInputStart(3, hashA, gasCeiling, hashB, 1n, 1)).to.throw();
        });

        it("rejects a zero deposit amount", () => {
            expect(() => api.deposit(3, hashA, 1n, ZNN_ZTS, 0n)).to.throw();
        });

        it("accepts a callL2 payload up to MaxOnChainCommitmentSize", () => {
            expect(() => api.callL2(3, hashA, 1n, new Uint8Array(MaxCallPayload + 1))).to.not.throw();
            expect(() => api.callL2(3, hashA, 1n, new Uint8Array(MaxOnChainCommitmentSize))).to.not.throw();
            expect(() => api.callL2(3, hashA, 1n, new Uint8Array(MaxOnChainCommitmentSize + 1))).to.throw();
        });

        it("bounds chunkedInputStart totalSize, chunkCount and plasmaLimit", () => {
            expect(() => api.chunkedInputStart(3, hashA, gasCeiling - 1n, hashB, 0xffffffffn, 279621)).to.not.throw();
            expect(() => api.chunkedInputStart(3, hashA, 1n, hashB, 0xffffffffn + 1n, 279621)).to.throw();
            expect(() => api.chunkedInputStart(3, hashA, 1n, hashB, 0n, 0)).to.throw();
            expect(() => api.chunkedInputStart(3, hashA, 1n, hashB, 40000n, 3)).to.not.throw();
            expect(() => api.chunkedInputStart(3, hashA, 1n, hashB, 40000n, 2)).to.throw();
            expect(() => api.chunkedInputStart(3, hashA, 1n, hashB, 40000n, 4)).to.throw();
            expect(() => api.chunkedInputStart(3, hashA, 1n, hashB, BigInt(MaxChunkData), 1)).to.not.throw();
        });

        it("accepts chunk data of MaxChunkData bytes and rejects empty, oversized or mis-hashed data", () => {
            const full = new Uint8Array(MaxChunkData);
            const big = new Uint8Array(MaxChunkData + 1);
            expect(() => api.chunkedInputChunk(3, hashA, 0, sha3Hash(full), full)).to.not.throw();
            expect(() => api.chunkedInputChunk(3, hashA, 0, sha3Hash(big), big)).to.throw();
            expect(() => api.chunkedInputChunk(3, hashA, 0, sha3Hash(new Uint8Array()), new Uint8Array())).to.throw();
            expect(() => api.chunkedInputChunk(3, hashA, 0, hashB, bytesA)).to.throw();
        });

        it("rejects a zero chunkedInputFinalize fee", () => {
            expect(() => api.chunkedInputFinalize(3, hashA, 0n)).to.throw();
        });

        it("rejects zero bytes in buyStorage and an empty DA mode set", () => {
            expect(() => api.buyStorage(3, hashA, 0n, 0n)).to.throw();
            expect(() => api.setApprovedDAModes(3, [])).to.throw();
        });

        it("refuses a DA mode set that is not distinct listed modes", () => {
            expect(() => api.setApprovedDAModes(3, [256])).to.throw("distinct listed DAMode");
            expect(() => api.setApprovedDAModes(3, [1])).to.throw("distinct listed DAMode");
            expect(() => api.setApprovedDAModes(3, [0, 0])).to.throw("distinct listed DAMode");
            expect(() => api.setApprovedDAModes(3, [0])).to.not.throw();
        });
    });
});

const specFields = {
    runtimeKind: 0, genesisStateRoot: hashA, runtimeConfig,
    domainClass: 0, inputSource: 0, execProfile: 2, foreignProfile: 0,
    profileConfig: bytesA, chainBinding: new Uint8Array(),
};

describe("settlement time-challenge hashes", () => {
    const challenged: Record<string, () => Hash> = {
        RegisterDomain: () => settlementParamsHash("RegisterDomain", {
            ...specFields, domainId: 3,
            withdrawalDelay: 100800n, runtimeUpgradeDelay: 201600n,
        }),
        SetDomainConfig: () => settlementParamsHash("SetDomainConfig", {
            domainId: 3, withdrawalDelay: 100800n, runtimeUpgradeDelay: 201600n,
        }),
        SetAssetConfig: () => settlementParamsHash("SetAssetConfig", {
            domainId: 3, assetId: hashB, maxBatchWithdrawal: big1,
        }),
        SetApprovedDAModes: () => settlementParamsHash("SetApprovedDAModes", {
            domainId: 3, modes: Uint8Array.of(0),
        }),
        SetPeripheryConfig: () => settlementParamsHash("SetPeripheryConfig", {
            znnPerByteOfPayload: big1, znnPerByteOfState: big2, fallbackDelay: 60n,
        }),
    };

    it("matches go-zenon for every challenged method", () => {
        for (const [method, build] of Object.entries(challenged)) {
            expect(build().toString(), method).to.equal(fixture.paramsHashes[method]);
        }
    });

    it("has a case for every challenged method go-zenon's dumper writes", () => {
        expect(Object.keys(challenged).sort()).to.deep.equal(Object.keys(fixture.paramsHashes).sort());
    });

    it("builds the challenge key each method is scoped under", () => {
        expect(settlementChallengeKey("SetDomainConfig", {
            domainId: 3, withdrawalDelay: 1n, runtimeUpgradeDelay: 1n,
        })).to.equal("SetDomainConfig/3");
        expect(settlementChallengeKey("SetAssetConfig", {
            domainId: 3, assetId: hashB, maxBatchWithdrawal: 1n,
        })).to.equal(`SetAssetConfig/3/${hashB.toString()}`);
        expect(settlementChallengeKey("SetApprovedDAModes", { domainId: 4, modes: Uint8Array.of(0) }))
            .to.equal("SetApprovedDAModes/4");
        expect(settlementChallengeKey("SetPeripheryConfig", {
            znnPerByteOfPayload: 1n, znnPerByteOfState: 1n, fallbackDelay: 1n,
        })).to.equal("SetPeripheryConfig");
    });
});

describe("computeStfSpecHash", () => {
    const base = computeStfSpecHash(specFields).toString();
    const variants: [string, Partial<typeof specFields>][] = [
        ["runtimeKind", { runtimeKind: 1 }],
        ["genesisStateRoot", { genesisStateRoot: hashB }],
        ["runtimeConfig", { runtimeConfig: Buffer.concat([runtimeConfig, Buffer.of(0)]) }],
        ["domainClass", { domainClass: 1 }],
        ["inputSource", { inputSource: 1 }],
        ["execProfile", { execProfile: 0 }],
        ["foreignProfile", { foreignProfile: 1 }],
        ["profileConfig", { profileConfig: Uint8Array.of(1) }],
        ["chainBinding", { chainBinding: Uint8Array.of(1) }],
    ];

    for (const [field, change] of variants) {
        it(`changes when ${field} changes`, () => {
            expect(computeStfSpecHash({ ...specFields, ...change }).toString()).to.not.equal(base);
        });
    }

    it("orders the fields and prefixes empty byte fields with a zero length", () => {
        const hash = computeStfSpecHash({
            runtimeKind: 1, genesisStateRoot: new Hash(Buffer.alloc(32, 0x11)),
            domainClass: 2, inputSource: 3, execProfile: 4, foreignProfile: 5,
            runtimeConfig: new Uint8Array(), profileConfig: new Uint8Array(), chainBinding: new Uint8Array(),
        });
        const preimage = Buffer.from("01" + "11".repeat(32) + "00000000" + "02030405" + "00000000" + "00000000", "hex");
        expect(hash.toString()).to.equal(Buffer.from(sha3_256(preimage)).toString("hex"));
    });
});

describe("settlementParamsHash rejects out-of-range integers", () => {
    const register = (over: Record<string, unknown>) => () =>
        settlementParamsHash("RegisterDomain", {
            ...specFields, domainId: 3, withdrawalDelay: 100800n, runtimeUpgradeDelay: 201600n, ...over,
        } as any);
    const assetConfig = (maxBatchWithdrawal: bigint) => () =>
        settlementParamsHash("SetAssetConfig", { domainId: 3, assetId: hashB, maxBatchWithdrawal });

    for (const value of [-1, 256, 1.5, NaN]) {
        it(`runtimeKind ${value}`, () => {
            expect(register({ runtimeKind: value })).to.throw(RangeError, "runtimeKind");
        });
    }
    for (const value of [-1, 2 ** 32, 1.5, NaN]) {
        it(`domainId ${value}`, () => {
            expect(register({ domainId: value })).to.throw(RangeError, "domainId");
        });
    }
    for (const value of [-1n, 2n ** 64n]) {
        it(`withdrawalDelay ${value}`, () => {
            expect(register({ withdrawalDelay: value })).to.throw(RangeError, "withdrawalDelay");
        });
    }
    for (const value of [-1n, 2n ** 256n]) {
        it(`maxBatchWithdrawal ${value}`, () => {
            expect(assetConfig(value)).to.throw(RangeError, "maxBatchWithdrawal");
        });
    }

    it("accepts the maximum of each width", () => {
        expect(register({ runtimeKind: 255, domainId: 2 ** 32 - 1, withdrawalDelay: 2n ** 64n - 1n })())
            .to.be.instanceOf(Hash);
        expect(assetConfig(2n ** 256n - 1n)()).to.be.instanceOf(Hash);
    });
});
