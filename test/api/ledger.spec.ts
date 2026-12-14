import { expect } from "chai";
import { LedgerApi } from "../../src/api/ledger.js";
import {
    AccountBlock,
    AccountBlockConfirmationDetail,
    AccountBlockList,
    AccountBlockTemplate,
    AccountInfo,
    BlockTypeEnum,
    DetailedMomentumList,
    Momentum,
    MomentumList,
    ProducerSchedule,
    StateProof
} from "../../src/model/nom/index.js";
import { Address, Hash } from "../../src/model/primitives/index.js";
import { MockClient } from "./mockClient.js";

const ADDRESS = "z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f";
const OTHER_ADDRESS = "z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp";
const TOKEN_STANDARD = "zts1znnxxxxxxxxxxxxx9z4ulx";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);
const HASH_D = "d".repeat(64);
const HASH_E = "e".repeat(64);
const HASH_F = "f".repeat(64);
const HASH_1 = "1".repeat(64);
const HASH_2 = "2".repeat(64);
const HASH_3 = "3".repeat(64);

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

const makeAccountBlockJson = (overrides: Record<string, any> = {}) => ({
    version: 1,
    chainIdentifier: 1,
    blockType: 2,
    hash: HASH_A,
    previousHash: HASH_B,
    height: 10,
    momentumAcknowledged: { hash: HASH_C, height: 9 },
    address: ADDRESS,
    toAddress: OTHER_ADDRESS,
    amount: "1000",
    tokenStandard: TOKEN_STANDARD,
    fromBlockHash: HASH_D,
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
    changesHash: HASH_E,
    confirmationDetail: {
        numConfirmations: 2,
        momentumHeight: 100,
        momentumHash: HASH_F,
        momentumTimestamp: 1700000000
    },
    ...overrides
});

const makeAccountBlockListJson = (overrides: Record<string, any> = {}) => ({
    count: 1,
    list: [makeAccountBlockJson()],
    more: false,
    ...overrides
});

const ACCOUNT_HEADER_JSON = {
    address: ADDRESS,
    hash: HASH_1,
    height: 1
};

const makeMomentumJson = (overrides: Record<string, any> = {}) => ({
    version: 1,
    chainIdentifier: 1,
    hash: HASH_2,
    previousHash: HASH_3,
    height: 100,
    timestamp: 1700000000,
    data: "3q2+7w==",
    content: [ACCOUNT_HEADER_JSON],
    changesHash: HASH_A,
    publicKey: "pub",
    signature: "sig",
    producer: OTHER_ADDRESS,
    ...overrides
});

const makeMomentumListJson = (overrides: Record<string, any> = {}) => ({
    count: 1,
    list: [makeMomentumJson()],
    ...overrides
});

const makeDetailedMomentumListJson = (overrides: Record<string, any> = {}) => ({
    count: 1,
    list: [{
        blocks: [makeAccountBlockJson()],
        momentum: makeMomentumJson()
    }],
    ...overrides
});

