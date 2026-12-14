import { expect } from "chai";
import { readFileSync } from "node:fs";
import { sha3_256 } from "@noble/hashes/sha3";
import { MIN_PLASMA_AMOUNT } from "../../src/api/embedded/constants.js";
import { MaxChunkData, MAX_POW_PLASMA, planChunkedInput, sendPlasma } from "../../src/settlement/index.js";
import {
    ACCOUNT_BLOCK_BASE_PLASMA,
    BYTE_DATA_PLASMA,
    EMBEDDED_SIMPLE_PLASMA,
    PLASMA_PER_FUSION_UNIT,
    QSR_PER_FUSION_UNIT,
} from "../../src/settlement/chunked-input-plan.js";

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

    it("states the practical proof-of-work cap it assumes", () => {
        for (const size of [3, MaxChunkData, MaxChunkData * 2]) {
            expect(planChunkedInput(new Uint8Array(size), prices, 0).powPlasmaCap).to.equal(94500);
        }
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

describe("plasma constants match go-zenon", () => {
    const plasma: Record<string, number> = JSON.parse(
        readFileSync(new URL("../fixtures/settlement-go.json", import.meta.url), "utf8")
    ).plasma;

    // Dumped go-zenon constants the SDK holds no counterpart for.
    const NO_SDK_CONSTANT: Record<string, string> = {
        MaxPoWPlasmaForAccountBlock: "the SDK caps planned proof-of-work plasma at MAX_POW_PLASMA and holds no protocol limit",
        MinResourcePrice: "the SDK reports base plasma at the floor price and holds no price",
    };

    const checked: [string, number | bigint][] = [
        ["AccountBlockBasePlasma", ACCOUNT_BLOCK_BASE_PLASMA],
        ["ABByteDataPlasma", BYTE_DATA_PLASMA],
        ["EmbeddedSimplePlasma", EMBEDDED_SIMPLE_PLASMA],
        ["PlasmaPerFusionUnit", PLASMA_PER_FUSION_UNIT],
        ["CostPerFusionUnit", QSR_PER_FUSION_UNIT],
        ["EmbeddedWDoubleResponse", MAX_POW_PLASMA],
    ];

    it("equals every go-zenon constant the SDK holds", () => {
        for (const [name, value] of checked) {
            const expected = name === "CostPerFusionUnit" ? BigInt(plasma[name]) : plasma[name];
            expect(value, name).to.equal(expected);
        }
        expect(MIN_PLASMA_AMOUNT, "AccountBlockBasePlasma").to.equal(plasma.AccountBlockBasePlasma);
    });

    it("has a check or a reason for every constant go-zenon's dumper writes", () => {
        const names = [...checked.map(([name]) => name), ...Object.keys(NO_SDK_CONSTANT)];
        expect(names.sort()).to.deep.equal(Object.keys(plasma).sort());
    });
});
