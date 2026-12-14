import { Buffer } from "buffer";
import { Model } from "../base.js";
import { boundedBase64 } from "../../utilities/bytes.js";
import { Hash } from "../primitives/index.js";

// The largest value an L1 state entry holds: one account block's data
// is at most 16 384 bytes (go-zenon constants.MaxDataLength), and ABI
// repacking adds a bounded overhead.
const MAX_VALUE_BYTES = 65_536;
// The longest proof decodeSmtProof accepts: kind 2 with 256 levels,
// 33 + 256 * 32 + 68 bytes.
const MAX_PROOF_BYTES = 8_293;

/** The response of `ledger.getProof`: a value (or its absence) and a proof for the state tree. */
export class StateProof extends Model {
    constructor(
        /** `null` when the key is absent. */
        public value: Buffer | null,
        public proof: Buffer,
        public root: Hash
    ) {
        super();
    }

    static fromJson(json: {[key: string]: any}): StateProof {
        return new StateProof(
            json.value === null || json.value === undefined
                ? null
                : boundedBase64(json.value, MAX_VALUE_BYTES, "value"),
            boundedBase64(json.proof, MAX_PROOF_BYTES, "proof"),
            Hash.parse(json.root)
        );
    }

    toJson(): {[key: string]: any} {
        return {
            value: this.value === null ? null : this.value.toString("base64"),
            proof: this.proof.toString("base64"),
            root: this.root.toString()
        };
    }
}
