import { Buffer } from "buffer";
import { expect } from "chai";
import { readFileSync } from "node:fs";
import { settlement } from "../../src/index.js";

interface Vector {
    id: string;
    encoded_hex: string;
    fields?: {
        domain_id: number;
        batch_id: number;
        executor_id_hex: string;
    };
    trailing_bytes_hex?: string;
}

const { decodeBatchCommitment, SettlementBatchCommitmentError } = settlement;
const fixture = readFileSync(new URL("../fixtures/batch-commitment-v1.json", import.meta.url), "utf8");
const { vectors } = JSON.parse(fixture) as { vectors: Vector[] };
const accept = vectors.find(({ id }) => id === "CV-COMMIT-1")!;
const reject = vectors.find(({ id }) => id === "CV-COMMIT-2")!;
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

describe("BatchCommitment", () => {
    it("CV-COMMIT-1 decodes the published commitment and rejects trailing bytes", () => {
        // Exercise decoding a view at a nonzero offset.
        const input = Buffer.concat([Buffer.from([0xff]), Buffer.from(accept.encoded_hex, "hex")]);
        const commitment = decodeBatchCommitment(input.subarray(1));
        expect(Object.values(commitment.versions)).to.deep.equal(Array(9).fill(1));
        expect(commitment.domainId).to.equal(accept.fields!.domain_id);
        expect(commitment.batchId).to.equal(BigInt(accept.fields!.batch_id));
        expect(commitment.firstInputSeq).to.equal(0n);
        expect(commitment.lastInputSeq).to.equal(5n);
        expect([
            commitment.preStateRoot,
            commitment.postStateRoot,
            commitment.inputRoot,
            commitment.receiptRoot,
            commitment.eventRoot,
            commitment.outboxRoot,
            commitment.daHash,
        ].map((hash) => hash.toString())).to.deep.equal(
            ["01", "02", "03", "04", "05", "06", "07"].map((byte) => byte.repeat(32))
        );
        expect(commitment.daMode).to.equal(0);
        expect(Buffer.from(commitment.executorId.getBytes()).toString("hex")).to.equal(accept.fields!.executor_id_hex);
        expect(commitment.submittedAtHeight).to.equal(12345n);
        expect(commitment.assetFlowSummary.map(({ assetId, depositCredit, withdrawalDebit }) => ({
            assetId: assetId.toString(),
            depositCredit,
            withdrawalDebit,
        }))).to.deep.equal([
            { assetId: "00".repeat(22) + "04066318c6318c6318c6", depositCredit: 10n, withdrawalDebit: 1n },
            { assetId: "00".repeat(22) + "14e66318c6318c6318c6", depositCredit: 0n, withdrawalDebit: 2n },
        ]);
        expect(commitment.proofData).to.have.length(0);
        expect(() => decodeBatchCommitment(bytes(accept.trailing_bytes_hex!)))
            .to.throw(SettlementBatchCommitmentError, "trailing bytes");
    });

    it("CV-COMMIT-2 rejects nonempty proof data", () => {
        expect(() => decodeBatchCommitment(bytes(reject.encoded_hex)))
            .to.throw(SettlementBatchCommitmentError, "proof data must be empty");
    });

    it("rejects unsupported versions and incomplete commitments", () => {
        const canonical = bytes(accept.encoded_hex);
        const versions = Object.keys(decodeBatchCommitment(canonical).versions);
        for (const [index, field] of versions.entries()) {
            const differentVersion = canonical.slice();
            new DataView(differentVersion.buffer).setUint16(index * 2, 2);
            expect(() => decodeBatchCommitment(differentVersion))
                .to.throw(SettlementBatchCommitmentError, `unsupported BatchCommitment ${field}`);
        }
        for (let length = 0; length < canonical.length; length++) {
            expect(() => decodeBatchCommitment(canonical.subarray(0, length)))
                .to.throw(SettlementBatchCommitmentError, "truncated");
        }
    });
});
