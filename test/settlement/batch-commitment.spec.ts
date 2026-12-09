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

const { decodeBatchCommitment, SettlementBatchCommitmentError, MaxAssetsPerBatch } = settlement;
const fixture = readFileSync(new URL("../fixtures/batch-commitment-v1.json", import.meta.url), "utf8");
const { vectors } = JSON.parse(fixture) as { vectors: Vector[] };
const accept = vectors.find(({ id }) => id === "CV-COMMIT-1")!;
const reject = vectors.find(({ id }) => id === "CV-COMMIT-2")!;
const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

// The asset flow summary follows the nine versions, the domain id, the batch id, the input
// range, the seven roots, the DA mode, the executor id and the submission height.
const ASSET_FLOW_OFFSET = 9 * 2 + 4 + 3 * 8 + 7 * 32 + 1 + 20 + 8;

interface Flow {
    asset: Uint8Array;
    credit: bigint;
    debit: bigint;
}

/** A canonical AssetID whose last byte is `tail`. */
const asset = (tail: number) => {
    const id = new Uint8Array(32);
    id[31] = tail;
    return id;
};

const u256 = (value: bigint) => bytes(value.toString(16).padStart(64, "0"));

/** CV-COMMIT-1 with `flows` as its asset flow summary, under a declared `count`, and empty proof data. */
const withFlows = (flows: Flow[], count = flows.length): Uint8Array => {
    const out = new Uint8Array(ASSET_FLOW_OFFSET + 4 + 96 * flows.length + 4);
    out.set(bytes(accept.encoded_hex).subarray(0, ASSET_FLOW_OFFSET));
    new DataView(out.buffer).setUint32(ASSET_FLOW_OFFSET, count);
    flows.forEach(({ asset: id, credit, debit }, index) => {
        const at = ASSET_FLOW_OFFSET + 4 + 96 * index;
        out.set(id, at);
        out.set(u256(credit), at + 32);
        out.set(u256(debit), at + 64);
    });
    return out;
};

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

    it("decodes the largest value of every integer field", () => {
        const max64 = 2n ** 64n - 1n;
        const max256 = 2n ** 256n - 1n;
        const input = withFlows([{ asset: asset(1), credit: max256, debit: max256 }]);
        const view = new DataView(input.buffer);
        view.setUint32(18, 0xffffffff); // domainId
        for (const offset of [22, 30, 38, 291]) {
            view.setBigUint64(offset, max64); // batchId, firstInputSeq, lastInputSeq, submittedAtHeight
        }
        const commitment = decodeBatchCommitment(input);
        expect(commitment.domainId).to.equal(0xffffffff);
        expect([commitment.batchId, commitment.firstInputSeq, commitment.lastInputSeq, commitment.submittedAtHeight])
            .to.deep.equal([max64, max64, max64, max64]);
        expect(commitment.assetFlowSummary[0].depositCredit).to.equal(max256);
        expect(commitment.assetFlowSummary[0].withdrawalDebit).to.equal(max256);
    });

    describe("asset flow summary", () => {
        it("is rebuilt byte for byte from CV-COMMIT-1", () => {
            const canonical = bytes(accept.encoded_hex);
            const flows = decodeBatchCommitment(canonical).assetFlowSummary.map((entry) => ({
                asset: Uint8Array.from(entry.assetId.getBytes()),
                credit: entry.depositCredit,
                debit: entry.withdrawalDebit,
            }));
            expect(Buffer.from(withFlows(flows)).equals(Buffer.from(canonical))).to.equal(true);
        });

        it("accepts zero entries and MaxAssetsPerBatch entries, and rejects one more", () => {
            expect(decodeBatchCommitment(withFlows([])).assetFlowSummary).to.deep.equal([]);

            const flows = Array.from({ length: MaxAssetsPerBatch + 1 }, (_, index) => (
                { asset: asset(index + 1), credit: 1n, debit: 0n }
            ));
            const full = decodeBatchCommitment(withFlows(flows.slice(0, MaxAssetsPerBatch))).assetFlowSummary;
            expect(full.map(({ assetId }) => assetId.getBytes()[31]))
                .to.deep.equal(flows.slice(0, MaxAssetsPerBatch).map((_, index) => index + 1));
            expect(() => decodeBatchCommitment(withFlows(flows)))
                .to.throw(SettlementBatchCommitmentError, "too many asset flow entries");
        });

        it("rejects a count larger than the entries that follow", () => {
            const flows = [{ asset: asset(1), credit: 1n, debit: 0n }, { asset: asset(2), credit: 0n, debit: 1n }];
            expect(() => decodeBatchCommitment(withFlows(flows, 3)))
                .to.throw(SettlementBatchCommitmentError, "truncated");
        });

        it("requires bytes 0 to 21 of each AssetID to be zero", () => {
            for (let index = 0; index < 22; index++) {
                const id = asset(1);
                id[index] = 1;
                expect(() => decodeBatchCommitment(withFlows([{ asset: id, credit: 1n, debit: 0n }])), `byte ${index}`)
                    .to.throw(SettlementBatchCommitmentError, "non-canonical AssetID");
            }
            const id = asset(1);
            id[22] = 1;
            const [entry] = decodeBatchCommitment(withFlows([{ asset: id, credit: 1n, debit: 0n }])).assetFlowSummary;
            expect(entry.assetId.toString()).to.equal(Buffer.from(id).toString("hex"));
        });

        it("rejects an entry whose deposit and withdrawal amounts are both zero", () => {
            expect(() => decodeBatchCommitment(withFlows([{ asset: asset(1), credit: 0n, debit: 0n }])))
                .to.throw(SettlementBatchCommitmentError, "zero deposit and withdrawal amounts");
        });

        it("requires strictly increasing AssetIDs, compared as unsigned bytes", () => {
            const entry = (tail: number) => ({ asset: asset(tail), credit: 1n, debit: 0n });
            for (const order of [[1, 1], [2, 1], [0x80, 0x7f]]) {
                expect(() => decodeBatchCommitment(withFlows(order.map(entry))), `${order}`)
                    .to.throw(SettlementBatchCommitmentError, "strictly increasing AssetID order");
            }
            expect(decodeBatchCommitment(withFlows([entry(0x7f), entry(0x80)])).assetFlowSummary).to.have.length(2);
        });
    });
});
