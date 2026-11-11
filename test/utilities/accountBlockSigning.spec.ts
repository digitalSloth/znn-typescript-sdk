import { expect } from "chai";
import { Buffer } from "buffer";
import { readFileSync } from "fs";
import {
    AccountBlockPayerIdentity,
    PreparedUnsignedAccountBlock,
    attachAccountBlockSignature,
    cloneAccountBlockTemplate,
    createPreparedUnsignedAccountBlock,
    verifyAccountBlockSignature
} from "../../src/utilities/accountBlockSigning.js";
import { computeAccountBlockHashBytes } from "../../src/utilities/accountBlockHash.js";
import { ZnnAccountBlockException } from "../../src/utilities/errors.js";
import { AccountBlockTemplate, AccountBlockTemplateOptions } from "../../src/model/nom/accountBlock.js";
import { Address, Hash, HashHeight, TokenStandard, ZNN_ZTS } from "../../src/model/primitives/index.js";
import { KeyPair } from "../../src/wallet/keyPair.js";

const MAINNET = JSON.parse(
    readFileSync(new URL("../fixtures/mainnet-account-blocks.json", import.meta.url), "utf8")
);

const makeKeyPair = (fill = 1) => KeyPair.fromPrivateKey(Buffer.alloc(32, fill));

// An unsigned, fully populated template for the given key pair, with its hash set.
const makeTemplate = (keyPair: KeyPair, overrides: Partial<AccountBlockTemplateOptions> = {}) => {
    const template = new AccountBlockTemplate({
        version: 1,
        chainIdentifier: 1,
        blockType: 2,
        previousHash: Hash.parse("11".repeat(32)),
        height: 7,
        momentumAcknowledged: new HashHeight(Hash.parse("22".repeat(32)), 12345),
        address: keyPair.getAddress(),
        toAddress: Address.parse("z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp"),
        amount: 123456789n,
        tokenStandard: ZNN_ZTS,
        fromBlockHash: Hash.parse("33".repeat(32)),
        data: Buffer.from("hello zenon", "utf8"),
        fusedPlasma: 21000,
        difficulty: 0,
        nonce: "0000000000000000",
        publicKey: keyPair.getPublicKey(),
        ...overrides
    });
    template.hash = new Hash(Buffer.from(computeAccountBlockHashBytes(template)));
    return template;
};

const makeHandle = (keyPair: KeyPair, overrides: Partial<AccountBlockTemplateOptions> = {}) => {
    const template = makeTemplate(keyPair, overrides);
    const payer = AccountBlockPayerIdentity.fromPublicKey(keyPair.getPublicKey());
    return createPreparedUnsignedAccountBlock(template, template.hash.getBytes(), payer);
};

const signedTemplate = (keyPair: KeyPair, overrides: Partial<AccountBlockTemplateOptions> = {}) => {
    const template = makeTemplate(keyPair, overrides);
    template.signature = keyPair.sign(template.hash.getBytes());
    return template;
};

const expectAccountBlockError = (fn: () => unknown, code: string, stage: string) => {
    let caught: unknown;
    try {
        fn();
    } catch (error) {
        caught = error;
    }
    expect(caught, "expected a ZnnAccountBlockException").to.be.instanceOf(ZnnAccountBlockException);
    expect((caught as ZnnAccountBlockException).code).to.equal(code);
    expect((caught as ZnnAccountBlockException).stage).to.equal(stage);
};

