import { Buffer } from "buffer";
import * as ed from "@noble/ed25519";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { sha3_256 } from "@noble/hashes/sha3.js";
import { hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import {BytesLike, arrayify} from "../utilities/bytes.js";

const DERIVATION_PATH_REGEX = /^m(\/\d+')+$/;

let sha512SyncInitialized = false;

// Set SHA-512 hash function for @noble/ed25519, idempotently, on first use.
function ensureSha512Sync(): void {
    if (sha512SyncInitialized) {
        return;
    }
    ed.hashes.sha512 = sha512;
    sha512SyncInitialized = true;
}

function bytesToNumberLE(bytes: Uint8Array): bigint {
    return BigInt("0x" + (Buffer.from(bytes).reverse().toString("hex") || "0"));
}

// RFC 8032 point encoding. Noble's toBytes() refuses the identity point,
// which Go encodes normally and which some valid edge-case signatures need.
function encodePoint(point: ed.Point): Buffer {
    const { x, y } = point.toAffine();
    const encoded = Buffer.from(y.toString(16).padStart(64, "0"), "hex").reverse();
    if (x & 1n) {
        encoded[31] |= 0x80;
    }
    return encoded;
}

export class Crypto {

    public static getPublicKey(privateKey: Buffer): Buffer {
        ensureSha512Sync();
        return Buffer.from(ed.getPublicKey(privateKey));
    }

    public static deriveKey(path: string, seed: string): Buffer {
        if (!DERIVATION_PATH_REGEX.test(path)) {
            throw new Error("Invalid derivation path");
        }

        const segments = path.split("/").slice(1).map((segment) => parseInt(segment.slice(0, -1), 10));

        const seedBytes = hexToBytes(seed);
        if (seedBytes.length < 16) {
            throw new Error("Invalid seed");
        }

        let I = hmac(sha512, utf8ToBytes("ed25519 seed"), seedBytes);
        let key = I.slice(0, 32);
        let chainCode = I.slice(32, 64);

        for (const n of segments) {
            const data = new Uint8Array(1 + 32 + 4);
            data[0] = 0x00;
            data.set(key, 1);
            const indexBuffer = Buffer.alloc(4);
            indexBuffer.writeUInt32BE(n + 0x80000000, 0);
            data.set(indexBuffer, 33);

            I = hmac(sha512, chainCode, data);
            key = I.slice(0, 32);
            chainCode = I.slice(32, 64);
        }

        return Buffer.from(key);
    }

    public static sign(message: Buffer, privateKey: Buffer): Buffer {
        ensureSha512Sync();
        const signature = ed.sign(message, privateKey)
        return Buffer.from(signature)
    }

    /**
     * Verifies an Ed25519 signature with the same accept/reject rules as Go's
     * crypto/ed25519.Verify, which go-zenon uses for account blocks:
     * cofactorless, S must be canonical (S < L), non-canonical public key
     * encodings are accepted, and R must match the recomputed point byte for
     * byte. Noble's own verify() is cofactored and differs on edge cases, so
     * the equation is evaluated here on Noble's point arithmetic.
     *
     * Returns false for any malformed input; never throws.
     */
    public static verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
        if (!(signature instanceof Uint8Array) || !(message instanceof Uint8Array) ||
            !(publicKey instanceof Uint8Array) || signature.length !== 64 || publicKey.length !== 32) {
            return false;
        }

        const encodedR = signature.subarray(0, 32);
        const s = bytesToNumberLE(signature.subarray(32, 64));
        if (s >= ed.Point.CURVE().n) {
            return false;
        }

        try {
            // Accepts non-canonical encodings, as Go's edwards25519 SetBytes does.
            const A = ed.Point.fromBytes(publicKey, true);
            // k = SHA-512(R || A || M) over the bytes as given, reduced mod L.
            const k = ed.etc.mod(
                bytesToNumberLE(sha512(ed.etc.concatBytes(encodedR, publicKey, message))),
                ed.Point.CURVE().n
            );
            // R' = [S]B - [k]A
            const recomputedR = ed.Point.BASE.multiply(s, false).add(A.negate().multiply(k, false));
            return Buffer.compare(encodePoint(recomputedR), Buffer.from(encodedR)) === 0;
        } catch {
            return false;
        }
    }

    // 32-byte BIP-340 x-only public key of a secp256k1 secret key.
    public static schnorrPublicKey(secretKey: Uint8Array): Buffer {
        return Buffer.from(schnorr.getPublicKey(secretKey));
    }

    // 64-byte BIP-340 signature. auxRand defaults to 32 random bytes;
    // pass a fixed value only to reproduce a known signature.
    public static schnorrSign(message: Uint8Array, secretKey: Uint8Array, auxRand?: Uint8Array): Buffer {
        return Buffer.from(schnorr.sign(message, secretKey, auxRand));
    }

    // 33-byte compressed secp256k1 point (0x02/0x03 prefix) of a scalar.
    public static secp256k1CompressedPoint(scalar: Uint8Array): Buffer {
        return Buffer.from(secp256k1.getPublicKey(scalar, true));
    }

    public static digest(data: Buffer): Uint8Array<ArrayBufferLike> {
        return sha3_256.create().update(data).digest()
    }

    public static sha3_256(data: BytesLike): string {
        const dataArray = arrayify(data);
        const digest = sha3_256.create().update(dataArray).digest();
        return "0x" + Buffer.from(digest).toString("hex");
    }

    public static randomBytes(length: number = 32): Buffer {
        return Buffer.from(randomBytes(length));
    }
}
