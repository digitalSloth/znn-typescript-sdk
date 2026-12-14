import { expect } from "chai";
import { readFileSync } from "node:fs";
import { sha3_256 } from "@noble/hashes/sha3";
import { LedgerApi } from "../../src/api/ledger.js";
import { MomentumHeader } from "../../src/model/nom/index.js";
import { leafHash } from "../../src/state/index.js";
import type { MomentumHeaderSource } from "../../src/state/index.js";
import { Settlement as SettlementContract } from "../../src/embedded/index.js";
import { Address, Hash, SETTLEMENT_ADDRESS } from "../../src/model/primitives/index.js";
import {
    SettlementKeys,
    SettlementProofError,
    SettlementStorage,
    stateTreeKey,
} from "../../src/settlement/index.js";
import { MockClient } from "../api/mockClient.js";

interface Fixture {
    variables: { name: string; args: unknown[]; types: string[]; data: string }[];
    root: string;
    proofs: { label: string; key: string; value?: string; proof: string; absent: boolean }[];
    keys: { name: string; args: (number | string)[]; key: string }[];
}

const fixture: Fixture = JSON.parse(
    readFileSync(new URL("../fixtures/settlement-state-go.json", import.meta.url), "utf8")
);

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const proofFor = (label: string) => {
    const p = fixture.proofs.find((x) => x.label === label);
    if (!p) throw new Error(`no proof ${label}`);
    return p;
};

// Renders a decoded ABI value the way the Go fixture records it.
const normalize = (value: any, type: string): unknown => {
    switch (type) {
        case "hash":
            return String(value).replace(/^0x/, "");
        case "bytes":
            return String(value).replace(/^0x/, "");
        case "uint256":
        case "uint64":
        case "uint32":
        case "uint16":
        case "uint8":
            return value.toString();
        default:
            return value;
    }
};

describe("Settlement variable decoding", () => {
    for (const variable of fixture.variables) {
        it(`decodes ${variable.name} exactly as go-zenon packed it`, () => {
            const decoded = SettlementContract.decodeVariable(variable.name, "0x" + variable.data);
            variable.types.forEach((entry, idx) => {
                const [name, type] = entry.split(":");
                const expected = type.startsWith("uint") ? String(variable.args[idx]) : variable.args[idx];
                const actual = normalize(decoded[name], type);
                if (type === "address") {
                    expect(String(actual)).to.equal(String(expected));
                } else {
                    expect(actual, `${variable.name}.${name}`).to.equal(expected);
                }
            });
        });
    }
});

