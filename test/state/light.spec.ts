import { expect } from "chai";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { sha3_256 } from "@noble/hashes/sha3";
import { Crypto } from "../../src/crypto/crypto.js";
import { AccountBlock, AccountHeader, MomentumHeader } from "../../src/model/nom/index.js";
import { Address, Hash, HashHeight, TokenStandard } from "../../src/model/primitives/index.js";
import {
    LightClientError,
    TrustedSchedule,
    checkpoint,
    verifyAccountBlock,
    verifyFinal,
    verifyHeader,
    verifySchedule,
    verifyState,
} from "../../src/state/index.js";
import type { LightErrorCode, LightParams } from "../../src/state/index.js";

const SOURCE_SHA256 = "5cd3f5793d33a3bf7225e3d085be19e40731e512335e0dc2025d4aef206e475e";
const source = readFileSync(new URL("../fixtures/light-client-vectors.json", import.meta.url), "utf8");
const suite = JSON.parse(source);

const params: LightParams = suite.params;
const headers: MomentumHeader[] = suite.headers.map((h: any) => MomentumHeader.fromJson(h));
const b64 = (s: string | null | undefined) => Uint8Array.from(Buffer.from(s ?? "", "base64"));

const CODES: LightErrorCode[] = [
    "ErrScheduleSize", "ErrScheduleHash", "ErrScheduleTick", "ErrHeaderHash", "ErrVersion",
    "ErrChainIdentifier", "ErrSlotTimestamp", "ErrSignature", "ErrNotScheduled", "ErrNotLinked",
    "ErrScheduleDisagree", "ErrNotFinal", "ErrContentHash", "ErrBlockHash", "ErrNotInContent",
    "ErrStateProof",
];

const scheduleInput = (name: string) => {
    const s = suite.schedules[name];
    if (!s) throw new Error(`unknown schedule ${name}`);
    return { tick: s.tick as number, producers: (s.producers as string[]).map((a) => Address.parse(a)) };
};
const trusted = (name: string): TrustedSchedule =>
    verifySchedule(params, scheduleInput(name), Hash.parse(suite.schedules[name].hash));

// Runs one case. Returns the accept result, or throws what the check
// threw.
function evalCase(c: any): void {
    switch (c.check) {
        case "schedule":
            verifySchedule(params, scheduleInput(c.schedule), Hash.parse(c.want));
            return;
        case "header":
            verifyHeader(params, trusted(c.schedule), headers[c.header]);
            return;
        case "finality": {
            const schedules = new Map<number, TrustedSchedule>();
            for (const name of c.schedules) {
                const ts = trusted(name);
                schedules.set(ts.tick, ts);
            }
            const index = verifyFinal(params, schedules, c.run.map((i: number) => headers[i]));
            expect(index, "directlyFinal").to.equal(c.directlyFinal);
            return;
        }
        case "checkpoint": {
            const out = checkpoint(params, Hash.parse(c.trusted), headers[c.header]);
            expect(out.nextTick, "nextTick").to.equal(c.nextTick);
            expect(out.next.toString(), "next").to.equal(c.next);
            return;
        }
        case "accountBlock": {
            const content = (c.content as any[]).map((e) => (e === null ? null : AccountHeader.fromJson(e)));
            verifyAccountBlock(headers[c.header], content, c.block ? AccountBlock.fromJson(c.block) : null);
            return;
        }
        case "state":
            verifyState(headers[c.header], b64(c.key), c.absent ? null : b64(c.value), b64(c.proof));
            return;
        default:
            throw new Error(`unknown check ${c.check}`);
    }
}

