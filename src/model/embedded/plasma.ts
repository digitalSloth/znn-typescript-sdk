import { Buffer } from "buffer";
import { BlockTypeEnum } from "../nom/accountBlock.js";
import { Address, Hash } from "../primitives/index.js";
import { Model } from "../base.js";

export class PlasmaInfo extends Model {
    constructor(
        public currentPlasma: number,
        public maxPlasma: number,
        public qsrAmount: bigint
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): PlasmaInfo {
        return new PlasmaInfo(
            json.currentPlasma,
            json.maxPlasma,
            BigInt(json.qsrAmount.toString())
        );
    }
}

export class FusionEntryList extends Model {

    constructor(
        public qsrAmount: bigint = 0n,
        public count: number = 0,
        public list: Array<FusionEntry> = []
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): FusionEntryList {
        return new FusionEntryList(
            BigInt(json.qsrAmount.toString()),
            json.count,
            json.list.map(FusionEntry.fromJson)
        );
    }
}

export class FusionEntry extends Model {
    constructor(
        public qsrAmount: bigint,
        public beneficiary: Address,
        public expirationHeight: number,
        public id: Hash,
        public isRevocable?: boolean
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): FusionEntry {
        return new FusionEntry(
            BigInt(json.qsrAmount.toString()),
            Address.parse(json.beneficiary),
            json.expirationHeight,
            Hash.parse(json.id),
            json.isRevocable
        );
    }
}

export class GetRequiredPowParam extends Model {

    constructor(
        public address: Address,
        public blockType: number,
        public toAddress: Address|undefined = undefined,
        public data: Buffer|undefined = undefined
    ) {
        super()

        if (blockType == BlockTypeEnum.UserReceive) {
            this.toAddress = address;
        } else {
            this.toAddress = toAddress;
        }
    }

    // Same wire format as go-zenon's GetRequiredParam: `data` is base64 (Go's
    // encoding of []byte), and a nil toAddress or data is sent as null.
    static fromJson(json: {[key: string]: any}): GetRequiredPowParam {
        return new GetRequiredPowParam(
            Address.parse(json.address),
            json.blockType,
            json.toAddress != null ? Address.parse(json.toAddress) : undefined,
            json.data != null ? Buffer.from(json.data, "base64") : undefined
        );
    }
}

export class GetRequiredPowResponse extends Model {

    constructor(
        public availablePlasma: number,
        public basePlasma: number,
        public requiredDifficulty: number,
        // The fused-only plasma target the node priced this quote at.
        // Absent on nodes that predate the field.
        public requiredFusedPlasma?: number
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): GetRequiredPowResponse {
        return new GetRequiredPowResponse(
            json.availablePlasma,
            json.basePlasma,
            json.requiredDifficulty,
            json.requiredFusedPlasma
        );
    }
}

export class PlasmaVariables extends Model {
    constructor(
        public maxBasePlasmaInMomentum: number,
        public fusedPlasmaTarget: number,
        public powPlasmaTarget: number,
        public maxPriceChangePercent: number,
        public priceChangeDenominator: number
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): PlasmaVariables {
        return new PlasmaVariables(
            json.MaxBasePlasmaInMomentum,
            json.FusedPlasmaTarget,
            json.PowPlasmaTarget,
            json.MaxPriceChangePercent,
            json.PriceChangeDenominator
        );
    }
}

