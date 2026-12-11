import { expect } from "chai";
import { verifyAsync } from "@noble/ed25519";
import { schnorr } from "@noble/curves/secp256k1.js";
import { Crypto } from "../../../src/crypto/crypto.js";
import { PtlcApi } from "../../../src/api/embedded/ptlc.js";
import { Ptlc as PtlcContract } from "../../../src/embedded/index.js";
import { PtlcInfo, PtlcReclaimLock } from "../../../src/model/embedded/ptlc.js";
import { AccountBlockTemplate } from "../../../src/model/nom/index.js";
import {
    Address,
    EMPTY_ADDRESS,
    Hash,
    PTLC_ADDRESS,
    TokenStandard,
    ZNN_ZTS
} from "../../../src/model/primitives/index.js";
import {
    PTLC_POINT_TYPE_BIP340,
    PTLC_POINT_TYPE_ED25519,
    PTLC_POINT_TYPE_SECP256K1_POINT
} from "../../../src/api/embedded/constants.js";
import { KeyPair } from "../../../src/wallet/keyPair.js";
import { arrayify } from "../../../src/utilities/bytes.js";

import { MockClient } from "../mockClient.js";

const hex = (value: string) => Buffer.from(value, "hex");
const toHex = (value: Uint8Array) => Buffer.from(value).toString("hex");

const ADDRESS = "z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f";
const ZNN = "zts1znnxxxxxxxxxxxxx9z4ulx";
const HASH_A = "a".repeat(64);

