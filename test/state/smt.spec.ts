import { expect } from "chai";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { sha3_256 } from "@noble/hashes/sha3";
import { Hash } from "../../src/model/primitives/index.js";
import {
    SmtProofError,
    decodeSmtProof,
    leafHash,
    pathOfKey,
    verifyAbsence,
    verifyAbsenceByPath,
    verifyProof,
    verifyProofByPath,
} from "../../src/state/index.js";

const SOURCE_SHA256 = "57db4c13c6475e87a767f8098ebc9be01628e922b064f16caec40e1ca8230f1a";
const source = readFileSync(new URL("../fixtures/smt-v2-test-vectors.json", import.meta.url), "utf8");
const suite = JSON.parse(source);

const bytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const ZERO32 = new Uint8Array(32);

// A test-local tree, written from the proof format's tree definition,
// so the suite does not check the verifier against itself.
const u32be = (n: number) => Uint8Array.of(n >>> 24, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
const cat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const refLeaf = (path: Uint8Array, value: Uint8Array) =>
    sha3_256(cat(Uint8Array.of(0), path, u32be(value.length), sha3_256(value)));
const refNode = (level: number, left: Uint8Array, right: Uint8Array) =>
    sha3_256(cat(Uint8Array.of(1, level), left, right));
const bitOf = (path: Uint8Array, i: number) => (path[i >> 3] >> (7 - (i & 7))) & 1;

function rootOfLeaves(state: Record<string, string>): Uint8Array {
    const leaves = Object.entries(state).map(([k, v]) => ({ path: bytes(k), value: bytes(v) }));
    const root = (set: typeof leaves): Uint8Array => {
        if (set.length === 0) return ZERO32;
        if (set.length === 1) return refLeaf(set[0].path, set[0].value);
        let level = 0;
        while (set.every((l) => bitOf(l.path, level) === bitOf(set[0].path, level))) level++;
        return refNode(
            level,
            root(set.filter((l) => bitOf(l.path, level) === 0)),
            root(set.filter((l) => bitOf(l.path, level) === 1))
        );
    };
    return root(leaves);
}

const flipLast = (h: string) => {
    const b = bytes(h);
    b[31] ^= 1;
    return Hash.parse(hex(b));
};

// Top-level vector keys no check reads, with the reason.
const UNCHECKED: Record<string, string> = {
    id: "text",
    purpose: "text",
    note: "text",
    operations: "their effect is resulting_state, which is checked",
    statediff_key_order: "an executor ordering rule with no verifier input",
    all_equal: "a summary of steps or diff_steps, each of which is checked",
    statediff: "writes applied from witnesses, which the SDK does not apply",
    expected_post_state_root: "the root after those writes",
};

interface WalkVector {
    key: string;
    present: boolean;
    value: string | null;
    kind: number;
    levels: number[];
    levels_bitmap: string;
    siblings_deepest_first: string[];
    other_leaf: { path: string; value_len: number; value_hash: string } | null;
    serialized: string;
    serialized_len: number;
}

describe("smt-v2-test-vectors", () => {
    it("is the vendored copy of the specification artifact", () => {
        expect(createHash("sha256").update(source).digest("hex")).to.equal(SOURCE_SHA256);
    });

    it("pins SHA3-256 of the empty input", () => {
        expect(suite.sentinel_constants.sha3_256_empty_input_hex).to.equal(
            "a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a"
        );
        expect(hex(pathOfKey(new Uint8Array(0)).getBytes())).to.equal(
            "a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a"
        );
    });

    const byId = new Map<string, any>(suite.vectors.map((v: any) => [v.id, v]));

    for (const vector of suite.vectors) {
        it(`${vector.id} passes every check its fields call for`, () => {
            const read = new Set<string>();
            let checks = 0;
            const has = (k: string) => {
                if (!(k in vector)) return false;
                read.add(k);
                return true;
            };
            const ran = () => {
                checks++;
            };
            const expectedRoot = () => Hash.parse(vector.expected_root);

            if (has("expected_leaf_hashes") && has("resulting_state")) {
                expect(Object.keys(vector.expected_leaf_hashes).sort()).to.deep.equal(
                    Object.keys(vector.resulting_state).sort()
                );
                for (const [path, value] of Object.entries<string>(vector.resulting_state)) {
                    expect(hex(leafHash(bytes(path), bytes(value))), `leaf ${path}`).to.equal(
                        vector.expected_leaf_hashes[path]
                    );
                    expect(hex(refLeaf(bytes(path), bytes(value)))).to.equal(vector.expected_leaf_hashes[path]);
                }
                ran();
            }
            if (has("expected_root") && has("resulting_state")) {
                expect(hex(rootOfLeaves(vector.resulting_state))).to.equal(vector.expected_root);
                ran();
            }
            if (has("initial_state")) {
                if (has("root_before")) {
                    expect(hex(rootOfLeaves(vector.initial_state))).to.equal(vector.root_before);
                    ran();
                } else if (has("operations") && vector.operations.length === 0 && has("resulting_state")) {
                    expect(vector.initial_state).to.deep.equal(vector.resulting_state);
                    ran();
                }
            }
            if (has("root_after")) {
                expect(hex(rootOfLeaves(vector.resulting_state))).to.equal(vector.root_after);
                ran();
            }
            if (has("expected_nodes")) {
                for (const n of vector.expected_nodes) {
                    expect(hex(refNode(n.level, bytes(n.left), bytes(n.right)))).to.equal(n.hash);
                }
                ran();
            }
            if (has("steps")) {
                const state: Record<string, string> = { ...vector.initial_state };
                vector.steps.forEach((step: any, i: number) => {
                    const op = vector.operations[i];
                    expect(op.op).to.equal("insert");
                    expect(op.key).to.equal(step.after_insert_key);
                    state[op.key] = op.value;
                    expect(hex(rootOfLeaves(state))).to.equal(step.full_recompute_root);
                    expect(step.incremental_root).to.equal(step.full_recompute_root);
                    expect(step.equal).to.equal(true);
                });
                ran();
            }
            if (has("root_absent") && has("root_present_empty")) {
                const withoutEmpty = Object.fromEntries(
                    Object.entries<string>(vector.resulting_state).filter(([, v]) => v !== "")
                );
                expect(hex(rootOfLeaves(withoutEmpty))).to.equal(vector.root_absent);
                expect(hex(rootOfLeaves(vector.resulting_state))).to.equal(vector.root_present_empty);
                if (has("assert_distinct")) {
                    expect(vector.assert_distinct).to.equal(true);
                    expect(vector.root_absent).to.not.equal(vector.root_present_empty);
                }
                ran();
            }
            if (has("leaf_hash_present_empty")) {
                const [path] = Object.entries<string>(vector.resulting_state).find(([, v]) => v === "")!;
                expect(hex(leafHash(bytes(path), new Uint8Array(0)))).to.equal(vector.leaf_hash_present_empty);
                ran();
            }

            const proofs: WalkVector[] = [vector.expected_inclusion_proof, vector.expected_non_inclusion_proof].filter(
                Boolean
            );
            if (has("expected_inclusion_proof")) read.add("expected_inclusion_proof");
            if (has("expected_non_inclusion_proof")) read.add("expected_non_inclusion_proof");
            for (const proof of proofs) {
                const serialized = bytes(proof.serialized);
                expect(serialized.length).to.equal(proof.serialized_len);
                const decoded = decodeSmtProof(serialized);
                expect(decoded.kind).to.equal(proof.kind);
                expect(decoded.levels).to.deep.equal(proof.levels);
                expect(hex(serialized.slice(1, 33))).to.equal(proof.levels_bitmap);
                expect(decoded.siblings.map(hex)).to.deep.equal(proof.siblings_deepest_first);
                if (proof.other_leaf === null) {
                    expect(decoded.other).to.equal(null);
                } else {
                    expect(hex(decoded.other!.path)).to.equal(proof.other_leaf.path);
                    expect(decoded.other!.valueLen).to.equal(proof.other_leaf.value_len);
                    expect(hex(decoded.other!.valueHash)).to.equal(proof.other_leaf.value_hash);
                }

                const root = expectedRoot();
                const path = Hash.parse(proof.key);
                const wrongRoot = flipLast(vector.expected_root);
                if (proof.present) {
                    const value = bytes(proof.value ?? "");
                    expect(verifyProofByPath(root, path, value, serialized)).to.equal(true);
                    expect(verifyProofByPath(wrongRoot, path, value, serialized)).to.equal(false);
                    expect(verifyProofByPath(root, path, Uint8Array.of(...value, 0), serialized)).to.equal(false);
                    // The same bytes as a raw key hash to another
                    // position.
                    expect(verifyProof(root, bytes(proof.key), value, serialized)).to.equal(false);
                } else {
                    expect(verifyAbsenceByPath(root, path, serialized)).to.equal(true);
                    expect(verifyAbsenceByPath(wrongRoot, path, serialized)).to.equal(false);
                }
                ran();
            }
            if (has("absent_key")) {
                expect(vector.absent_key).to.equal(vector.expected_non_inclusion_proof.key);
                expect(
                    verifyAbsenceByPath(
                        expectedRoot(),
                        Hash.parse(vector.absent_key),
                        bytes(vector.expected_non_inclusion_proof.serialized)
                    )
                ).to.equal(true);
                ran();
            }
            if (has("invalid_proofs")) {
                for (const p of vector.invalid_proofs) {
                    const root = Hash.parse(p.root);
                    const path = Hash.parse(p.key);
                    const serialized = bytes(p.serialized);
                    const run = () =>
                        p.claim === "present"
                            ? verifyProofByPath(root, path, bytes(p.value ?? ""), serialized)
                            : verifyAbsenceByPath(root, path, serialized);
                    if (p.rejected_at === "decode") {
                        expect(() => decodeSmtProof(serialized), p.reason).to.throw(SmtProofError);
                        expect(run, p.reason).to.throw(SmtProofError);
                    } else {
                        expect(p.rejected_at).to.equal("verify");
                        expect(() => decodeSmtProof(serialized), p.reason).to.not.throw();
                        expect(run(), p.reason).to.equal(false);
                    }
                }
                ran();
            }
            if (has("path_native_result") && has("key_hashing_result")) {
                const proof = vector.expected_inclusion_proof;
                const value = bytes(proof.value);
                expect(vector.path_native_result).to.equal("accept");
                expect(vector.key_hashing_result).to.equal("reject");
                expect(
                    verifyProofByPath(expectedRoot(), Hash.parse(proof.key), value, bytes(proof.serialized))
                ).to.equal(true);
                expect(verifyProof(expectedRoot(), bytes(proof.key), value, bytes(proof.serialized))).to.equal(false);
                ran();
            }
            if (has("applies_to")) {
                for (const id of vector.applies_to) {
                    const target = byId.get(id);
                    expect(target, id).to.not.equal(undefined);
                    expect(hex(rootOfLeaves(target.resulting_state)), id).to.equal(target.expected_root);
                }
                ran();
            }
            if (has("diff_steps")) {
                for (const step of vector.diff_steps) {
                    expect(hex(rootOfLeaves(step.resulting_state))).to.equal(step.incremental_root);
                }
                ran();
            }
            if (has("pre_state_root") && has("witnesses")) {
                for (const w of vector.witnesses) {
                    const root = Hash.parse(vector.pre_state_root);
                    const path = Hash.parse(w.key);
                    const proof = bytes(w.proof);
                    const ok =
                        w.value === null
                            ? verifyAbsenceByPath(root, path, proof)
                            : verifyProofByPath(root, path, bytes(w.value), proof);
                    expect(ok, `witness ${w.key}`).to.equal(true);
                }
                ran();
            }

            expect(checks, `no check for ${vector.id}`).to.be.greaterThan(0);
            for (const k of Object.keys(vector)) {
                if (!read.has(k) && !(k in UNCHECKED)) {
                    expect.fail(`unread key ${k} in ${vector.id}`);
                }
            }
        });
    }

    it("leaves unchecked only keys of vectors that carry writes or text", () => {
        const present = new Set<string>(suite.vectors.flatMap((v: any) => Object.keys(v)));
        for (const k of Object.keys(UNCHECKED)) {
            expect(present.has(k), k).to.equal(true);
        }
    });
});

describe("smt-v2 proofs", () => {
    const byId = new Map<string, any>(suite.vectors.map((v: any) => [v.id, v]));
    const longest = byId.get("SMT-021").expected_inclusion_proof as WalkVector;
    const longestBytes = bytes(longest.serialized);

    it("verifies the longest proof, 8225 bytes, and no other length around it", () => {
        expect(longestBytes.length).to.equal(8225);
        expect(
            verifyProofByPath(
                Hash.parse(byId.get("SMT-021").expected_root),
                Hash.parse(longest.key),
                bytes(longest.value!),
                longestBytes
            )
        ).to.equal(true);
        expect(() => decodeSmtProof(Uint8Array.from([...longestBytes, 0]))).to.throw(SmtProofError);
        expect(() => decodeSmtProof(longestBytes.slice(0, longestBytes.length - 1))).to.throw(SmtProofError);
    });

    it("refuses an empty array and any array shorter than the header", () => {
        expect(() => decodeSmtProof(new Uint8Array(0))).to.throw(SmtProofError, /shorter than/);
        expect(() => decodeSmtProof(new Uint8Array(32))).to.throw(SmtProofError, /shorter than/);
    });

    it("verifies a kind 0 proof for any key against the empty root only", () => {
        const empty = new Uint8Array(33);
        expect(verifyAbsence(Hash.parse("00".repeat(32)), Uint8Array.of(1, 2, 3), empty)).to.equal(true);
        expect(verifyAbsence(Hash.parse("00".repeat(31) + "01"), Uint8Array.of(1, 2, 3), empty)).to.equal(false);
    });

    it("keeps a zero-length value present", () => {
        const v = byId.get("SMT-009");
        const proof = bytes(v.expected_inclusion_proof.serialized);
        const root = Hash.parse(v.expected_root);
        const path = Hash.parse(v.expected_inclusion_proof.key);
        expect(verifyProofByPath(root, path, Uint8Array.of(), proof)).to.equal(true);
        expect(verifyAbsenceByPath(root, path, proof)).to.equal(false);
    });

    it("refuses a kind 2 proof whose other leaf differs from the key at a level of the walk", () => {
        const bad = byId.get("SMT-022").invalid_proofs.find((p: any) => p.reason.includes("differs from the key"));
        const serialized = bytes(bad.serialized);
        const walk = decodeSmtProof(serialized);
        // A root that the other leaf and the sibling reproduce on the
        // key's side of the level.
        const otherLeaf = sha3_256(
            cat(Uint8Array.of(0), walk.other!.path, u32be(walk.other!.valueLen), walk.other!.valueHash)
        );
        const root = Hash.parse(hex(refNode(walk.levels[0], otherLeaf, walk.siblings[0])));
        expect(verifyAbsenceByPath(root, Hash.parse(bad.key), serialized)).to.equal(false);
    });

    it("hashes the raw key to its position in verifyProof and verifyAbsence", () => {
        const key = Uint8Array.of(9, 8, 7);
        const path = pathOfKey(key);
        const value = Uint8Array.of(1);
        const root = Hash.parse(hex(leafHash(path.getBytes(), value)));
        const proof = new Uint8Array(33);
        proof[0] = 1;
        expect(verifyProof(root, key, value, proof)).to.equal(true);
        expect(verifyProof(root, key, Uint8Array.of(2), proof)).to.equal(false);
        expect(verifyProof(root, Uint8Array.of(9, 8), value, proof)).to.equal(false);
    });

    it("refuses a root or path that is not 32 bytes", () => {
        const v = byId.get("SMT-012");
        const abs = bytes(v.expected_non_inclusion_proof.serialized);
        const short = new Hash(Buffer.alloc(0));
        const one = new Hash(Buffer.alloc(1));
        const root = Hash.parse(v.expected_root);
        const path = Hash.parse(v.expected_non_inclusion_proof.key);
        const empty = new Uint8Array(33);
        for (const bad of [short, one]) {
            expect(() => verifyAbsence(bad, Uint8Array.of(1), empty)).to.throw(SmtProofError);
            expect(() => verifyAbsenceByPath(bad, path, empty)).to.throw(SmtProofError);
            expect(() => verifyAbsenceByPath(root, bad, abs)).to.throw(SmtProofError);
            expect(() => verifyProofByPath(bad, path, Uint8Array.of(1), empty)).to.throw(SmtProofError);
            expect(() => verifyProofByPath(root, bad, Uint8Array.of(1), abs)).to.throw(SmtProofError);
        }
    });
});
