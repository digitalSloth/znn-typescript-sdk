import { Model } from "../base.js";
import { Address, Hash } from "../primitives/index.js";
import { RPC_MAX_PAGE_SIZE } from "../../config.js";

/**
 * The producer of every slot of one election tick, in slot order, as
 * ledger.getProducerSchedule serves it.
 */
export class ProducerSchedule extends Model {
    constructor(
        public tick: number,
        public producers: Address[],
        public hash: Hash
    ) {
        super();
    }

    static fromJson(json: { [key: string]: any }): ProducerSchedule {
        // The tick is hashed as a u64, so it must be an exact integer.
        if (typeof json.tick !== "number" || !Number.isSafeInteger(json.tick) || json.tick < 0) {
            throw new TypeError("tick must be a safe non-negative integer");
        }
        if (!Array.isArray(json.producers) || json.producers.length > RPC_MAX_PAGE_SIZE) {
            throw new TypeError(`producers must be an array of at most ${RPC_MAX_PAGE_SIZE} addresses`);
        }
        if (typeof json.hash !== "string") {
            throw new TypeError("hash must be a hex string");
        }
        const producers = json.producers.map((a: unknown) => {
            if (typeof a !== "string") {
                throw new TypeError("a producer must be an address string");
            }
            return Address.parse(a);
        });
        return new ProducerSchedule(json.tick, producers, Hash.parse(json.hash));
    }

    toJson(): { [key: string]: any } {
        return {
            tick: this.tick,
            producers: this.producers.map((a) => a.toString()),
            hash: this.hash.toString(),
        };
    }
}