describe("light-client-vectors", () => {
    it("is the vendored copy of the go-zenon file", () => {
        expect(createHash("sha256").update(source).digest("hex")).to.equal(SOURCE_SHA256);
    });

    for (const c of suite.cases) {
        it(c.name, () => {
            let verdict: string = "accept";
            try {
                evalCase(c);
            } catch (e) {
                if (!(e instanceof LightClientError)) throw e;
                verdict = e.code;
            }
            expect(verdict).to.equal(c.expect);
        });
    }

    it("names every case once and expects every error code at least once", () => {
        const names = suite.cases.map((c: any) => c.name);
        expect(new Set(names).size).to.equal(names.length);
        const expected = new Set(suite.cases.map((c: any) => c.expect));
        for (const code of CODES) {
            expect(expected.has(code), `no case expects ${code}`).to.equal(true);
        }
    });

    it("starts the partition branches at one height and parent, with different hashes and no shared signer", () => {
        const byName = new Map<string, any>(suite.cases.map((c: any) => [c.name, c]));
        const a = byName.get("partition-branch-a").run as number[];
        const b = byName.get("partition-branch-b").run as number[];
        const ha = headers[a[0]];
        const hb = headers[b[0]];
        expect(ha.height).to.equal(hb.height);
        expect(ha.previousHash.toString()).to.equal(hb.previousHash.toString());
        expect(ha.hash.toString()).to.not.equal(hb.hash.toString());
        const signers = new Set(a.map((i) => Address.fromPublicKey(headers[i].publicKey).toString()));
        for (const i of b) {
            expect(signers.has(Address.fromPublicKey(headers[i].publicKey).toString())).to.equal(false);
        }
    });

    it("hashes every header to its hash except the tampered one", () => {
        const tampered = suite.cases.find((c: any) => c.name === "header-tampered-field").header;
        headers.forEach((h, i) => {
            if (i === tampered) {
                expect(h.computeHash().toString()).to.not.equal(h.hash.toString());
            } else {
                expect(h.computeHash().toString(), `header ${i}`).to.equal(h.hash.toString());
            }
        });
    });

    it("refuses a checkpoint whose own hash field differs from the trusted hash", () => {
        const base = headers[suite.cases.find((c: any) => c.name === "checkpoint-valid").header];
        const relabelled = MomentumHeader.fromJson({ ...base.toJson(), hash: "ab".repeat(32) });
        try {
            checkpoint(params, base.hash, relabelled);
            expect.fail("expected ErrHeaderHash");
        } catch (e) {
            expect((e as LightClientError).code).to.equal("ErrHeaderHash");
        }
    });

    describe("a run whose link fields disagree", () => {
        const run = suite.cases.find((c: any) => c.name === "d30-q-minus-one").run as number[];
        const schedule = (name: string) => new Map([[trusted(name).tick, trusted(name)]]);
        const scheduleName = suite.cases.find((c: any) => c.name === "d30-q-minus-one").schedules[0];
        const withSecond = (over: Record<string, unknown>) => {
            const list = run.map((i) => headers[i]);
            list[1] = MomentumHeader.fromJson({ ...list[1].toJson(), ...over });
            return list;
        };

        it("refuses a height that is not the previous height plus one", () => {
            const list = withSecond({ height: headers[run[1]].height + 1 });
            expect(() => verifyFinal(params, schedule(scheduleName), list)).to.throw(LightClientError)
                .with.property("code", "ErrNotLinked");
        });

        it("refuses a timestamp that does not advance", () => {
            const list = withSecond({ timestamp: headers[run[0]].timestamp });
            expect(() => verifyFinal(params, schedule(scheduleName), list)).to.throw(LightClientError)
                .with.property("code", "ErrNotLinked");
        });
    });

    it("refuses a checkpoint whose hash is trusted but one of whose fields changed", () => {
        const base = headers[suite.cases.find((c: any) => c.name === "checkpoint-valid").header];
        const changed = MomentumHeader.fromJson({ ...base.toJson(), changesHash: "ab".repeat(32) });
        try {
            checkpoint(params, base.hash, changed);
            expect.fail("expected ErrHeaderHash");
        } catch (e) {
            expect((e as LightClientError).code).to.equal("ErrHeaderHash");
        }
    });
});

// The account block hash, over test-local blocks. Each block's hash was
// confirmed against go-zenon AccountBlock.ComputeHash.
const TOP_PREIMAGE =
    "0000000000000002" + // version
    "0000000000000005" + // chainIdentifier
    "0000000000000004" + // blockType
    "1111111111111111111111111111111111111111111111111111111111111111" + // previousHash
    "000000000000004d" + // height
    "2222222222222222222222222222222222222222222222222222222222222222" + // momentumAcknowledged.hash
    "0000000000000063" + // momentumAcknowledged.height
    "0031313131313131313131313131313131313131" + // address
    "0132323232323232323232323232323232323232" + // toAddress
    "00000000000000000000000000000000000000000000000001b69b4ba630f34e" + // amount
    "41414141414141414141" + // tokenStandard
    "5555555555555555555555555555555555555555555555555555555555555555" + // fromBlockHash
    "8b9ac76b569426efae60220d41f813afa9c55e2c43085b951af4985da267b3c8" + // SHA3-256 of the two descendant hashes
    "b8ab469aeeae0cc5a78aecab95fe9a4a3020dad8cd968d916e2e0f231f1c3feb" + // SHA3-256 of data 0102030405
    "00000000000003e8" + // fusedPlasma
    "00000000000007d0" + // difficulty
    "0102030405060708"; // nonce
