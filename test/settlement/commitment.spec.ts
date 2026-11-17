import { expect } from "chai";
import {
    MaxAssetsPerBatch,
    SettlementCommitmentError,
    decodeBatchCommitment,
} from "../../src/settlement/index.js";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

// go-zenon implementation/settlement_test.go: conformanceAssetFlowHex
// and conformanceCommitmentV2Hex (the 455-byte protocol_version 2 vector).
const assetFlowHex = "000000020000000000000000000000000000000000000000000004066318c6318c6318c6"
    + "000000000000000000000000000000000000000000000000000000000000000a"
    + "0000000000000000000000000000000000000000000000000000000000000001"
    + "0000000000000000000000000000000000000000000014e66318c6318c6318c6"
    + "0000000000000000000000000000000000000000000000000000000000000000"
    + "0000000000000000000000000000000000000000000000000000000000000002";
const vectorHex = "0002" + "0001" + "0001"
    + "00000001"
    + "0000000000000064"
    + "0000000000000000" + "0000000000000005"
    + "01".repeat(32) + "02".repeat(32)
    + "04".repeat(32) + "06".repeat(32) + "07".repeat(32)
    + "00"
    + "eeee" + "00".repeat(18)
    + "0000000000003039"
    + assetFlowHex
    + "00".repeat(30) + "012c"
    + "00000000";

// go-zenon implementation/settlement_test.go: phase1CommitmentHex, the
// protocol_version 1 commitment that Settlement rejects.
const phase1Hex =
    "00010001000100010001000100020001000100000001000000000000006400000000000000000000000000000005010101010101010101010101010101010101010101010101010101010101010102020202020202020202020202020202020202020202020202020202020202020303030303030303030303030303030303030303030303030303030303030303040404040404040404040404040404040404040404040404040404040404040405050505050505050505050505050505050505050505050505050505050505050606060606060606060606060606060606060606060606060606060606060606070707070707070707070707070707070707070707070707070707070707070700eeee0000000000000000000000000000000000000000000000003039000000020000000000000000000000000000000000000000000004066318c6318c6318c6000000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000014e66318c6318c6318c60000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000200000000";

const vector = () => Buffer.from(vectorHex, "hex");
const reject = (bytes: Uint8Array, message?: RegExp) =>
    expect(() => decodeBatchCommitment(bytes)).to.throw(SettlementCommitmentError, message);