describe("SettlementKeys", () => {
    const hashA = Hash.parse("aa".repeat(32));

    // One rule per JSON form the dumper writes. Every u64 argument is
    // at least 2^32, so a u64 builder gets a bigint and a u32 builder
    // a number.
    const convert = (arg: number | string): number | bigint | string | Hash | Address => {
        if (typeof arg === "number") {
            if (!Number.isSafeInteger(arg)) throw new Error(`unsafe integer key argument ${arg}`);
            return arg > 0xffffffff ? BigInt(arg) : arg;
        }
        if (/^[0-9a-f]{64}$/.test(arg)) return Hash.parse(arg);
        if (arg.startsWith("z1")) return Address.parse(arg);
        return arg;
    };

    it("builds every key go-zenon's production key code builds", () => {
        const builders = SettlementKeys as unknown as Record<string, (...args: unknown[]) => Uint8Array>;
        for (const entry of fixture.keys) {
            const build = builders[entry.name];
            expect(build, entry.name).to.be.a("function");
            expect(hex(build(...entry.args.map(convert))), entry.name).to.equal(entry.key);
        }
    });

    it("has a fixture key for every SettlementKeys builder", () => {
        expect(fixture.keys.map((k) => k.name).sort()).to.deep.equal(Object.keys(SettlementKeys).sort());
    });

    it("builds the keys the fixture state tree was keyed with", () => {
        const keyOf = (label: string) => proofFor(label).key;
        expect(hex(stateTreeKey(SettlementKeys.domainRecord(3)))).to.equal(keyOf("domainRecord/3"));
        expect(hex(stateTreeKey(SettlementKeys.domainConfig(3)))).to.equal(keyOf("domainConfig/3"));
        expect(hex(stateTreeKey(SettlementKeys.batchEntry(3, 0n)))).to.equal(keyOf("batchEntry/3/0"));
        expect(hex(stateTreeKey(SettlementKeys.domainRecord(99)))).to.equal(keyOf("domainRecord/99"));
        expect(hex(stateTreeKey(SettlementKeys.settlementChallenge("SetDomainConfig/3"))))
            .to.equal(keyOf("settlementChallenge/SetDomainConfig/3"));
    });

    it("prefixes the state-tree key with 0x03 || contract || 0x04", () => {
        const treeKey = stateTreeKey(Uint8Array.of(0x99));
        expect(hex(treeKey.slice(0, 1))).to.equal("03");
        expect(hex(treeKey.slice(1, 21))).to.equal(hex(SETTLEMENT_ADDRESS.getBytes()));
        expect(hex(treeKey.slice(21))).to.equal("0499");
    });

    it("uses the prefix of each entry in the table", () => {
        const deployer = Address.parse("z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp");
        const prefix = (k: Uint8Array) => k[0];
        expect(prefix(SettlementKeys.domainRecord(1))).to.equal(0x01);
        expect(prefix(SettlementKeys.receivedInputCounter())).to.equal(0x04);
        expect(prefix(SettlementKeys.chunkedInputRecord(1, deployer, hashA))).to.equal(0x0a);
        expect(prefix(SettlementKeys.processedOutbox(hashA))).to.equal(0x0b);
        expect(prefix(SettlementKeys.peripheryConfig())).to.equal(0x0d);
        expect(prefix(SettlementKeys.globalPauseState())).to.equal(0x12);
        expect(prefix(SettlementKeys.domainCounter())).to.equal(0x18);
        expect(prefix(SettlementKeys.feeCounters())).to.equal(0x1b);
        expect(prefix(SettlementKeys.batchWithdrawalTotal(1, 2n, hashA))).to.equal(0x22);
        expect(prefix(SettlementKeys.settlementChallenge("x"))).to.equal(0x24);
        expect(SettlementKeys.chunkedInputChunk(1, deployer, hashA, 5n, 2)).to.have.length(1 + 4 + 20 + 32 + 8 + 4);
    });

    it("SettlementKeys has one builder per entry of go-zenon's prefix table", () => {
        const h = Hash.parse("aa".repeat(32));
        const a = Address.fromCore(Buffer.concat([Buffer.of(0), Buffer.alloc(19, 0x72)]));
        // go-zenon vm/embedded/definition/settlement.go, storage key-prefix table.
        const table: [string, Uint8Array, number][] = [
            ["domainRecord", SettlementKeys.domainRecord(1), 0x01],
            ["batchEntry", SettlementKeys.batchEntry(1, 1n), 0x02],
            ["inputSequenceCursor", SettlementKeys.inputSequenceCursor(1), 0x03],
            ["receivedInputCounter", SettlementKeys.receivedInputCounter(), 0x04],
            ["rotationChangedHeight", SettlementKeys.rotationChangedHeight(), 0x05],
            ["cumulativeDepositTotal", SettlementKeys.cumulativeDepositTotal(1, h), 0x06],
            ["conservationCounters", SettlementKeys.conservationCounters(1, h), 0x07],
            ["releaseQueueEntry", SettlementKeys.releaseQueueEntry(1, 1n), 0x08],
            ["releaseQueueMeta", SettlementKeys.releaseQueueMeta(1), 0x09],
            ["chunkedInputRecord", SettlementKeys.chunkedInputRecord(1, a, h), 0x0a],
            ["processedOutbox", SettlementKeys.processedOutbox(h), 0x0b],
            ["executorSetMember", SettlementKeys.executorSetMember("p"), 0x0c],
            ["peripheryConfig", SettlementKeys.peripheryConfig(), 0x0d],
            ["assetRegistry", SettlementKeys.assetRegistry(1, h), 0x0e],
            ["messageState", SettlementKeys.messageState(h), 0x0f],
            ["validityKeyRegistry", SettlementKeys.validityKeyRegistry(h), 0x11],
            ["globalPauseState", SettlementKeys.globalPauseState(), 0x12],
            ["domainPauseState", SettlementKeys.domainPauseState(1), 0x13],
            ["domainConfig", SettlementKeys.domainConfig(1), 0x15],
            ["assetConfig", SettlementKeys.assetConfig(1, h), 0x16],
            ["approvedDAModeSet", SettlementKeys.approvedDAModeSet(1), 0x17],
            ["domainCounter", SettlementKeys.domainCounter(), 0x18],
            ["pendingFee", SettlementKeys.pendingFee(1n, "p"), 0x19],
            ["feeEpoch", SettlementKeys.feeEpoch(1n), 0x1a],
            ["feeCounters", SettlementKeys.feeCounters(), 0x1b],
            ["chunkedInputChunk", SettlementKeys.chunkedInputChunk(1, a, h, 1n, 1), 0x1c],
            ["chunkedInputStartQueueEntry", SettlementKeys.chunkedInputStartQueueEntry(1n), 0x1d],
            ["chunkedInputStartQueueMeta", SettlementKeys.chunkedInputStartQueueMeta(), 0x1e],
            ["domainInputCounter", SettlementKeys.domainInputCounter(1), 0x1f],
            ["domainInputOrdinal", SettlementKeys.domainInputOrdinal(1, 1n), 0x20],
            ["releaseRateLimit", SettlementKeys.releaseRateLimit(1), 0x21],
            ["batchWithdrawalTotal", SettlementKeys.batchWithdrawalTotal(1, 1n, h), 0x22],
            ["inputChainHead", SettlementKeys.inputChainHead(1), 0x23],
            ["settlementChallenge", SettlementKeys.settlementChallenge("x"), 0x24],
            ["peakMaxOutbox", SettlementKeys.peakMaxOutbox(1), 0x25],
            ["lastInputMomentum", SettlementKeys.lastInputMomentum(1), 0x26],
        ];
        for (const [name, built, prefix] of table) {
            expect(built[0], name).to.equal(prefix);
        }
        expect(table.map(([name]) => name).sort()).to.deep.equal(Object.keys(SettlementKeys).sort());
    });

    it("SettlementKeys match go-zenon's key layout", () => {
        const h = Hash.parse("aa".repeat(32));
        const a = Address.fromCore(Buffer.concat([Buffer.of(0), Buffer.alloc(19, 0x72)]));
        const aHex = hex(a.getBytes());
        const hHex = "aa".repeat(32);
        const pillarHex = hex(sha3_256(new TextEncoder().encode("pillar-a")));
        const rows: [string, Uint8Array, string][] = [
            ["inputSequenceCursor", SettlementKeys.inputSequenceCursor(7), "03" + "00000007"],
            ["domainInputCounter", SettlementKeys.domainInputCounter(7), "1f" + "00000007"],
            ["domainInputOrdinal", SettlementKeys.domainInputOrdinal(7, 9n), "20" + "00000007" + "0000000000000009"],
            ["batchEntry", SettlementKeys.batchEntry(7, 9n), "02" + "00000007" + "0000000000000009"],
            ["releaseQueueMeta", SettlementKeys.releaseQueueMeta(7), "09" + "00000007"],
            ["assetConfig", SettlementKeys.assetConfig(7, h), "16" + "00000007" + hHex],
            ["globalPauseState", SettlementKeys.globalPauseState(), "12"],
            ["domainPauseState", SettlementKeys.domainPauseState(7), "13" + "00000007"],
            ["executorSetMember", SettlementKeys.executorSetMember("pillar-a"), "0c" + pillarHex],
            ["processedOutbox", SettlementKeys.processedOutbox(h), "0b" + hHex],
            ["domainRecord", SettlementKeys.domainRecord(7), "01" + "00000007"],
            ["inputChainHead", SettlementKeys.inputChainHead(7), "23" + "00000007"],
            ["releaseQueueEntry", SettlementKeys.releaseQueueEntry(7, 9n), "08" + "00000007" + "0000000000000009"],
            ["chunkedInputRecord", SettlementKeys.chunkedInputRecord(7, a, h), "0a" + "00000007" + aHex + hHex],
            [
                "chunkedInputChunk",
                SettlementKeys.chunkedInputChunk(7, a, h, 11n, 3),
                "1c" + "00000007" + aHex + hHex + "000000000000000b" + "00000003",
            ],
            ["chunkedInputStartQueueEntry", SettlementKeys.chunkedInputStartQueueEntry(9n), "1d" + "0000000000000009"],
            ["chunkedInputStartQueueMeta", SettlementKeys.chunkedInputStartQueueMeta(), "1e"],
            ["rotationChangedHeight", SettlementKeys.rotationChangedHeight(), "05"],
            ["peakMaxOutbox", SettlementKeys.peakMaxOutbox(7), "25" + "00000007"],
            ["lastInputMomentum", SettlementKeys.lastInputMomentum(7), "26" + "00000007"],
            ["settlementChallenge", SettlementKeys.settlementChallenge("x"), "24" + hex(sha3_256(new TextEncoder().encode("x")))],
        ];
        for (const [name, got, want] of rows) {
            expect(hex(got), name).to.equal(want);
        }
    });
});

