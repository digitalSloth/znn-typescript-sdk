import { expect } from "chai";
import { sha3_256 } from "@noble/hashes/sha3";
import { LedgerApi } from "../../src/api/ledger.js";
import { MomentumHeader, MomentumHeaderList } from "../../src/model/nom/index.js";
import { MomentumHeaderError, NodeHeaderSource } from "../../src/state/index.js";
import { MockClient } from "../api/mockClient.js";

const hexOf = (b: number) => b.toString(16).padStart(2, "0").repeat(32);

const headerJson = (over: Record<string, unknown> = {}) => ({
    version: 3, chainIdentifier: 7, hash: "ee".repeat(32), previousHash: hexOf(0x11),
    height: 1234, timestamp: 1_700_000_000, dataHash: hexOf(0x22), contentHash: hexOf(0x33),
    changesHash: hexOf(0x44), nextFusionPrice: 55, nextWorkPrice: 66,
    stateRoot: hexOf(0x77), nextScheduleHash: hexOf(0x88),
    publicKey: Buffer.alloc(32, 1).toString("base64"), signature: Buffer.alloc(64, 2).toString("base64"),
    ...over,
});

// version, chain id, previous hash, height, timestamp, data, content
// and changes hashes, the two prices, the state root, the next
// schedule hash.
const PREIMAGE_V3 =
    "0000000000000003" + "0000000000000007" + "11".repeat(32) + "00000000000004d2" +
    "000000006553f100" + "22".repeat(32) + "33".repeat(32) + "44".repeat(32) +
    "0000000000000037" + "0000000000000042" + "77".repeat(32) + "88".repeat(32);
const body = PREIMAGE_V3.slice(16);
const PREIMAGE_V2 = "0000000000000002" + body.slice(0, body.length - 128);
const PREIMAGE_V1 = "0000000000000001" + body.slice(0, body.length - 128 - 32);

const digest = (hex: string) => Buffer.from(sha3_256(Buffer.from(hex, "hex"))).toString("hex");

describe("MomentumHeader", () => {
    it("hashes the version 3 fields in go-zenon's order", () => {
        expect(MomentumHeader.fromJson(headerJson()).computeHash().toString()).to.equal(digest(PREIMAGE_V3));
    });

    it("omits the state root and schedule hash below version 3, and the prices below version 2", () => {
        expect(MomentumHeader.fromJson(headerJson({ version: 2 })).computeHash().toString())
            .to.equal(digest(PREIMAGE_V2));
        expect(MomentumHeader.fromJson(headerJson({ version: 1 })).computeHash().toString())
            .to.equal(digest(PREIMAGE_V1));
    });

    it("changes the hash with any one hashed field and not with the key or signature", () => {
        const base = MomentumHeader.fromJson(headerJson()).computeHash().toString();
        const changes: Record<string, unknown> = {
            version: 4, chainIdentifier: 8, previousHash: hexOf(0x12), height: 1235, timestamp: 1_700_000_010,
            dataHash: hexOf(0x23), contentHash: hexOf(0x34), changesHash: hexOf(0x45),
            nextFusionPrice: 56, nextWorkPrice: 67, stateRoot: hexOf(0x78), nextScheduleHash: hexOf(0x89),
        };
        for (const [field, value] of Object.entries(changes)) {
            const changed = MomentumHeader.fromJson(headerJson({ [field]: value })).computeHash().toString();
            expect(changed, field).to.not.equal(base);
        }
        const keyed = headerJson({
            publicKey: Buffer.alloc(32, 9).toString("base64"), signature: Buffer.alloc(64, 9).toString("base64"),
        });
        expect(MomentumHeader.fromJson(keyed).computeHash().toString()).to.equal(base);
    });

    it("refuses an integer past 2^53 and a non-string key before decoding", () => {
        expect(() => MomentumHeader.fromJson(headerJson({ height: 2 ** 53 }))).to.throw(TypeError);
        expect(() => MomentumHeader.fromJson(headerJson({ height: -1 }))).to.throw(TypeError);
        expect(() => MomentumHeader.fromJson(headerJson({ publicKey: { length: 1e9 } }))).to.throw(TypeError);
        expect(() => MomentumHeader.fromJson(headerJson({ hash: 5 }))).to.throw(TypeError);
    });

    it("decodes a null key and signature as empty", () => {
        const h = MomentumHeader.fromJson(headerJson({ publicKey: null, signature: null }));
        expect(h.publicKey).to.have.length(0);
        expect(h.signature).to.have.length(0);
    });

    it("refuses a list that is not an array or holds more than 1024 headers", () => {
        expect(() => MomentumHeaderList.fromJson({ count: 1, list: null })).to.throw(TypeError);
        expect(() => MomentumHeaderList.fromJson({ count: 1, list: new Array(1025).fill(headerJson()) }))
            .to.throw(TypeError);
    });
});

describe("NodeHeaderSource", () => {
    const setup = (list: unknown[], frontierHeight = 1234) => {
        const client = new MockClient();
        const ledger = new LedgerApi();
        ledger.setClient(client);
        client.setMockResponse("ledger.getMomentumHeaders", { count: frontierHeight, list });
        client.setMockResponse("ledger.getFrontierMomentum", {
            version: 3, chainIdentifier: 7, hash: "11".repeat(32), previousHash: "22".repeat(32),
            height: frontierHeight, timestamp: 1, data: "", content: [], changesHash: "33".repeat(32),
            publicKey: "", signature: "", producer: "z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f",
        });
        return { client, source: new NodeHeaderSource(ledger) };
    };
    const consistent = (over: Record<string, unknown> = {}) => {
        const h = MomentumHeader.fromJson(headerJson(over));
        return { ...h.toJson(), hash: h.computeHash().toString() };
    };

    it("returns a header whose hash it recomputed, with verified false", async () => {
        const { source, client } = setup([consistent()]);
        const bound = await source.headerAt(1234);
        expect(bound.verified).to.equal(false);
        expect(bound.header.height).to.equal(1234);
        expect(client.getLastCall()!.parameters).to.deep.equal([1234, 1]);
    });

    it("throws for a header whose hash is not its computed hash", async () => {
        const { source } = setup([consistent({ stateRoot: hexOf(0x55) })].map((h) => ({ ...h, hash: "11".repeat(32) })));
        try {
            await source.headerAt(1234);
            expect.fail("expected MomentumHeaderError");
        } catch (e) {
            expect(e).to.be.instanceOf(MomentumHeaderError);
        }
    });

    it("throws for version 2 and for an empty list", async () => {
        for (const list of [[consistent({ version: 2 })], []]) {
            const { source } = setup(list);
            try {
                await source.headerAt(1234);
                expect.fail("expected MomentumHeaderError");
            } catch (e) {
                expect(e).to.be.instanceOf(MomentumHeaderError);
            }
        }
    });

    it("throws for a header served for another height", async () => {
        const { source } = setup([consistent({ height: 1235 })]);
        try {
            await source.headerAt(1234);
            expect.fail("expected MomentumHeaderError");
        } catch (e) {
            expect(e).to.be.instanceOf(MomentumHeaderError);
        }
    });

    it("binds the frontier header in latest", async () => {
        const { source } = setup([consistent()]);
        expect((await source.latest()).header.height).to.equal(1234);
    });
});
