import { expect } from "chai";
import { Buffer } from "buffer";
import { readFileSync } from "fs";
import { HtlcInfo } from "../../src/model/embedded/htlc.js";
import {
    FusionEntry,
    FusionEntryList,
    GetRequiredPowParam,
    PlasmaInfo
} from "../../src/model/embedded/plasma.js";
import { Token } from "../../src/model/nom/token.js";
import { AccountBlock, AccountBlockTemplate } from "../../src/model/nom/index.js";
import { Address } from "../../src/model/primitives/index.js";
import { verifyAccountBlockSignature } from "../../src/utilities/accountBlockSigning.js";

const ADDRESS = "z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f";
const OTHER_ADDRESS = "z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp";
const TOKEN_STANDARD = "zts1znnxxxxxxxxxxxxx9z4ulx";

const htlcJson = (o: Record<string, any> = {}): Record<string, any> => ({
    id: "a".repeat(64),
    timeLocked: ADDRESS,
    hashLocked: OTHER_ADDRESS,
    tokenStandard: TOKEN_STANDARD,
    amount: "1000",
    expirationTime: 100,
    hashType: 0,
    keyMaxSize: 32,
    hashLock: Buffer.alloc(32, 1).toString("base64"),
    ...o
});
const plasmaJson = (o: Record<string, any> = {}) => ({ currentPlasma: 1, maxPlasma: 2, qsrAmount: "10", ...o });
const entryJson = (o: Record<string, any> = {}) => ({
    qsrAmount: "10", beneficiary: ADDRESS, expirationHeight: 5, id: "b".repeat(64), isRevocable: true, ...o
});
const listJson = (o: Record<string, any> = {}) => ({ qsrAmount: "10", count: 1, list: [entryJson()], ...o });
const tokenJson = (o: Record<string, any> = {}) => ({
    name: "Zenon", symbol: "ZNN", domain: "zenon", totalSupply: "1", decimals: 8, owner: OTHER_ADDRESS,
    tokenStandard: TOKEN_STANDARD, maxSupply: "2", isBurnable: true, isMintable: true, isUtility: true, ...o
});

// Runs fn recording every argument handed to Buffer.from and BigInt.
const withSpies = (fn: () => void): { buffer: unknown[]; bigint: unknown[] } => {
    const buffer: unknown[] = [];
    const bigint: unknown[] = [];
    const originalFrom = Buffer.from;
    const originalBigInt = globalThis.BigInt;
    (Buffer as any).from = function (...args: unknown[]) {
        buffer.push(args[0]);
        return (originalFrom as any).apply(this, args);
    };
    const spy: any = function (value: unknown) {
        bigint.push(value);
        return originalBigInt(value as any);
    };
    spy.asUintN = originalBigInt.asUintN;
    spy.asIntN = originalBigInt.asIntN;
    spy.prototype = originalBigInt.prototype;
    (globalThis as any).BigInt = spy;
    try {
        fn();
    } finally {
        (Buffer as any).from = originalFrom;
        (globalThis as any).BigInt = originalBigInt;
    }
    return { buffer, bigint };
};

const amountSites: Array<[string, string, (o: Record<string, any>) => unknown]> = [
    ["HtlcInfo amount", "amount", (o) => HtlcInfo.fromJson(htlcJson(o))],
    ["PlasmaInfo qsrAmount", "qsrAmount", (o) => PlasmaInfo.fromJson(plasmaJson(o))],
    ["FusionEntryList qsrAmount", "qsrAmount", (o) => FusionEntryList.fromJson(listJson(o))],
    ["FusionEntry qsrAmount", "qsrAmount", (o) => FusionEntry.fromJson(entryJson(o))],
    ["Token totalSupply", "totalSupply", (o) => Token.fromJson(tokenJson(o))],
    ["Token maxSupply", "maxSupply", (o) => Token.fromJson(tokenJson(o))]
];

describe("amount decoders never hand hostile input to BigInt", () => {
    for (const [name, field, decode] of amountSites) {
        it(`${name} refuses non-strings, oversized and huge numeric strings before BigInt`, () => {
            const nonStrings: unknown[] = [{ length: 1e9 }, ["1"], true, null, undefined, Symbol.iterator];
            for (const value of nonStrings) {
                const seen = withSpies(() => {
                    expect(() => decode({ [field]: value })).to.throw(TypeError);
                });
                // A sibling field parses its valid "1" or "2".
                expect(seen.bigint.filter((v) => v !== "1" && v !== "2"), String(value)).to.have.length(0);
            }
            for (const huge of ["9".repeat(78), "9".repeat(5_000_000), "0x" + "f".repeat(100_000), "-" + "1".repeat(500)]) {
                const seen = withSpies(() => {
                    expect(() => decode({ [field]: huge })).to.throw(RangeError);
                });
                expect(seen.bigint.filter((v) => v !== "1" && v !== "2")).to.have.length(0);
            }
        });
    }
});