describe("SettlementStorage", () => {
    const HEIGHT = 10;

    // A version-3 header whose hash is its own computeHash(), unless
    // overridden.
    const headerJson = (height: number, stateRoot: string, hash?: string) => {
        const base = MomentumHeader.fromJson({
            version: 3, chainIdentifier: 1, hash: "11".repeat(32), previousHash: "22".repeat(32),
            height, timestamp: 1, dataHash: "44".repeat(32), contentHash: "55".repeat(32),
            changesHash: "33".repeat(32), nextFusionPrice: 1, nextWorkPrice: 1,
            stateRoot, nextScheduleHash: "66".repeat(32), publicKey: "", signature: "",
        });
        return { ...base.toJson(), hash: hash ?? base.computeHash().toString() };
    };
    const headersJson = (height: number, stateRoot: string, hash?: string) => ({
        count: height,
        list: [headerJson(height, stateRoot, hash)],
    });

    const setup = (
        opts: { headerRoot?: string; tamper?: (p: Record<string, any>) => void; headers?: MomentumHeaderSource } = {}
    ) => {
        const client = new MockClient();
        const ledger = new LedgerApi();
        ledger.setClient(client);
        const storage = new SettlementStorage(ledger, opts.headers);
        client.setMockResponse("ledger.getMomentumHeaders", headersJson(HEIGHT, opts.headerRoot ?? fixture.root));
        const serve = (label: string) => {
            const p = proofFor(label);
            const response: Record<string, any> = {
                value: p.absent ? null : Buffer.from(p.value!, "hex").toString("base64"),
                proof: Buffer.from(p.proof, "hex").toString("base64"),
                root: fixture.root,
            };
            opts.tamper?.(response);
            client.setMockResponse("ledger.getProof", response);
        };
        return { client, ledger, storage, serve };
    };

    it("reads and decodes a verified domain record", async () => {
        const { storage, serve, client } = setup();
        serve("domainRecord/3");
        const decoded = await storage.readVariable(HEIGHT, SettlementKeys.domainRecord(3), "domainRecord");
        expect(decoded).to.not.equal(null);
        expect(Number(decoded!.domainClass)).to.equal(3);

        const call = client.getCallHistory().find((c) => c.method === "ledger.getProof")!;
        expect(call.parameters[0]).to.equal(HEIGHT);
        expect(Buffer.from(call.parameters[1], "base64").toString("hex"))
            .to.equal(hex(stateTreeKey(SettlementKeys.domainRecord(3))));
    });

    it("reports a verified absence as null", async () => {
        const { storage, serve } = setup();
        serve("domainRecord/99");
        expect(await storage.readVariable(HEIGHT, SettlementKeys.domainRecord(99), "domainRecord")).to.equal(null);
        expect((await storage.read(HEIGHT, SettlementKeys.domainRecord(99))).present).to.equal(false);
    });

    it("reads processed-outbox membership as the literal byte 0x01", async () => {
        const { storage, serve } = setup();
        serve("processedOutbox");
        const outboxId = Hash.digest(Buffer.from("o"));
        // The fixture keyed the entry under NewHash("o"), the same SHA3-256 derivation.
        const read = await storage.read(HEIGHT, SettlementKeys.processedOutbox(outboxId));
        expect(Array.from(read.value!)).to.deep.equal([1]);
        expect(await storage.isOutboxProcessed(HEIGHT, outboxId)).to.equal(true);
    });

    it("reads a settlement challenge", async () => {
        const { storage, serve } = setup();
        serve("settlementChallenge/SetDomainConfig/3");
        const challenge = await storage.readSettlementChallenge(HEIGHT, "SetDomainConfig/3");
        expect(challenge!.scope).to.equal("SetDomainConfig/3");
        expect(challenge!.startHeight).to.equal(77n);
        expect(challenge!.delay).to.equal(6n);
        expect(challenge!.paramsHash.toString()).to.equal(
            "14c68e20d8ddb4dbd248ed14bdb2012cfcee23530af0f71328009d1e90bb36ac"
        );
    });

    it("reads a settlement challenge under the key of its exact scope", async () => {
        const { storage, serve, client } = setup();
        serve("settlementChallenge/SetDomainConfig/3");
        await storage.readSettlementChallenge(HEIGHT, "SetDomainConfig/3");
        const call = client.getCallHistory().find((c) => c.method === "ledger.getProof")!;
        expect(Buffer.from(call.parameters[1], "base64").toString("hex")).to.equal(
            hex(stateTreeKey(SettlementKeys.settlementChallenge("SetDomainConfig/3")))
        );
    });

    it("rejects a proof root that differs from the momentum StateRoot", async () => {
        const { storage, serve } = setup({ tamper: (p) => { p.root = "ab".repeat(32); } });
        serve("domainRecord/3");
        await expectProofError(storage.read(HEIGHT, SettlementKeys.domainRecord(3)));
    });

    it("rejects a tampered value", async () => {
        const { storage, serve } = setup({
            tamper: (p) => {
                const value = Buffer.from(p.value, "base64");
                value[value.length - 1] ^= 0x01;
                p.value = value.toString("base64");
            },
        });
        serve("domainRecord/3");
        await expectProofError(storage.read(HEIGHT, SettlementKeys.domainRecord(3)));
    });

    it("rejects a proof for a different key", async () => {
        const { storage, serve } = setup();
        serve("domainConfig/3");
        await expectProofError(storage.read(HEIGHT, SettlementKeys.domainRecord(3)));
    });

    it("rejects an absence claim for a present key", async () => {
        const { storage, serve } = setup({ tamper: (p) => { p.value = null; } });
        serve("domainRecord/3");
        await expectProofError(storage.read(HEIGHT, SettlementKeys.domainRecord(3)));
    });

    it("rejects a momentum served for another height", async () => {
        const { storage, serve, client } = setup();
        client.setMockResponse("ledger.getMomentumHeaders", headersJson(HEIGHT + 1, fixture.root));
        serve("domainRecord/3");
        await expectProofError(storage.read(HEIGHT, SettlementKeys.domainRecord(3)));
    });

    it("rejects an empty-tree absence proof under a zero StateRoot", async () => {
        const zero = "00".repeat(32);
        const { storage, client } = setup({ headerRoot: zero });
        client.setMockResponse("ledger.getProof", {
            value: null,
            proof: Buffer.alloc(33).toString("base64"),
            root: zero,
        });
        await expectProofError(storage.read(HEIGHT, SettlementKeys.domainRecord(3)));
    });

    it("counts only the single byte 0x01 as processed", async () => {
        const { storage } = setup();
        const outboxId = Hash.digest(Buffer.from("o"));
        const withValue = (value: number[] | null) => {
            storage.read = async () => ({
                height: HEIGHT, momentumHash: Hash.parse(fixture.root), root: Hash.parse(fixture.root),
                present: value !== null, verified: false,
                value: value === null ? null : Uint8Array.from(value),
            });
            return storage.isOutboxProcessed(HEIGHT, outboxId);
        };
        expect(await withValue([1])).to.equal(true);
        expect(await withValue([1, 0])).to.equal(false);
        expect(await withValue([0])).to.equal(false);
        expect(await withValue([])).to.equal(false);
        expect(await withValue(null)).to.equal(false);
    });

    it("reads an empty settlement challenge value as no challenge", async () => {
        const { storage } = setup();
        storage.read = async () => ({
            height: HEIGHT, momentumHash: Hash.parse(fixture.root), root: Hash.parse(fixture.root),
            present: true, verified: false, value: new Uint8Array(0),
        });
        expect(await storage.readSettlementChallenge(HEIGHT, "SetDomainConfig/3")).to.equal(null);
    });

    it("rejects a momentum without a StateRoot", async () => {
        const { storage, serve } = setup({ headerRoot: "00".repeat(32) });
        serve("domainRecord/3");
        await expectProofError(storage.read(HEIGHT, SettlementKeys.domainRecord(3)));
    });

    it("reports the momentum hash and verified false for the node's header", async () => {
        const { storage, serve } = setup();
        serve("domainRecord/3");
        const read = await storage.read(HEIGHT, SettlementKeys.domainRecord(3));
        expect(read.verified).to.equal(false);
        expect(read.momentumHash.toString()).to.equal(headerJson(HEIGHT, fixture.root).hash);
    });

    it("reports verified true when the header source proves the momentum", async () => {
        const header = MomentumHeader.fromJson(headerJson(HEIGHT, fixture.root));
        const stub: MomentumHeaderSource = {
            headerAt: async () => ({ header, verified: true }),
            latest: async () => ({ header, verified: true }),
        };
        const { storage, serve } = setup({ headers: stub });
        serve("domainRecord/3");
        expect((await storage.read(HEIGHT, SettlementKeys.domainRecord(3))).verified).to.equal(true);
    });

    describe("hostile node", () => {
        // The node serves a one-leaf smt-v2 tree for the key it is
        // asked: proof 0x01 followed by 32 zero bytes, root = the leaf
        // hash.
        const invent = (storageKey: Uint8Array, value: Uint8Array) => {
            const treeKey = stateTreeKey(storageKey);
            const root = hex(leafHash(sha3_256(treeKey), value));
            const proof = Buffer.concat([Buffer.of(1), Buffer.alloc(32)]).toString("base64");
            return { root, proofResponse: { value: Buffer.from(value).toString("base64"), proof, root } };
        };
        const outboxId = Hash.digest(Buffer.from("o"));

        it("refuses an invented root under a hash that is not the header's hash (outbox)", async () => {
            const { root, proofResponse } = invent(SettlementKeys.processedOutbox(outboxId), Uint8Array.of(1));
            const { storage, client } = setup();
            client.setMockResponse("ledger.getMomentumHeaders", headersJson(HEIGHT, root, "11".repeat(32)));
            client.setMockResponse("ledger.getProof", proofResponse);
            await expectProofError(storage.isOutboxProcessed(HEIGHT, outboxId));
        });

        it("refuses an invented batch entry under a hash that is not the header's hash", async () => {
            const { root, proofResponse } = invent(SettlementKeys.batchEntry(1, 7n), Uint8Array.of(9, 9));
            const { storage, client } = setup();
            client.setMockResponse("ledger.getMomentumHeaders", headersJson(HEIGHT, root, "11".repeat(32)));
            client.setMockResponse("ledger.getProof", proofResponse);
            await expectProofError(storage.read(HEIGHT, SettlementKeys.batchEntry(1, 7n)));
        });

        it("accepts the same invented root under its recomputed hash, unverified", async () => {
            const { root, proofResponse } = invent(SettlementKeys.processedOutbox(outboxId), Uint8Array.of(1));
            const { storage, client } = setup();
            client.setMockResponse("ledger.getMomentumHeaders", headersJson(HEIGHT, root));
            client.setMockResponse("ledger.getProof", proofResponse);
            expect(await storage.isOutboxProcessed(HEIGHT, outboxId)).to.equal(true);
            expect((await storage.read(HEIGHT, SettlementKeys.processedOutbox(outboxId))).verified).to.equal(false);
        });

        it("refuses a proof whose root differs from the header's", async () => {
            const { proofResponse } = invent(SettlementKeys.processedOutbox(outboxId), Uint8Array.of(1));
            const { storage, client } = setup();
            client.setMockResponse("ledger.getMomentumHeaders", headersJson(HEIGHT, fixture.root));
            client.setMockResponse("ledger.getProof", proofResponse);
            await expectProofError(storage.isOutboxProcessed(HEIGHT, outboxId));
        });
    });

    describe("readBatch", () => {
        const FINALIZE = 1_000_014;
        const at = (height: number) => {
            const ctx = setup();
            ctx.client.setMockResponse("ledger.getMomentumHeaders", headersJson(height, fixture.root));
            ctx.serve("batchEntry/3/0");
            return ctx;
        };

        it("returns the roots and isFinalized true at exactly finalizeAtHeight", async () => {
            const { storage } = at(FINALIZE);
            const batch = await storage.readBatch(3, 0n, FINALIZE);
            expect(batch!.finalizeAtHeight).to.equal(1_000_014n);
            expect(batch!.isFinalized).to.equal(true);
            expect(batch!.preStateRoot.toString()).to.equal(
                "5a3442340ee31fa728f182f7dbaef4825025f40378061428bcc9f859aa4c294a"
            );
            expect(batch!.daHash.toString()).to.equal(
                "a78f2c566b2439463a2e7ca515bbfa3f92948506583cbadaebdd507f277542bd"
            );
            expect(batch!.verified).to.equal(false);
        });

        it("returns isFinalized false one height earlier", async () => {
            const { storage } = at(FINALIZE - 1);
            expect((await storage.readBatch(3, 0n, FINALIZE - 1))!.isFinalized).to.equal(false);
        });

        it("reads at the frontier height when none is given", async () => {
            const { storage, client } = at(FINALIZE);
            client.setMockResponse("ledger.getFrontierMomentum", {
                version: 3, chainIdentifier: 1, hash: "11".repeat(32), previousHash: "22".repeat(32),
                height: FINALIZE, timestamp: 1, data: "", content: [], changesHash: "33".repeat(32),
                publicKey: "", signature: "", producer: "z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f",
            });
            const batch = await storage.readBatch(3, 0n);
            expect(batch!.height).to.equal(FINALIZE);
            expect(client.getCallHistory().some((c) => c.method === "ledger.getFrontierMomentum")).to.equal(true);
        });

        it("returns null for an absent entry", async () => {
            const { storage } = setup();
            storage.read = async () => ({
                height: HEIGHT, momentumHash: Hash.parse(fixture.root), root: Hash.parse(fixture.root),
                present: false, verified: false, value: null,
            });
            expect(await storage.readBatch(99, 0n, HEIGHT)).to.equal(null);
        });
    });
});

async function expectProofError(promise: Promise<unknown>): Promise<void> {
    try {
        await promise;
    } catch (e) {
        expect(e).to.be.instanceOf(SettlementProofError);
        return;
    }
    expect.fail("expected SettlementProofError");
}