describe("PtlcApi", () => {
    let ptlcApi: PtlcApi;
    let mockClient: MockClient;

    beforeEach(() => {
        mockClient = new MockClient();
        ptlcApi = new PtlcApi();
        ptlcApi.setClient(mockClient);
    });

    describe("constants", () => {
        it("PTLC_ADDRESS bytes are the fixed address the node hashes", () => {
            // go-zenon e4d3b59 vm/embedded/definition/
            // ptlc_message_test.go (comment on the preimage layout).
            expect(toHex(PTLC_ADDRESS.getBytes()))
                .to.equal("01b3b6e5adcb4c15ff06318c6318c6318c6318c6");
        });

        it("point types match the node", () => {
            expect(PTLC_POINT_TYPE_ED25519).to.equal(0);
            expect(PTLC_POINT_TYPE_BIP340).to.equal(1);
            expect(PTLC_POINT_TYPE_SECP256K1_POINT).to.equal(2);
        });
    });

    describe("getById", () => {
        it("parses the recorded node response", async () => {
            // Recorded by go-zenon e4d3b59 vm/embedded/tests/
            // ptlc_test.go (ptlcApi.GetById on the Create entry).
            mockClient.setMockResponse("embedded.ptlc.getById", {
                id: "b228343cbc272f38186bb6bf8fcbb49843194d0ef48df2d652561b3fe9bb62da",
                timeLocked: "z1qzal6c5s9rjnnxd2z7dvdhjxpmmj4fmw56a0mz",
                tokenStandard: ZNN,
                amount: "1000000000",
                expirationTime: 1000000300,
                pointType: 0,
                pointLock: "tUJu3P7Drp25XP662lIjyFlFpvj8bWUpyC+0y5YTzXM=",
                destination: ADDRESS
            });
            const id = Hash.parse("b228343cbc272f38186bb6bf8fcbb49843194d0ef48df2d652561b3fe9bb62da");

            const result = await ptlcApi.getById(id);

            const lastCall = mockClient.getLastCall();
            expect(lastCall!.method).to.equal("embedded.ptlc.getById");
            expect(lastCall!.parameters).to.deep.equal([id.toString()]);
            expect(result).to.be.instanceOf(PtlcInfo);
            expect(result.id.toString()).to.equal(id.toString());
            expect(result.timeLocked.toString()).to.equal("z1qzal6c5s9rjnnxd2z7dvdhjxpmmj4fmw56a0mz");
            expect(result.tokenStandard.toString()).to.equal(ZNN);
            expect(result.amount).to.equal(1000000000n);
            expect(result.expirationTime).to.equal(1000000300);
            expect(result.pointType).to.equal(0);
            expect(result.pointLock.length).to.equal(32);
            expect(toHex(result.pointLock)).to.equal(
                Buffer.from("tUJu3P7Drp25XP662lIjyFlFpvj8bWUpyC+0y5YTzXM=", "base64").toString("hex")
            );
            expect(result.destination.toString()).to.equal(EMPTY_ADDRESS.toString());
        });

        it("rejects when the client fails", async () => {
            // No mock response set: the client rejects the request.
            let failed = false;
            try {
                await ptlcApi.getById(Hash.parse(HASH_A));
            } catch {
                failed = true;
            }
            expect(failed).to.equal(true);
        });
    });

    describe("getReclaimLockById", () => {
        it("parses a reclaim lock", async () => {
            const lock = Buffer.alloc(32, 0x22);
            mockClient.setMockResponse("embedded.ptlc.getReclaimLockById", {
                id: HASH_A,
                pointType: 1,
                pointLock: lock.toString("base64")
            });

            const result = await ptlcApi.getReclaimLockById(Hash.parse(HASH_A));

            const lastCall = mockClient.getLastCall();
            expect(lastCall!.method).to.equal("embedded.ptlc.getReclaimLockById");
            expect(lastCall!.parameters).to.deep.equal([HASH_A]);
            expect(result).to.be.instanceOf(PtlcReclaimLock);
            expect(result.id.toString()).to.equal(HASH_A);
            expect(result.pointType).to.equal(1);
            expect(toHex(result.pointLock)).to.equal(lock.toString("hex"));
        });
    });

    describe("builders", () => {
        const id = Hash.parse(HASH_A);
        const destination = Address.fromCore(hex("0022222222222222222222222222222222222222"));
        const pointLock = Buffer.alloc(32, 0x11);
        const reclaimLock = Buffer.alloc(32, 0x33);
        const signature = Buffer.alloc(64, 0x44);
        const token = TokenStandard.parse(ZNN);
        const dataHex = (data: string) => Buffer.from(arrayify(data)).toString("hex");

        it("create", () => {
            const template = ptlcApi.create(token, 1000n, 1700000000, 0, pointLock, destination);
            const expected = PtlcContract.abi.encodeFunctionData("Create", [
                1700000000, 0, pointLock, destination.toString()
            ]);

            expect(template).to.be.instanceOf(AccountBlockTemplate);
            expect(template.toAddress.toString()).to.equal(PTLC_ADDRESS.toString());
            expect(template.tokenStandard.toString()).to.equal(token.toString());
            expect(template.amount).to.equal(1000n);
            expect(template.data.toString("hex")).to.equal(dataHex(expected));
        });

        it("createWithReclaimLock", () => {
            const template = ptlcApi.createWithReclaimLock(
                token, 1000n, 1700000000, 0, pointLock, EMPTY_ADDRESS, 1, reclaimLock
            );
            const expected = PtlcContract.abi.encodeFunctionData("CreateWithReclaimLock", [
                1700000000, 0, pointLock, EMPTY_ADDRESS.toString(), 1, reclaimLock
            ]);

            expect(template.toAddress.toString()).to.equal(PTLC_ADDRESS.toString());
            expect(template.tokenStandard.toString()).to.equal(token.toString());
            expect(template.amount).to.equal(1000n);
            expect(template.data.toString("hex")).to.equal(dataHex(expected));
        });

        it("reclaim", () => {
            const template = ptlcApi.reclaim(id);
            const expected = PtlcContract.abi.encodeFunctionData("Reclaim", [id.getBytes()]);

            expect(template.toAddress.toString()).to.equal(PTLC_ADDRESS.toString());
            expect(template.amount.toString()).to.equal("0");
            expect(template.tokenStandard.toString()).to.equal(ZNN_ZTS.toString());
            expect(template.data.toString("hex")).to.equal(dataHex(expected));
        });

        it("reclaimWithSignature", () => {
            const template = ptlcApi.reclaimWithSignature(id, signature);
            const expected = PtlcContract.abi.encodeFunctionData("ReclaimWithSignature", [
                id.getBytes(), signature
            ]);

            expect(template.toAddress.toString()).to.equal(PTLC_ADDRESS.toString());
            expect(template.amount.toString()).to.equal("0");
            expect(template.tokenStandard.toString()).to.equal(ZNN_ZTS.toString());
            expect(template.data.toString("hex")).to.equal(dataHex(expected));
        });

        it("unlock", () => {
            const template = ptlcApi.unlock(id, signature);
            const expected = PtlcContract.abi.encodeFunctionData("Unlock", [
                id.getBytes(), signature
            ]);

            expect(template.toAddress.toString()).to.equal(PTLC_ADDRESS.toString());
            expect(template.amount.toString()).to.equal("0");
            expect(template.tokenStandard.toString()).to.equal(ZNN_ZTS.toString());
            expect(template.data.toString("hex")).to.equal(dataHex(expected));
        });

        it("proxyUnlock", () => {
            const template = ptlcApi.proxyUnlock(id, destination, signature);
            const expected = PtlcContract.abi.encodeFunctionData("ProxyUnlock", [
                id.getBytes(), destination.toString(), signature
            ]);

            expect(template.toAddress.toString()).to.equal(PTLC_ADDRESS.toString());
            expect(template.amount.toString()).to.equal("0");
            expect(template.tokenStandard.toString()).to.equal(ZNN_ZTS.toString());
            expect(template.data.toString("hex")).to.equal(dataHex(expected));
        });

        it("each method uses a distinct selector", () => {
            const selectors = [
                ptlcApi.create(token, 1n, 1, 0, pointLock, destination),
                ptlcApi.createWithReclaimLock(token, 1n, 1, 0, pointLock, destination, 0, reclaimLock),
                ptlcApi.reclaim(id),
                ptlcApi.reclaimWithSignature(id, signature),
                ptlcApi.unlock(id, signature),
                ptlcApi.proxyUnlock(id, destination, signature)
            ].map((template) => template.data.subarray(0, 4).toString("hex"));
            expect(new Set(selectors).size).to.equal(6);
        });
    });

    // Vectors from go-zenon e4d3b59 vm/embedded/definition/
    // ptlc_message_test.go (TestPtlcUnlockMessageVectors). Vectors with
    // a chain id above 2^53 are left out.
    describe("unlockMessage", () => {
        const entry = "11".repeat(32);
        const rampEntry = Buffer.from(Array.from({ length: 32 }, (_, i) => i)).toString("hex");
        const destination = "0022222222222222222222222222222222222222";
        const otherDestination = "0033333333333333333333333333333333333333";

        const vectors: [string, number, number, string, string, string][] = [
            ["chain-zero", 0, 0, entry, destination, "ab7d242a75992f3c7333b09bd12ba82934f62a8a403fa261d27210e3d1a9bae8"],
            ["chain-one", 1, 0, entry, destination, "6600c6012a55fa02a3d788ca557097b6e9b1b27aeb04346423d329d6a70eeba4"],
            ["chain-69", 69, 0, entry, destination, "b14a5e8b2ac8efb130358e57e162f2bdf48462f3201f2ea1490adb4b6465ac8f"],
            ["chain-uint32-boundary", 4294967296, 0, entry, destination, "fb0c590acdf3babde0159fdd32456404de6149ee053674e56fec7f4be9a02707"],
            ["bip340", 69, 1, entry, destination, "2330bc4573c8cc58161b5e2cad6945f0624de179f9321952ae79b6f91208b645"],
            ["secp256k1-point", 69, 2, entry, destination, "b8fc59364c2f6f7e674eaa3f76d089debebc86ae5b1f3c53b172b1d49c692358"],
            ["entry-identifier", 69, 0, rampEntry, destination, "be7031dd38dea0704a1eeacee259a308293e4d6e6ff1db1bbd18f62c24171c08"],
            ["destination", 69, 0, entry, otherDestination, "6b23a7211b969c4de47cc43a16a80d899d35ad39cee2e8545eab30c4fe0a92fb"]
        ];

        for (const [name, chain, pointType, entryHex, destinationHex, want] of vectors) {
            it(`matches the node vector ${name}`, () => {
                const message = ptlcApi.unlockMessage(
                    chain,
                    pointType,
                    new Hash(hex(entryHex)),
                    Address.fromCore(hex(destinationHex))
                );
                expect(message.toString("hex")).to.equal(want);
            });
        }
    });

    // Vectors from go-zenon e4d3b59 vm/embedded/definition/
    // ptlc_reclaim_test.go (TestPtlcReclaimMessageVectors). Vectors
    // with a value above 2^53 are left out.
    describe("reclaimMessage", () => {
        const rampLock = Buffer.from(Array.from({ length: 32 }, (_, i) => i));

        const terms = (edit: Partial<PtlcInfo> = {}): PtlcInfo => {
            const info = new PtlcInfo(
                new Hash(Buffer.alloc(32, 0x11)),
                Address.fromCore(hex("0022222222222222222222222222222222222222")),
                TokenStandard.fromCore(Buffer.alloc(10, 0x55)),
                0x3b9aca00n,
                1700000000,
                0,
                Buffer.alloc(32, 0x11),
                Address.fromCore(hex("0044444444444444444444444444444444444444"))
            );
            return Object.assign(info, edit);
        };

        const vectors: [string, number, number, Partial<PtlcInfo>, string][] = [
            ["base", 69, 0, {}, "b6fd4d7c9f732211766f9e04cbcfc7ed0d57771cddf601645b71ed11fa7e692b"],
            ["chain-zero", 0, 0, {}, "056ef85081335a8a1507920693dbd6266adbe9ba354114a80326fb70501f5dd7"],
            ["bip340-reclaim", 69, 1, {}, "1cf43f99a8331e729eb7c76ed5370ca466ecb593635ce75e8d491cda7475cadf"],
            ["creator", 69, 0, { timeLocked: Address.fromCore(hex("0033333333333333333333333333333333333333")) }, "70e4b33c933980d87ad8c6551f6c4033062bdb62817f3241b27e11db31b8da56"],
            ["open-destination", 69, 0, { destination: EMPTY_ADDRESS }, "09f9fe595a23a31c62a140993bcce9990f06578e1d7b996792520f5798f2b96b"],
            ["token", 69, 0, { tokenStandard: TokenStandard.fromCore(Buffer.alloc(10, 0x66)) }, "78187a3e26b9373bb2bf72f4c22a5e2f26653d058983c767536d19326615b070"],
            ["amount-one", 69, 0, { amount: 1n }, "b51053faab6fac9c5fea266d01c9dfc497ce14dbe5230632c672ca496a3c2698"],
            ["amount-max", 69, 0, { amount: 2n ** 256n - 1n }, "a05d1cda114918a1ffdce6f4e8294ab2156c1a16deebaae7e001548abf12f596"],
            ["secp256k1-point", 69, 0, { pointType: 2, pointLock: Buffer.concat([Buffer.from([0x02]), Buffer.alloc(32, 0x11)]) }, "e9f7486805038bdff0696b86b4a169399f2353fe09ed9c4c0262ab8b4a650ac5"],
            ["point-lock", 69, 0, { pointLock: rampLock }, "6ba40a6c48d53de71ae09c2b32638ec174c0d629c5f1c17eaa29e9b5eb0e84c7"]
        ];

        for (const [name, chain, reclaimType, edit, want] of vectors) {
            it(`matches the node vector ${name}`, () => {
                const message = ptlcApi.reclaimMessage(chain, reclaimType, terms(edit));
                expect(message.toString("hex")).to.equal(want);
            });
        }

        it("ignores the entry id", () => {
            const base = ptlcApi.reclaimMessage(69, 0, terms());
            const other = ptlcApi.reclaimMessage(69, 0, terms({ id: new Hash(Buffer.alloc(32, 0x99)) }));
            expect(other.toString("hex")).to.equal(base.toString("hex"));
        });

        it("differs from the unlock message over the same fields", () => {
            const info = terms();
            expect(ptlcApi.reclaimMessage(69, 0, info).toString("hex")).to.not.equal(
                ptlcApi.unlockMessage(69, 0, info.id, info.destination).toString("hex")
            );
        });
    });

    describe("signing", () => {
        const keyPair = new KeyPair(Buffer.alloc(32, 0x01));
        const entry = new Hash(Buffer.alloc(32, 0x11));
        const destination = Address.fromCore(hex("0022222222222222222222222222222222222222"));
        const otherDestination = Address.fromCore(hex("0033333333333333333333333333333333333333"));

        // chain-69 vector of ptlc_message_test.go at go-zenon e4d3b59.
        const UNLOCK_CHAIN_69 = hex("b14a5e8b2ac8efb130358e57e162f2bdf48462f3201f2ea1490adb4b6465ac8f");
        // base vector of ptlc_reclaim_test.go at go-zenon e4d3b59.
        const RECLAIM_BASE = hex("b6fd4d7c9f732211766f9e04cbcfc7ed0d57771cddf601645b71ed11fa7e692b");
        // Other unlock vector ("destination") from the same file.
        const UNLOCK_OTHER_DESTINATION = hex("6b23a7211b969c4de47cc43a16a80d899d35ad39cee2e8545eab30c4fe0a92fb");

        const baseInfo = () => new PtlcInfo(
            new Hash(Buffer.alloc(32, 0x11)),
            Address.fromCore(hex("0022222222222222222222222222222222222222")),
            TokenStandard.fromCore(Buffer.alloc(10, 0x55)),
            0x3b9aca00n,
            1700000000,
            0,
            Buffer.alloc(32, 0x11),
            Address.fromCore(hex("0044444444444444444444444444444444444444"))
        );

        it("signUnlock signs the node unlock message", async () => {
            const signature = ptlcApi.signUnlock(keyPair, 69, entry, destination);

            expect(signature.length).to.equal(64);
            expect(await verifyAsync(signature, UNLOCK_CHAIN_69, keyPair.getPublicKey())).to.equal(true);
        });

        it("signUnlock does not verify against another destination", async () => {
            const signature = ptlcApi.signUnlock(keyPair, 69, entry, destination);

            expect(await verifyAsync(signature, UNLOCK_OTHER_DESTINATION, keyPair.getPublicKey())).to.equal(false);
            expect(ptlcApi.signUnlock(keyPair, 69, entry, otherDestination).toString("hex"))
                .to.not.equal(signature.toString("hex"));
        });

        it("signUnlock does not verify under another public key", async () => {
            const signature = ptlcApi.signUnlock(keyPair, 69, entry, destination);
            const other = new KeyPair(Buffer.alloc(32, 0x02));

            expect(await verifyAsync(signature, UNLOCK_CHAIN_69, other.getPublicKey())).to.equal(false);
        });

        it("signReclaim signs the node reclaim message", async () => {
            const signature = ptlcApi.signReclaim(keyPair, 69, baseInfo());

            expect(signature.length).to.equal(64);
            expect(await verifyAsync(signature, RECLAIM_BASE, keyPair.getPublicKey())).to.equal(true);
        });

        it("signReclaim does not verify when the terms change", async () => {
            const info = baseInfo();
            info.destination = EMPTY_ADDRESS;
            const signature = ptlcApi.signReclaim(keyPair, 69, info);

            expect(await verifyAsync(signature, RECLAIM_BASE, keyPair.getPublicKey())).to.equal(false);
        });
    });

    describe("point locks", () => {
        const secretKey = Buffer.alloc(32, 0x01);

        it("bip340PointLock is the 32-byte x-only public key", () => {
            const lock = ptlcApi.bip340PointLock(secretKey);

            expect(lock.length).to.equal(32);
            expect(lock.toString("hex")).to.equal(Crypto.schnorrPublicKey(secretKey).toString("hex"));
        });

        it("secp256k1PointLock is a 33-byte compressed point", () => {
            const lock = ptlcApi.secp256k1PointLock(secretKey);

            expect(lock.length).to.equal(33);
            expect([0x02, 0x03]).to.include(lock[0]);
            expect(lock.subarray(1).toString("hex")).to.equal(ptlcApi.bip340PointLock(secretKey).toString("hex"));
        });

        for (const [name, key] of [
            ["a zero scalar", Buffer.alloc(32)],
            ["a 31-byte key", Buffer.alloc(31, 0x01)],
            ["a 33-byte key", Buffer.alloc(33, 0x01)]
        ] as [string, Buffer][]) {
            it(`both locks reject ${name}`, () => {
                expect(() => ptlcApi.bip340PointLock(key)).to.throw();
                expect(() => ptlcApi.secp256k1PointLock(key)).to.throw();
            });
        }
    });

    describe("BIP-340 signing", () => {
        const secretKey = Buffer.alloc(32, 0x01);
        const entry = new Hash(Buffer.alloc(32, 0x11));
        const destination = Address.fromCore(hex("0022222222222222222222222222222222222222"));

        // bip340 vector of ptlc_message_test.go at go-zenon e4d3b59.
        const UNLOCK_BIP340 = hex("2330bc4573c8cc58161b5e2cad6945f0624de179f9321952ae79b6f91208b645");
        // Ed25519 chain-69 vector from the same file.
        const UNLOCK_CHAIN_69 = hex("b14a5e8b2ac8efb130358e57e162f2bdf48462f3201f2ea1490adb4b6465ac8f");
        // bip340-reclaim vector of ptlc_reclaim_test.go at go-zenon e4d3b59.
        const RECLAIM_BIP340 = hex("1cf43f99a8331e729eb7c76ed5370ca466ecb593635ce75e8d491cda7475cadf");

        const baseInfo = () => new PtlcInfo(
            new Hash(Buffer.alloc(32, 0x11)),
            Address.fromCore(hex("0022222222222222222222222222222222222222")),
            TokenStandard.fromCore(Buffer.alloc(10, 0x55)),
            0x3b9aca00n,
            1700000000,
            0,
            Buffer.alloc(32, 0x11),
            Address.fromCore(hex("0044444444444444444444444444444444444444"))
        );

        it("signUnlockBip340 signs the node unlock message", () => {
            const signature = ptlcApi.signUnlockBip340(secretKey, 69, entry, destination);

            expect(signature.length).to.equal(64);
            expect(schnorr.verify(signature, UNLOCK_BIP340, ptlcApi.bip340PointLock(secretKey))).to.equal(true);
        });

        it("signUnlockBip340 does not verify against the Ed25519 message", () => {
            const signature = ptlcApi.signUnlockBip340(secretKey, 69, entry, destination);

            expect(schnorr.verify(signature, UNLOCK_CHAIN_69, ptlcApi.bip340PointLock(secretKey))).to.equal(false);
        });

        it("signUnlockBip340 does not verify under another public key", () => {
            const signature = ptlcApi.signUnlockBip340(secretKey, 69, entry, destination);

            expect(schnorr.verify(signature, UNLOCK_BIP340, ptlcApi.bip340PointLock(Buffer.alloc(32, 0x02))))
                .to.equal(false);
        });

        it("signReclaimBip340 signs the node reclaim message", () => {
            const signature = ptlcApi.signReclaimBip340(secretKey, 69, baseInfo());

            expect(signature.length).to.equal(64);
            expect(schnorr.verify(signature, RECLAIM_BIP340, ptlcApi.bip340PointLock(secretKey))).to.equal(true);
        });

        it("signReclaimBip340 does not verify when the terms change", () => {
            const info = baseInfo();
            info.destination = EMPTY_ADDRESS;
            const signature = ptlcApi.signReclaimBip340(secretKey, 69, info);

            expect(schnorr.verify(signature, RECLAIM_BIP340, ptlcApi.bip340PointLock(secretKey))).to.equal(false);
        });

        it("both signers reject a 31-byte key", () => {
            expect(() => ptlcApi.signUnlockBip340(Buffer.alloc(31, 0x01), 69, entry, destination)).to.throw();
            expect(() => ptlcApi.signReclaimBip340(Buffer.alloc(31, 0x01), 69, baseInfo())).to.throw();
        });
    });

    describe("input range checks", () => {
        const keyPair = new KeyPair(Buffer.alloc(32, 0x01));
        const entry = new Hash(Buffer.alloc(32, 0x11));
        const destination = Address.fromCore(hex("0022222222222222222222222222222222222222"));
        const info = (expirationTime = 1700000000) => new PtlcInfo(
            entry,
            destination,
            TokenStandard.fromCore(Buffer.alloc(10, 0x55)),
            1n,
            expirationTime,
            0,
            Buffer.alloc(32, 0x11),
            destination
        );

        const badUint = [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1];
        const badPointType = [-1, 256, 1.5, Number.NaN];
        const goodUint = [0, Number.MAX_SAFE_INTEGER];
        const goodPointType = [0, 255];

        for (const value of badUint) {
            it(`rejects chain id ${value}`, () => {
                expect(() => ptlcApi.unlockMessage(value, 0, entry, destination)).to.throw("chainIdentifier");
                expect(() => ptlcApi.reclaimMessage(value, 0, info())).to.throw("chainIdentifier");
                expect(() => ptlcApi.signUnlock(keyPair, value, entry, destination)).to.throw("chainIdentifier");
                expect(() => ptlcApi.signReclaim(keyPair, value, info())).to.throw("chainIdentifier");
            });

            it(`rejects expiration time ${value}`, () => {
                expect(() => ptlcApi.reclaimMessage(69, 0, info(value))).to.throw("expirationTime");
                expect(() => ptlcApi.signReclaim(keyPair, 69, info(value))).to.throw("expirationTime");
            });
        }

        for (const value of badPointType) {
            it(`rejects point type ${value}`, () => {
                expect(() => ptlcApi.unlockMessage(69, value, entry, destination)).to.throw("pointType");
                expect(() => ptlcApi.reclaimMessage(69, value, info())).to.throw("reclaimPointType");
            });
        }

        for (const value of goodUint) {
            it(`accepts chain id and expiration time ${value}`, () => {
                expect(ptlcApi.unlockMessage(value, 0, entry, destination)).to.have.length(32);
                expect(ptlcApi.reclaimMessage(value, 0, info(value))).to.have.length(32);
                expect(ptlcApi.signUnlock(keyPair, value, entry, destination)).to.have.length(64);
                expect(ptlcApi.signReclaim(keyPair, value, info(value))).to.have.length(64);
            });
        }

        for (const value of goodPointType) {
            it(`accepts point type ${value}`, () => {
                expect(ptlcApi.unlockMessage(69, value, entry, destination)).to.have.length(32);
                expect(ptlcApi.reclaimMessage(69, value, info())).to.have.length(32);
            });
        }
    });
});
