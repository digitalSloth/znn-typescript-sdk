import { Address, Hash, TokenStandard } from "../primitives/index.js";
import { Model } from "../base.js";
import { boundedBigInt } from "../../utilities/bignumber.js";
import { boundedBase64 } from "../../utilities/bytes.js";

const MAX_HASH_LOCK_BYTES = 32; // go-zenon HashTypeDigestSizes

export class HtlcInfo extends Model {
    constructor(
        public id: Hash,
        public timeLocked: Address,
        public hashLocked: Address,
        public tokenStandard: TokenStandard,
        public amount: bigint,
        public expirationTime: number,
        public hashType: number,
        public keyMaxSize: number,
        public hashLock: Uint8Array
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): HtlcInfo {
        return new HtlcInfo(
            Hash.parse(json.id),
            Address.parse(json.timeLocked),
            Address.parse(json.hashLocked),
            TokenStandard.parse(json.tokenStandard),
            boundedBigInt(json.amount, "amount"),
            json.expirationTime,
            json.hashType,
            json.keyMaxSize,
            boundedBase64(json.hashLock, MAX_HASH_LOCK_BYTES, "hashLock")
        );
    }
}
