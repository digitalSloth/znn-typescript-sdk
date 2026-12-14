import { expect } from "chai";
import { readFileSync } from "node:fs";
import * as ed from "@noble/ed25519";
import { sha3_256 } from "@noble/hashes/sha3";
import { LedgerApi } from "../../src/api/ledger.js";
import { Client } from "../../src/client/interfaces.js";
import { MomentumHeader } from "../../src/model/nom/index.js";
import { Address, Hash } from "../../src/model/primitives/index.js";
import { SettlementKeys, SettlementProofError, SettlementStorage } from "../../src/settlement/index.js";
import {
    LIGHT_NETWORKS,
    LightClient,
    LightClientError,
    MomentumHeaderError,
    NodeHeaderSource,
    TrustedSchedule,
    scheduleHash,
    verifyFinal,
    verifySchedule,
} from "../../src/state/index.js";
import type { LightParams } from "../../src/state/index.js";

const suite = JSON.parse(readFileSync(new URL("../fixtures/light-client-vectors.json", import.meta.url), "utf8"));
const GENESIS = 1_637_755_200;
const PRODUCER = "z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f";

interface ScheduleJson { tick: number; producers: string[]; hash: string }
// What the node does for the schedule of the tick after a header's.
type ScheduleAnswer = ScheduleJson | null | Error;

// A node over a fixed chain: answers by parameters and counts calls per
// method.
class ChainNode extends Client {
    readonly calls = new Map<string, number>();
    private readonly byHeight = new Map<number, MomentumHeader>();
    private readonly byHash = new Map<string, MomentumHeader>();

    constructor(
        readonly chain: MomentumHeader[],
        private readonly scheduleFor: (h: MomentumHeader) => ScheduleAnswer,
        private readonly later = false,
        private readonly emptyAt = new Set<number>(),
        // The momenta the node knows by hash, when they differ from the
        // headers it serves.
        known: MomentumHeader[] = chain
    ) {
        super();
        for (const h of chain) {
            this.byHeight.set(h.height, h);
        }
        for (const h of known) {
            this.byHash.set(h.hash.toString(), h);
        }
    }

    count(method: string): number {
        return this.calls.get(method) ?? 0;
    }

    private momentumJson(h: MomentumHeader) {
        return {
            version: h.version, chainIdentifier: h.chainIdentifier, hash: h.hash.toString(),
            previousHash: h.previousHash.toString(), height: h.height, timestamp: h.timestamp, data: "",
            content: [], changesHash: h.changesHash.toString(), publicKey: "", signature: "", producer: PRODUCER,
        };
    }

    async sendRequest(method: string, parameters: any[] = []): Promise<any> {
        this.calls.set(method, this.count(method) + 1);
        if (this.later) await new Promise((resolve) => setTimeout(resolve, 0));
        switch (method) {
            case "ledger.getMomentumByHash": {
                const h = this.byHash.get(parameters[0]);
                return h ? this.momentumJson(h) : null;
            }
            case "ledger.getMomentumHeaders": {
                const [height, count] = parameters as [number, number];
                if (this.emptyAt.has(height)) return { count: this.chain.length, list: [] };
                const list: unknown[] = [];
                for (let i = height; list.length < count && this.byHeight.has(i); i++) {
                    list.push(this.byHeight.get(i)!.toJson());
                }
                return { count: this.chain.length, list };
            }
            case "ledger.getProducerSchedule": {
                const h = this.byHash.get(parameters[0]);
                if (!h) return null;
                const answer = this.scheduleFor(h);
                if (answer instanceof Error) throw answer;
                return answer;
            }
            case "ledger.getFrontierMomentum":
                return this.momentumJson(this.chain[this.chain.length - 1]);
            default:
                throw new Error(`no answer for ${method}`);
        }
    }
}

const ledgerOf = (node: Client) => {
    const ledger = new LedgerApi();
    ledger.setClient(node);
    return ledger;
};

const expectCode = async (promise: Promise<unknown>, code: string) => {
    try {
        await promise;
    } catch (e) {
        expect(e).to.be.instanceOf(LightClientError);
        expect((e as LightClientError).code).to.equal(code);
        return;
    }
    expect.fail(`expected ${code}`);
};