const HUGE_PREIMAGE =
    "0000000000000001" + "0000000000000005" + "0000000000000002" + "6161616161616161616161616161616161616161616161616161616161616161" + "0000000000000003" +
    "6262626262626262626262626262626262626262626262626262626262626262" + "0000000000000004" + "0063636363636363636363636363636363636363" + "0164646464646464646464646464646464646464" +
    "010000000000000000000000000000000000000000000000000000000000000000" + // 2^256 in 33 bytes
    "42424242424242424242" + "6565656565656565656565656565656565656565656565656565656565656565" + "a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a" + "8bf02b8b238233453488311be9b316e58ab7e1356ce948cb90dfef1af56992eb" +
    "000000000000000b" + "000000000000000c" + "0807060504030201";

const D1_HASH = "11ed82891bf04687aad06d7be451b0590b4d902e32633cefa525e16273f874ad";
const D2_HASH = "522ec2fb59f9fa88e6225d0ac74a0e5bf5c3b1f967cce48dd31985e37eff24ee";
const TOP_HASH = "d6fda6a6518738b751c9b43722bb6e0bb9d5a10770ebaf4a82a9981ad518bc07";
const HUGE_HASH = "023bd97ae64d0fdd896363799ed9905a8f2b49cea4b3964b725f69ed034f476e";

const digest = (hex: string) => Buffer.from(sha3_256(Buffer.from(hex, "hex"))).toString("hex");
const fill = (byte: number, n: number) => Buffer.alloc(n, byte);
const user = (first: number, byte: number) => Address.fromCore(Buffer.concat([Buffer.of(first), fill(byte, 19)]));

interface BlockSpec {
    version: number; blockType: number; prev: number; height: number; ack: number; ackHeight: number;
    address: number; to: number; amount: bigint; zts: number; from: number; data: number[];
    fused: number; difficulty: number; nonce: string; hash: string; descendants?: AccountBlock[];
}
const makeBlock = (b: BlockSpec) =>
    new AccountBlock({
        version: b.version, chainIdentifier: 5, blockType: b.blockType, hash: Hash.parse(b.hash),
        previousHash: new Hash(fill(b.prev, 32)), height: b.height,
        momentumAcknowledged: new HashHeight(new Hash(fill(b.ack, 32)), b.ackHeight),
        address: user(0, b.address), toAddress: user(1, b.to), amount: b.amount,
        tokenStandard: TokenStandard.fromCore(fill(b.zts, 10)), fromBlockHash: new Hash(fill(b.from, 32)),
        data: Buffer.from(b.data), fusedPlasma: b.fused, difficulty: b.difficulty, nonce: b.nonce,
        descendantBlocks: b.descendants,
    });

const D1: BlockSpec = {
    version: 1, blockType: 5, prev: 0x61, height: 3, ack: 0x62, ackHeight: 4, address: 0x63, to: 0x64,
    amount: 7n, zts: 0x42, from: 0x65, data: [9], fused: 11, difficulty: 12, nonce: "0807060504030201",
    hash: D1_HASH,
};
const D2: BlockSpec = {
    version: 1, blockType: 3, prev: 0x71, height: 5, ack: 0x72, ackHeight: 6, address: 0x73, to: 0x74,
    amount: 8n, zts: 0x43, from: 0x75, data: [9, 8], fused: 13, difficulty: 14, nonce: "0101020203030404",
    hash: D2_HASH,
};
const TOP = (descendants: AccountBlock[] = [makeBlock(D1), makeBlock(D2)]): AccountBlock =>
    makeBlock({
        version: 2, blockType: 4, prev: 0x11, height: 77, ack: 0x22, ackHeight: 99, address: 0x31, to: 0x32,
        amount: 123456789012345678n, zts: 0x41, from: 0x55, data: [1, 2, 3, 4, 5], fused: 1000, difficulty: 2000,
        nonce: "0102030405060708", hash: TOP_HASH, descendants,
    });
const HUGE = (): AccountBlock => makeBlock({ ...D1, blockType: 2, amount: 2n ** 256n, hash: HUGE_HASH });

// A header whose contentHash commits to the block's 60-byte account
// header.
const headerFor = (block: AccountBlock, content: AccountHeader[]) => {
    const raw = Buffer.concat(
        content.map((e) => {
            const height = Buffer.alloc(8);
            height.writeBigUInt64BE(BigInt(e.height));
            return Buffer.concat([e.address.getBytes(), height, e.hash.getBytes()]);
        })
    );
    return MomentumHeader.fromJson({
        ...suite.headers[0], contentHash: Buffer.from(sha3_256(raw)).toString("hex"),
    });
};
const entry = (b: AccountBlock) => new AccountHeader(b.address, b.hash, b.height);
const codeOf = (fn: () => void): string => {
    try {
        fn();
    } catch (e) {
        if (e instanceof LightClientError) return e.code;
        throw e;
    }
    return "accept";
};

