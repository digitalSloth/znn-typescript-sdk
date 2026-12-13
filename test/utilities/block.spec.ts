import { expect } from "chai";
import { isSendBlock, isReceiveBlock, getTxHash, send, prepareBlock } from "../../src/utilities/block.js";
import { Zenon } from "../../src/zenon.js";
import { BlockTypeEnum, AccountBlockTemplate } from "../../src/model/nom/accountBlock.js";
import {
    Address,
    Hash, EMPTY_HASH,
    HashHeight,
    ZNN_ZTS
} from "../../src/model/primitives/index.js";
import { KeyPair } from "../../src/wallet/keyPair.js";
import { ZnnAccountBlockException } from "../../src/utilities/errors.js";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const ADDRESS_A = "z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f";
const ADDRESS_B = "z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp";

const makeZenon = (overrides: any = {}) => ({
    ledger: {
        getFrontierAccountBlock: async () => null,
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
        },
        ...(overrides.embedded ?? {})
    }
});

describe("Block Utilities", () => {
    describe("isSendBlock", () => {
        it("should return true for UserSend block type", () => {
            expect(isSendBlock(BlockTypeEnum.UserSend)).to.be.true;
        });

        it("should return true for ContractSend block type", () => {
            expect(isSendBlock(BlockTypeEnum.ContractSend)).to.be.true;
        });

        it("should return false for UserReceive block type", () => {
            expect(isSendBlock(BlockTypeEnum.UserReceive)).to.be.false;
        });

        it("should return false for GenesisReceive block type", () => {
            expect(isSendBlock(BlockTypeEnum.GenesisReceive)).to.be.false;
        });

        it("should return false for ContractReceive block type", () => {
            expect(isSendBlock(BlockTypeEnum.ContractReceive)).to.be.false;
        });

        it("should handle undefined block type", () => {
            expect(isSendBlock(undefined)).to.be.false;
        });
    });

    describe("isReceiveBlock", () => {
        it("should return true for UserReceive block type", () => {
            expect(isReceiveBlock(BlockTypeEnum.UserReceive)).to.be.true;
        });

        it("should return true for GenesisReceive block type", () => {
            expect(isReceiveBlock(BlockTypeEnum.GenesisReceive)).to.be.true;
        });

        it("should return true for ContractReceive block type", () => {
            expect(isReceiveBlock(BlockTypeEnum.ContractReceive)).to.be.true;
        });

        it("should return false for UserSend block type", () => {
            expect(isReceiveBlock(BlockTypeEnum.UserSend)).to.be.false;
        });

        it("should return false for ContractSend block type", () => {
            expect(isReceiveBlock(BlockTypeEnum.ContractSend)).to.be.false;
        });
    });

    describe("getTxHash", () => {
        it("should generate a valid hash for a transaction", () => {
            const address = Address.parse("z1qqjnwjjpnue8xmmpanz6csze6tcmtzzdtfsww7");
            const toAddress = Address.parse("z1qzal6c5s9rjnnxd2z7dvdhjxpmmj4fmw56a0mz");

            const transaction = new AccountBlockTemplate({
                version: 1,
                chainIdentifier: 1,
                blockType: BlockTypeEnum.UserSend,
                previousHash: EMPTY_HASH,
                height: 1,
                momentumAcknowledged: new HashHeight(EMPTY_HASH, 0),
                address: address,
                toAddress: toAddress,
                amount: BigInt(100000000),
                tokenStandard: ZNN_ZTS,
                fromBlockHash: EMPTY_HASH,
                data: Buffer.from([]),
                fusedPlasma: 0,
                difficulty: 0,
                nonce: "0000000000000000"
            });

            const hash = getTxHash(transaction);

            expect(hash).to.be.instanceOf(Hash);
            expect(hash.toString()).to.have.length(64);
        });

        it("should generate different hashes for different transactions", () => {
            const address = Address.parse("z1qqjnwjjpnue8xmmpanz6csze6tcmtzzdtfsww7");
            const toAddress1 = Address.parse("z1qzal6c5s9rjnnxd2z7dvdhjxpmmj4fmw56a0mz");
            const toAddress2 = Address.parse("z1qrvt3t4wvk5nr4n5r8jreecqgkax888yrhx5kd");

            const transaction1 = new AccountBlockTemplate({
                version: 1,
                chainIdentifier: 1,
                blockType: BlockTypeEnum.UserSend,
                previousHash: EMPTY_HASH,
                height: 1,
                momentumAcknowledged: new HashHeight(EMPTY_HASH, 0),
                address: address,
                toAddress: toAddress1,
                amount: BigInt(100000000),
                tokenStandard: ZNN_ZTS,
                fromBlockHash: EMPTY_HASH,
                data: Buffer.from([]),
                fusedPlasma: 0,
                difficulty: 0,
                nonce: "0000000000000000"
            });

            const transaction2 = new AccountBlockTemplate({
                version: 1,
                chainIdentifier: 1,
                blockType: BlockTypeEnum.UserSend,
                previousHash: EMPTY_HASH,
                height: 1,
                momentumAcknowledged: new HashHeight(EMPTY_HASH, 0),
                address: address,
                toAddress: toAddress2, // Different recipient
                amount: BigInt(100000000),
                tokenStandard: ZNN_ZTS,
                fromBlockHash: EMPTY_HASH,
                data: Buffer.from([]),
                fusedPlasma: 0,
                difficulty: 0,
                nonce: "0000000000000000"
            });

            const hash1 = getTxHash(transaction1);
            const hash2 = getTxHash(transaction2);

            expect(hash1.toString()).to.not.equal(hash2.toString());
        });

        it("should generate same hash for identical transactions", () => {
            const address = Address.parse("z1qqjnwjjpnue8xmmpanz6csze6tcmtzzdtfsww7");
            const toAddress = Address.parse("z1qzal6c5s9rjnnxd2z7dvdhjxpmmj4fmw56a0mz");

            const createTransaction = () => new AccountBlockTemplate({
                version: 1,
                chainIdentifier: 1,
                blockType: BlockTypeEnum.UserSend,
                previousHash: EMPTY_HASH,
                height: 1,
                momentumAcknowledged: new HashHeight(EMPTY_HASH, 0),
                address: address,
                toAddress: toAddress,
                amount: BigInt(100000000),
                tokenStandard: ZNN_ZTS,
                fromBlockHash: EMPTY_HASH,
                data: Buffer.from([]),
                fusedPlasma: 0,
                difficulty: 0,
                nonce: "0000000000000000"
            });

            const hash1 = getTxHash(createTransaction());
            const hash2 = getTxHash(createTransaction());

            expect(hash1.toString()).to.equal(hash2.toString());
        });

        it("should handle transactions with data", () => {
            const address = Address.parse("z1qqjnwjjpnue8xmmpanz6csze6tcmtzzdtfsww7");
            const toAddress = Address.parse("z1qzal6c5s9rjnnxd2z7dvdhjxpmmj4fmw56a0mz");
            const data = Buffer.from("Hello Zenon", "utf-8");

            const transaction = new AccountBlockTemplate({
                version: 1,
                chainIdentifier: 1,
                blockType: BlockTypeEnum.UserSend,
                previousHash: EMPTY_HASH,
                height: 1,
                momentumAcknowledged: new HashHeight(EMPTY_HASH, 0),
                address: address,
                toAddress: toAddress,
                amount: BigInt(100000000),
                tokenStandard: ZNN_ZTS,
                fromBlockHash: EMPTY_HASH,
                data: data,
                fusedPlasma: 0,
                difficulty: 0,
                nonce: "0000000000000000"
            });

            const hash = getTxHash(transaction);

            expect(hash).to.be.instanceOf(Hash);
            expect(hash.toString()).to.have.length(64);
        });

        it("should handle different amounts", () => {
            const address = Address.parse("z1qqjnwjjpnue8xmmpanz6csze6tcmtzzdtfsww7");
            const toAddress = Address.parse("z1qzal6c5s9rjnnxd2z7dvdhjxpmmj4fmw56a0mz");

            const transaction1 = new AccountBlockTemplate({
                version: 1,
                chainIdentifier: 1,
                blockType: BlockTypeEnum.UserSend,
                previousHash: EMPTY_HASH,
                height: 1,
                momentumAcknowledged: new HashHeight(EMPTY_HASH, 0),
                address: address,
                toAddress: toAddress,
                amount: BigInt(100000000),
                tokenStandard: ZNN_ZTS,
                fromBlockHash: EMPTY_HASH,
                data: Buffer.from([]),
                fusedPlasma: 0,
                difficulty: 0,
                nonce: "0000000000000000"
            });

            const transaction2 = new AccountBlockTemplate({
                version: 1,
                chainIdentifier: 1,
                blockType: BlockTypeEnum.UserSend,
                previousHash: EMPTY_HASH,
                height: 1,
                momentumAcknowledged: new HashHeight(EMPTY_HASH, 0),
                address: address,
                toAddress: toAddress,
                amount: BigInt(200000000), // Different amount
                tokenStandard: ZNN_ZTS,
                fromBlockHash: EMPTY_HASH,
                data: Buffer.from([]),
                fusedPlasma: 0,
                difficulty: 0,
                nonce: "0000000000000000"
            });

            const hash1 = getTxHash(transaction1);
            const hash2 = getTxHash(transaction2);

            expect(hash1.toString()).to.not.equal(hash2.toString());
        });
    });

    describe("send", () => {
        it("should fill fields, set PoW defaults, and publish a send block", async () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 1));
            const frontierHash = Hash.parse(HASH_A);
            const publishCalls: AccountBlockTemplate[] = [];

            const zenon = makeZenon({
                ledger: {
                    getFrontierAccountBlock: async () => ({ height: 5, hash: frontierHash }),
                    publishRawTransaction: async (tx: AccountBlockTemplate) => {
                        publishCalls.push(tx);
                        return tx;
                    }
                }
            });

            const transaction = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserSend,
                toAddress: Address.parse(ADDRESS_B),
                amount: BigInt(100),
                tokenStandard: ZNN_ZTS,
                data: Buffer.from([])
            });

            const result = await send(zenon as any, transaction, keyPair);

            expect(publishCalls).to.have.length(1);
            expect(result.height).to.equal(6);
            expect(result.previousHash.toString()).to.equal(HASH_A);
            expect(result.momentumAcknowledged.height).to.equal(10);
            expect(result.fusedPlasma).to.equal(7);
            expect(result.difficulty).to.equal(0);
            expect(result.nonce).to.equal("0000000000000000");
            expect(result.address.toString()).to.equal(keyPair.getAddress().toString());
            expect(result.publicKey.length).to.be.greaterThan(0);
            expect(result.signature.length).to.be.greaterThan(0);
        });

        it("should reject receive blocks with empty fromBlockHash", async () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 2));
            const zenon = makeZenon();

            const transaction = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserReceive,
                fromBlockHash: EMPTY_HASH,
                data: Buffer.from([])
            });

            let error: Error | null = null;
            try {
                await send(zenon as any, transaction, keyPair);
            } catch (err) {
                error = err as Error;
            }

            expect(error).to.exist;
            expect(error!.message).to.equal("fromBlockHash cannot be empty for receive blocks");
        });

        it("should reject receive blocks whose fromBlockHash is a parsed zero hash", async () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 2));
            const zenon = makeZenon();

            const transaction = AccountBlockTemplate.receive(Hash.parse("0".repeat(64)));

            let error: Error | null = null;
            try {
                await send(zenon as unknown as Zenon, transaction, keyPair);
            } catch (err) {
                error = err as Error;
            }

            expect(error).to.exist;
            expect(error!.message).to.equal("fromBlockHash cannot be empty for receive blocks");
        });

        it("should reject receive blocks when the send block is missing", async () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 3));
            const zenon = makeZenon({
                ledger: {
                    getAccountBlockByHash: async () => null
                }
            });

            const transaction = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserReceive,
                fromBlockHash: Hash.parse(HASH_A),
                data: Buffer.from([])
            });

            let error: Error | null = null;
            try {
                await send(zenon as any, transaction, keyPair);
            } catch (err) {
                error = err as Error;
            }

            expect(error).to.exist;
            expect(error!.message).to.include("Send block not found");
        });

        it("should reject receive blocks with mismatched toAddress", async () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 4));
            const zenon = makeZenon({
                ledger: {
                    getAccountBlockByHash: async () => ({
                        toAddress: Address.parse(ADDRESS_B)
                    })
                }
            });

            const transaction = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserReceive,
                fromBlockHash: Hash.parse(HASH_A),
                data: Buffer.from([])
            });

            let error: Error | null = null;
            try {
                await send(zenon as any, transaction, keyPair);
            } catch (err) {
                error = err as Error;
            }

            expect(error).to.exist;
            expect(error!.message).to.include("does not match transaction address");
        });

        it("should reject receive blocks with data payloads", async () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 5));
            const zenon = makeZenon({
                ledger: {
                    getAccountBlockByHash: async () => ({
                        toAddress: keyPair.getAddress()
                    })
                }
            });

            const transaction = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserReceive,
                fromBlockHash: Hash.parse(HASH_A),
                data: Buffer.from("data")
            });

            let error: Error | null = null;
            try {
                await send(zenon as any, transaction, keyPair);
            } catch (err) {
                error = err as Error;
            }

            expect(error).to.exist;
            expect(error!.message).to.equal("Receive blocks cannot have data");
        });

        it("should require a nonce when difficulty is set", async () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 6));
            const zenon = makeZenon();

            const transaction = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserSend,
                toAddress: Address.parse(ADDRESS_A),
                amount: BigInt(1),
                tokenStandard: ZNN_ZTS,
                data: Buffer.from([]),
                difficulty: 1,
                nonce: ""
            });

            let error: Error | null = null;
            try {
                await send(zenon as any, transaction, keyPair);
            } catch (err) {
                error = err as Error;
            }

            expect(error).to.exist;
            expect(error!.message).to.equal("Nonce is required when difficulty is set");
        });
    });

    describe("PoW provider hook", () => {
        afterEach(() => {
            Zenon.clearPowProvider();
        });

        it("should use a registered provider when PoW is required", async () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 7));
            const calls: Array<{ hashHex: string; difficulty: number }> = [];

            Zenon.setPowProvider(async (hashHex, difficulty) => {
                calls.push({ hashHex, difficulty });
                return "feedfacefeedface";
            });

            const zenon = makeZenon({
                ledger: {
                    getFrontierAccountBlock: async () => ({ height: 5, hash: Hash.parse(HASH_A) })
                },
                embedded: {
                    plasma: {
                        getRequiredPoWForAccountBlock: async () => ({
                            requiredDifficulty: 12345,
                            basePlasma: 7,
                            availablePlasma: 3
                        })
                    }
                }
            });

            const transaction = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserSend,
                toAddress: Address.parse(ADDRESS_B),
                amount: BigInt(100),
                tokenStandard: ZNN_ZTS,
                data: Buffer.from([])
            });

            const result = await send(zenon as any, transaction, keyPair);

            expect(calls).to.have.length(1);
            expect(calls[0].hashHex).to.have.length(64);
            expect(calls[0].difficulty).to.equal(12345);
            expect(result.difficulty).to.equal(12345);
            expect(result.fusedPlasma).to.equal(3);
            expect(result.nonce).to.equal("feedfacefeedface");
            expect(result.signature.length).to.be.greaterThan(0);
        });

        it("should not invoke the provider when no PoW is required", async () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 8));
            let invoked = false;

            Zenon.setPowProvider(async () => {
                invoked = true;
                return "0000000000000000";
            });

            const zenon = makeZenon({
                ledger: {
                    getFrontierAccountBlock: async () => ({ height: 5, hash: Hash.parse(HASH_A) })
                }
            });

            const transaction = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserSend,
                toAddress: Address.parse(ADDRESS_B),
                amount: BigInt(100),
                tokenStandard: ZNN_ZTS,
                data: Buffer.from([])
            });

            const result = await send(zenon as any, transaction, keyPair);

            expect(invoked).to.be.false;
            expect(result.difficulty).to.equal(0);
            expect(result.nonce).to.equal("0000000000000000");
        });

        for (const nonce of ["feedface", "feedfacefeedfacez", "zzzzzzzzzzzzzzzz", "", undefined]) {
            it(`should reject the provider nonce ${JSON.stringify(nonce)}`, async () => {
                const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 7));
                let published = false;

                Zenon.setPowProvider(async () => nonce as unknown as string);

                const zenon = makeZenon({
                    ledger: {
                        getFrontierAccountBlock: async () => ({ height: 5, hash: Hash.parse(HASH_A) }),
                        publishRawTransaction: async (tx: AccountBlockTemplate) => {
                            published = true;
                            return tx;
                        }
                    },
                    embedded: {
                        plasma: {
                            getRequiredPoWForAccountBlock: async () => ({
                                requiredDifficulty: 12345,
                                basePlasma: 7,
                                availablePlasma: 3
                            })
                        }
                    }
                });

                const transaction = AccountBlockTemplate.send(Address.parse(ADDRESS_B), ZNN_ZTS, 100n);

                let error: Error | null = null;
                try {
                    await send(zenon as unknown as Zenon, transaction, keyPair);
                } catch (err) {
                    error = err as Error;
                }

                expect(error).to.exist;
                expect(error!.message).to.equal(
                    `PoW returned an invalid nonce: expected 16 hex characters, got ${JSON.stringify(nonce)}`
                );
                expect(published).to.equal(false);
            });
        }

        it("should restore built-in behaviour after clearPowProvider", () => {
            const provider = async () => "0000000000000000";
            Zenon.setPowProvider(provider);
            expect(Zenon.getPowProvider()).to.equal(provider);

            Zenon.clearPowProvider();
            expect(Zenon.getPowProvider()).to.be.undefined;
        });
    });

    describe("wire-format / serialization (bigint amount)", () => {
        it("AccountBlockTemplate.toJson() serializes bigint amount to decimal string", () => {
            const tx = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserSend,
                toAddress: Address.parse(ADDRESS_B),
                amount: BigInt("5000000000"),
                tokenStandard: ZNN_ZTS,
                data: Buffer.from([])
            });
            const json = tx.toJson();
            expect(json.amount).to.equal("5000000000");
            expect(typeof json.amount).to.equal("string");
        });

        it("AccountBlockTemplate.toString() does not throw with bigint amount", () => {
            const tx = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserSend,
                toAddress: Address.parse(ADDRESS_B),
                amount: 15000n * 100000000n,
                tokenStandard: ZNN_ZTS,
                data: Buffer.from([])
            });
            expect(() => tx.toString()).to.not.throw();
            const str = tx.toString();
            expect(str).to.include('"amount":"1500000000000"');
        });

        it("getTxHash produces identical hash before and after bigint amount round-trip", () => {
            const address = Address.parse("z1qqjnwjjpnue8xmmpanz6csze6tcmtzzdtfsww7");
            const toAddress = Address.parse("z1qzal6c5s9rjnnxd2z7dvdhjxpmmj4fmw56a0mz");
            const amount = BigInt("100000000");

            const tx1 = new AccountBlockTemplate({
                version: 1,
                chainIdentifier: 1,
                blockType: BlockTypeEnum.UserSend,
                previousHash: EMPTY_HASH,
                height: 1,
                momentumAcknowledged: new HashHeight(EMPTY_HASH, 0),
                address,
                toAddress,
                amount,
                tokenStandard: ZNN_ZTS,
                fromBlockHash: EMPTY_HASH,
                data: Buffer.from([]),
                fusedPlasma: 0,
                difficulty: 0,
                nonce: "0000000000000000"
            });

            // Round-trip through JSON — simulates what a node would do on receive
            const json = tx1.toJson();
            const tx2 = AccountBlockTemplate.fromJson(json);

            expect(getTxHash(tx2).toString()).to.equal(getTxHash(tx1).toString());
        });
    });

    describe("prepareBlock", () => {
        it("should prepare a block without publishing it", async () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 9));
            let published = false;

            const zenon = makeZenon({
                ledger: {
                    getFrontierAccountBlock: async () => ({ height: 5, hash: Hash.parse(HASH_A) }),
                    publishRawTransaction: async (tx: AccountBlockTemplate) => {
                        published = true;
                        return tx;
                    }
                }
            });

            const transaction = new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserSend,
                toAddress: Address.parse(ADDRESS_B),
                amount: BigInt(100),
                tokenStandard: ZNN_ZTS,
                data: Buffer.from([])
            });

            const result = await prepareBlock(zenon as any, transaction, keyPair);

            expect(published).to.be.false;
            expect(result.height).to.equal(6);
            expect(result.previousHash.toString()).to.equal(HASH_A);
            expect(result.hash.toString()).to.have.length(64);
            expect(result.signature.length).to.be.greaterThan(0);
            expect(result.address.toString()).to.equal(keyPair.getAddress().toString());
        });

        describe("amount", () => {
            const keyPair = KeyPair.fromPrivateKey(Buffer.alloc(32, 9));
            const sendOf = (amount: unknown) => new AccountBlockTemplate({
                blockType: BlockTypeEnum.UserSend,
                toAddress: Address.parse(ADDRESS_B),
                amount: amount as bigint,
                tokenStandard: ZNN_ZTS,
                data: Buffer.from([])
            });
            // Counts node requests, so a rejection can be shown to come first.
            const countingZenon = () => {
                const calls: string[] = [];
                const zenon = makeZenon({
                    ledger: {
                        getFrontierAccountBlock: async () => { calls.push("getFrontierAccountBlock"); return null; },
                        publishRawTransaction: async (tx: AccountBlockTemplate) => { calls.push("publish"); return tx; }
                    }
                });
                return { zenon: zenon as unknown as Zenon, calls };
            };
            const rejection = async (promise: Promise<unknown>): Promise<ZnnAccountBlockException> => {
                try {
                    await promise;
                } catch (err) {
                    return err as ZnnAccountBlockException;
                }
                throw new Error("expected a rejection");
            };
            const mockZenon = () => makeZenon() as unknown as Zenon;

            it("rejects amounts the hash would not match, before any request", async () => {
                for (const amount of [-1, 1.5, -1n, 2n ** 256n, "-1", "1.5", "1e3", "", "0x", "12abc"]) {
                    const { zenon, calls } = countingZenon();
                    const error = await rejection(prepareBlock(zenon, sendOf(amount), keyPair));
                    expect(error, `amount ${String(amount)}`).to.be.instanceOf(ZnnAccountBlockException);
                    expect(error.code).to.equal("INVALID_TEMPLATE");
                    expect(error.stage).to.equal("input");
                    expect(calls, `amount ${String(amount)}`).to.deep.equal([]);
                }
            });

            it("rejects them in send() too, without publishing", async () => {
                const { zenon, calls } = countingZenon();
                const error = await rejection(send(zenon, sendOf(-1), keyPair));
                expect(error).to.be.instanceOf(ZnnAccountBlockException);
                expect(calls).to.deep.equal([]);
            });

            it("hashes and serializes a hex string amount as the same value", async () => {
                const result = await prepareBlock(mockZenon(), sendOf("0x10"), keyPair);

                expect(result.amount).to.equal(16n);
                expect(result.toJson().amount).to.equal("16");
                expect(getTxHash(result).toString()).to.equal(result.hash.toString());
            });

            it("hashes and serializes an integer number above 2^53 as the same value", async () => {
                const result = await prepareBlock(mockZenon(), sendOf(2 ** 60), keyPair);

                expect(result.toJson().amount).to.equal("1152921504606846976");
                expect(getTxHash(result).toString()).to.equal(result.hash.toString());
            });

            it("still accepts bigint, safe integer and decimal string amounts", async () => {
                for (const [amount, expected] of [[100n, "100"], [100, "100"], ["100", "100"], [0n, "0"]] as const) {
                    const result = await prepareBlock(mockZenon(), sendOf(amount), keyPair);
                    expect(result.toJson().amount).to.equal(expected);
                }
            });
        });

        describe("dynamic plasma fused amount (zero difficulty)", () => {
            const prepare = async (quote: any, momentum: any) => {
                const zenon = makeZenon({
                    ledger: {
                        getFrontierMomentum: async () => ({ hash: Hash.parse(HASH_B), height: 10, ...momentum })
                    },
                    embedded: { plasma: { getRequiredPoWForAccountBlock: async () => quote } }
                });
                const transaction = new AccountBlockTemplate({
                    blockType: BlockTypeEnum.UserSend,
                    toAddress: Address.parse(ADDRESS_B),
                    amount: BigInt(100),
                    tokenStandard: ZNN_ZTS,
                    data: Buffer.from([])
                });
                return prepareBlock(zenon as any, transaction, KeyPair.fromPrivateKey(Buffer.alloc(32, 9)));
            };

            it("should use ceil(basePlasma * nextFusionPrice / 1000) when the price exceeds 1000", async () => {
                const result = await prepare(
                    { requiredDifficulty: 0, basePlasma: 21000, availablePlasma: 25200 },
                    { nextFusionPrice: 1200 }
                );

                expect(result.fusedPlasma).to.equal(25200);
                expect(result.difficulty).to.equal(0);
            });

            it("should round the required amount up", async () => {
                const result = await prepare(
                    { requiredDifficulty: 0, basePlasma: 21000, availablePlasma: 30000 },
                    { nextFusionPrice: 1001 }
                );

                // 21000 * 1001 / 1000 = 21021
                expect(result.fusedPlasma).to.equal(21021);
            });

            it("should use basePlasma at the minimum price of 1000", async () => {
                const result = await prepare(
                    { requiredDifficulty: 0, basePlasma: 21000, availablePlasma: 21000 },
                    { nextFusionPrice: 1000 }
                );

                expect(result.fusedPlasma).to.equal(21000);
            });

            it("should fail closed when available plasma is below the price-scaled amount", async () => {
                let error: unknown;
                try {
                    await prepare(
                        { requiredDifficulty: 0, basePlasma: 21000, availablePlasma: 21000 },
                        { nextFusionPrice: 1200 }
                    );
                } catch (e) {
                    error = e;
                }

                expect(error).to.be.instanceOf(Error);
                expect((error as Error).message).to.contain("below the required fused plasma");
            });

            for (const badPrice of [undefined, 0, 999, -5, 1.5, Number.NaN]) {
                it(`should fail closed on invalid nextFusionPrice ${badPrice}`, async () => {
                    let error: unknown;
                    try {
                        await prepare(
                            { requiredDifficulty: 0, basePlasma: 21000, availablePlasma: 99999 },
                            { nextFusionPrice: badPrice }
                        );
                    } catch (e) {
                        error = e;
                    }

                    expect(error).to.be.instanceOf(Error);
                    expect((error as Error).message).to.contain("Invalid nextFusionPrice");
                });
            }

            describe("with the quote's requiredFusedPlasma", () => {
                it("should use the quote's amount when the price rose after the momentum was read", async () => {
                    const result = await prepare(
                        { requiredDifficulty: 0, basePlasma: 21000, availablePlasma: 25200, requiredFusedPlasma: 25200 },
                        { nextFusionPrice: 1000 }
                    );

                    expect(result.fusedPlasma).to.equal(25200);
                });

                it("should use the quote's amount when the frontier momentum carries no price", async () => {
                    const result = await prepare(
                        { requiredDifficulty: 0, basePlasma: 21000, availablePlasma: 21000, requiredFusedPlasma: 21000 },
                        {}
                    );

                    expect(result.fusedPlasma).to.equal(21000);
                });

                const badQuotes: [string, number][] = [
                    ["below basePlasma", 20999],
                    ["above availablePlasma", 25201],
                    ["not an integer", 21000.5],
                    ["NaN", Number.NaN]
                ];
                for (const [label, requiredFusedPlasma] of badQuotes) {
                    it(`should fail closed when requiredFusedPlasma is ${label}`, async () => {
                        let error: unknown;
                        try {
                            await prepare(
                                { requiredDifficulty: 0, basePlasma: 21000, availablePlasma: 25200, requiredFusedPlasma },
                                { nextFusionPrice: 1000 }
                            );
                        } catch (e) {
                            error = e;
                        }

                        expect(error).to.be.instanceOf(Error);
                        expect((error as Error).message).to.contain("Invalid requiredFusedPlasma");
                    });
                }
            });
        });
    });
});
