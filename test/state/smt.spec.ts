import { expect } from "chai";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Hash } from "../../src/model/primitives/index.js";
import {
    SmtProofError,
    decodeSmtProof,
    pathOfKey,
    verifyAbsenceByPath,
    verifyProofByPath,
} from "../../src/state/index.js";

const SOURCE_SHA256 = "d57aa52a683b2b768de16e6212058af9079125aca54feb2fdf007e9ba8c5568f";
const source = readFileSync(new URL("../fixtures/smt-v1-test-vectors.json", import.meta.url), "utf8");
const suite = JSON.parse(source);

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

interface ProofVector {
    key: string;
    present: boolean;
    value: string | null;
    serialized: string;
}

describe("smt-v1-test-vectors", () => {
    it("is the vendored copy of the specification artifact", () => {
        expect(createHash("sha256").update(source).digest("hex")).to.equal(SOURCE_SHA256);
    });

    it("pins SHA3-256 of the empty input", () => {
        expect(suite.sentinel_constants.sha3_256_empty_input_hex).to.equal(
            "a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a"
        );
    });

    for (const vector of suite.vectors) {
        const proofs: ProofVector[] = [vector.expected_inclusion_proof, vector.expected_non_inclusion_proof].filter(Boolean);
        for (const proof of proofs) {
            it(`${vector.id} ${proof.present ? "inclusion" : "non-inclusion"} proof verifies`, () => {
                const root = Hash.parse(vector.expected_root);
                const path = Hash.parse(proof.key);
                const serialized = bytes(proof.serialized);
                const decoded = decodeSmtProof(serialized);
                for (const sibling of decoded.siblings.values()) {
                    expect(sibling.some((byte) => byte !== 0), "stored sibling is canonical").to.equal(true);
                }

                if (proof.present) {
                    expect(verifyProofByPath(root, path, bytes(proof.value ?? ""), serialized)).to.equal(true);
                    // A different value must not verify under the same proof.
                    expect(verifyProofByPath(root, path, Uint8Array.of(0xde, 0xad), serialized)).to.equal(false);
                } else {
                    expect(verifyAbsenceByPath(root, path, serialized)).to.equal(true);
                }

                // A different root must not verify.
                const wrongRoot = Hash.parse("ff".repeat(32));
                expect(
                    proof.present
                        ? verifyProofByPath(wrongRoot, path, bytes(proof.value ?? ""), serialized)
                        : verifyAbsenceByPath(wrongRoot, path, serialized)
                ).to.equal(false);
            });
        }
    }

    describe("malformed proofs", () => {
        const base = bytes(suite.vectors[1].expected_inclusion_proof.serialized);

        it("rejects reserved flag bits", () => {
            const bad = Uint8Array.from(base);
            bad[0] |= 0x02;
            expect(() => decodeSmtProof(bad)).to.throw(SmtProofError);
        });

        it("rejects trailing bytes and truncation", () => {
            expect(() => decodeSmtProof(Uint8Array.from([...base, 0]))).to.throw(SmtProofError);
            expect(() => decodeSmtProof(base.slice(0, base.length - 1))).to.throw(SmtProofError);
        });

        it("rejects a sibling count that disagrees with the bitmap", () => {
            const bad = Uint8Array.from(base);
            bad[1 + 32 + 32 + 32 + 1] += 1;
            expect(() => decodeSmtProof(bad)).to.throw(SmtProofError);
        });

        it("rejects an existing stored sibling overwritten with zero bytes", () => {
            const vector = suite.vectors.find((item: { id: string }) => item.id === "SMT-004");
            const proof: ProofVector = vector.expected_inclusion_proof;
            const root = Hash.parse(vector.expected_root);
            const path = Hash.parse(proof.key);
            const value = bytes(proof.value ?? "");
            const damaged = bytes(proof.serialized);
            expect(decodeSmtProof(damaged).siblings.size).to.equal(1);
            expect(verifyProofByPath(root, path, value, damaged)).to.equal(true);

            // Skip the flags, path, leaf hash, bitmap, and sibling count.
            const siblingStart = 1 + 32 + 32 + 32 + 2;
            damaged.fill(0, siblingStart, siblingStart + 32);
            expect(() => decodeSmtProof(damaged)).to.throw(SmtProofError, "zero sibling stored");
            expect(() => verifyProofByPath(root, path, value, damaged))
                .to.throw(SmtProofError, "zero sibling stored");
        });

        // An unset bitmap bit and a stored all-zero sibling rebuild the same node. Without the
        // non-zero rule, setting an unset bit and inserting 32 zero bytes gives a second
        // encoding of a proof that still verifies against the real root.
        const withZeroSiblingInserted = (serialized: Uint8Array): Uint8Array => {
            const bitmapStart = 1 + 32 + 32;
            const countStart = bitmapStart + 32;
            const header = Uint8Array.from(serialized.subarray(0, countStart + 2));
            // Every bit before the first unset one is set, so the new sibling is stored at
            // position `bit` among the stored siblings.
            let bit = 0;
            while ((header[bitmapStart + (bit >> 3)] >> (7 - (bit & 7))) & 1) bit++;
            header[bitmapStart + (bit >> 3)] |= 0x80 >> (bit & 7);
            const count = new DataView(header.buffer);
            count.setUint16(countStart, count.getUint16(countStart) + 1);

            const at = countStart + 2 + 32 * bit;
            const out = new Uint8Array(serialized.length + 32);
            out.set(header);
            out.set(serialized.subarray(header.length, at), header.length);
            out.set(serialized.subarray(at), at + 32);
            return out;
        };

        const proofOf = (id: string, present: boolean) => {
            const vector = suite.vectors.find((item: { id: string }) => item.id === id);
            const proof: ProofVector = present ? vector.expected_inclusion_proof : vector.expected_non_inclusion_proof;
            return { root: Hash.parse(vector.expected_root), path: Hash.parse(proof.key), proof };
        };

        it("rejects a zero sibling inserted into an inclusion proof", () => {
            const { root, path, proof } = proofOf("SMT-002", true);
            const value = bytes(proof.value ?? "");
            const serialized = bytes(proof.serialized);
            expect(decodeSmtProof(serialized).siblings.size).to.equal(0);
            expect(verifyProofByPath(root, path, value, serialized)).to.equal(true);

            const malleated = withZeroSiblingInserted(serialized);
            expect(() => decodeSmtProof(malleated)).to.throw(SmtProofError, "zero sibling stored");
            expect(() => verifyProofByPath(root, path, value, malleated))
                .to.throw(SmtProofError, "zero sibling stored");
        });

        it("rejects a zero sibling inserted into an absence proof", () => {
            const { root, path, proof } = proofOf("SMT-002", false);
            const serialized = bytes(proof.serialized);
            expect(decodeSmtProof(serialized).siblings.size).to.equal(1);
            expect(verifyAbsenceByPath(root, path, serialized)).to.equal(true);

            const malleated = withZeroSiblingInserted(serialized);
            expect(() => decodeSmtProof(malleated)).to.throw(SmtProofError, "zero sibling stored");
            expect(() => verifyAbsenceByPath(root, path, malleated))
                .to.throw(SmtProofError, "zero sibling stored");
        });

        it("rejects a zero sibling inserted into every fixture proof", () => {
            let checked = 0;
            for (const vector of suite.vectors) {
                for (const present of [true, false]) {
                    const proof: ProofVector | undefined = present
                        ? vector.expected_inclusion_proof
                        : vector.expected_non_inclusion_proof;
                    if (!proof) continue;
                    const malleated = withZeroSiblingInserted(bytes(proof.serialized));
                    expect(() => decodeSmtProof(malleated), `${vector.id} ${present ? "inclusion" : "absence"}`)
                        .to.throw(SmtProofError, "zero sibling stored");
                    checked++;
                }
            }
            expect(checked).to.equal(17);
        });

        it("rejects a leaf hash that does not match the value", () => {
            const bad = Uint8Array.from(base);
            bad[base.length - 1] ^= 0x01;
            expect(() => decodeSmtProof(bad)).to.throw(SmtProofError);
        });

        it("rejects a proof for a different path", () => {
            const root = Hash.parse(suite.vectors[1].expected_root);
            expect(() => verifyProofByPath(root, Hash.parse("11".repeat(32)), Uint8Array.of(1), base))
                .to.throw(SmtProofError);
        });

        it("rejects the wrong proof kind", () => {
            const root = Hash.parse(suite.vectors[1].expected_root);
            const path = Hash.parse(suite.vectors[1].expected_inclusion_proof.key);
            expect(() => verifyAbsenceByPath(root, path, base)).to.throw(SmtProofError);
        });
    });

    it("derives a tree position as SHA3-256 of the raw key", () => {
        expect(pathOfKey(new Uint8Array()).toString())
            .to.equal("a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a");
    });
});
