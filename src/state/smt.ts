import { sha3_256 } from "@noble/hashes/sha3";
import { Buffer } from "buffer";
import { concat } from "../utilities/bytes.js";
import { Hash } from "../model/primitives/hash.js";

const TREE_DEPTH = 256;
const HASH_BYTES = 32;
const HEADER_BYTES = 1 + 32;
const OTHER_LEAF_BYTES = 32 + 4 + 32;

/**
 * Thrown for a proof that does not decode, or a root or path that is
 * not 32 bytes.
 */
export class SmtProofError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SmtProofError";
    }
}

/** One decoded smt-v2 proof: the walk from the root towards a path. */
export interface SmtProof {
    kind: 0 | 1 | 2;
    /** The set levels of the walk, ascending. */
    levels: number[];
    /**
     * One sibling per level, deepest first: siblings[0] is the sibling
     * of levels[levels.length - 1].
     */
    siblings: Uint8Array[];
    /** Kind 2 only: the leaf the walk ends at. */
    other: { path: Uint8Array; valueLen: number; valueHash: Uint8Array } | null;
}

const isZero = (bytes: Uint8Array) => bytes.every((b) => b === 0);
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const pathBit = (path: Uint8Array, level: number) => (path[level >> 3] >> (7 - (level & 7))) & 1;

const u32be = (value: number) => {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value, false);
    return out;
};

function leafHashParts(path: Uint8Array, valueLen: number, valueHash: Uint8Array): Uint8Array {
    return sha3_256(concat([Uint8Array.of(0x00), path, u32be(valueLen), valueHash]));
}

/** `SHA3-256(0x00 || path || u32 BE len(value) || SHA3-256(value))`. */
export function leafHash(path: Uint8Array, value: Uint8Array): Uint8Array {
    return leafHashParts(path, value.length, sha3_256(value));
}

function nodeHash(level: number, left: Uint8Array, right: Uint8Array): Uint8Array {
    return sha3_256(concat([Uint8Array.of(0x01, level), left, right]));
}

/** The tree position of a raw application key: `SHA3-256(key)`. */
export function pathOfKey(rawKey: Uint8Array): Hash {
    return new Hash(Buffer.from(sha3_256(rawKey)));
}

/**
 * Parses a proof, throwing {@link SmtProofError} for every byte string
 * that does not encode a walk: too short, an unknown kind, a length
 * that does not match the level bitmap, a zero sibling, or kind 0 with
 * a level set. The exact length is checked before any sibling is read.
 */
export function decodeSmtProof(data: Uint8Array): SmtProof {
    if (data.length < HEADER_BYTES) {
        throw new SmtProofError(`proof is ${data.length} bytes, shorter than the ${HEADER_BYTES}-byte header`);
    }
    const kind = data[0];
    if (kind > 2) {
        throw new SmtProofError(`unknown proof kind ${kind}`);
    }
    const levels: number[] = [];
    for (let i = 0; i < TREE_DEPTH; i++) {
        if (pathBit(data.subarray(1, HEADER_BYTES), i) === 1) levels.push(i);
    }
    const want = HEADER_BYTES + levels.length * HASH_BYTES + (kind === 2 ? OTHER_LEAF_BYTES : 0);
    if (data.length !== want) {
        throw new SmtProofError(`proof is ${data.length} bytes, its level bitmap needs ${want}`);
    }
    if (kind === 0 && levels.length !== 0) {
        throw new SmtProofError("an empty-tree proof sets no level");
    }

    const siblings: Uint8Array[] = [];
    let offset = HEADER_BYTES;
    for (let i = 0; i < levels.length; i++) {
        const sibling = data.slice(offset, offset + HASH_BYTES);
        if (isZero(sibling)) {
            throw new SmtProofError("a sibling is the zero hash");
        }
        siblings.push(sibling);
        offset += HASH_BYTES;
    }

    let other: SmtProof["other"] = null;
    if (kind === 2) {
        other = {
            path: data.slice(offset, offset + 32),
            valueLen: new DataView(data.buffer, data.byteOffset + offset + 32, 4).getUint32(0, false),
            valueHash: data.slice(offset + 36, offset + 68),
        };
    }
    return { kind: kind as 0 | 1 | 2, levels, siblings, other };
}

/**
 * Checks a claim, present with `value` or absent, for `path` against
 * `root`. A proof that does not decode throws; a well-formed proof that
 * does not prove the claim, including one of the wrong kind, returns
 * false.
 */
function verifyWalk(root: Hash, path: Hash, present: boolean, value: Uint8Array, proof: Uint8Array): boolean {
    const target = path.getBytes();
    if (root.getBytes().length !== HASH_BYTES || target.length !== HASH_BYTES) {
        throw new SmtProofError("root and path must be 32 bytes");
    }
    const walk = decodeSmtProof(proof);
    let current: Uint8Array;
    switch (walk.kind) {
        case 0:
            return !present && isZero(root.getBytes());
        case 1:
            if (!present) return false;
            current = leafHash(target, value);
            break;
        default: {
            const other = walk.other!;
            if (present || equal(other.path, target)) return false;
            for (const level of walk.levels) {
                if (pathBit(other.path, level) !== pathBit(target, level)) return false;
            }
            current = leafHashParts(other.path, other.valueLen, other.valueHash);
        }
    }
    for (let i = walk.levels.length - 1; i >= 0; i--) {
        const level = walk.levels[i];
        const sibling = walk.siblings[walk.levels.length - 1 - i];
        current = pathBit(target, level) === 0 ? nodeHash(level, current, sibling) : nodeHash(level, sibling, current);
    }
    return equal(current, root.getBytes());
}

/**
 * Verifies that `value` sits at `path` under `root`. `path` is the
 * 32-byte tree position itself, with no key hashing.
 */
export function verifyProofByPath(root: Hash, path: Hash, value: Uint8Array, proof: Uint8Array): boolean {
    return verifyWalk(root, path, true, value, proof);
}

/** Verifies that nothing sits at `path` under `root`. */
export function verifyAbsenceByPath(root: Hash, path: Hash, proof: Uint8Array): boolean {
    return verifyWalk(root, path, false, new Uint8Array(0), proof);
}

/**
 * As {@link verifyProofByPath} with `path = SHA3-256(key)`: the L1
 * state tree.
 */
export function verifyProof(root: Hash, key: Uint8Array, value: Uint8Array, proof: Uint8Array): boolean {
    return verifyProofByPath(root, pathOfKey(key), value, proof);
}

/** As {@link verifyAbsenceByPath} with `path = SHA3-256(key)`. */
export function verifyAbsence(root: Hash, key: Uint8Array, proof: Uint8Array): boolean {
    return verifyAbsenceByPath(root, pathOfKey(key), proof);
}
