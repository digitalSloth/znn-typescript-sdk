import { expect } from "chai";
import { Buffer } from "buffer";
import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import { getTxHash } from "../../src/utilities/block.js";
import {
    computeAccountBlockHash,
    computeAccountBlockHashBytes,
    normalizeAccountBlockAmount
} from "../../src/utilities/accountBlockHash.js";
import { ZnnAccountBlockException } from "../../src/utilities/errors.js";
import { AccountBlock, AccountBlockTemplate, AccountBlockTemplateOptions } from "../../src/model/nom/accountBlock.js";
import { Address, Hash, HashHeight, TokenStandard, ZNN_ZTS } from "../../src/model/primitives/index.js";

const MAINNET = JSON.parse(
    readFileSync(new URL("../fixtures/mainnet-account-blocks.json", import.meta.url), "utf8")
);

// A template with every preimage field set to a non-default value.
const makeTemplate = (overrides: Record<string, unknown> = {}) => new AccountBlockTemplate({
    version: 1,
    chainIdentifier: 1,
    blockType: 2,
    previousHash: Hash.parse("11".repeat(32)),
    height: 7,
    momentumAcknowledged: new HashHeight(Hash.parse("22".repeat(32)), 12345),
    address: Address.parse("z1qqjnwjjpnue8xmmpanz6csze6tcmtzzdtfsww7"),
    toAddress: Address.parse("z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp"),
    amount: 123456789n,
    tokenStandard: ZNN_ZTS,
    fromBlockHash: Hash.parse("33".repeat(32)),
    data: Buffer.from("hello zenon", "utf8"),
    fusedPlasma: 21000,
    difficulty: 31500,
    nonce: "0102030405060708",
    ...overrides
} as AccountBlockTemplateOptions);

// getTxHash output for makeTemplate(), recorded before the serializer moved
// to its own module. Guards the moved code against any byte change.
const LEGACY_VECTOR = "c280f15d91b7562e78b86242a703d73a444471791fb85b7461f539ebce9ee599";

