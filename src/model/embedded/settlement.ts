import { Buffer } from "buffer";
import { Address, Hash } from "../primitives/index.js";
import { Model } from "../base.js";
import { boundedBase64 } from "../../utilities/bytes.js";

// u32 and u64 counters, ids and heights are `number`; token amounts are `bigint`.
// Byte fields arrive base64-encoded, and a null byte field decodes as empty.
// Each is a slice of one send's data, which go-zenon
// constants.MaxDataLength caps at 16 384 bytes.
const MAX_BYTES_FIELD = 16_384;
const bytes = (value: unknown, field: string): Buffer =>
    value === null || value === undefined ? Buffer.alloc(0) : boundedBase64(value, MAX_BYTES_FIELD, field);

export class SettlementPauseState extends Model {
    constructor(
        public submitPaused: boolean,
        public relayPaused: boolean,
        public submitEndHeight: number,
        public relayEndHeight: number
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementPauseState {
        return new SettlementPauseState(
            json.submitPaused,
            json.relayPaused,
            json.submitEndHeight,
            json.relayEndHeight
        );
    }
}

export class SettlementDomainPauseState extends Model {
    constructor(
        public domainId: number,
        public status: number,
        public submitPaused: boolean,
        public relayPaused: boolean,
        public submitEndHeight: number,
        public relayEndHeight: number
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementDomainPauseState {
        return new SettlementDomainPauseState(
            json.domainId,
            json.status,
            json.submitPaused,
            json.relayPaused,
            json.submitEndHeight,
            json.relayEndHeight
        );
    }
}

export class SettlementInputCursor extends Model {
    constructor(
        public consumedInputCount: number,
        public nextBatchId: number
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementInputCursor {
        return new SettlementInputCursor(
            json.consumedInputCount,
            json.nextBatchId
        );
    }
}

export class SettlementDomainInfo extends Model {
    constructor(
        public domainId: number,
        public domainClass: number,
        public runtimeKind: number,
        public stfSpecHash: Hash,
        public genesisStateRoot: Hash,
        public runtimeConfig: Buffer,
        public inputSource: number,
        public execProfile: number,
        public foreignProfile: number,
        public profileConfig: Buffer,
        public chainBinding: Buffer,
        public proposerPolicy: number,
        public finalityModel: number,
        public status: number,
        public backlogSinceHeight: number,
        public activationHeight: number,
        public withdrawalDelay: number,
        public runtimeUpgradeDelay: number,
        public approvedDAModes: Array<number>,
        public pauseState: SettlementPauseState | null,
        public inputCursor: SettlementInputCursor | null,
        public receivedInputCount: number,
        public inputChainHead: Hash
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementDomainInfo {
        return new SettlementDomainInfo(
            json.domainId,
            json.domainClass,
            json.runtimeKind,
            Hash.parse(json.stfSpecHash),
            Hash.parse(json.genesisStateRoot),
            bytes(json.runtimeConfig, "runtimeConfig"),
            json.inputSource,
            json.execProfile,
            json.foreignProfile,
            bytes(json.profileConfig, "profileConfig"),
            bytes(json.chainBinding, "chainBinding"),
            json.proposerPolicy,
            json.finalityModel,
            json.status,
            json.backlogSinceHeight,
            json.activationHeight,
            json.withdrawalDelay,
            json.runtimeUpgradeDelay,
            json.approvedDAModes ?? [],
            json.pauseState ? SettlementPauseState.fromJson(json.pauseState) : null,
            json.inputCursor ? SettlementInputCursor.fromJson(json.inputCursor) : null,
            json.receivedInputCount,
            Hash.parse(json.inputChainHead)
        );
    }
}

export class SettlementDomainInfoList extends Model {
    constructor(
        public count: number,
        public list: Array<SettlementDomainInfo>
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementDomainInfoList {
        return new SettlementDomainInfoList(
            json.count,
            (json.list ?? []).map(SettlementDomainInfo.fromJson)
        );
    }
}

export class SettlementBatch extends Model {
    constructor(
        public domainId: number,
        public batchId: number,
        public protocolVersion: number,
        public firstInputSeq: number,
        public lastInputSeq: number,
        public preStateRoot: Hash,
        public postStateRoot: Hash,
        public receiptRoot: Hash,
        public outboxRoot: Hash,
        public daHash: Hash,
        public daMode: number,
        public executorPillar: string,
        public submittedAtHeight: number,
        public finalizeAtHeight: number,
        public assetFlowSummary: Buffer,
        public feeTotal: bigint,
        public proofData: Buffer,
        public state: number,
        // Evaluated at the frontier; the stored `state` is not the authority on finality.
        public isFinalized: boolean
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementBatch {
        return new SettlementBatch(
            json.domainId,
            json.batchId,
            json.protocolVersion,
            json.firstInputSeq,
            json.lastInputSeq,
            Hash.parse(json.preStateRoot),
            Hash.parse(json.postStateRoot),
            Hash.parse(json.receiptRoot),
            Hash.parse(json.outboxRoot),
            Hash.parse(json.daHash),
            json.daMode,
            json.executorPillar,
            json.submittedAtHeight,
            json.finalizeAtHeight,
            bytes(json.assetFlowSummary, "assetFlowSummary"),
            BigInt(json.feeTotal),
            bytes(json.proofData, "proofData"),
            json.state,
            json.isFinalized
        );
    }
}

export class SettlementBatchList extends Model {
    constructor(
        public count: number,
        public list: Array<SettlementBatch>
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementBatchList {
        return new SettlementBatchList(
            json.count,
            (json.list ?? []).map(SettlementBatch.fromJson)
        );
    }
}

export class SettlementChunkedInputRecord extends Model {
    constructor(
        public domainId: number,
        public caller: Address,
        public payloadHash: Hash,
        public targetContract: Hash,
        public plasmaLimit: number,
        public totalSize: number,
        public chunkCount: number,
        public startHeight: number,
        public receivedCount: number,
        public expiresAtHeight: number,
        // An expired record not yet swept is still returned with isExpired = true.
        public isExpired: boolean
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementChunkedInputRecord {
        return new SettlementChunkedInputRecord(
            json.domainId,
            Address.parse(json.caller),
            Hash.parse(json.payloadHash),
            Hash.parse(json.targetContract),
            json.plasmaLimit,
            json.totalSize,
            json.chunkCount,
            json.startHeight,
            json.receivedCount,
            json.expiresAtHeight,
            json.isExpired
        );
    }
}

export class SettlementChunkedInputRecordList extends Model {
    constructor(
        public count: number,
        public list: Array<SettlementChunkedInputRecord>
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementChunkedInputRecordList {
        return new SettlementChunkedInputRecordList(
            json.count,
            (json.list ?? []).map(SettlementChunkedInputRecord.fromJson)
        );
    }
}

export class SettlementPauseInfo extends Model {
    constructor(
        public global: SettlementPauseState | null,
        public domains: Array<SettlementDomainPauseState>
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementPauseInfo {
        return new SettlementPauseInfo(
            json.global ? SettlementPauseState.fromJson(json.global) : null,
            (json.domains ?? []).map(SettlementDomainPauseState.fromJson)
        );
    }
}

export class SettlementPeripheryConfig extends Model {
    constructor(
        public znnPerByteOfPayload: bigint,
        public znnPerByteOfState: bigint,
        public fallbackDelay: number
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementPeripheryConfig {
        return new SettlementPeripheryConfig(
            BigInt(json.znnPerByteOfPayload),
            BigInt(json.znnPerByteOfState),
            json.fallbackDelay
        );
    }
}

export class SettlementExecutor extends Model {
    constructor(
        public pillarName: string,
        public executorAddress: Address,
        public registrationHeight: number,
        public status: number,
        public timedOut: boolean,
        public timedOutEpoch: number
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementExecutor {
        return new SettlementExecutor(
            json.pillarName,
            Address.parse(json.executorAddress),
            json.registrationHeight,
            json.status,
            json.timedOut,
            json.timedOutEpoch
        );
    }
}

export class SettlementExecutorList extends Model {
    constructor(
        public count: number,
        public list: Array<SettlementExecutor>
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementExecutorList {
        return new SettlementExecutorList(
            json.count,
            (json.list ?? []).map(SettlementExecutor.fromJson)
        );
    }
}

export class SettlementFeeEpoch extends Model {
    constructor(
        public epoch: number,
        public finalityHeight: number
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementFeeEpoch {
        return new SettlementFeeEpoch(json.epoch, json.finalityHeight);
    }
}

export class SettlementFeeInfo extends Model {
    constructor(
        public totalFeesCollected: bigint,
        public totalFeesBurned: bigint,
        public totalFeesCredited: bigint,
        public totalRewardsCollected: bigint,
        public pendingEpochHead: SettlementFeeEpoch | null
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementFeeInfo {
        return new SettlementFeeInfo(
            BigInt(json.totalFeesCollected),
            BigInt(json.totalFeesBurned),
            BigInt(json.totalFeesCredited),
            BigInt(json.totalRewardsCollected),
            json.pendingEpochHead ? SettlementFeeEpoch.fromJson(json.pendingEpochHead) : null
        );
    }
}

export class SettlementAssetInfo extends Model {
    constructor(
        public domainId: number,
        public assetId: Hash,
        public maxBatchWithdrawal: bigint,
        public cumulativeDeposited: bigint,
        public cumulativeCredited: bigint,
        public totalDeposited: bigint,
        public pendingWithdrawalReserve: bigint,
        public totalReleased: bigint
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementAssetInfo {
        return new SettlementAssetInfo(
            json.domainId,
            Hash.parse(json.assetId),
            BigInt(json.maxBatchWithdrawal),
            BigInt(json.cumulativeDeposited),
            BigInt(json.cumulativeCredited),
            BigInt(json.totalDeposited),
            BigInt(json.pendingWithdrawalReserve),
            BigInt(json.totalReleased)
        );
    }
}

export class SettlementReleaseQueueEntry extends Model {
    constructor(
        public registrationIndex: number,
        public recipient: Address,
        public assetId: Hash,
        public amount: bigint,
        public outboxId: Hash
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementReleaseQueueEntry {
        return new SettlementReleaseQueueEntry(
            json.registrationIndex,
            Address.parse(json.recipient),
            Hash.parse(json.assetId),
            BigInt(json.amount),
            Hash.parse(json.outboxId)
        );
    }
}

export class SettlementReleaseQueue extends Model {
    constructor(
        public head: number,
        public tail: number,
        public count: number,
        public list: Array<SettlementReleaseQueueEntry>
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementReleaseQueue {
        return new SettlementReleaseQueue(
            json.head,
            json.tail,
            json.count,
            (json.list ?? []).map(SettlementReleaseQueueEntry.fromJson)
        );
    }
}

export class SettlementTimeChallenge extends Model {
    constructor(
        public methodName: string,
        public paramsHash: Hash,
        public challengeStartHeight: number,
        // The first frontier height at which the apply passes.
        public dueHeight: number,
        // The first frontier height at which the apply no
        // longer passes.
        public expiresAtHeight: number,
        public isExpired: boolean
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementTimeChallenge {
        return new SettlementTimeChallenge(
            json.methodName,
            Hash.parse(json.paramsHash),
            json.challengeStartHeight,
            json.dueHeight,
            json.expiresAtHeight,
            json.isExpired
        );
    }
}

export class SettlementTimeChallengeList extends Model {
    constructor(
        public count: number,
        public list: Array<SettlementTimeChallenge>
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): SettlementTimeChallengeList {
        return new SettlementTimeChallengeList(
            json.count,
            (json.list ?? []).map(SettlementTimeChallenge.fromJson)
        );
    }
}