describe("settlement batch commitment decoder", () => {
    it("decodes the go-zenon protocol_version 2 vector", () => {
        const b = vector();
        expect(b).to.have.length(455);
        const c = decodeBatchCommitment(b);
        expect([c.protocolVersion, c.outboxVersion, c.daModeVersion]).to.deep.equal([2, 1, 1]);
        expect(c.domainId).to.equal(1);
        expect(c.batchId).to.equal(100n);
        expect(c.firstInputSeq).to.equal(0n);
        expect(c.lastInputSeq).to.equal(5n);
        expect(
            [c.preStateRoot, c.postStateRoot, c.receiptRoot, c.outboxRoot, c.daHash].map((h) => hex(h.getBytes()))
        ).to.deep.equal([1, 2, 4, 6, 7].map((n) => hex(Buffer.alloc(32, n))));
        expect(c.daMode).to.equal(0);
        expect(hex(c.executorId.getBytes())).to.equal("eeee" + "00".repeat(18));
        expect(c.submittedAtHeight).to.equal(12345n);
        expect(c.assetFlowSummary.map((e) => [hex(e.assetId.getBytes()), e.depositCredit, e.withdrawalDebit])).to.deep.equal([
            ["0000000000000000000000000000000000000000000004066318c6318c6318c6", 10n, 1n],
            ["0000000000000000000000000000000000000000000014e66318c6318c6318c6", 0n, 2n],
        ]);
        expect(c.feeTotal).to.equal(300n);
    });

    it("decodes a feeTotal of 2^256 - 1", () => {
        const b = vector();
        b.fill(0xff, 419, 451);
        expect(decodeBatchCommitment(b).feeTotal).to.equal((1n << 256n) - 1n);
    });

    it("decodes an empty summary", () => {
        const b = Buffer.concat([vector().subarray(0, 223), Buffer.alloc(4), Buffer.alloc(36)]);
        expect(b).to.have.length(263);
        expect(decodeBatchCommitment(b).assetFlowSummary).to.deep.equal([]);
    });

    it("decodes a hex string", () => {
        expect(decodeBatchCommitment("0x" + vectorHex).batchId).to.equal(100n);
    });

    describe("rejects a version", () => {
        for (const [offset, value] of [[0, 0], [0, 1], [0, 3], [2, 0], [2, 2], [4, 0], [4, 2]]) {
            it(`u16 ${value} at offset ${offset}`, () => {
                const b = vector();
                b.writeUInt16BE(value, offset);
                reject(b);
            });
        }

        it("go-zenon's protocol_version 1 commitment", () => reject(Buffer.from(phase1Hex, "hex")));
        it("a one-byte input", () => reject(Uint8Array.of(0)));
        it("an empty input", () => reject(new Uint8Array()));
        it("an empty string", () => reject("" as unknown as Uint8Array));

        // The version check precedes the summary count and proofData checks.
        for (const [name, offset, value] of [
            ["protocol_version 0", 1, 0], ["protocol_version 1", 1, 1], ["protocol_version 3", 1, 3],
            ["outbox_version 0", 3, 0], ["outbox_version 2", 3, 2],
            ["damode_version 0", 5, 0], ["damode_version 2", 5, 2],
        ] as [string, number, number][]) {
            it(`${name} ahead of a bad count and proofData`, () => {
                const b = vector();
                b[offset] = value;
                b.writeUInt32BE(0xffffffff, 223);
                reject(b, /version/);
            });
        }

        for (const [name, offset, value] of [
            ["protocol_version 3", 1, 3], ["damode_version 0", 5, 0],
        ] as [string, number, number][]) {
            it(`${name} ahead of a non-empty proofData`, () => {
                const b = vector();
                b[offset] = value;
                b[454] = 1;
                reject(b, /version/);
            });
        }
    });

    describe("rejects a malformed commitment", () => {
        const valid = vector();
        const withCount = (n: number) => {
            const b = Buffer.from(valid);
            b.writeUInt32BE(n, 223);
            return b;
        };
        const cases: [string, Uint8Array][] = [
            ["non-empty proofData", Buffer.concat([valid.subarray(0, 451), Buffer.from("00000001ab", "hex")])],
            ["declared proofData without bytes", Buffer.concat([valid.subarray(0, 451), Buffer.from("00000001", "hex")])],
            ["a trailing byte", Buffer.concat([valid, Buffer.of(0)])],
            ["5 bytes", valid.subarray(0, 5)],
            ["6 bytes", valid.subarray(0, 6)],
            ["226 bytes", valid.subarray(0, 226)],
            ["262 bytes", valid.subarray(0, 262)],
            ["a missing last byte", valid.subarray(0, valid.length - 1)],
            ["17 assets", withCount(MaxAssetsPerBatch + 1)],
            ["3 assets running past the end", withCount(3)],
        ];
        for (const [name, bytes] of cases) {
            it(name, () => reject(bytes));
        }

        it("17 assets with enough bytes following", () => {
            const b = Buffer.concat([
                valid.subarray(0, 227),
                Buffer.concat(Array.from({ length: 17 }, (_, i) => {
                    const entry = Buffer.alloc(96);
                    entry[31] = i + 1;
                    entry[63] = 1;
                    return entry;
                })),
                Buffer.alloc(36),
            ]);
            b.writeUInt32BE(17, 223);
            reject(b);
        });

        it("16 assets decode", () => {
            const b = Buffer.concat([
                valid.subarray(0, 227),
                Buffer.concat(Array.from({ length: 16 }, (_, i) => {
                    const entry = Buffer.alloc(96);
                    entry[31] = i + 1;
                    entry[63] = 1;
                    return entry;
                })),
                Buffer.alloc(36),
            ]);
            b.writeUInt32BE(16, 223);
            expect(decodeBatchCommitment(b).assetFlowSummary).to.have.length(16);
        });

        it("assets that are swapped", () => {
            const b = Buffer.from(valid);
            const first = Buffer.from(b.subarray(227, 323));
            b.copy(b, 227, 323, 419);
            first.copy(b, 323);
            reject(b);
        });

        it("a non-canonical asset id", () => {
            const b = Buffer.from(valid);
            b[227] = 0x01;
            reject(b);
        });

        it("an entry with both amounts zero", () => {
            const b = Buffer.from(valid);
            b.fill(0, 259, 323);
            reject(b);
        });
    });
});
