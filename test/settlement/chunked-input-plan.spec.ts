import { expect } from "chai";
import { sha3_256 } from "@noble/hashes/sha3";
import { MaxChunkData, MAX_POW_PLASMA, planChunkedInput, sendPlasma } from "../../src/settlement/index.js";

const prices = { znnPerByteOfPayload: 3n };
const hex = (data: Uint8Array) => Buffer.from(sha3_256(data)).toString("hex");

describe("planChunkedInput", () => {
    it("splits a payload into chunks and prices the chunked input", () => {
        const payload = new Uint8Array(40000).fill(7);
        const plan = planChunkedInput(payload, prices, 0);

        expect(plan.chunkCount).to.equal(3);
        expect(plan.sendCount).to.equal(5);
        expect(plan.chunks.map((c) => c.data.length)).to.deep.equal([15360, 15360, 9280]);
        expect(plan.totalSize).to.equal(40000n);
        expect(plan.fee).to.equal(40000n * 3n);
        expect(plan.payloadHash.toString()).to.equal(hex(payload));
        plan.chunks.forEach((chunk, index) => {
            expect(chunk.index).to.equal(index);
            expect(chunk.chunkHash.toString()).to.equal(hex(payload.slice(index * MaxChunkData, (index + 1) * MaxChunkData)));
        });
    });

    it("plans 18 chunks for a 262144-byte payload, the last 1024 bytes", () => {
        const payload = new Uint8Array(262144).fill(9);
        const plan = planChunkedInput(payload, prices, 0);

        expect(plan.chunkCount).to.equal(18);
        expect(plan.sendCount).to.equal(20);
        expect(plan.chunks[17].data.length).to.equal(1024);
        expect(plan.fee).to.equal(262144n * 3n);
        expect(plan.payloadHash.toString()).to.equal(hex(payload));
    });

    it("prices a full chunk at 1078808 plasma and requires fused plasma", () => {
        const plan = planChunkedInput(new Uint8Array(MaxChunkData), prices, 0);
        expect(plan.maxChunkPlasma).to.equal(1078808);
        expect(plan.needsFusedPlasma).to.equal(true);
        expect(Number(plan.qsrPerChunkInFlight / 100_000_000n)).to.be.within(500, 520);
    });

    it("needs no fused plasma for a tiny payload", () => {
        const plan = planChunkedInput(Uint8Array.of(1, 2, 3), prices, 0);
        expect(plan.maxChunkPlasma).to.be.lessThan(MAX_POW_PLASMA);
        expect(plan.needsFusedPlasma).to.equal(false);
    });

    it("reports how many chunks the available plasma covers", () => {
        const payload = new Uint8Array(MaxChunkData * 2);
        const chunkPlasma = planChunkedInput(payload, prices, 0).maxChunkPlasma;
        expect(planChunkedInput(payload, prices, chunkPlasma * 2 + 5).chunksInFlight).to.equal(2);
        expect(planChunkedInput(payload, prices, chunkPlasma - 1).chunksInFlight).to.equal(0);
    });

    it("takes the higher of the method price and the data price", () => {
        expect(sendPlasma(10)).to.equal(52500);
        expect(sendPlasma(1000)).to.equal(1000 * 68 + 21000);
    });

    it("rejects an empty payload", () => {
        expect(() => planChunkedInput(new Uint8Array(), prices, 0)).to.throw();
    });
});
