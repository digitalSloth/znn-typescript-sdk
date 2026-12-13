import { expect } from "chai";
import { Buffer } from "buffer";
import { prepareUnsigned } from "../../src/utilities/unsignedBlock.js";
import { prepareBlock } from "../../src/utilities/block.js";
import {
    AccountBlockPayerIdentity,
    PreparedUnsignedAccountBlock,
    attachAccountBlockSignature,
    verifyAccountBlockSignature
} from "../../src/utilities/accountBlockSigning.js";
import { ZnnAccountBlockException, ZnnBlockUtilitiesException } from "../../src/utilities/errors.js";
import { ZnnClientException } from "../../src/client/errors.js";
import { Zenon } from "../../src/zenon.js";
import {
    AccountBlockTemplate,
    AccountBlockTemplateOptions,
    BlockTypeEnum
} from "../../src/model/nom/accountBlock.js";
import { Address, EMPTY_HASH, Hash, ZNN_ZTS } from "../../src/model/primitives/index.js";
import { KeyPair } from "../../src/wallet/keyPair.js";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const ADDRESS_B = "z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp";

type ZenonOverrides = {
    ledger?: Record<string, unknown>;
    embedded?: { plasma?: Record<string, unknown> };
};

// Duck-typed Zenon, same shape as the factory in block.spec.ts.
const makeZenon = (overrides: ZenonOverrides = {}) => ({
    ledger: {
        getFrontierAccountBlock: async () => ({ height: 4, hash: Hash.parse(HASH_A) }),
        getFrontierMomentum: async () => ({ hash: Hash.parse(HASH_B), height: 10, nextFusionPrice: 1000 }),
        getAccountBlockByHash: async () => null,
        publishRawTransaction: async (tx: AccountBlockTemplate) => tx,
        ...(overrides.ledger ?? {})
    },
    embedded: {
        plasma: {
            getRequiredPoWForAccountBlock: async () => ({
                requiredDifficulty: 0,
                basePlasma: 7,
                availablePlasma: 7
            }),
            ...(overrides.embedded?.plasma ?? {})
        }
    }
}) as unknown as Zenon;

const POW_PLASMA = {
    getRequiredPoWForAccountBlock: async () => ({
        requiredDifficulty: 1000,
        basePlasma: 21000,
        availablePlasma: 5
    })
};

const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 7));
const payer = () => AccountBlockPayerIdentity.fromPublicKey(keyPair.getPublicKey());

const sendTemplate = (overrides: Partial<AccountBlockTemplateOptions> = {}) => new AccountBlockTemplate({
    blockType: BlockTypeEnum.UserSend,
    toAddress: Address.parse(ADDRESS_B),
    amount: 100000000n,
    tokenStandard: ZNN_ZTS,
    data: Buffer.from("fuse", "utf8"),
    ...overrides
});

const receiveTemplate = () => AccountBlockTemplate.receive(Hash.parse(HASH_C));

const receiveZenon = (sendBlockOverrides: Record<string, unknown> = {}) => makeZenon({
    ledger: {
        getAccountBlockByHash: async () => ({ toAddress: keyPair.getAddress(), ...sendBlockOverrides })
    }
});

const expectRejection = async (promise: Promise<unknown>, code: string, stage: string) => {
    let caught: unknown;
    try {
        await promise;
    } catch (error) {
        caught = error;
    }
    expect(caught, "expected a ZnnAccountBlockException").to.be.instanceOf(ZnnAccountBlockException);
    expect((caught as ZnnAccountBlockException).code).to.equal(code);
    expect((caught as ZnnAccountBlockException).stage).to.equal(stage);
    return caught as ZnnAccountBlockException;
};