describe("LightClient over the vector chain", () => {
    const params: LightParams = suite.params;
    const header = (i: number) => MomentumHeader.fromJson(suite.headers[i]);
    const runOf = (name: string): number[] => suite.cases.find((c: any) => c.name === name).run;
    const slot5 = header(suite.cases.find((c: any) => c.name === "checkpoint-valid").header);
    const T1: ScheduleJson = suite.schedules["d30-T1"];
    const T1Json = { ...T1 };

    // Heights 1 to 51: tick T slots 0-29 and tick T+1 slots 0-20.
    const byHeight = new Map<number, MomentumHeader>();
    for (const i of [...runOf("d30-q-minus-one"), ...runOf("d30-slot10-next-tick")]) {
        byHeight.set(header(i).height, header(i));
    }
    const chain = [...byHeight.values()].sort((a, b) => a.height - b.height);
    const at = (height: number) => byHeight.get(height)!;
    // h(T+1, 0) is height 31.
    const FIRST_OF_NEXT_TICK = 31;

    const nodeFor = (headers: MomentumHeader[], answer = (h: MomentumHeader): ScheduleAnswer =>
        h.hash.toString() === slot5.hash.toString() ? T1Json : null) => new ChainNode(headers, answer);
    const clientFor = (node: Client) => new LightClient(ledgerOf(node), params, slot5.hash);
    const resign = (h: MomentumHeader, over: Record<string, unknown>) => {
        const changed = MomentumHeader.fromJson({ ...h.toJson(), ...over });
        return MomentumHeader.fromJson({ ...changed.toJson(), hash: changed.computeHash().toString() });
    };

    it("proves the first header of the next tick final", async () => {
        const client = clientFor(nodeFor(chain));
        const bound = await client.headerAt(FIRST_OF_NEXT_TICK);
        expect(bound.header.hash.toString()).to.equal(at(FIRST_OF_NEXT_TICK).hash.toString());
        expect(bound.verified).to.equal(true);
    });

    it("returns the checkpoint header at the checkpoint height", async () => {
        const bound = await clientFor(nodeFor(chain)).headerAt(slot5.height);
        expect(bound.header.hash.toString()).to.equal(slot5.hash.toString());
        expect(bound.verified).to.equal(true);
    });

    it("cannot prove a header of the checkpoint's own tick", async () => {
        await expectCode(clientFor(nodeFor(chain)).headerAt(10), "ErrScheduleTick");
    });

    it("refuses a checkpoint header whose fields changed", async () => {
        const altered = chain.map((h) => (h.height === slot5.height ? resign(h, { changesHash: "ab".repeat(32) }) : h));
        const node = new ChainNode(altered, () => T1Json, false, new Set(), chain);
        await expectCode(clientFor(node).headerAt(FIRST_OF_NEXT_TICK), "ErrHeaderHash");
    });

    it("refuses a served schedule that does not hash to the trusted hash", async () => {
        const swapped = { ...T1, producers: [...T1.producers] };
        [swapped.producers[0], swapped.producers[1]] = [swapped.producers[1], swapped.producers[0]];
        const node = nodeFor(chain, () => swapped);
        await expectCode(clientFor(node).headerAt(FIRST_OF_NEXT_TICK), "ErrScheduleHash");
    });

    it("refuses a run one signer short of the quorum", async () => {
        const short = chain.filter((h) => h.height <= 50);
        await expectCode(clientFor(nodeFor(short)).headerAt(FIRST_OF_NEXT_TICK), "ErrNotFinal");
    });

    it("refuses an invented header whose hash it recomputed", async () => {
        const invented = chain.map((h) => (h.height === FIRST_OF_NEXT_TICK ? resign(h, { stateRoot: "ab".repeat(32) }) : h));
        await expectCode(clientFor(nodeFor(invented)).headerAt(FIRST_OF_NEXT_TICK), "ErrSignature");
    });

    it("returns the newest proven anchor from latest", async () => {
        const bound = await clientFor(nodeFor(chain)).latest();
        expect(bound.header.height).to.equal(FIRST_OF_NEXT_TICK);
        expect(bound.verified).to.equal(true);
    });

    it("needs a checkpoint for a network that holds none", () => {
        expect(() => LightClient.forNetwork(ledgerOf(nodeFor(chain)), "mainnet")).to.throw(RangeError);
        expect(LIGHT_NETWORKS.mainnet.params.nodeCount).to.equal(30);
        expect(LightClient.forNetwork(ledgerOf(nodeFor(chain)), "mainnet", slot5.hash)).to.be.instanceOf(LightClient);
    });

    it("refuses a read through storage on an invented header with a SettlementProofError", async () => {
        const invented = chain.map((h) => (h.height === FIRST_OF_NEXT_TICK ? resign(h, { stateRoot: "ab".repeat(32) }) : h));
        const ledger = ledgerOf(nodeFor(invented));
        const storage = new SettlementStorage(ledger, new LightClient(ledger, params, slot5.hash));
        try {
            await storage.read(FIRST_OF_NEXT_TICK, SettlementKeys.domainCounter());
            expect.fail("expected SettlementProofError");
        } catch (e) {
            expect(e).to.be.instanceOf(SettlementProofError);
        }
    });

    it("refuses an empty checkpoint header list", async () => {
        const node = new ChainNode(chain, () => T1Json, false, new Set([slot5.height]));
        await expectCode(clientFor(node).headerAt(FIRST_OF_NEXT_TICK), "ErrHeaderHash");
    });

    it("refuses an empty run", async () => {
        const node = new ChainNode(chain, () => T1Json, false, new Set([FIRST_OF_NEXT_TICK]));
        await expectCode(clientFor(node).headerAt(FIRST_OF_NEXT_TICK), "ErrNotLinked");
    });
});

