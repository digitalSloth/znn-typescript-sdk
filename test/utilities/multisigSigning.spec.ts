import { expect } from "chai";
import { Buffer } from "buffer";
import { Crypto } from "../../src/crypto/crypto.js";
import { prepareUnsigned } from "../../src/utilities/unsignedBlock.js";
import { computeAccountBlockHash } from "../../src/utilities/accountBlockHash.js";
import {
    AccountBlockPayerIdentity,
    attachAccountBlockSignature,
    attachMultisigAuth,
    cloneAccountBlockTemplate,
    signBlock
} from "../../src/utilities/accountBlockSigning.js";
import { ZnnAccountBlockException } from "../../src/utilities/errors.js";
import { Zenon } from "../../src/zenon.js";
import { AccountBlockTemplate, BlockTypeEnum } from "../../src/model/nom/accountBlock.js";
import { Address, Hash, MULTISIG_ADDRESS, ZNN_ZTS } from "../../src/model/primitives/index.js";
import { KeyPair } from "../../src/wallet/keyPair.js";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const ADDRESS_B = "z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp";

const signer1 = KeyPair.fromPrivateKey(Buffer.alloc(32, 21));
const signer2 = KeyPair.fromPrivateKey(Buffer.alloc(32, 22));
const singleSigner = KeyPair.fromPrivateKey(Buffer.alloc(32, 23));
const multisigAccount = Address.fromMultisigCreation(signer1.getPublicKey(), 1n);
const multisigPayer = () => AccountBlockPayerIdentity.fromMultisigAddress(multisigAccount);

// Duck-typed Zenon, same shape as the factory in unsignedBlock.spec.ts.
const makeZenon = (sendBlockTo: Address = multisigAccount) => ({
    ledger: {
        getFrontierAccountBlock: async () => ({ height: 4, hash: Hash.parse(HASH_A) }),
        getFrontierMomentum: async () => ({ hash: Hash.parse(HASH_B), height: 10 }),
        getAccountBlockByHash: async () => ({ toAddress: sendBlockTo })
    },
    embedded: {
        plasma: {
            getRequiredPoWForAccountBlock: async () => ({ requiredDifficulty: 0, basePlasma: 7, availablePlasma: 7 })
        }
    }
}) as unknown as Zenon;

const sendTemplate = () => new AccountBlockTemplate({
    blockType: BlockTypeEnum.UserSend,
    toAddress: Address.parse(ADDRESS_B),
    amount: 100000000n,
    tokenStandard: ZNN_ZTS,
    data: Buffer.from([])
});

const prepareMultisigSend = () => prepareUnsigned(makeZenon(), sendTemplate(), multisigPayer());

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