describe("data and hash lock decoders never hand hostile input to Buffer.from", () => {
    it("GetRequiredPowParam refuses non-strings and oversized strings before Buffer.from", () => {
        const base = { address: ADDRESS, blockType: 2, toAddress: OTHER_ADDRESS };
        for (const value of [12345, true, [1, 2], { length: 1e9 }]) {
            const seen = withSpies(() => {
                expect(() => GetRequiredPowParam.fromJson({ ...base, data: value })).to.throw(TypeError);
            });
            expect(seen.buffer.includes(value), JSON.stringify(value)).to.equal(false);
        }
        const huge = "A".repeat(5_000_000);
        const seen = withSpies(() => {
            expect(() => GetRequiredPowParam.fromJson({ ...base, data: huge })).to.throw(RangeError);
        });
        expect(seen.buffer.includes(huge)).to.equal(false);
    });

    it("HtlcInfo refuses a string just above the character bound before Buffer.from", () => {
        const long = "A".repeat(48);
        const seen = withSpies(() => {
            expect(() => HtlcInfo.fromJson(htlcJson({ hashLock: long }))).to.throw(RangeError);
        });
        expect(seen.buffer.includes(long)).to.equal(false);
    });

    it("AccountBlock refuses a non-string key and a 5 000 000 character signature before Buffer.from", () => {
        const fixture = JSON.parse(readFileSync(new URL("../fixtures/go-account-block-rpc.json", import.meta.url), "utf8")).block;
        const huge = "A".repeat(5_000_000);
        for (const decode of [AccountBlock.fromJson, AccountBlockTemplate.fromJson]) {
            const seen = withSpies(() => {
                expect(() => decode({ ...fixture, signature: huge })).to.throw(RangeError);
                expect(() => decode({ ...fixture, publicKey: { length: 1e9 } })).to.throw(TypeError);
            });
            expect(seen.buffer.includes(huge)).to.equal(false);
        }
    });
});

describe("account block recorded from go-zenon", () => {
    const fixture = JSON.parse(readFileSync(new URL("../fixtures/go-account-block-rpc.json", import.meta.url), "utf8")).block;
    const key = Buffer.from("GYyn77OXTL31zPbDBCe/eKir+VCF3hv+LxiOUF3XcJY=", "base64");
    const sig = Buffer.from(
        "130sas2Jlmu5AC5SsvJ3I0m31WtvzTKmB3DfoAROQ7kuvx/Hd/g+eZn5rSW5+o5jxV5BJtq1vITs/3lCieGaAw==", "base64");

    for (const [name, decode] of [
        ["AccountBlock", AccountBlock.fromJson],
        ["AccountBlockTemplate", AccountBlockTemplate.fromJson]
    ] as const) {
        it(`${name}.fromJson decodes the signer key and signature bytes`, () => {
            const block = decode(fixture);
            expect(block.publicKey.length).to.equal(32);
            expect(block.signature.length).to.equal(64);
            expect(block.publicKey.equals(key)).to.equal(true);
            expect(block.signature.equals(sig)).to.equal(true);
            expect(Address.fromPublicKey(block.publicKey).toString()).to.equal(fixture.address);
            expect(block.toJson().publicKey).to.equal(fixture.publicKey);
            expect(block.toJson().signature).to.equal(fixture.signature);
        });
    }

    it("the decoded signature verifies over the block hash", () => {
        const block = AccountBlock.fromJson(fixture);
        expect(verifyAccountBlockSignature(block)).to.equal(true);
    });

    it("decodes the paired block's key to its own address", () => {
        const paired = AccountBlock.fromJson(fixture).pairedAccountBlock!;
        expect(Address.fromPublicKey(paired.publicKey).toString()).to.equal(fixture.pairedAccountBlock.address);
    });
});

describe("GetRequiredPowParam data round trip", () => {
    it("decodes the base64 that go-zenon serves for a []byte and re-encodes it unchanged", () => {
        const wire = Buffer.from("deadbeef0102", "hex").toString("base64");
        const param = GetRequiredPowParam.fromJson({ address: ADDRESS, blockType: 2, toAddress: OTHER_ADDRESS, data: wire });
        expect(param.data!.toString("hex")).to.equal("deadbeef0102");
        expect(param.toJson().data).to.equal(wire);
    });
});