describe("LedgerApi", () => {
    let ledgerApi: LedgerApi;
    let mockClient: MockClient;

    beforeEach(() => {
        mockClient = new MockClient();
        ledgerApi = new LedgerApi();
        ledgerApi.setClient(mockClient);
    });

    describe("publishRawTransaction", () => {
        it("should publish a transaction template successfully", async () => {
            const template = new AccountBlockTemplate({ blockType: BlockTypeEnum.UserSend });
            mockClient.setMockResponse("ledger.publishRawTransaction", null);

            const result = await ledgerApi.publishRawTransaction(template);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.publishRawTransaction");
            expect(lastCall!.parameters).to.deep.equal([template.toJson()]);
            expect(result).to.equal(template);
        });

        it("should throw when the RPC returns an error", async () => {
            const template = new AccountBlockTemplate({ blockType: BlockTypeEnum.UserSend });
            mockClient.setMockResponse("ledger.publishRawTransaction", "failure");

            let error: Error | null = null;
            try {
                await ledgerApi.publishRawTransaction(template);
            } catch (err) {
                error = err as Error;
            }

            expect(error).to.exist;
            expect(error!.message).to.equal("Error publishing transaction: failure (code=NETWORK_ERROR)");
        });
    });

    describe("getUnconfirmedBlocksByAddress", () => {
        it("should fetch and parse unconfirmed blocks", async () => {
            const mockResponse = makeAccountBlockListJson();
            mockClient.setMockResponse("ledger.getUnconfirmedBlocksByAddress", mockResponse);

            const address = Address.parse(ADDRESS);
            const result = await ledgerApi.getUnconfirmedBlocksByAddress(address, 1, 5);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getUnconfirmedBlocksByAddress");
            expect(lastCall!.parameters).to.deep.equal([address.toString(), 1, 5]);

            expect(result).to.be.instanceOf(AccountBlockList);
            expect(result.count).to.equal(1);
            expect(result.list[0]).to.be.instanceOf(AccountBlock);
            expect(result.list[0].amount.toString()).to.equal("1000");
            expect(result.list[0].token?.symbol).to.equal("ZNN");
            expect(result.list[0].confirmationDetail).to.be.instanceOf(AccountBlockConfirmationDetail);
        });
    });

    describe("getUnreceivedBlocksByAddress", () => {
        it("should fetch and parse unreceived blocks", async () => {
            const mockResponse = makeAccountBlockListJson();
            mockClient.setMockResponse("ledger.getUnreceivedBlocksByAddress", mockResponse);

            const address = Address.parse(ADDRESS);
            const result = await ledgerApi.getUnreceivedBlocksByAddress(address, 0, 10);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getUnreceivedBlocksByAddress");
            expect(lastCall!.parameters).to.deep.equal([address.toString(), 0, 10]);

            expect(result).to.be.instanceOf(AccountBlockList);
            expect(result.list[0].hash.toString()).to.equal(HASH_A);
        });
    });

    describe("getFrontierAccountBlock", () => {
        it("should return a frontier account block when present", async () => {
            const mockResponse = makeAccountBlockJson();
            mockClient.setMockResponse("ledger.getFrontierAccountBlock", mockResponse);

            const address = Address.parse(ADDRESS);
            const result = await ledgerApi.getFrontierAccountBlock(address);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getFrontierAccountBlock");
            expect(lastCall!.parameters).to.deep.equal([address.toString()]);

            expect(result).to.be.instanceOf(AccountBlock);
            expect(result!.hash.toString()).to.equal(HASH_A);
        });

        it("should return null when no frontier block exists", async () => {
            mockClient.setMockResponse("ledger.getFrontierAccountBlock", null);

            const address = Address.parse(ADDRESS);
            const result = await ledgerApi.getFrontierAccountBlock(address);

            expect(result).to.equal(null);
        });
    });

    describe("getAccountBlockByHash", () => {
        it("should fetch a block by hash", async () => {
            const mockResponse = makeAccountBlockJson({ hash: HASH_B });
            mockClient.setMockResponse("ledger.getAccountBlockByHash", mockResponse);

            const hash = Hash.parse(HASH_B);
            const result = await ledgerApi.getAccountBlockByHash(hash);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getAccountBlockByHash");
            expect(lastCall!.parameters).to.deep.equal([hash.toString()]);

            expect(result).to.be.instanceOf(AccountBlock);
            expect(result!.hash.toString()).to.equal(HASH_B);
        });

        it("should return null when the block is missing", async () => {
            mockClient.setMockResponse("ledger.getAccountBlockByHash", null);

            const result = await ledgerApi.getAccountBlockByHash(Hash.parse(HASH_A));

            expect(result).to.equal(null);
        });
    });

    describe("getAccountBlocksByHeight", () => {
        it("should fetch blocks by height", async () => {
            const mockResponse = makeAccountBlockListJson();
            mockClient.setMockResponse("ledger.getAccountBlocksByHeight", mockResponse);

            const address = Address.parse(ADDRESS);
            const result = await ledgerApi.getAccountBlocksByHeight(address, 2, 3);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getAccountBlocksByHeight");
            expect(lastCall!.parameters).to.deep.equal([address.toString(), 2, 3]);

            expect(result).to.be.instanceOf(AccountBlockList);
            expect(result.list).to.have.length(1);
        });
    });

    describe("getAccountBlocksByPage", () => {
        it("should fetch blocks by page", async () => {
            const mockResponse = makeAccountBlockListJson();
            mockClient.setMockResponse("ledger.getAccountBlocksByPage", mockResponse);

            const address = Address.parse(ADDRESS);
            const result = await ledgerApi.getAccountBlocksByPage(address, 4, 5);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getAccountBlocksByPage");
            expect(lastCall!.parameters).to.deep.equal([address.toString(), 4, 5]);

            expect(result).to.be.instanceOf(AccountBlockList);
            expect(result.more).to.equal(false);
        });
    });

    describe("getAccountInfoByAddress", () => {
        it("should fetch and parse account info", async () => {
            const mockResponse = {
                address: ADDRESS,
                accountHeight: 5,
                balanceInfoMap: {
                    [TOKEN_STANDARD]: {
                        token: TOKEN_JSON,
                        balance: "1000"
                    }
                }
            };

            mockClient.setMockResponse("ledger.getAccountInfoByAddress", mockResponse);

            const address = Address.parse(ADDRESS);
            const result = await ledgerApi.getAccountInfoByAddress(address);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getAccountInfoByAddress");
            expect(lastCall!.parameters).to.deep.equal([address.toString()]);

            expect(result).to.be.instanceOf(AccountInfo);
            expect(result!.blockCount).to.equal(5);
            expect(result!.balanceInfoMap[TOKEN_STANDARD].balance.toString()).to.equal("1000");
            expect(result!.balanceInfoMap[TOKEN_STANDARD].token.symbol).to.equal("ZNN");
        });

        it("should return null when account info is missing", async () => {
            mockClient.setMockResponse("ledger.getAccountInfoByAddress", null);

            const address = Address.parse(ADDRESS);
            const result = await ledgerApi.getAccountInfoByAddress(address);

            expect(result).to.equal(null);
        });
    });

    describe("getFrontierMomentum", () => {
        it("should fetch the frontier momentum", async () => {
            const mockResponse = makeMomentumJson();
            mockClient.setMockResponse("ledger.getFrontierMomentum", mockResponse);

            const result = await ledgerApi.getFrontierMomentum();

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getFrontierMomentum");
            expect(lastCall!.parameters).to.deep.equal([]);

            expect(result).to.be.instanceOf(Momentum);
            expect(result.height).to.equal(100);
            expect(result.content[0].hash.toString()).to.equal(HASH_1);
        });
    });

    describe("Momentum.fromJson data bound", () => {
        const base = {
            version: 3, chainIdentifier: 1, hash: HASH_A, previousHash: HASH_B, height: 1, timestamp: 1,
            content: [], changesHash: HASH_C, publicKey: "", signature: "", producer: ADDRESS,
        };

        it("refuses a non-string data before allocating", () => {
            for (const data of [{ length: 1e9 }, 5, [1], undefined]) {
                expect(() => Momentum.fromJson({ ...base, data }), JSON.stringify(data)).to.throw(TypeError);
            }
        });

        it("refuses data past 16384 bytes and accepts exactly 16384", () => {
            expect(() => Momentum.fromJson({ ...base, data: Buffer.alloc(16_385).toString("base64") })).to.throw(RangeError);
            expect(Momentum.fromJson({ ...base, data: Buffer.alloc(16_384).toString("base64") }).data).to.have.length(16_384);
            expect(Momentum.fromJson({ ...base, data: "" }).data).to.have.length(0);
        });
    });

    describe("getMomentumHeaders", () => {
        const header = {
            version: 3, chainIdentifier: 1, hash: HASH_A, previousHash: HASH_B, height: 5, timestamp: 50,
            dataHash: HASH_C, contentHash: HASH_D, changesHash: HASH_A, nextFusionPrice: 1, nextWorkPrice: 2,
            stateRoot: HASH_B, nextScheduleHash: HASH_C, publicKey: "AA==", signature: "AA==",
        };

        it("should send height and count and parse the list", async () => {
            mockClient.setMockResponse("ledger.getMomentumHeaders", { count: 9, list: [header] });

            const result = await ledgerApi.getMomentumHeaders(5, 1);

            expect(mockClient.getLastCall()!.method).to.equal("ledger.getMomentumHeaders");
            expect(mockClient.getLastCall()!.parameters).to.deep.equal([5, 1]);
            expect(result.count).to.equal(9);
            expect(result.list[0].stateRoot.toString()).to.equal(HASH_B);
        });

        it("should refuse a count above the page size and a zero height", async () => {
            for (const call of [() => ledgerApi.getMomentumHeaders(5, 1025), () => ledgerApi.getMomentumHeaders(0, 1)]) {
                let error: unknown;
                try { await call(); } catch (e) { error = e; }
                expect(error).to.be.instanceOf(Error);
            }
            expect(mockClient.getCallHistory()).to.have.length(0);
        });
    });

    describe("getProducerSchedule", () => {
        const producers = [ADDRESS, OTHER_ADDRESS];

        it("should send the hash and parse tick, producers and hash", async () => {
            mockClient.setMockResponse("ledger.getProducerSchedule", { tick: 7, producers, hash: HASH_C });

            const result = await ledgerApi.getProducerSchedule(Hash.parse(HASH_A));

            expect(mockClient.getLastCall()!.method).to.equal("ledger.getProducerSchedule");
            expect(mockClient.getLastCall()!.parameters).to.deep.equal([HASH_A]);
            expect(result!.tick).to.equal(7);
            expect(result!.producers.map((a) => a.toString())).to.deep.equal(producers);
            expect(result!.hash.toString()).to.equal(HASH_C);
        });

        it("should return null for a null answer", async () => {
            mockClient.setMockResponse("ledger.getProducerSchedule", null);
            expect(await ledgerApi.getProducerSchedule(Hash.parse(HASH_A))).to.equal(null);
        });

        it("should refuse malformed schedules with a TypeError", () => {
            const base = { tick: 1, producers, hash: HASH_C };
            for (const bad of [
                { ...base, producers: "z1" },
                { ...base, producers: new Array(1025).fill(ADDRESS) },
                { ...base, producers: [5] },
                { ...base, tick: -1 },
                { ...base, tick: 2 ** 53 },
            ]) {
                expect(() => ProducerSchedule.fromJson(bad)).to.throw(TypeError);
            }
        });
    });

    describe("getMomentumBeforeTime", () => {
        it("should fetch momentum before a given time", async () => {
            const mockResponse = makeMomentumJson({ height: 50 });
            mockClient.setMockResponse("ledger.getMomentumBeforeTime", mockResponse);

            const result = await ledgerApi.getMomentumBeforeTime(123);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getMomentumBeforeTime");
            expect(lastCall!.parameters).to.deep.equal([123]);

            expect(result).to.be.instanceOf(Momentum);
            expect(result!.height).to.equal(50);
        });

        it("should return null when no momentum exists", async () => {
            mockClient.setMockResponse("ledger.getMomentumBeforeTime", null);

            const result = await ledgerApi.getMomentumBeforeTime(123);

            expect(result).to.equal(null);
        });
    });

    describe("getMomentumByHash", () => {
        it("should fetch momentum by hash", async () => {
            const mockResponse = makeMomentumJson({ hash: HASH_B });
            mockClient.setMockResponse("ledger.getMomentumByHash", mockResponse);

            const hash = Hash.parse(HASH_B);
            const result = await ledgerApi.getMomentumByHash(hash);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getMomentumByHash");
            expect(lastCall!.parameters).to.deep.equal([hash.toString()]);

            expect(result).to.be.instanceOf(Momentum);
            expect(result!.hash.toString()).to.equal(HASH_B);
        });
    });

    describe("getMomentumsByHeight", () => {
        it("should fetch momentums by height", async () => {
            const mockResponse = makeMomentumListJson();
            mockClient.setMockResponse("ledger.getMomentumsByHeight", mockResponse);

            const result = await ledgerApi.getMomentumsByHeight(10, 2);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getMomentumsByHeight");
            expect(lastCall!.parameters).to.deep.equal([10, 2]);

            expect(result).to.be.instanceOf(MomentumList);
            expect(result.list[0]).to.be.instanceOf(Momentum);
        });
    });

    describe("getMomentumsByPage", () => {
        it("should fetch momentums by page", async () => {
            const mockResponse = makeMomentumListJson();
            mockClient.setMockResponse("ledger.getMomentumsByPage", mockResponse);

            const result = await ledgerApi.getMomentumsByPage(1, 3);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getMomentumsByPage");
            expect(lastCall!.parameters).to.deep.equal([1, 3]);

            expect(result).to.be.instanceOf(MomentumList);
            expect(result.count).to.equal(1);
        });
    });

    describe("getDetailedMomentumsByHeight", () => {
        it("should fetch detailed momentums", async () => {
            const mockResponse = makeDetailedMomentumListJson();
            mockClient.setMockResponse("ledger.getDetailedMomentumsByHeight", mockResponse);

            const result = await ledgerApi.getDetailedMomentumsByHeight(1, 1);

            const lastCall = mockClient.getLastCall();
            expect(lastCall).to.exist;
            expect(lastCall!.method).to.equal("ledger.getDetailedMomentumsByHeight");
            expect(lastCall!.parameters).to.deep.equal([1, 1]);

            expect(result).to.be.instanceOf(DetailedMomentumList);
            expect(result!.list[0].blocks[0]).to.be.instanceOf(AccountBlock);
            expect(result!.list[0].momentum).to.be.instanceOf(Momentum);
        });

        it("should return null when no detailed momentums exist", async () => {
            mockClient.setMockResponse("ledger.getDetailedMomentumsByHeight", null);

            const result = await ledgerApi.getDetailedMomentumsByHeight(1, 1);

            expect(result).to.equal(null);
        });
    });

    describe("getStateRoot", () => {
        it("should request the state root at a height", async () => {
            mockClient.setMockResponse("ledger.getStateRoot", HASH_A);

            const result = await ledgerApi.getStateRoot(7);

            expect(mockClient.getLastCall()!.method).to.equal("ledger.getStateRoot");
            expect(mockClient.getLastCall()!.parameters).to.deep.equal([7]);
            expect(result).to.be.instanceOf(Hash);
            expect(result.toString()).to.equal(HASH_A);
        });

        it("should reject a height below 1", async () => {
            let error: unknown;
            try {
                await ledgerApi.getStateRoot(0);
            } catch (e) {
                error = e;
            }
            expect(error).to.be.instanceOf(Error);
            expect(mockClient.getCallHistory()).to.have.length(0);
        });
    });

    describe("getProof", () => {
        it("should send the key base64-encoded and decode an inclusion proof", async () => {
            mockClient.setMockResponse("ledger.getProof", {
                value: Buffer.from([1, 2, 3]).toString("base64"),
                proof: Buffer.from([4, 5]).toString("base64"),
                root: HASH_B
            });

            const result = await ledgerApi.getProof(9, Uint8Array.of(0xde, 0xad));

            expect(mockClient.getLastCall()!.method).to.equal("ledger.getProof");
            expect(mockClient.getLastCall()!.parameters).to.deep.equal([9, "3q0="]);
            expect(result).to.be.instanceOf(StateProof);
            expect([...result.value!]).to.deep.equal([1, 2, 3]);
            expect([...result.proof]).to.deep.equal([4, 5]);
            expect(result.root.toString()).to.equal(HASH_B);
        });

        it("should decode an absence proof with a null value", async () => {
            mockClient.setMockResponse("ledger.getProof", { value: null, proof: "AA==", root: HASH_B });

            const result = await ledgerApi.getProof(9, Uint8Array.of(1));

            expect(result.value).to.equal(null);
            expect(result.toJson().value).to.equal(null);
        });
    });

    describe("StateProof.fromJson bounds", () => {
        const root = HASH_B;
        const b64 = (n: number) => Buffer.alloc(n, 1).toString("base64");

        it("refuses a non-string proof or value before allocating", () => {
            for (const proof of [{ length: 1073741824 }, 5, [1], null]) {
                expect(() => StateProof.fromJson({ value: null, proof, root }), JSON.stringify(proof))
                    .to.throw(TypeError);
            }
            expect(() => StateProof.fromJson({ value: { length: 1073741824 }, proof: "AA==", root }))
                .to.throw(TypeError);
        });

        it("refuses a proof past 8293 bytes", () => {
            expect(() => StateProof.fromJson({ value: null, proof: "A".repeat(11_061), root })).to.throw(RangeError);
            // One character past the exact length, which decodes to the
            // same 8 293 bytes.
            expect(() => StateProof.fromJson({ value: null, proof: b64(8_293) + "\n", root })).to.throw(RangeError);
            // 11 060 characters without padding decode to 8 295 bytes.
            expect(() => StateProof.fromJson({ value: null, proof: "A".repeat(11_060), root })).to.throw(RangeError);
        });

        it("refuses a value of 87 385 characters", () => {
            expect(() => StateProof.fromJson({ value: "A".repeat(87_385), proof: "AA==", root })).to.throw(RangeError);
        });

        it("refuses a proof of 8294 bytes and a value of 65537 bytes", () => {
            expect(() => StateProof.fromJson({ value: null, proof: b64(8_294), root })).to.throw(RangeError);
            expect(() => StateProof.fromJson({ value: b64(65_537), proof: "AA==", root })).to.throw(RangeError);
        });

        it("accepts a proof of exactly 8293 bytes and a value of exactly 65536 bytes", () => {
            const result = StateProof.fromJson({ value: b64(65_536), proof: b64(8_293), root });
            expect(result.value!.length).to.equal(65_536);
            expect(result.proof.length).to.equal(8_293);
        });
    });

    describe("momentum stateRoot", () => {
        it("should round-trip a momentum that carries a state root", () => {
            const json = { ...makeMomentumListJson().list[0], stateRoot: HASH_C };

            const momentum = Momentum.fromJson(json);

            expect(momentum.stateRoot!.toString()).to.equal(HASH_C);
            expect(momentum.toJson().stateRoot).to.equal(HASH_C);
        });

        it("should leave stateRoot null and omit it for a momentum without one", () => {
            const momentum = Momentum.fromJson(makeMomentumListJson().list[0]);

            expect(momentum.stateRoot).to.equal(null);
            expect(momentum.toJson()).to.not.have.property("stateRoot");
        });

        it("reads a pre-spork zero stateRoot as the zero hash, not null", () => {
            const zero = "0".repeat(64);
            const momentum = Momentum.fromJson({ ...makeMomentumListJson().list[0], stateRoot: zero });

            expect(momentum.stateRoot).to.not.equal(null);
            expect(momentum.stateRoot!.toString()).to.equal(zero);
        });
    });
});