describe("Multisig account block signing", () => {
    describe("AccountBlockPayerIdentity.fromMultisigAddress", () => {
        it("holds the multisig address and an empty public key", () => {
            const payer = multisigPayer();

            expect(payer.address.toString()).to.equal(multisigAccount.toString());
            expect(payer.publicKey.length).to.equal(0);
        });

        const rejected: [string, unknown][] = [
            ["a user address", singleSigner.getAddress()],
            ["the multisig contract address", MULTISIG_ADDRESS],
            ["an address with a short core", new Address("z", Buffer.alloc(19, 2))],
            ["a non-address", "z1q"]
        ];
        for (const [name, address] of rejected) {
            it(`rejects ${name}`, () => {
                expectAccountBlockError(
                    () => AccountBlockPayerIdentity.fromMultisigAddress(address as Address),
                    "INVALID_IDENTITY",
                    "input"
                );
            });
        }
    });

    describe("prepareUnsigned for a multisig payer", () => {
        it("prepares a send block with the multisig address and no public key", async () => {
            const template = sendTemplate();
            const handle = await prepareUnsigned(makeZenon(), template, multisigPayer());
            const block = handle.block;

            expect(block.address.toString()).to.equal(multisigAccount.toString());
            expect(block.publicKey.length).to.equal(0);
            expect(block.signature.length).to.equal(0);
            expect(block.multisigAuth).to.equal(undefined);
            expect(handle.hashHex).to.equal(computeAccountBlockHash(block).toString());
            expect(template.address.core.every((byte) => byte === 0)).to.equal(true);
        });

        it("prepares a receive block sent to the multisig account", async () => {
            const handle = await prepareUnsigned(
                makeZenon(),
                AccountBlockTemplate.receive(Hash.parse(HASH_C)),
                multisigPayer()
            );

            expect(handle.block.address.toString()).to.equal(multisigAccount.toString());
            expect(handle.hashHex).to.equal(computeAccountBlockHash(handle.block).toString());
        });

        it("rejects a receive block sent to another account", async () => {
            let caught: unknown;
            try {
                await prepareUnsigned(
                    makeZenon(singleSigner.getAddress()),
                    AccountBlockTemplate.receive(Hash.parse(HASH_C)),
                    multisigPayer()
                );
            } catch (error) {
                caught = error;
            }
            expect(caught).to.be.instanceOf(ZnnAccountBlockException);
            expect((caught as ZnnAccountBlockException).code).to.equal("RECEIVE_BLOCK_INVALID");
        });

        it("rejects a template that already carries multisig signatures", async () => {
            const template = sendTemplate();
            template.multisigAuth = { signatures: [Buffer.alloc(64, 1)] };

            let caught: unknown;
            try {
                await prepareUnsigned(makeZenon(), template, multisigPayer());
            } catch (error) {
                caught = error;
            }
            expect(caught).to.be.instanceOf(ZnnAccountBlockException);
            expect((caught as ZnnAccountBlockException).code).to.equal("INVALID_TEMPLATE");
            expect((caught as ZnnAccountBlockException).stage).to.equal("input");
        });
    });

    describe("signBlock", () => {
        it("signs the prepared hash with the signer's key", async () => {
            const handle = await prepareMultisigSend();
            const signature = signBlock(handle, signer1);

            expect(signature).to.have.length(64);
            expect(Crypto.verify(signature, handle.hash, signer1.getPublicKey())).to.equal(true);
        });

        it("signs the same hash for a block rebuilt from JSON", async () => {
            const handle = await prepareMultisigSend();
            const rebuilt = AccountBlockTemplate.fromJson(handle.block.toJson());

            expect(signBlock(rebuilt, signer1).equals(signBlock(handle, signer1))).to.equal(true);
        });

        it("refuses a block whose fields do not match its hash", async () => {
            const handle = await prepareMultisigSend();
            const json = handle.block.toJson();
            json.amount = "999";

            expectAccountBlockError(
                () => signBlock(AccountBlockTemplate.fromJson(json), signer1),
                "HASH_MISMATCH",
                "hash"
            );
        });

        it("refuses a block with no hash", () => {
            expectAccountBlockError(() => signBlock(sendTemplate(), signer1), "INVALID_TEMPLATE", "hash");
        });
    });

    describe("attachMultisigAuth", () => {
        it("attaches the signatures in the given order and leaves the handle unchanged", async () => {
            const handle = await prepareMultisigSend();
            const signature1 = signBlock(handle, signer1);
            const signature2 = signBlock(handle, signer2);

            const block = attachMultisigAuth(handle, [signature2, signature1]);

            expect(block.multisigAuth!.signatures.map((s) => s.toString("hex")))
                .to.deep.equal([signature2.toString("hex"), signature1.toString("hex")]);
            expect(block.hash.toString()).to.equal(handle.hashHex);
            expect(handle.block.multisigAuth).to.equal(undefined);
        });

        it("keeps the hash and the signatures through a JSON round-trip", async () => {
            const handle = await prepareMultisigSend();
            const signatures = [signBlock(handle, signer1), signBlock(handle, signer2)];
            const block = attachMultisigAuth(handle, signatures);

            const rebuilt = AccountBlockTemplate.fromJson(block.toJson());

            expect(computeAccountBlockHash(rebuilt).toString()).to.equal(handle.hashHex);
            expect(rebuilt.multisigAuth!.signatures.map((s) => s.toString("hex")))
                .to.deep.equal(signatures.map((s) => s.toString("hex")));
        });

        it("attaches to a block rebuilt from JSON without modifying it", async () => {
            const handle = await prepareMultisigSend();
            const rebuilt = AccountBlockTemplate.fromJson(handle.block.toJson());

            const block = attachMultisigAuth(rebuilt, [signBlock(rebuilt, signer1)]);

            expect(block.multisigAuth!.signatures).to.have.length(1);
            expect(rebuilt.multisigAuth).to.equal(undefined);
        });

        it("refuses a rebuilt block whose fields do not match its hash", async () => {
            const handle = await prepareMultisigSend();
            const signature = signBlock(handle, signer1);
            const json = handle.block.toJson();
            json.toAddress = singleSigner.getAddress().toString();

            expectAccountBlockError(
                () => attachMultisigAuth(AccountBlockTemplate.fromJson(json), [signature]),
                "HASH_MISMATCH",
                "attach"
            );
        });

        const badSignatures: [string, () => Uint8Array[]][] = [
            ["no signatures", () => []],
            ["a 63-byte signature", () => [Buffer.alloc(63, 1)]],
            ["a repeated signature", () => [Buffer.alloc(64, 1), Buffer.alloc(64, 1)]]
        ];
        for (const [name, makeSignatures] of badSignatures) {
            it(`refuses ${name}`, async () => {
                const handle = await prepareMultisigSend();
                expectAccountBlockError(
                    () => attachMultisigAuth(handle, makeSignatures()),
                    "SIGNATURE_INVALID",
                    "attach"
                );
            });
        }

        it("refuses a block prepared for a single-signer payer", async () => {
            const handle = await prepareUnsigned(
                makeZenon(),
                sendTemplate(),
                AccountBlockPayerIdentity.fromPublicKey(singleSigner.getPublicKey())
            );
            expectAccountBlockError(
                () => attachMultisigAuth(handle, [signBlock(handle, signer1)]),
                "INVALID_IDENTITY",
                "attach"
            );
        });

        it("refuses a block that already carries multisig signatures", async () => {
            const handle = await prepareMultisigSend();
            const signed = attachMultisigAuth(handle, [signBlock(handle, signer1)]);

            expectAccountBlockError(
                () => attachMultisigAuth(signed, [signBlock(handle, signer2)]),
                "INVALID_TEMPLATE",
                "attach"
            );
        });
    });

    describe("single-signer attach", () => {
        it("refuses a block prepared for a multisig payer", async () => {
            const handle = await prepareMultisigSend();
            expectAccountBlockError(
                () => attachAccountBlockSignature(handle, signBlock(handle, signer1)),
                "INVALID_IDENTITY",
                "attach"
            );
        });

        it("refuses a template that carries multisig signatures", async () => {
            const handle = await prepareUnsigned(
                makeZenon(),
                sendTemplate(),
                AccountBlockPayerIdentity.fromPublicKey(singleSigner.getPublicKey())
            );
            const block = handle.block;
            block.multisigAuth = { signatures: [Buffer.alloc(64, 1)] };

            expectAccountBlockError(
                () => attachAccountBlockSignature(block, singleSigner.sign(Buffer.from(handle.hash))),
                "INVALID_TEMPLATE",
                "attach"
            );
        });
    });

    describe("multisigAuth on the account block model", () => {
        it("is left out of the block hash", async () => {
            const block = (await prepareMultisigSend()).block;
            const unset = computeAccountBlockHash(block).toString();

            block.multisigAuth = { signatures: [Buffer.alloc(64, 1), Buffer.alloc(64, 2)] };

            expect(computeAccountBlockHash(block).toString()).to.equal(unset);
        });

        it("is omitted from toJson when unset", () => {
            expect(sendTemplate().toJson()).to.not.have.property("multisigAuth");
        });

        it("is copied by cloneAccountBlockTemplate without sharing buffers", () => {
            const block = sendTemplate();
            block.multisigAuth = { signatures: [Buffer.alloc(64, 1)] };

            const copy = cloneAccountBlockTemplate(block);
            block.multisigAuth.signatures[0].fill(9);

            expect(copy.multisigAuth!.signatures[0].equals(Buffer.alloc(64, 1))).to.equal(true);
        });
    });
});
