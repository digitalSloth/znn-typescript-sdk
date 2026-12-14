import { expect } from "chai";
import { Buffer } from "buffer";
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

const chain = (key: "descendantBlocks" | "pairedAccountBlock", levels: number, bottom: Record<string, any>) => {
    let block = bottom;
    for (let i = 0; i < levels; i++) {
        block = makeJson({ [key]: key === "descendantBlocks" ? [block] : block });
    }
    return block;
};

// A value that records every property read and every key listing.
const probe = (reads: string[]): any => new Proxy({ length: 1e9 }, {
    get(target, prop) {
        reads.push(String(prop));
        return (target as any)[prop];
    },
    ownKeys(target) {
        reads.push("ownKeys");
        return Reflect.ownKeys(target);
    },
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

// Arguments that carry the input: the hostile value itself, or a string
// longer than the base64 form of the largest field.
const carried = (seen: unknown[], hostile: unknown) =>
    seen.filter((v) => v === hostile || (typeof v === "string" && v.length > 21848));

describe("AccountBlock.fromJson with hostile JSON", () => {
    const FIELDS = ["data", "publicKey", "signature"];
    const HOSTILE_VALUES: Array<[string, () => unknown]> = [
        ["a number", () => 12345],
        ["true", () => true],
        ["an array", () => [1, 2, 3]],
        ["an array-like object", () => ({ length: 1e9 })],
    ];

    for (const field of FIELDS) {
        for (const [name, make] of HOSTILE_VALUES) {
            it(`refuses ${name} as ${field} without handing it to Buffer.from`, () => {
                const hostile = make();
                const seen = withBufferSpy(() => {
                    expect(() => AccountBlock.fromJson(makeJson({ [field]: hostile }))).to.throw(TypeError);
                });
                expect(carried(seen, hostile)).to.deep.equal([]);
            });
        }

        it(`does not read a hostile ${field} object`, () => {
            const reads: string[] = [];
            expect(() => AccountBlock.fromJson(makeJson({ [field]: probe(reads) }))).to.throw(TypeError);
            expect(reads).to.deep.equal([]);
        });

        it(`refuses an oversized ${field} string without decoding it`, () => {
            const huge = "A".repeat(5_000_000);
            const seen = withBufferSpy(() => {
                expect(() => AccountBlock.fromJson(makeJson({ [field]: huge }))).to.throw(RangeError);
            });
            expect(seen.includes(huge)).to.equal(false);
        });
    }

    it("refuses hostile byte fields on a nested block", () => {
        for (const field of FIELDS) {
            const bottom = makeJson({ [field]: { length: 1e9 } });
            expect(() => AccountBlock.fromJson(chain("descendantBlocks", 3, bottom)), field).to.throw(TypeError);
            expect(() => AccountBlock.fromJson(chain("pairedAccountBlock", 3, bottom)), field).to.throw(TypeError);
        }
    });

    it("refuses a nested block that is too deep before decoding any field", () => {
        for (const key of ["descendantBlocks", "pairedAccountBlock"] as const) {
            const json = chain(key, 101, makeJson({ data: Buffer.alloc(1024).toString("base64") }));
            const seen = withBufferSpy(() => {
                expect(() => AccountBlock.fromJson(json), key).to.throw(RangeError);
            });
            expect(seen, key).to.deep.equal([]);
        }
    });

    it("refuses a hostile amount or supply at depth before decoding any field", () => {
        const bad = [
            { amount: "9".repeat(78) },
            { amount: { toString: () => "1" } },
            { amount: undefined },
            { token: { ...TOKEN_JSON, totalSupply: "9".repeat(78) } },
            { token: { ...TOKEN_JSON, maxSupply: undefined } },
            { token: [] },
            { token: "token" },
        ];
        for (const override of bad) {
            for (const key of ["descendantBlocks", "pairedAccountBlock"] as const) {
                const json = chain(key, 50, makeJson(override));
                const seen = withBufferSpy(() => {
                    expect(() => AccountBlock.fromJson(json), JSON.stringify(override)).to.throw();
                });
                expect(seen, JSON.stringify(override)).to.deep.equal([]);
            }
        }
    });

    it("refuses a descendantBlocks or pairedAccountBlock of the wrong shape", () => {
        for (const value of ["abc", 7, true, { length: 1e9 }]) {
            expect(() => AccountBlock.fromJson(makeJson({ descendantBlocks: value })), String(value)).to.throw(TypeError);
        }
        for (const value of ["abc", 7, true, [], [makeJson()]]) {
            expect(() => AccountBlock.fromJson(makeJson({ pairedAccountBlock: value })), String(value)).to.throw(TypeError);
        }
        for (const value of [undefined, 7, "x", []]) {
            expect(() => AccountBlock.fromJson(makeJson({ descendantBlocks: [value] }))).to.throw(TypeError);
        }
    });

    it("treats a null, empty or zero key and signature as empty and refuses a missing data field", () => {
        for (const field of ["publicKey", "signature"]) {
            for (const value of [null, undefined, "", 0, false]) {
                const block = AccountBlock.fromJson(makeJson({ [field]: value }));
                expect((block as any)[field].length, `${field} ${String(value)}`).to.equal(0);
            }
        }
        for (const value of [null, ""]) {
            expect(AccountBlock.fromJson(makeJson({ data: value })).data.length).to.equal(0);
        }
        expect(() => AccountBlock.fromJson(makeJson({ data: undefined }))).to.throw(TypeError);
    });

    it("refuses an amount or supply that is not a string or a number", () => {
        const objects = [{ toString: () => "1" }, ["1"], true, null];
        for (const value of objects) {
            expect(() => AccountBlock.fromJson(makeJson({ amount: value })), String(value)).to.throw(TypeError);
            expect(() => AccountBlockTemplate.fromJson(makeJson({ amount: value })), String(value)).to.throw(TypeError);
            expect(() => AccountBlock.fromJson(makeJson({ token: { ...TOKEN_JSON, totalSupply: value } })), String(value))
                .to.throw(TypeError);
            expect(() => AccountBlock.fromJson(makeJson({ token: { ...TOKEN_JSON, maxSupply: value } })), String(value))
                .to.throw(TypeError);
        }
    });

    it("refuses an empty string, zero or false as descendantBlocks", () => {
        for (const value of ["", 0, false]) {
            expect(() => AccountBlock.fromJson(makeJson({ descendantBlocks: value })), String(value)).to.throw(TypeError);
        }
    });

    it("refuses a reply that is not an object", () => {
        for (const value of [null, undefined, "block", 7, [], [makeJson()]]) {
            expect(() => AccountBlock.fromJson(value as any)).to.throw(TypeError);
        }
    });

    it("refuses nesting past 100 levels on a mixed chain", () => {
        let block = makeJson();
        for (let i = 0; i < 101; i++) {
            block = i % 2 === 0
                ? makeJson({ descendantBlocks: [block] })
                : makeJson({ pairedAccountBlock: block });
        }
        expect(() => AccountBlock.fromJson(block)).to.throw(RangeError);
    });

    it("AccountBlockTemplate.fromJson refuses hostile byte fields without handing them to Buffer.from", () => {
        for (const field of FIELDS) {
            for (const [, make] of HOSTILE_VALUES) {
                const hostile = make();
                const seen = withBufferSpy(() => {
                    expect(() => AccountBlockTemplate.fromJson(makeJson({ [field]: hostile })), field).to.throw(TypeError);
                });
                expect(carried(seen, hostile), field).to.deep.equal([]);
            }
            const huge = "A".repeat(5_000_000);
            const seen = withBufferSpy(() => {
                expect(() => AccountBlockTemplate.fromJson(makeJson({ [field]: huge })), field).to.throw(RangeError);
            });
            expect(seen.includes(huge), field).to.equal(false);
        }
    });
});