describe("Account block signing", () => {
    describe("AccountBlockPayerIdentity", () => {
        it("derives the address from the public key", () => {
            const keyPair = makeKeyPair();
            const payer = AccountBlockPayerIdentity.fromPublicKey(keyPair.getPublicKey());
            expect(payer.address.toString()).to.equal(keyPair.getAddress().toString());
            expect(Buffer.from(payer.publicKey).equals(keyPair.getPublicKey())).to.equal(true);
        });

        it("accepts a matching expected address", () => {
            const keyPair = makeKeyPair();
            expect(() => AccountBlockPayerIdentity.fromPublicKey(keyPair.getPublicKey(), keyPair.getAddress()))
                .to.not.throw();
        });

        it("rejects a mismatched or malformed expected address", () => {
            const publicKey = makeKeyPair(1).getPublicKey();
            expectAccountBlockError(
                () => AccountBlockPayerIdentity.fromPublicKey(publicKey, makeKeyPair(2).getAddress()),
                "INVALID_IDENTITY", "input"
            );
            expectAccountBlockError(
                () => AccountBlockPayerIdentity.fromPublicKey(publicKey, new Address("z", Buffer.alloc(3))),
                "INVALID_IDENTITY", "input"
            );
            // Too long for bech32, so toString() throws.
            expectAccountBlockError(
                () => AccountBlockPayerIdentity.fromPublicKey(publicKey, new Address("z", Buffer.alloc(100))),
                "INVALID_IDENTITY", "input"
            );
        });

        it("rejects a public key that is not 32 bytes", () => {
            expectAccountBlockError(
                () => AccountBlockPayerIdentity.fromPublicKey(Buffer.alloc(31)),
                "INVALID_IDENTITY", "input"
            );
            expectAccountBlockError(
                () => AccountBlockPayerIdentity.fromPublicKey(null as unknown as Uint8Array),
                "INVALID_IDENTITY", "input"
            );
        });

        it("returns fresh copies that survive caller mutation and KeyPair.clear()", () => {
            const keyPair = makeKeyPair();
            const expectedKey = Buffer.from(keyPair.getPublicKey());
            const expectedAddress = keyPair.getAddress().toString();
            const payer = AccountBlockPayerIdentity.fromPublicKey(keyPair.getPublicKey());

            payer.publicKey.fill(0);
            payer.address.core.fill(0);
            keyPair.clear();

            expect(Buffer.from(payer.publicKey).equals(expectedKey)).to.equal(true);
            expect(payer.address.toString()).to.equal(expectedAddress);
        });
    });

    describe("cloneAccountBlockTemplate", () => {
        it("keeps the key set and JSON value of the original", () => {
            const original = signedTemplate(makeKeyPair());
            const clone = cloneAccountBlockTemplate(original);
            expect(Object.keys(clone)).to.deep.equal(Object.keys(original));
            expect(clone.toJson()).to.deep.equal(original.toJson());
        });

        it("shares no mutable bytes with the original", () => {
            const original = signedTemplate(makeKeyPair());
            const before = original.toJson();
            const clone = cloneAccountBlockTemplate(original);
            for (const value of [
                clone.hash.core, clone.previousHash.core, clone.momentumAcknowledged.hash.core,
                clone.address.core, clone.toAddress.core, clone.tokenStandard.core,
                clone.fromBlockHash.core, clone.data, clone.publicKey, clone.signature
            ]) {
                value.fill(0xff);
            }
            expect(original.toJson()).to.deep.equal(before);
        });
    });

    describe("PreparedUnsignedAccountBlock", () => {
        it("exposes the hash, payer and unsigned block", () => {
            const keyPair = makeKeyPair();
            const handle = makeHandle(keyPair);
            const block = handle.block;
            expect(handle).to.be.instanceOf(PreparedUnsignedAccountBlock);
            expect(handle.hash).to.have.length(32);
            expect(handle.hashHex).to.equal(block.hash.toString());
            expect(handle.address.toString()).to.equal(keyPair.getAddress().toString());
            expect(block.signature).to.have.length(0);
        });

        it("returns detached values from every accessor", () => {
            const keyPair = makeKeyPair();
            const handle = makeHandle(keyPair);
            const hashHex = handle.hashHex;
            const blockJson = handle.block.toJson();

            handle.hash.fill(0);
            handle.publicKey.fill(0);
            handle.address.core.fill(0);
            const block = handle.block;
            block.amount = 1n;
            block.data.fill(0);
            block.hash.core.fill(0);

            expect(handle.hashHex).to.equal(hashHex);
            expect(handle.block.toJson()).to.deep.equal(blockJson);
            const signed = attachAccountBlockSignature(handle, keyPair.sign(Buffer.from(handle.hash)));
            expect(verifyAccountBlockSignature(signed)).to.equal(true);
        });

        it("is not changed by mutating the snapshot or hash it was created from", () => {
            const keyPair = makeKeyPair();
            const template = makeTemplate(keyPair);
            const hashBytes = Uint8Array.from(template.hash.getBytes());
            const handle = createPreparedUnsignedAccountBlock(
                template, hashBytes, AccountBlockPayerIdentity.fromPublicKey(keyPair.getPublicKey())
            );
            const hashHex = handle.hashHex;
            template.data.fill(0);
            hashBytes.fill(0);
            expect(handle.hashHex).to.equal(hashHex);
            expect(handle.block.data.toString()).to.equal("hello zenon");
        });
    });

    describe("verifyAccountBlockSignature", () => {
        it("accepts every mainnet block", () => {
            for (const json of MAINNET.blocks) {
                expect(verifyAccountBlockSignature(AccountBlockTemplate.fromJson(json)), json.hash).to.equal(true);
            }
        });

        it("accepts a block signed by its payer", () => {
            expect(verifyAccountBlockSignature(signedTemplate(makeKeyPair()))).to.equal(true);
        });

        const failures: Array<[string, (block: AccountBlockTemplate) => void]> = [
            ["a tampered amount", (block) => { block.amount = 1n; }],
            ["a tampered signature", (block) => { block.signature[0] ^= 1; }],
            ["a public key from another account", (block) => { block.publicKey = makeKeyPair(2).getPublicKey(); }],
            ["no signature", (block) => { block.signature = Buffer.alloc(0); }],
            ["a hash that does not match the fields", (block) => { block.hash = Hash.parse("44".repeat(32)); }],
            ["a null public key", (block) => { (block as unknown as { publicKey: null }).publicKey = null; }],
            ["an address with a short core", (block) => { block.address = new Address("z", Buffer.alloc(3)); }],
            ["data that is not a Buffer", (block) => { (block as unknown as { data: string }).data = "hello"; }],
            ["a truncated hash core", (block) => { block.hash = new Hash(Buffer.alloc(31)); }],
        ];

        for (const [name, tamper] of failures) {
            it(`returns false without throwing for ${name}`, () => {
                const block = signedTemplate(makeKeyPair());
                tamper(block);
                expect(verifyAccountBlockSignature(block)).to.equal(false);
            });
        }
    });

    describe("attachAccountBlockSignature from a handle", () => {
        it("attaches a valid signature", () => {
            const keyPair = makeKeyPair();
            const handle = makeHandle(keyPair);
            const signature = keyPair.sign(Buffer.from(handle.hash));
            const signed = attachAccountBlockSignature(handle, signature);
            expect(signed.signature.equals(signature)).to.equal(true);
            expect(signed.hash.toString()).to.equal(handle.hashHex);
            expect(verifyAccountBlockSignature(signed)).to.equal(true);
        });

        it("rejects a signature from another key", () => {
            const handle = makeHandle(makeKeyPair(1));
            const signature = makeKeyPair(2).sign(Buffer.from(handle.hash));
            expectAccountBlockError(() => attachAccountBlockSignature(handle, signature), "SIGNATURE_INVALID", "attach");
        });

        it("rejects a signature over another message", () => {
            const keyPair = makeKeyPair();
            const handle = makeHandle(keyPair);
            const signature = keyPair.sign(Buffer.alloc(32, 9));
            expectAccountBlockError(() => attachAccountBlockSignature(handle, signature), "SIGNATURE_INVALID", "attach");
        });

        it("rejects a signature that is not 64 bytes", () => {
            const handle = makeHandle(makeKeyPair());
            expectAccountBlockError(() => attachAccountBlockSignature(handle, Buffer.alloc(63)), "SIGNATURE_INVALID", "attach");
            expectAccountBlockError(
                () => attachAccountBlockSignature(handle, null as unknown as Uint8Array),
                "SIGNATURE_INVALID", "attach"
            );
        });

        it("rejects a missing source and a forged handle with typed errors", () => {
            const signature = Buffer.alloc(64, 1);
            for (const source of [null, undefined, "block"]) {
                expectAccountBlockError(
                    () => attachAccountBlockSignature(source as unknown as AccountBlockTemplate, signature),
                    "INVALID_TEMPLATE", "attach"
                );
            }
            const forged = Object.create(PreparedUnsignedAccountBlock.prototype) as PreparedUnsignedAccountBlock;
            expectAccountBlockError(() => attachAccountBlockSignature(forged, signature), "INVALID_TEMPLATE", "attach");
        });

        it("keeps working after the signing KeyPair is cleared", () => {
            const keyPair = makeKeyPair();
            const handle = makeHandle(keyPair);
            const signature = keyPair.sign(Buffer.from(handle.hash));
            keyPair.clear();
            expect(verifyAccountBlockSignature(attachAccountBlockSignature(handle, signature))).to.equal(true);
        });
    });

    describe("attachAccountBlockSignature from a template", () => {
        const roundTrip = (handle: PreparedUnsignedAccountBlock) =>
            AccountBlockTemplate.fromJson(JSON.parse(JSON.stringify(handle.block.toJson())));

        for (const amount of [1n, 9007199254740994n, 1152921504606846976n, 1000000000000000000000n]) {
            it(`attaches across a JSON hand-off with amount ${amount}`, () => {
                const keyPair = makeKeyPair();
                const handle = makeHandle(keyPair, { amount });
                const received = roundTrip(handle);
                expect(received.hash.toString()).to.equal(handle.hashHex);

                const signature = keyPair.sign(received.hash.getBytes());
                const signed = attachAccountBlockSignature(received, signature);
                expect(Buffer.from(computeAccountBlockHashBytes(signed)).toString("hex")).to.equal(handle.hashHex);
                expect(verifyAccountBlockSignature(signed)).to.equal(true);
            });
        }

        it("re-attaches the original signature of every mainnet block", () => {
            for (const json of MAINNET.blocks) {
                const unsigned = AccountBlockTemplate.fromJson({ ...json, signature: "" });
                const signed = attachAccountBlockSignature(unsigned, Buffer.from(json.signature, "base64"));
                expect(signed.toJson()).to.deep.equal(AccountBlockTemplate.fromJson(json).toJson());
            }
        });

        it("does not modify the template passed in", () => {
            const keyPair = makeKeyPair();
            const received = roundTrip(makeHandle(keyPair));
            attachAccountBlockSignature(received, keyPair.sign(received.hash.getBytes()));
            expect(received.signature).to.have.length(0);
        });

        const rejections: Array<[string, (block: AccountBlockTemplate) => void, string, string]> = [
            ["a template with no hash", (block) => { block.hash = Hash.parse("00".repeat(32)); }, "INVALID_TEMPLATE", "attach"],
            ["an already signed template", (block) => { block.signature = Buffer.alloc(64, 1); }, "INVALID_TEMPLATE", "attach"],
            ["a public key that does not match the address", (block) => {
                block.publicKey = makeKeyPair(2).getPublicKey();
            }, "INVALID_IDENTITY", "attach"],
            ["a public key that is not 32 bytes", (block) => { block.publicKey = Buffer.alloc(31); }, "INVALID_IDENTITY", "attach"],
            ["an address with a short core", (block) => {
                block.address = new Address("z", Buffer.alloc(3));
            }, "INVALID_TEMPLATE", "attach"],
            ["a token standard with a short core", (block) => {
                block.tokenStandard = new TokenStandard(Buffer.alloc(3));
            }, "INVALID_TEMPLATE", "attach"],
            ["a missing data field", (block) => {
                (block as unknown as { data: null }).data = null;
            }, "INVALID_TEMPLATE", "attach"],
            ["a malformed previousHash core", (block) => {
                block.previousHash = new Hash(Buffer.alloc(3));
            }, "INVALID_TEMPLATE", "hash"],
            ["a field edited after signing", (block) => { block.amount = 1n; }, "HASH_MISMATCH", "attach"],
        ];

        for (const [name, tamper, code, stage] of rejections) {
            it(`rejects ${name} with ${code} / ${stage}`, () => {
                const keyPair = makeKeyPair();
                const received = roundTrip(makeHandle(keyPair));
                const signature = keyPair.sign(received.hash.getBytes());
                tamper(received);
                expectAccountBlockError(() => attachAccountBlockSignature(received, signature), code, stage);
            });
        }
    });
});