// Prepares the same inputs through prepareUnsigned + attach and through
// prepareBlock, and checks the two signed blocks are byte-identical.
const expectParity = async (zenon: Zenon, makeTemplate: () => AccountBlockTemplate) => {
    const handle = await prepareUnsigned(zenon, makeTemplate(), payer());
    const signed = attachAccountBlockSignature(handle, keyPair.sign(Buffer.from(handle.hash)));
    const expected = await prepareBlock(zenon, makeTemplate(), keyPair);

    expect(signed.hash.toString()).to.equal(expected.hash.toString());
    expect(signed.signature.equals(expected.signature)).to.equal(true);
    // prepareBlock keeps a number amount as given; prepareUnsigned stores a bigint.
    const { amount: signedAmount, ...signedRest } = signed.toJson();
    const { amount: expectedAmount, ...expectedRest } = expected.toJson();
    expect(signedRest).to.deep.equal(expectedRest);
    expect(BigInt(signed.amount)).to.equal(BigInt(expected.amount));
    expect(signedAmount).to.be.a("string");
    expect(expectedAmount).to.be.a("string");
    expect(verifyAccountBlockSignature(signed)).to.equal(true);
    return handle;
};

describe("prepareUnsigned", () => {
    afterEach(() => Zenon.clearPowProvider());

    describe("parity with prepareBlock", () => {
        it("matches on the send path", async () => {
            await expectParity(makeZenon(), () => sendTemplate());
        });

        it("matches on the receive path", async () => {
            await expectParity(receiveZenon(), receiveTemplate);
        });

        it("matches for the first block of an account", async () => {
            const zenon = makeZenon({ ledger: { getFrontierAccountBlock: async () => null } });
            const handle = await expectParity(zenon, () => sendTemplate());
            expect(handle.block.height).to.equal(1);
            expect(handle.block.previousHash.toString()).to.equal(EMPTY_HASH.toString());
        });

        it("matches when PoW comes from a registered provider", async () => {
            Zenon.setPowProvider(async () => "0102030405060708");
            const handle = await expectParity(makeZenon({ embedded: { plasma: POW_PLASMA } }), () => sendTemplate());
            const block = handle.block;
            expect(block.nonce).to.equal("0102030405060708");
            expect(block.difficulty).to.equal(1000);
            expect(block.fusedPlasma).to.equal(5);
        });

        it("matches for a number amount above 2^53 and stores it as a bigint", async () => {
            const handle = await expectParity(makeZenon(), () => sendTemplate({ amount: 2 ** 60 }));
            expect(handle.block.amount).to.equal(1152921504606846976n);
            expect(handle.block.toJson().amount).to.equal("1152921504606846976");
        });
    });

    describe("result", () => {
        it("uses the zero-PoW nonce and base Plasma when no PoW is required", async () => {
            const block = (await prepareUnsigned(makeZenon(), sendTemplate(), payer())).block;
            expect(block.nonce).to.equal("0000000000000000");
            expect(block.difficulty).to.equal(0);
            expect(block.fusedPlasma).to.equal(7);
        });

        it("returns an unsigned handle for the payer", async () => {
            const handle = await prepareUnsigned(makeZenon(), sendTemplate(), payer());
            expect(handle).to.be.instanceOf(PreparedUnsignedAccountBlock);
            expect(handle.address.toString()).to.equal(keyPair.getAddress().toString());
            expect(Buffer.from(handle.publicKey).equals(keyPair.getPublicKey())).to.equal(true);
            expect(handle.block.signature).to.have.length(0);
            expect(handle.block.hash.toString()).to.equal(handle.hashHex);
        });

        it("does not modify the caller's template", async () => {
            const template = sendTemplate({ amount: 2 ** 60 });
            const before = template.toJson();
            await prepareUnsigned(makeZenon(), template, payer());
            expect(template.toJson()).to.deep.equal(before);
            expect(template.amount).to.equal(2 ** 60);
        });

        it("accepts a template already carrying the payer's address and public key", async () => {
            const template = sendTemplate({ address: keyPair.getAddress(), publicKey: keyPair.getPublicKey() });
            await prepareUnsigned(makeZenon(), template, payer());
        });
    });

    describe("input checks", () => {
        const rejections: Array<[string, Partial<AccountBlockTemplateOptions>]> = [
            ["a template that already has a hash", { hash: Hash.parse(HASH_A) }],
            ["a template that is already signed", { signature: Buffer.alloc(64, 1) }],
            ["an address that is not the payer's", { address: Address.parse(ADDRESS_B) }],
            ["a public key that is not the payer's", { publicKey: Buffer.alloc(32, 1) }],
            ["a difficulty without a nonce", { difficulty: 10, nonce: "" }],
            ["an address with a short core", { address: new Address("z", Buffer.alloc(3)) }],
            ["a toAddress with a long core", { toAddress: new Address("z", Buffer.alloc(21)) }],
            ["a negative amount", { amount: -1 }],
            ["a fractional amount", { amount: 1.5 }],
        ];

        for (const [name, overrides] of rejections) {
            it(`rejects ${name} with INVALID_TEMPLATE / input`, async () => {
                await expectRejection(
                    prepareUnsigned(makeZenon(), sendTemplate(overrides), payer()),
                    "INVALID_TEMPLATE", "input"
                );
            });
        }

        // The constructor replaces null with a default, so set these afterwards.
        for (const field of ["publicKey", "data"] as const) {
            it(`rejects a null ${field} with INVALID_TEMPLATE / input`, async () => {
                const template = sendTemplate();
                (template as unknown as Record<string, unknown>)[field] = null;
                await expectRejection(prepareUnsigned(makeZenon(), template, payer()), "INVALID_TEMPLATE", "input");
            });
        }

        it("rejects a missing template with INVALID_TEMPLATE / input", async () => {
            await expectRejection(
                prepareUnsigned(makeZenon(), null as unknown as AccountBlockTemplate, payer()),
                "INVALID_TEMPLATE", "input"
            );
        });

        for (const field of ["version", "chainIdentifier"] as const) {
            it(`rejects a ${field} cleared after construction with INVALID_TEMPLATE / input`, async () => {
                const template = sendTemplate();
                (template as unknown as Record<string, unknown>)[field] = undefined;
                await expectRejection(prepareUnsigned(makeZenon(), template, payer()), "INVALID_TEMPLATE", "input");
            });
        }

        it("rejects a payer that is not an AccountBlockPayerIdentity with INVALID_IDENTITY / input", async () => {
            const lookalike = { address: keyPair.getAddress(), publicKey: Buffer.alloc(32, 1) };
            for (const value of [null, lookalike]) {
                await expectRejection(
                    prepareUnsigned(makeZenon(), sendTemplate(), value as unknown as AccountBlockPayerIdentity),
                    "INVALID_IDENTITY", "input"
                );
            }
        });

        it("makes no RPC call when a check fails", async () => {
            let called = false;
            const zenon = makeZenon({ ledger: { getFrontierAccountBlock: async () => { called = true; return null; } } });
            await expectRejection(
                prepareUnsigned(zenon, sendTemplate({ signature: Buffer.alloc(64) }), payer()),
                "INVALID_TEMPLATE", "input"
            );
            expect(called).to.equal(false);
        });
    });

    describe("receive block checks", () => {
        for (const [name, emptyHash] of [["EMPTY_HASH", EMPTY_HASH], ["a parsed zero hash", Hash.parse("00".repeat(32))]] as const) {
            it(`rejects an empty fromBlockHash given as ${name}`, async () => {
                let called = false;
                const zenon = makeZenon({
                    ledger: { getFrontierAccountBlock: async () => { called = true; return null; } }
                });
                const error = await expectRejection(
                    prepareUnsigned(zenon, AccountBlockTemplate.receive(emptyHash), payer()),
                    "RECEIVE_BLOCK_INVALID", "autofill"
                );
                expect(error.message).to.equal("fromBlockHash cannot be empty for receive blocks");
                expect(called).to.equal(false);
            });
        }

        it("rejects a send block that does not exist", async () => {
            const error = await expectRejection(
                prepareUnsigned(makeZenon(), receiveTemplate(), payer()),
                "RECEIVE_BLOCK_INVALID", "autofill"
            );
            expect(error.message).to.equal(`Send block not found: ${HASH_C}`);
        });

        it("rejects a send block addressed to another account", async () => {
            const error = await expectRejection(
                prepareUnsigned(receiveZenon({ toAddress: Address.parse(ADDRESS_B) }), receiveTemplate(), payer()),
                "RECEIVE_BLOCK_INVALID", "autofill"
            );
            expect(error.message).to.match(/^Send block toAddress \(.+\) does not match transaction address/);
        });

        it("rejects a receive block with data", async () => {
            const template = receiveTemplate();
            template.data = Buffer.from([1]);
            await expectRejection(prepareUnsigned(receiveZenon(), template, payer()), "RECEIVE_BLOCK_INVALID", "autofill");
        });
    });

    describe("node and PoW provider failures", () => {
        it("propagates a client exception untouched", async () => {
            const failure = new ZnnClientException("node unavailable", -32000, "ledger.getFrontierMomentum");
            const zenon = makeZenon({ ledger: { getFrontierMomentum: async () => { throw failure; } } });
            let caught: unknown;
            try {
                await prepareUnsigned(zenon, sendTemplate(), payer());
            } catch (error) {
                caught = error;
            }
            expect(caught).to.equal(failure);
        });

        it("propagates a PoW provider rejection untouched", async () => {
            const failure = new Error("pow cancelled");
            Zenon.setPowProvider(async () => { throw failure; });
            let caught: unknown;
            try {
                await prepareUnsigned(makeZenon({ embedded: { plasma: POW_PLASMA } }), sendTemplate(), payer());
            } catch (error) {
                caught = error;
            }
            expect(caught).to.equal(failure);
        });

        it("rejects a Plasma response with a missing member", async () => {
            Zenon.setPowProvider(async () => "0102030405060708");
            const zenon = makeZenon({
                embedded: { plasma: { getRequiredPoWForAccountBlock: async () => ({ requiredDifficulty: 1000 }) } }
            });
            await expectRejection(prepareUnsigned(zenon, sendTemplate(), payer()), "INVALID_PLASMA", "plasma");
        });

        it("reports a frontier momentum without a fusion price as INVALID_PLASMA", async () => {
            const zenon = makeZenon({
                ledger: { getFrontierMomentum: async () => ({ hash: Hash.parse(HASH_B), height: 10 }) }
            });
            await expectRejection(prepareUnsigned(zenon, sendTemplate(), payer()), "INVALID_PLASMA", "plasma");
        });

        it("reports available Plasma below the price-scaled amount as INVALID_PLASMA", async () => {
            const zenon = makeZenon({
                ledger: { getFrontierMomentum: async () => ({ hash: Hash.parse(HASH_B), height: 10, nextFusionPrice: 2000 }) }
            });
            await expectRejection(prepareUnsigned(zenon, sendTemplate(), payer()), "INVALID_PLASMA", "plasma");
        });

        // go-zenon refuses any nonce that is not exactly 8 bytes.
        for (const nonce of ["zzzzzzzzzzzzzzzz", "feedface", "", "00".repeat(9)]) {
            it(`rejects the PoW provider nonce ${JSON.stringify(nonce)}`, async () => {
                Zenon.setPowProvider(async () => nonce);
                await expectRejection(
                    prepareUnsigned(makeZenon({ embedded: { plasma: POW_PLASMA } }), sendTemplate(), payer()),
                    "INVALID_NONCE", "pow"
                );
            });
        }

        it("reports a block utilities exception from the PoW stage as INVALID_NONCE", async () => {
            Zenon.setPowProvider(async () => { throw new ZnnBlockUtilitiesException("PoW returned an invalid nonce"); });
            await expectRejection(
                prepareUnsigned(makeZenon({ embedded: { plasma: POW_PLASMA } }), sendTemplate(), payer()),
                "INVALID_NONCE", "pow"
            );
        });
    });

    describe("Zenon.prepareUnsigned", () => {
        it("prepares through the singleton instance", async () => {
            const zenon = Zenon.getInstance();
            const saved = { ledger: zenon.ledger, embedded: zenon.embedded };
            const mock = makeZenon();
            zenon.ledger = mock.ledger;
            zenon.embedded = mock.embedded;
            try {
                const handle = await zenon.prepareUnsigned(sendTemplate(), payer());
                expect(handle).to.be.instanceOf(PreparedUnsignedAccountBlock);
                expect(handle.block.height).to.equal(5);
            } finally {
                zenon.ledger = saved.ledger;
                zenon.embedded = saved.embedded;
            }
        });
    });
});
