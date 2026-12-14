import { expect } from "chai";
import { Buffer } from "buffer";
import { HtlcInfo } from "../../src/model/embedded/htlc.js";
import {
    FusionEntry,
    FusionEntryList,
    GetRequiredPowParam,
    PlasmaInfo
} from "../../src/model/embedded/plasma.js";
import { Token } from "../../src/model/nom/token.js";
import { Address } from "../../src/model/primitives/index.js";

const ADDRESS = "z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f";
const OTHER_ADDRESS = "z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp";
const TOKEN_STANDARD = "zts1znnxxxxxxxxxxxxx9z4ulx";

const htlcJson = (overrides: Record<string, any> = {}): Record<string, any> => ({
    id: "a".repeat(64),
    timeLocked: ADDRESS,
    hashLocked: OTHER_ADDRESS,
    tokenStandard: TOKEN_STANDARD,
    amount: "1000",
    expirationTime: 100,
    hashType: 0,
    keyMaxSize: 32,
    hashLock: Buffer.alloc(32, 1).toString("base64"),
    ...overrides
});

const plasmaInfoJson = (o: Record<string, any> = {}) => ({
    currentPlasma: 1, maxPlasma: 2, qsrAmount: "10", ...o
});

const fusionEntryJson = (o: Record<string, any> = {}) => ({
    qsrAmount: "10",
    beneficiary: ADDRESS,
    expirationHeight: 5,
    id: "b".repeat(64),
    isRevocable: true,
    ...o
});

const fusionEntryListJson = (o: Record<string, any> = {}) => ({
    qsrAmount: "10", count: 1, list: [fusionEntryJson()], ...o
});

const tokenJson = (o: Record<string, any> = {}) => ({
    name: "Zenon",
    symbol: "ZNN",
    domain: "zenon",
    totalSupply: "1000000",
    decimals: 8,
    owner: OTHER_ADDRESS,
    tokenStandard: TOKEN_STANDARD,
    maxSupply: "100000000",
    isBurnable: true,
    isMintable: true,
    isUtility: true,
    ...o
});

// Runs fn with Buffer.from recording every argument it receives.
const withBufferSpy = (fn: () => void): unknown[] => {
    const seen: unknown[] = [];
    const original = Buffer.from;
    (Buffer as any).from = function (...args: unknown[]) {
        seen.push(args[0]);
        return (original as any).apply(this, args);
    };
    try {
        fn();
    } finally {
        (Buffer as any).from = original;
    }
    return seen;
};

describe("HtlcInfo.fromJson hash lock", () => {
    it("decodes a hash lock of up to 32 bytes", () => {
        const lock = Buffer.alloc(32, 5);
        const info = HtlcInfo.fromJson(htlcJson({ hashLock: lock.toString("base64") }));
        expect(Buffer.from(info.hashLock).equals(lock)).to.equal(true);
        expect(HtlcInfo.fromJson(htlcJson({ hashLock: "" })).hashLock.length).to.equal(0);
        expect(() => HtlcInfo.fromJson(htlcJson({ hashLock: Buffer.alloc(33).toString("base64") })))
            .to.throw(RangeError);
    });

    it("refuses a hostile hash lock without handing it to Buffer.from", () => {
        const hostile: unknown[] = [12345, true, [1, 2, 3], { length: 1e9 }, null];
        for (const value of hostile) {
            const seen = withBufferSpy(() => {
                expect(() => HtlcInfo.fromJson(htlcJson({ hashLock: value }))).to.throw(TypeError);
            });
            expect(seen.includes(value), String(JSON.stringify(value))).to.equal(false);
        }
        const huge = "A".repeat(5_000_000);
        const seen = withBufferSpy(() => {
            expect(() => HtlcInfo.fromJson(htlcJson({ hashLock: huge }))).to.throw(RangeError);
        });
        expect(seen.includes(huge)).to.equal(false);
    });
});

describe("amount fields of the htlc, plasma and token decoders", () => {
    const rows: Array<[string, string, (o: Record<string, any>) => any, (r: any) => bigint]> = [
        ["HtlcInfo amount", "amount", (o) => HtlcInfo.fromJson(htlcJson(o)), (r) => r.amount],
        ["PlasmaInfo qsrAmount", "qsrAmount", (o) => PlasmaInfo.fromJson(plasmaInfoJson(o)), (r) => r.qsrAmount],
        ["FusionEntryList qsrAmount", "qsrAmount", (o) => FusionEntryList.fromJson(fusionEntryListJson(o)), (r) => r.qsrAmount],
        ["FusionEntry qsrAmount", "qsrAmount", (o) => FusionEntry.fromJson(fusionEntryJson(o)), (r) => r.qsrAmount],
        ["Token totalSupply", "totalSupply", (o) => Token.fromJson(tokenJson(o)), (r) => r.totalSupply],
        ["Token maxSupply", "maxSupply", (o) => Token.fromJson(tokenJson(o)), (r) => r.maxSupply]
    ];

    for (const [name, field, decode, read] of rows) {
        it(`${name} accepts 77 digits and refuses 78 or a non-numeric value`, () => {
            expect(read(decode({ [field]: "9".repeat(77) }))).to.equal(BigInt("9".repeat(77)));
            expect(read(decode({ [field]: 42 }))).to.equal(42n);
            expect(() => decode({ [field]: "9".repeat(78) })).to.throw(RangeError);
            for (const value of [{ toString: () => "1" }, ["1"], true, null, undefined]) {
                expect(() => decode({ [field]: value }), String(value)).to.throw(TypeError);
            }
            let calls = 0;
            const spy = { toString: () => { calls++; return "1"; } };
            expect(() => decode({ [field]: spy })).to.throw(TypeError);
            expect(calls).to.equal(0);
        });
    }

    it("refuses a whole fusion list when one entry has a bad qsrAmount", () => {
        const list = [fusionEntryJson(), fusionEntryJson({ qsrAmount: "9".repeat(78) })];
        expect(() => FusionEntryList.fromJson(fusionEntryListJson({ list }))).to.throw(RangeError);
    });
});

describe("GetRequiredPowParam.fromJson data", () => {
    it("decodes data as base64 up to 16 384 bytes", () => {
        const param = new GetRequiredPowParam(Address.parse(ADDRESS), 2, Address.parse(OTHER_ADDRESS),
            Buffer.from("cafe", "hex"));
        const decoded = GetRequiredPowParam.fromJson(param.toJson());
        expect(decoded.data!.equals(Buffer.from("cafe", "hex"))).to.equal(true);

        const base = { address: ADDRESS, blockType: 2, toAddress: OTHER_ADDRESS };
        const max = Buffer.alloc(16384, 3);
        expect(GetRequiredPowParam.fromJson({ ...base, data: max.toString("base64") }).data!.equals(max))
            .to.equal(true);
        expect(() => GetRequiredPowParam.fromJson({ ...base, data: Buffer.alloc(16385).toString("base64") }))
            .to.throw(RangeError);
        expect(() => GetRequiredPowParam.fromJson({ ...base, data: { length: 1e9 } })).to.throw(TypeError);
        expect(GetRequiredPowParam.fromJson(base).data).to.equal(undefined);
    });
});
