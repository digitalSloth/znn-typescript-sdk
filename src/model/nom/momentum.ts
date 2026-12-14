import { Buffer } from "buffer";
import { Model } from "../base.js";
import { Address, Hash } from "../primitives/index.js";
import { boundedBase64 } from "../../utilities/bytes.js";
import { AccountHeader } from "./accountHeader.js";

// A pillar leaves a momentum's data empty. The bound is go-zenon
// constants.MaxDataLength, the cap on account-block data.
const MAX_DATA_BYTES = 16_384;

const momentumData = (value: unknown): Buffer =>
    value === null || value === ""
        ? Buffer.from([])
        : boundedBase64(value, MAX_DATA_BYTES, "data");

export class Momentum extends Model {
    constructor(
        public version: number,
        public chainIdentifier: number,
        public hash: Hash,
        public previousHash: Hash,
        public height: number,
        public timestamp: number,
        public data: Buffer,
        public content: Array<AccountHeader>,
        public changesHash: Hash,
        public publicKey: string,
        public signature: string,
        public producer: Address,
        public stateRoot: Hash | null = null
    ){
        super()
    }

    static fromJson(json: {[key: string]: any}): Momentum {
        return new Momentum(
            json.version,
            json.chainIdentifier,
            Hash.parse(json.hash),
            Hash.parse(json.previousHash),
            json.height,
            json.timestamp,
            momentumData(json.data),
            json.content?.map((header: {[key: string]: any}) => AccountHeader.fromJson(header)),
            Hash.parse(json.changesHash),
            json.publicKey || "",
            json.signature || "",
            Address.parse(json.producer),
            json.stateRoot ? Hash.parse(json.stateRoot) : null
        );
    }

    toJson(): {[key: string]: any}{
        return {
            version: this.version,
            chainIdentifier: this.chainIdentifier,
            hash: this.hash.toString(),
            previousHash: this.previousHash.toString(),
            height: this.height,
            timestamp: this.timestamp,
            data: this.data.toString("base64"),
            content: this.content.map((header: AccountHeader) => header.toJson()),
            changesHash: this.changesHash?.toString(),
            publicKey: this.publicKey,
            signature: this.signature,
            producer: this.producer.toString(),
            ...(this.stateRoot ? { stateRoot: this.stateRoot.toString() } : {})
        };
    }
}

export class MomentumList extends Model {

    constructor(
        public count: number = 0,
        public list: Array<Momentum> = []
    ) {
        super();
    }

    static fromJson(json: {[key: string]: any}): MomentumList{
        return new MomentumList(
            json.count,
            json.list.map(Momentum.fromJson)
        );
    }
}

