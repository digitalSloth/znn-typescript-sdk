import { expect } from "chai";
import { Buffer } from "buffer";
import { KeyPair } from "../../src/wallet/index.js";
import { Address } from "../../src/model/primitives/index.js";
import { AccountBlock, AccountBlockTemplate } from "../../src/model/nom/index.js";

const ADDRESS = "z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f";
const OTHER_ADDRESS = "z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp";
const TOKEN_STANDARD = "zts1znnxxxxxxxxxxxxx9z4ulx";

const TOKEN_JSON = {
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
    isUtility: true
};

const makeJson = (overrides: Record<string, any> = {}): Record<string, any> => ({
    version: 1,
    chainIdentifier: 1,
    blockType: 2,
    hash: "a".repeat(64),
    previousHash: "b".repeat(64),
    height: 10,
    momentumAcknowledged: { hash: "c".repeat(64), height: 9 },
    address: ADDRESS,
    toAddress: OTHER_ADDRESS,
    amount: "1000",
    tokenStandard: TOKEN_STANDARD,
    fromBlockHash: "d".repeat(64),
    data: "",
    fusedPlasma: 0,
    difficulty: 0,
    nonce: "nonce",
    publicKey: "publicKey",
    signature: "signature",
    token: TOKEN_JSON,
    descendantBlocks: [],
    basePlasma: 100,
    usedPlasma: 10,
    changesHash: "e".repeat(64),
    ...overrides
});

const nested = (key: "descendantBlocks" | "pairedAccountBlock", levels: number): Record<string, any> => {
    let block = makeJson();
    for (let i = 0; i < levels; i++) {
        block = makeJson({ [key]: key === "descendantBlocks" ? [block] : block });
    }
    return block;
};

describe("AccountBlock.fromJson bounds", () => {
    it("decodes a reply whose data, keys and amount are within go-zenon's bounds", () => {
        const data = Buffer.alloc(16384, 7);
        const json = nested("descendantBlocks", 100);
        Object.assign(json, {
            data: data.toString("base64"),
            publicKey: Buffer.alloc(128, 7).toString("base64"),
            signature: Buffer.alloc(128, 8).toString("base64"),
            amount: "9".repeat(77)
        });
        const block = AccountBlock.fromJson(json);
        expect(block.data.equals(data)).to.equal(true);
        expect(block.publicKey.equals(Buffer.alloc(128, 7))).to.equal(true);
        expect(block.signature.equals(Buffer.alloc(128, 8))).to.equal(true);
        expect(block.amount).to.equal(BigInt("9".repeat(77)));
        let depth = 0;
        for (let b = block; b.descendantBlocks.length > 0; b = b.descendantBlocks[0]) {
            depth++;
        }
        expect(depth).to.equal(100);
    });

    it("refuses a non-string byte field before allocating", () => {
        for (const field of ["data", "publicKey", "signature"]) {
            const started = Date.now();
            expect(() => AccountBlock.fromJson(makeJson({ [field]: { length: 1e9 } })), field)
                .to.throw(TypeError);
            expect(Date.now() - started).to.be.lessThan(2000);
        }
    });

    it("refuses data above 16 384 bytes, keys and signatures above 128 decoded bytes and amounts above 77 digits", () => {
        const tooMuchData = Buffer.alloc(16385).toString("base64");
        expect(() => AccountBlock.fromJson(makeJson({ data: tooMuchData }))).to.throw(RangeError);
        expect(() => AccountBlock.fromJson(makeJson({ publicKey: "k".repeat(173) }))).to.throw(RangeError);
        expect(() => AccountBlock.fromJson(makeJson({ signature: "s".repeat(173) }))).to.throw(RangeError);
        expect(() => AccountBlock.fromJson(makeJson({ publicKey: "k".repeat(172) }))).to.throw(RangeError);
        expect(() => AccountBlock.fromJson(makeJson({ signature: "s".repeat(172) }))).to.throw(RangeError);
        expect(() => AccountBlock.fromJson(makeJson({ amount: "9".repeat(78) }))).to.throw(RangeError);
    });

    it("refuses descendants or paired blocks nested past 100 levels", () => {
        expect(() => AccountBlock.fromJson(nested("descendantBlocks", 101))).to.throw(RangeError);
        expect(() => AccountBlock.fromJson(nested("pairedAccountBlock", 101))).to.throw(RangeError);
        expect(() => AccountBlock.fromJson(nested("pairedAccountBlock", 100))).to.not.throw();
        expect(() => AccountBlock.fromJson(makeJson({ descendantBlocks: [null] }))).to.throw(TypeError);
        expect(() => AccountBlock.fromJson(makeJson({ descendantBlocks: {} }))).to.throw(TypeError);
    });

    it("refuses a token supply above 77 digits", () => {
        const long = "9".repeat(78);
        expect(() => AccountBlock.fromJson(makeJson({ token: { ...TOKEN_JSON, totalSupply: long } })))
            .to.throw(RangeError);
        expect(() => AccountBlock.fromJson(makeJson({ token: { ...TOKEN_JSON, maxSupply: long } })))
            .to.throw(RangeError);
    });

    it("AccountBlockTemplate.fromJson bounds data, keys and amount the same way", () => {
        const template = (overrides: Record<string, any>) => AccountBlockTemplate.fromJson(makeJson(overrides));
        expect(() => template({ data: { length: 1e9 } })).to.throw(TypeError);
        expect(() => template({ data: Buffer.alloc(16385).toString("base64") })).to.throw(RangeError);
        expect(() => template({ publicKey: "k".repeat(173) })).to.throw(RangeError);
        expect(() => template({ signature: { length: 1e9 } })).to.throw(TypeError);
        expect(() => template({ amount: "9".repeat(78) })).to.throw(RangeError);
    });

    it("decodes publicKey and signature as base64, the encoding go-zenon serves", () => {
        const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 9));
        const sig = keyPair.sign(Buffer.alloc(32, 1));
        const json = makeJson({
            publicKey: Buffer.from(keyPair.publicKey).toString("base64"),
            signature: Buffer.from(sig).toString("base64")
        });
        for (const decode of [AccountBlock.fromJson, AccountBlockTemplate.fromJson]) {
            const block = decode(json);
            expect(block.publicKey.equals(keyPair.publicKey)).to.equal(true);
            expect(block.signature.equals(sig)).to.equal(true);
            expect(Address.fromPublicKey(block.publicKey).toString()).to.equal(keyPair.address.toString());
        }
        const block = AccountBlock.fromJson(json);
        const again = AccountBlock.fromJson(block.toJson());
        expect(again.publicKey.equals(keyPair.publicKey)).to.equal(true);
        expect(again.signature.equals(sig)).to.equal(true);
    });
});