describe("the account block hash", () => {
    it("is SHA3-256 of the preimage in go-zenon's order, with the descendants' hashes and data hashed", () => {
        expect(digest(TOP_PREIMAGE)).to.equal(TOP_HASH);
        const block = TOP();
        const content = [entry(block)];
        expect(codeOf(() => verifyAccountBlock(headerFor(block, content), content, block))).to.equal("accept");
    });

    it("hashes an amount of 2^256 over the 33-byte encoding of its absolute value", () => {
        expect(digest(HUGE_PREIMAGE)).to.equal(HUGE_HASH);
        const block = HUGE();
        const content = [entry(block)];
        expect(codeOf(() => verifyAccountBlock(headerFor(block, content), content, block))).to.equal("accept");
    });

    it("refuses a parent whose descendant has a negative amount", () => {
        const block = TOP([makeBlock({ ...D1, amount: -7n }), makeBlock(D2)]);
        const content = [entry(block)];
        expect(codeOf(() => verifyAccountBlock(headerFor(block, content), content, block))).to.equal("ErrBlockHash");
    });

    it("refuses a parent whose descendant does not hash to its hash, though the parent's own fields hash", () => {
        const block = TOP([makeBlock({ ...D1, height: 4 }), makeBlock(D2)]);
        const content = [entry(block)];
        expect(codeOf(() => verifyAccountBlock(headerFor(block, content), content, block))).to.equal("ErrBlockHash");
    });

    it("refuses a null block, content entry or descendant with go-zenon's code", () => {
        const block = TOP();
        const content = [entry(block)];
        const header = headerFor(block, content);
        for (const empty of [null, undefined]) {
            expect(codeOf(() => verifyAccountBlock(header, content, empty as any))).to.equal("ErrBlockHash");
            expect(codeOf(() => verifyAccountBlock(header, [empty as any], block))).to.equal("ErrContentHash");
            expect(codeOf(() => verifyAccountBlock(empty as any, content, block))).to.equal("ErrHeaderHash");
            const withHole = TOP([empty as any, makeBlock(D2)]);
            expect(codeOf(() => verifyAccountBlock(header, content, withHole))).to.equal("ErrBlockHash");
        }
    });
});

describe("light checks on null arguments", () => {
    it("refuses a null schedule, header or run entry with go-zenon's code and never a TypeError", () => {
        const ts = trusted("d30-T");
        const run = [headers[0]];
        expect(codeOf(() => verifyHeader(params, null as any, headers[0]))).to.equal("ErrScheduleTick");
        expect(codeOf(() => verifyHeader(params, ts, null as any))).to.equal("ErrHeaderHash");
        expect(codeOf(() => checkpoint(params, headers[0].hash, undefined as any))).to.equal("ErrHeaderHash");
        expect(codeOf(() => verifySchedule(params, null as any, headers[0].hash))).to.equal("ErrScheduleSize");
        expect(codeOf(() => verifyFinal(params, new Map(), []))).to.equal("ErrNotFinal");
        expect(codeOf(() => verifyFinal(params, new Map([[ts.tick, ts]]), [null as any]))).to.equal("ErrNotLinked");
        expect(codeOf(() => verifyFinal(params, new Map([[ts.tick, null as any]]), run))).to.equal("ErrScheduleTick");
        expect(codeOf(() => verifyState(null as any, new Uint8Array(1), null, new Uint8Array(33)))).to.equal(
            "ErrHeaderHash"
        );
    });

    it("builds a TrustedSchedule only through verifySchedule, holding a copy of the producers", () => {
        expect(() => new (TrustedSchedule as any)(Symbol("x"), 1, headers[0].hash, [])).to.throw(TypeError);
        const ts = trusted("d30-T");
        ts.producers().pop();
        expect(ts.producers()).to.have.length(30);
    });
});

describe("header signatures", () => {
    it("checks the producer's signature with Crypto.verify", () => {
        const valid = headers[suite.cases.find((c: any) => c.name === "header-valid").header];
        const flipped = headers[suite.cases.find((c: any) => c.name === "header-bad-signature").header];
        const ts = trusted("d30-T");
        const original = Crypto.verify;
        try {
            const calls: unknown[][] = [];
            Crypto.verify = (...args: Parameters<typeof original>) => {
                calls.push(args);
                return false;
            };
            expect(codeOf(() => verifyHeader(params, ts, valid))).to.equal("ErrSignature");
            expect(calls).to.have.length(1);
            expect(calls[0]).to.deep.equal([valid.signature, valid.hash.getBytes(), valid.publicKey]);
        } finally {
            Crypto.verify = original;
        }
        try {
            Crypto.verify = () => true;
            expect(codeOf(() => verifyHeader(params, ts, flipped))).to.equal("accept");
        } finally {
            Crypto.verify = original;
        }
    });
});