describe("Account block hash", () => {
    describe("pinned vectors", () => {
        it("getTxHash reproduces the legacy regression vector", () => {
            expect(getTxHash(makeTemplate()).toString()).to.equal(LEGACY_VECTOR);
        });

        for (const block of MAINNET.blocks) {
            it(`getTxHash reproduces mainnet block ${block.hash.slice(0, 12)} (type ${block.blockType})`, () => {
                const template = AccountBlockTemplate.fromJson(block);
                expect(getTxHash(template).toString()).to.equal(block.hash);
            });
        }
    });

    describe("computeAccountBlockHash", () => {
        it("agrees with getTxHash on well-formed input", () => {
            const template = makeTemplate();
            expect(computeAccountBlockHash(template).toString()).to.equal(getTxHash(template).toString());
            expect(Buffer.from(computeAccountBlockHashBytes(template)).toString("hex")).to.equal(LEGACY_VECTOR);
        });

        it("reproduces every mainnet block hash", () => {
            for (const block of MAINNET.blocks) {
                expect(computeAccountBlockHash(AccountBlockTemplate.fromJson(block)).toString()).to.equal(block.hash);
            }
        });

        it("reproduces mainnet contract receives with zero, one and two descendant blocks", () => {
            const counts = MAINNET.contractBlocks.map((json: { descendantBlocks: unknown[] }) => json.descendantBlocks.length);
            expect(counts).to.deep.equal([0, 1, 2]);
            for (const json of MAINNET.contractBlocks) {
                const block = AccountBlock.fromJson(json);
                expect(computeAccountBlockHash(block).toString()).to.equal(json.hash);
                for (const descendant of block.descendantBlocks) {
                    expect(computeAccountBlockHash(descendant).toString()).to.equal(descendant.hash.toString());
                }
            }
        });

        it("hashes the descendants in order", () => {
            const block = AccountBlock.fromJson(MAINNET.contractBlocks[2]);
            const expected = computeAccountBlockHash(block).toString();
            block.descendantBlocks.reverse();
            expect(computeAccountBlockHash(block).toString()).to.not.equal(expected);
        });

        it("hashes a missing descendant list the same as an empty one", () => {
            const template = makeTemplate();
            expect(computeAccountBlockHash(Object.assign(makeTemplate(), { descendantBlocks: [] })).toString())
                .to.equal(computeAccountBlockHash(template).toString());
        });

        it("returns a detached copy of the hash bytes", () => {
            const template = makeTemplate();
            const first = computeAccountBlockHashBytes(template);
            expect(first).to.be.instanceOf(Uint8Array);
            expect(first.length).to.equal(32);
            first.fill(0);
            expect(Buffer.from(computeAccountBlockHashBytes(template)).toString("hex")).to.equal(LEGACY_VECTOR);
        });

        it("hashes an empty nonce the same as the zero-PoW nonce", () => {
            const zero = computeAccountBlockHash(makeTemplate({ nonce: "0000000000000000" })).toString();
            expect(computeAccountBlockHash(makeTemplate({ nonce: "" })).toString()).to.equal(zero);
        });
    });

    describe("input validation", () => {
        const expectInvalidBlock = (template: AccountBlockTemplate) => {
            let caught: unknown;
            try {
                computeAccountBlockHashBytes(template);
            } catch (error) {
                caught = error;
            }
            expect(caught).to.be.instanceOf(ZnnAccountBlockException);
            expect((caught as ZnnAccountBlockException).code).to.equal("INVALID_TEMPLATE");
            expect((caught as ZnnAccountBlockException).stage).to.equal("hash");
        };
        const expectInvalid = (overrides: Record<string, unknown>) => expectInvalidBlock(makeTemplate(overrides));

        for (const field of ["version", "chainIdentifier", "blockType", "height", "fusedPlasma", "difficulty"]) {
            it(`rejects a negative, fractional or unsafe ${field}`, () => {
                expectInvalid({ [field]: -1 });
                expectInvalid({ [field]: 1.5 });
                expectInvalid({ [field]: 2 ** 53 });
            });
        }

        it("rejects an invalid momentumAcknowledged height", () => {
            expectInvalid({ momentumAcknowledged: new HashHeight(Hash.parse("22".repeat(32)), -1) });
        });

        it("rejects hashes whose core is not 32 bytes", () => {
            const shortHash = new Hash(Buffer.alloc(31));
            expectInvalid({ previousHash: shortHash });
            expectInvalid({ fromBlockHash: shortHash });
            expectInvalid({ momentumAcknowledged: new HashHeight(shortHash, 1) });
        });

        it("rejects addresses and token standards with the wrong core size", () => {
            expectInvalid({ address: new Address("z", Buffer.alloc(3)) });
            expectInvalid({ toAddress: new Address("z", Buffer.alloc(21)) });
            expectInvalid({ tokenStandard: new TokenStandard(Buffer.alloc(3)) });
        });

        it("rejects plain objects in place of hash primitives", () => {
            expectInvalid({ previousHash: { core: Buffer.alloc(32) } });
            expectInvalid({ momentumAcknowledged: { hash: Hash.parse("22".repeat(32)), height: 1 } });
        });

        it("rejects malformed descendant blocks", () => {
            // Set after construction: the template constructor drops the field.
            const withDescendants = (descendantBlocks: unknown) =>
                Object.assign(makeTemplate(), { descendantBlocks }) as AccountBlockTemplate;
            expectInvalidBlock(withDescendants("not a list"));
            expectInvalidBlock(withDescendants([{ hash: new Hash(Buffer.alloc(31)) }]));
            expectInvalidBlock(withDescendants([{ hash: { core: Buffer.alloc(32) } }]));
            expectInvalidBlock(withDescendants([null]));
        });

        it("rejects data that is not a Buffer", () => {
            expectInvalid({ data: "hello" });
        });

        it("rejects malformed nonces", () => {
            expectInvalid({ nonce: "zz" });
            expectInvalid({ nonce: "abc" });
            expectInvalid({ nonce: "00".repeat(9) });
        });

        it("rejects out-of-domain amounts", () => {
            for (const amount of [2 ** 256, -1, 1.5, "1.5e21", "-1", "", 2n ** 256n, -1n]) {
                expectInvalid({ amount });
            }
        });
    });

    describe("amount parity", () => {
        const accepted: Array<bigint | number | string> = [
            "0x5f5e100",
            1.5e17,
            9007199254740994,
            2 ** 60,
            1e21,
            2n ** 256n - 1n,
            "115792089237316195423570985008687907853269984665640564039457584007913129639935"
        ];

        for (const amount of accepted) {
            it(`hashes ${typeof amount} ${String(amount)} identically to getTxHash`, () => {
                const template = makeTemplate({ amount });
                expect(computeAccountBlockHash(template).toString()).to.equal(getTxHash(template).toString());
            });
        }

        for (const amount of [1.5e17, 9007199254740994, 2 ** 60, 1e21]) {
            it(`hashes number ${amount} identically to BigInt(${amount})`, () => {
                const asNumber = computeAccountBlockHash(makeTemplate({ amount })).toString();
                const asBigInt = computeAccountBlockHash(makeTemplate({ amount: BigInt(amount) })).toString();
                expect(asNumber).to.equal(asBigInt);
            });
        }

        it("normalizes accepted amounts to bigint under the caller's stage", () => {
            expect(normalizeAccountBlockAmount("0x10", "input")).to.equal(16n);
            expect(normalizeAccountBlockAmount(2 ** 60, "input")).to.equal(1152921504606846976n);
            try {
                normalizeAccountBlockAmount(-1, "input");
                expect.fail("expected a throw");
            } catch (error) {
                expect((error as ZnnAccountBlockException).stage).to.equal("input");
            }
        });
    });

    describe("dependency footprint", () => {
        const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../src");

        // Follows value imports and re-exports, skipping `import type`.
        const reachable = (entry: string): Set<string> => {
            const seen = new Set<string>();
            const visit = (file: string) => {
                if (seen.has(file)) return;
                seen.add(file);
                const source = readFileSync(file, "utf8");
                const pattern = /^(?:import|export)\s+(?!type\b)[^;]*?from\s+"(\.[^"]+)"/gms;
                for (const match of source.matchAll(pattern)) {
                    visit(resolve(dirname(file), match[1].replace(/\.js$/, ".ts")));
                }
            };
            visit(entry);
            return seen;
        };

        it("detects the zenon.ts dependency of block.ts", () => {
            const files = [...reachable(resolve(srcRoot, "utilities/block.ts"))];
            expect(files).to.include(resolve(srcRoot, "zenon.ts"));
        });

        it("has no value dependency on zenon.ts or the PoW module", () => {
            const files = [...reachable(resolve(srcRoot, "utilities/accountBlockHash.ts"))]
                .map((file) => file.slice(srcRoot.length + 1));
            expect(files).to.include("utilities/bytes.ts");
            expect(files).to.not.include("zenon.ts");
            expect(files.filter((file) => file.startsWith("pow/"))).to.deep.equal([]);
        });
    });
});
