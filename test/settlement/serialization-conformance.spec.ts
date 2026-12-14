import { expect } from "chai";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { decodeBatchCommitment, SettlementCommitmentError } from "../../src/settlement/index.js";

const SOURCE_SHA256 = "2a111bb7570eacb9732396c271aa8d0a1b1280338d46255540ea034f00b09074";
const source = readFileSync(new URL("../fixtures/serialization-conformance-v1.json", import.meta.url), "utf8");

interface Vector {
    id: string;
    structure: string;
    expect: string;
    encoded_hex: string;
    reject_reason: string;
    fields?: { domain_id: number; batch_id: number; executor_id_hex: string };
    asset_flow_summary?: { asset_id_hex: string; deposit_credit: string; withdrawal_debit: string }[];
    trailing_bytes_hex?: string;
    rejected?: { case?: string; encoded_hex: string; reject_reason: string }[];
}

const suite: { vectors: Vector[] } = JSON.parse(source);

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

// The message of the decoder check that refuses each reject reason.
// A non-empty proofData followed by its bytes leaves more than the
// 36-byte tail, so the length check refuses it before the proofData
// check runs.
const REJECTS: Record<string, RegExp> = {
    unknown_version: /version/,
    non_empty_proof_data: /trailing or missing bytes/,
    not_sorted: /is not above the previous asset id/,
    duplicate_key: /is not above the previous asset id/,
    empty_asset_flow_entry: /has no amount/,
    limit_exceeded: /entries, above/,
};

// Reject reasons Settlement enforces outside the commitment decoder.
const SKIPPED: Record<string, string> = {
    invalid_da_mode: "Settlement, not the decoder, checks DAMode against the domain's approved set",
    non_zero_submitted_at_height: "Settlement, not the decoder, refuses a non-zero submittedAtHeight",
};

const commitments = suite.vectors.filter((v) => v.structure === "BatchCommitment");

describe("serialization-conformance-v1", () => {
    it("is the copy of zeno-executor's serialization suite", () => {
        expect(createHash("sha256").update(source).digest("hex")).to.equal(SOURCE_SHA256);
    });

    it("holds BatchCommitment vectors", () => {
        expect(commitments).to.not.be.empty;
    });

    for (const vector of commitments) {
        describe(vector.id, () => {
            if (vector.expect === "accept") {
                it("decodes to its fields", () => {
                    const decoded = decodeBatchCommitment(bytes(vector.encoded_hex));
                    if (vector.fields !== undefined) {
                        expect(decoded.domainId).to.equal(vector.fields.domain_id);
                        expect(decoded.batchId).to.equal(BigInt(vector.fields.batch_id));
                        expect(hex(decoded.executorId.getBytes())).to.equal(vector.fields.executor_id_hex);
                    }
                    if (vector.asset_flow_summary !== undefined) {
                        expect(
                            decoded.assetFlowSummary.map((e) => [e.assetId.toString(), e.depositCredit, e.withdrawalDebit])
                        ).to.deep.equal(
                            vector.asset_flow_summary.map((e) => [
                                e.asset_id_hex,
                                BigInt(e.deposit_credit),
                                BigInt(e.withdrawal_debit),
                            ])
                        );
                    }
                });
                const trailing = vector.trailing_bytes_hex;
                if (trailing !== undefined) {
                    it("rejects trailing bytes", () => {
                        expect(() => decodeBatchCommitment(bytes(trailing))).to.throw(
                            SettlementCommitmentError,
                            /trailing or missing bytes/
                        );
                    });
                }
            } else if (vector.expect === "reject") {
                const cases =
                    vector.rejected ?? [{ encoded_hex: vector.encoded_hex, reject_reason: vector.reject_reason }];
                cases.forEach((c, index) => {
                    const title = `${c.case ?? index}: ${c.reject_reason}`;
                    if (c.reject_reason in SKIPPED) {
                        it(`${title}: ${SKIPPED[c.reject_reason]}`, function () {
                            this.skip();
                        });
                        return;
                    }
                    it(`rejects ${title}`, () => {
                        const pattern = REJECTS[c.reject_reason];
                        if (pattern === undefined) {
                            expect.fail(`${vector.id}: no decoder check for reject reason ${c.reject_reason}`);
                        }
                        expect(() => decodeBatchCommitment(bytes(c.encoded_hex))).to.throw(
                            SettlementCommitmentError,
                            pattern
                        );
                    });
                });
            } else {
                it("has a known expect", () => {
                    expect.fail(`${vector.id}: unknown expect ${vector.expect}`);
                });
            }
        });
    }
});
