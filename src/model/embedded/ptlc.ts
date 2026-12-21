import { Buffer } from "buffer";
import { Address, Hash, TokenStandard } from "../primitives/index.js";
import { Model } from "../base.js";

export class PtlcInfo extends Model {
    constructor(
        public id: Hash,
        public timeLocked: Address,
        public tokenStandard: TokenStandard,
        public amount: bigint,
        public expirationTime: number,
        public pointType: number,
        public pointLock: Uint8Array,
        public destination: Address
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): PtlcInfo {
        return new PtlcInfo(
            Hash.parse(json.id),
            Address.parse(json.timeLocked),
            TokenStandard.parse(json.tokenStandard),
            BigInt(json.amount.toString()),
            json.expirationTime,
            json.pointType,
            Buffer.from(json.pointLock, "base64"),
            Address.parse(json.destination)
        );
    }
}

export class PtlcReclaimLock extends Model {
    constructor(
        public id: Hash,
        public pointType: number,
        public pointLock: Uint8Array
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): PtlcReclaimLock {
        return new PtlcReclaimLock(
            Hash.parse(json.id),
            json.pointType,
            Buffer.from(json.pointLock, "base64")
        );
    }
}