describe("a hostile momentum data field", () => {
    const params: LightParams = suite.params;
    const slot5 = MomentumHeader.fromJson(
        suite.headers[suite.cases.find((c: any) => c.name === "checkpoint-valid").header]
    );

    // Answers getMomentumByHash and getFrontierMomentum with an
    // array-like data field that would allocate a billion bytes.
    class HostileNode extends Client {
        async sendRequest(method: string): Promise<any> {
            if (method === "ledger.getMomentumByHash" || method === "ledger.getFrontierMomentum") {
                return {
                    version: 3, chainIdentifier: 1, hash: slot5.hash.toString(), previousHash: "22".repeat(32),
                    height: slot5.height, timestamp: slot5.timestamp, data: { length: 1e9 }, content: [],
                    changesHash: "33".repeat(32), publicKey: "", signature: "", producer: PRODUCER,
                };
            }
            throw new Error(`no answer for ${method}`);
        }
    }

    const expectTypeError = async (promise: Promise<unknown>) => {
        try {
            await promise;
            expect.fail("expected TypeError");
        } catch (e) {
            expect(e).to.be.instanceOf(TypeError);
        }
    };

    it("is refused by the light client's init", async () => {
        const client = new LightClient(ledgerOf(new HostileNode()), params, slot5.hash);
        await expectTypeError(client.headerAt(slot5.height + 1));
    });

    it("is refused by latest", async () => {
        await expectTypeError(new NodeHeaderSource(ledgerOf(new HostileNode())).latest());
        const client = new LightClient(ledgerOf(new HostileNode()), params, slot5.hash);
        await expectTypeError(client.latest());
    });

    it("is refused by readBatch without a height", async () => {
        await expectTypeError(new SettlementStorage(ledgerOf(new HostileNode())).readBatch(3, 0n));
    });
});

