import { Buffer } from "buffer";
import { sha3_256 } from "@noble/hashes/sha3";
import { Model } from "../base.js";
import { Hash } from "../primitives/index.js";
import { boundedBase64, concat } from "../../utilities/bytes.js";
import { RPC_MAX_PAGE_SIZE } from "../../config.js";

// An Ed25519 public key is 32 bytes and a signature 64.
const MAX_KEY_OR_SIGNATURE_BYTES = 128;

const u64 = (value: number): Uint8Array => {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, BigInt(value), false);
    return out;
};

const safeInteger = (value: unknown, field: string): number => {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
        throw new TypeError(`${field} must be a safe non-negative integer`);
    }
    return value;
};

const hashField = (value: unknown, field: string): Hash => {
    if (typeof value !== "string") {
        throw new TypeError(`${field} must be a hex string`);
    }
    return Hash.parse(value);
};

const bytesField = (value: unknown, field: string): Buffer =>
    value === null || value === undefined
        ? Buffer.alloc(0)
        : boundedBase64(value, MAX_KEY_OR_SIGNATURE_BYTES, field);

/**
 * A momentum's signed header as ledger.getMomentumHeaders serves it:
 * every input of the momentum hash, with Data and Content replaced by
 * their hashes.
 */
export class MomentumHeader extends Model {
    constructor(
        public version: number,
        public chainIdentifier: number,
        public hash: Hash,
        public previousHash: Hash,
        public height: number,
        public timestamp: number,
        public dataHash: Hash,
        public contentHash: Hash,
        public changesHash: Hash,
        public nextFusionPrice: number,
        public nextWorkPrice: number,
        public stateRoot: Hash,
        public nextScheduleHash: Hash,
        public publicKey: Buffer,
        public signature: Buffer
    ) {
        super();
    }

    static fromJson(json: { [key: string]: any }): MomentumHeader {
        return new MomentumHeader(
            safeInteger(json.version, "version"),
            safeInteger(json.chainIdentifier, "chainIdentifier"),
            hashField(json.hash, "hash"),
            hashField(json.previousHash, "previousHash"),
            safeInteger(json.height, "height"),
            safeInteger(json.timestamp, "timestamp"),
            hashField(json.dataHash, "dataHash"),
            hashField(json.contentHash, "contentHash"),
            hashField(json.changesHash, "changesHash"),
            safeInteger(json.nextFusionPrice, "nextFusionPrice"),
            safeInteger(json.nextWorkPrice, "nextWorkPrice"),
            hashField(json.stateRoot, "stateRoot"),
            hashField(json.nextScheduleHash, "nextScheduleHash"),
            bytesField(json.publicKey, "publicKey"),
            bytesField(json.signature, "signature")
        );
    }

    /** go-zenon SignedMomentumHeader.ComputeHash. */
    computeHash(): Hash {
        const parts: Uint8Array[] = [
            u64(this.version),
            u64(this.chainIdentifier),
            this.previousHash.getBytes(),
            u64(this.height),
            u64(this.timestamp),
            this.dataHash.getBytes(),
            this.contentHash.getBytes(),
            this.changesHash.getBytes(),
        ];
        if (this.version >= 2) {
            parts.push(u64(this.nextFusionPrice), u64(this.nextWorkPrice));
        }
        if (this.version >= 3) {
            parts.push(this.stateRoot.getBytes(), this.nextScheduleHash.getBytes());
        }
        return new Hash(Buffer.from(sha3_256(concat(parts))));
    }

    toJson(): { [key: string]: any } {
        return {
            version: this.version,
            chainIdentifier: this.chainIdentifier,
            hash: this.hash.toString(),
            previousHash: this.previousHash.toString(),
            height: this.height,
            timestamp: this.timestamp,
            dataHash: this.dataHash.toString(),
            contentHash: this.contentHash.toString(),
            changesHash: this.changesHash.toString(),
            nextFusionPrice: this.nextFusionPrice,
            nextWorkPrice: this.nextWorkPrice,
            stateRoot: this.stateRoot.toString(),
            nextScheduleHash: this.nextScheduleHash.toString(),
            publicKey: this.publicKey.toString("base64"),
            signature: this.signature.toString("base64"),
        };
    }
}

export class MomentumHeaderList extends Model {
    constructor(
        public count: number,
        public list: MomentumHeader[]
    ) {
        super();
    }

    static fromJson(json: { [key: string]: any }): MomentumHeaderList {
        if (!Array.isArray(json.list) || json.list.length > RPC_MAX_PAGE_SIZE) {
            throw new TypeError(`list must be an array of at most ${RPC_MAX_PAGE_SIZE} headers`);
        }
        return new MomentumHeaderList(json.count, json.list.map((h: any) => MomentumHeader.fromJson(h)));
    }
}