describe("LightClient over a signed five-tick chain", () => {
    const params: LightParams = { chainIdentifier: 1, genesisUnix: GENESIS, blockTime: 10, nodeCount: 30 };
    const T0 = 1000;
    const keys = [0, 1, 2].map((i) => sha3_256(Buffer.concat([Buffer.from("light-client-test-key-"), Buffer.of(i)])));
    let pubs: Buffer[];
    let addresses: Address[];

    // C in slots 0-9; A in even slots and B in odd slots from 10 to 29.
    const producerOf = (slot: number) => (slot < 10 ? 2 : slot % 2 === 0 ? 0 : 1);
    const scheduleOf = (tick: number): ScheduleJson => {
        const producers = Array.from({ length: 30 }, (_, slot) => addresses[producerOf(slot)]);
        return {
            tick,
            producers: producers.map((a) => a.toString()),
            hash: scheduleHash({ tick, producers }).toString(),
        };
    };

    before(async () => {
        pubs = await Promise.all(keys.map(async (k) => Buffer.from(await ed.getPublicKeyAsync(k))));
        addresses = pubs.map((p) => Address.fromPublicKey(p));
    });

    // Builds ticks T0..T0+4. skipped holds "tick:slot" strings never
    // produced.
    const build = async (skipped: Set<string> = new Set()) => {
        const chain: MomentumHeader[] = [];
        let height = 0;
        let previous = "00".repeat(32);
        for (let tick = T0; tick <= T0 + 4; tick++) {
            for (let slot = 0; slot < 30; slot++) {
                if (skipped.has(`${tick}:${slot}`)) continue;
                height++;
                const draft = MomentumHeader.fromJson({
                    version: 3, chainIdentifier: 1, hash: "11".repeat(32), previousHash: previous, height,
                    timestamp: GENESIS + (tick * 30 + slot) * 10, dataHash: "22".repeat(32),
                    contentHash: "33".repeat(32), changesHash: "44".repeat(32), nextFusionPrice: 1,
                    nextWorkPrice: 1, stateRoot: Buffer.alloc(32, (height % 250) + 1).toString("hex"),
                    nextScheduleHash: scheduleOf(tick + 1).hash, publicKey: "", signature: "",
                });
                const hash = draft.computeHash();
                const signature = await ed.signAsync(hash.getBytes(), keys[producerOf(slot)]);
                chain.push(
                    MomentumHeader.fromJson({
                        ...draft.toJson(), hash: hash.toString(),
                        publicKey: pubs[producerOf(slot)].toString("base64"),
                        signature: Buffer.from(signature).toString("base64"),
                    })
                );
                previous = hash.toString();
            }
        }
        return chain;
    };

    const tickOfHeader = (h: MomentumHeader) => Math.floor((h.timestamp - GENESIS) / 300);
    const slotOfHeader = (h: MomentumHeader) => Math.floor(((h.timestamp - GENESIS) % 300) / 10);
    const find = (chain: MomentumHeader[], tick: number, slot: number) =>
        chain.find((h) => tickOfHeader(h) === tick && slotOfHeader(h) === slot)!;

    interface Setup { chain: MomentumHeader[]; node: ChainNode; client: LightClient }
    const setup = async (
        opts: { skipped?: Set<string>; nullTick?: number; failTick?: number; later?: boolean } = {}
    ): Promise<Setup> => {
        const chain = await build(opts.skipped);
        const scheduleFor = (h: MomentumHeader): ScheduleAnswer => {
            const tick = tickOfHeader(h) + 1;
            if (tick === opts.nullTick) return null;
            if (tick === opts.failTick) return new Error("schedule not stored");
            return scheduleOf(tick);
        };
        const node = new ChainNode(chain, scheduleFor, opts.later ?? false);
        const checkpointHash = find(chain, T0, 29).hash;
        return { chain, node, client: new LightClient(ledgerOf(node), params, checkpointHash) };
    };

    it("proves a header three ticks out, asking for four schedules", async () => {
        const { chain, node, client } = await setup();
        const target = find(chain, T0 + 3, 0);
        const bound = await client.headerAt(target.height);
        expect(bound.header.hash.toString()).to.equal(target.hash.toString());
        expect(bound.verified).to.equal(true);
        expect(node.count("ledger.getProducerSchedule")).to.equal(4);
    });

    it("proves a header final through the next tick's first slot", async () => {
        const { chain, client } = await setup();
        const target = find(chain, T0 + 2, 10);
        expect((await client.headerAt(target.height)).header.hash.toString()).to.equal(target.hash.toString());
    });

    it("refuses finality when the next tick's schedule is unavailable", async () => {
        const { chain, client } = await setup({ failTick: T0 + 3 });
        await expectCode(client.headerAt(find(chain, T0 + 2, 10).height), "ErrNotFinal");
    });

    it("stops latest at a tick where the quorum cannot form", async () => {
        const skipped = new Set(Array.from({ length: 10 }, (_, s) => `${T0 + 3}:${s}`));
        const { chain, client } = await setup({ skipped });
        expect((await client.latest()).header.hash.toString()).to.equal(find(chain, T0 + 2, 0).hash.toString());
    });

    it("stops latest at a schedule error", async () => {
        const { chain, client } = await setup({ failTick: T0 + 3 });
        expect((await client.latest()).header.hash.toString()).to.equal(find(chain, T0 + 2, 0).hash.toString());
    });

    it("reuses its state without asking for a schedule", async () => {
        const { chain, node, client } = await setup();
        await client.headerAt(find(chain, T0 + 3, 0).height);
        const before = node.count("ledger.getProducerSchedule");
        await client.headerAt(find(chain, T0 + 3, 5).height);
        expect(node.count("ledger.getProducerSchedule")).to.equal(before);
    });

    it("runs concurrent calls one at a time on one chain of trust", async () => {
        const { chain, node, client } = await setup({ later: true });
        const [a, b] = await Promise.all([
            client.headerAt(find(chain, T0 + 3, 0).height),
            client.headerAt(find(chain, T0 + 3, 5).height),
        ]);
        expect(a.verified && b.verified).to.equal(true);
        expect(node.count("ledger.getProducerSchedule")).to.equal(4);
        expect(node.count("ledger.getMomentumByHash")).to.equal(1);
    });

    it("refuses a header of the checkpoint's own tick without asking for a schedule", async () => {
        const { chain, node, client } = await setup();
        await expectCode(client.headerAt(find(chain, T0, 5).height), "ErrScheduleTick");
        expect(node.count("ledger.getProducerSchedule")).to.equal(0);
    });

    it("keeps one chain of trust across concurrent latest and headerAt calls", async () => {
        const sequential = await setup();
        const target = find(sequential.chain, T0 + 3, 0).height;
        await sequential.client.headerAt(target);
        await sequential.client.latest();
        await sequential.client.headerAt(target);

        const parallel = await setup({ later: true });
        const [a, anchor, b] = await Promise.all([
            parallel.client.headerAt(target),
            parallel.client.latest(),
            parallel.client.headerAt(target),
        ]);
        expect(a.header.hash.toString()).to.equal(b.header.hash.toString());
        expect(anchor.header.height).to.be.at.least(target);
        expect(parallel.node.count("ledger.getProducerSchedule"))
            .to.equal(sequential.node.count("ledger.getProducerSchedule"));
        expect(parallel.node.count("ledger.getMomentumByHash")).to.equal(1);
    });

    it("stops checking at the first tick without a trusted schedule", async () => {
        const { chain } = await setup();
        const trust = (tick: number): TrustedSchedule => {
            const s = scheduleOf(tick);
            return verifySchedule(
                params,
                { tick, producers: s.producers.map((a) => Address.parse(a)) },
                Hash.parse(s.hash)
            );
        };
        // Tick T0 + 1 holds two distinct signers, tick T0 + 2 has no
        // schedule, and tick T0 + 3 would reach the quorum of 3.
        const run = [
            find(chain, T0 + 1, 28), find(chain, T0 + 1, 29),
            ...chain.filter((h) => tickOfHeader(h) === T0 + 2),
            ...Array.from({ length: 12 }, (_, slot) => find(chain, T0 + 3, slot)),
        ];
        const schedules = new Map([[T0 + 1, trust(T0 + 1)], [T0 + 3, trust(T0 + 3)]]);
        expect(() => verifyFinal(params, schedules, run)).to.throw(LightClientError)
            .with.property("code", "ErrNotFinal");
    });

    it("throws a MomentumHeaderError, not a LightClientError, when no schedule is served", async () => {
        const { chain, client } = await setup({ nullTick: T0 + 2 });
        try {
            await client.headerAt(find(chain, T0 + 2, 0).height);
            expect.fail("expected MomentumHeaderError");
        } catch (e) {
            expect(e).to.be.instanceOf(MomentumHeaderError);
            expect(e).to.not.be.instanceOf(LightClientError);
        }
    });

    it("keeps working after a failed call", async () => {
        const { chain, client } = await setup();
        await expectCode(client.headerAt(10), "ErrScheduleTick");
        expect((await client.headerAt(find(chain, T0 + 1, 0).height)).verified).to.equal(true);
    });
});
