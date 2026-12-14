import { Buffer } from "buffer";
import { BigNumberish, checkNumeric } from "../../utilities/bignumber.js";
import {
    Address,
    Hash, EMPTY_HASH,
    HashHeight,
    TokenStandard, EMPTY_HASH_HEIGHT, EMPTY_ADDRESS, EMPTY_ZTS
} from "../primitives/index.js";
import { Model } from "../base.js";
import { Token } from "./token.js";
import { getChainIdentifier } from "../../config.js";
import { arrayify, boundedBase64 } from "../../utilities/bytes.js";

export const MAX_DATA_BYTES = 16_384; // go-zenon constants.MaxDataLength
// An Ed25519 public key is 32 bytes and a signature 64.
const MAX_KEY_OR_SIGNATURE_BYTES = 128;
const MAX_DESCENDANT_DEPTH = 100; // go-zenon nom.MaxDescendantDepth

function isPlainObject(value: unknown): value is {[key: string]: any} {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Checks the wire form of an account block reply before any field is
 * parsed: amounts and supplies by length, and the descendant and
 * paired block chains by shape and depth.
 */
function checkWire(json: unknown, depth: number): void {
    if (!isPlainObject(json)) {
        throw new TypeError("account block must be an object");
    }
    checkNumeric(json.amount, "amount");
    if (json.token !== null && json.token !== undefined) {
        if (!isPlainObject(json.token)) {
            throw new TypeError("token must be an object");
        }
        checkNumeric(json.token.totalSupply, "token.totalSupply");
        checkNumeric(json.token.maxSupply, "token.maxSupply");
    }
    const descendants = json.descendantBlocks;
    if (descendants !== null && descendants !== undefined) {
        if (!Array.isArray(descendants)) {
            throw new TypeError("descendantBlocks must be an array");
        }
        if (descendants.length > 0 && depth + 1 > MAX_DESCENDANT_DEPTH) {
            throw new RangeError(`descendantBlocks are nested deeper than ${MAX_DESCENDANT_DEPTH}`);
        }
        for (const entry of descendants) {
            if (!isPlainObject(entry)) {
                throw new TypeError("descendantBlocks entry must be an object");
            }
            checkWire(entry, depth + 1);
        }
    }
    const paired = json.pairedAccountBlock;
    if (paired !== null && paired !== undefined) {
        if (depth + 1 > MAX_DESCENDANT_DEPTH) {
            throw new RangeError(`pairedAccountBlock is nested deeper than ${MAX_DESCENDANT_DEPTH}`);
        }
        checkWire(paired, depth + 1);
    }
}

function decodeData(value: unknown): Buffer {
    return value === null || value === ""
        ? Buffer.from([])
        : boundedBase64(value, MAX_DATA_BYTES, "data");
}

function decodeKeyOrSignature(value: unknown, field: string): Buffer {
    return value
        ? boundedBase64(value, MAX_KEY_OR_SIGNATURE_BYTES, field)
        : Buffer.from([]);
}

export enum BlockTypeEnum {
    Unknown = 0,
    GenesisReceive = 1,
    UserSend = 2,
    UserReceive = 3,
    ContractSend = 4,
    ContractReceive = 5,
}

export enum ReceiveBlockTypeEnum {
    GenesisReceive = 1,
    UserReceive = 3,
    ContractReceive = 5,
}

export enum SendBlockTypeEnum {
    UserSend = 2,
    ContractSend = 4,
}

export interface AccountBlockTemplateOptions {
    version?: number;
    chainIdentifier?: number;
    blockType: number;
    hash?: Hash;
    previousHash?: Hash;
    height?: number;
    momentumAcknowledged?: HashHeight;
    address?: Address;
    toAddress?: Address;
    amount?: BigNumberish;
    tokenStandard?: TokenStandard;
    fromBlockHash?: Hash;
    data?: Buffer;
    fusedPlasma?: number;
    difficulty?: number;
    nonce?: string;
    publicKey?: Buffer;
    signature?: Buffer;
}

interface AccountBlockOptions extends AccountBlockTemplateOptions {
    token?: Token;
    descendantBlocks?: Array<AccountBlock>;
    basePlasma?: number;
    usedPlasma?: number;
    changesHash?: Hash;
    confirmationDetail?: AccountBlockConfirmationDetail;
    pairedAccountBlock?: AccountBlock;
}

export class AccountBlockTemplate extends Model {
    public version: number;
    public chainIdentifier: number;
    public blockType: number;
    public hash: Hash;
    public previousHash: Hash;
    public height: number;
    public momentumAcknowledged: HashHeight;
    public address: Address;
    public toAddress: Address;
    public amount: BigNumberish;
    public tokenStandard: TokenStandard;
    public fromBlockHash: Hash;
    public data: Buffer;
    public fusedPlasma: number;
    public difficulty: number;
    public nonce: string;
    public publicKey: Buffer;
    public signature: Buffer;

    constructor(options: AccountBlockTemplateOptions) {
        super();
        this.version = options.version ?? 1;
        this.chainIdentifier = options.chainIdentifier ?? getChainIdentifier();
        this.blockType = options.blockType;
        this.hash = options.hash ?? EMPTY_HASH;
        this.previousHash = options.previousHash ?? EMPTY_HASH;
        this.height = options.height ?? 0;
        this.momentumAcknowledged = options.momentumAcknowledged ?? EMPTY_HASH_HEIGHT;
        this.address = options.address ?? EMPTY_ADDRESS;
        this.toAddress = options.toAddress ?? EMPTY_ADDRESS;
        this.amount = options.amount ?? 0n;
        this.tokenStandard = options.tokenStandard ?? EMPTY_ZTS;
        this.fromBlockHash = options.fromBlockHash ?? EMPTY_HASH;
        this.data = options.data ?? Buffer.from([]);
        this.fusedPlasma = options.fusedPlasma ?? 0;
        this.difficulty = options.difficulty ?? 0;
        this.nonce = options.nonce ?? "";
        this.publicKey = options.publicKey ?? Buffer.from([]);
        this.signature = options.signature ?? Buffer.from([]);
    }

    static fromJson(json: {[key: string]: any}): AccountBlockTemplate {
        checkNumeric(json.amount, "amount");
        return new AccountBlockTemplate({
            version: json.version,
            chainIdentifier: json.chainIdentifier,
            blockType: json.blockType,
            hash: Hash.parse(json.hash),
            previousHash: Hash.parse(json.previousHash),
            height: json.height,
            momentumAcknowledged: HashHeight.fromJson(json.momentumAcknowledged),
            address: Address.parse(json.address),
            toAddress: Address.parse(json.toAddress),
            amount: BigInt(json.amount.toString()),
            tokenStandard: TokenStandard.parse(json.tokenStandard),
            fromBlockHash: Hash.parse(json.fromBlockHash),
            data: decodeData(json.data),
            fusedPlasma: json.fusedPlasma,
            difficulty: json.difficulty,
            nonce: json.nonce,
            publicKey: decodeKeyOrSignature(json.publicKey, "publicKey"),
            signature: decodeKeyOrSignature(json.signature, "signature")
        });
    }

    toJson(): {[key: string]: any} {
        return {
            version: this.version,
            chainIdentifier: this.chainIdentifier,
            blockType: this.blockType,
            hash: this.hash.toString(),
            previousHash: this.previousHash.toString(),
            height: this.height,
            momentumAcknowledged: this.momentumAcknowledged.toJson(),
            address: this.address.toString(),
            toAddress: this.toAddress.toString(),
            amount: this.amount.toString(),
            tokenStandard: this.tokenStandard.toString(),
            fromBlockHash: this.fromBlockHash.toString(),
            data: this.data.toString("base64"),
            fusedPlasma: this.fusedPlasma,
            difficulty: this.difficulty,
            nonce: this.nonce,
            publicKey: this.publicKey.toString("base64"),
            signature: this.signature.toString("base64"),
        };
    }

    static receive(fromBlockHash: Hash): AccountBlockTemplate {
        return new AccountBlockTemplate({
            blockType: BlockTypeEnum.UserReceive,
            fromBlockHash: fromBlockHash
        });
    }

    static send(toAddress: Address, tokenStandard: TokenStandard, amount: BigNumberish): AccountBlockTemplate {
        return new AccountBlockTemplate({
            blockType: BlockTypeEnum.UserSend,
            toAddress: toAddress,
            amount: amount,
            tokenStandard: tokenStandard
        });
    }

    static callContract(
        address: Address,
        tokenStandard: TokenStandard,
        amount: BigNumberish,
        data: Buffer|string
    ): AccountBlockTemplate {
        if (typeof data === "string") {
            data = Buffer.from(arrayify(data));
        }

        return new AccountBlockTemplate({
            blockType: BlockTypeEnum.UserSend,
            toAddress: address,
            amount: amount,
            tokenStandard: tokenStandard,
            data: data
        });
    }
}

export class AccountBlockConfirmationDetail extends Model {

    constructor(
        public numConfirmations: number,
        public momentumHeight: number,
        public momentumHash: Hash,
        public momentumTimestamp: number
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): AccountBlockConfirmationDetail {
        return new AccountBlockConfirmationDetail(
            json.numConfirmations,
            json.momentumHeight,
            Hash.parse(json.momentumHash),
            json.momentumTimestamp
        );
    }
}

export class AccountBlock extends AccountBlockTemplate {
    public token?: Token;
    public descendantBlocks: Array<AccountBlock>;
    public basePlasma: number;
    public usedPlasma: number;
    public changesHash: Hash;
    public confirmationDetail?: AccountBlockConfirmationDetail;
    public pairedAccountBlock?: AccountBlock;

    constructor(options: AccountBlockOptions) {
        super(options);
        this.token = options.token;
        this.descendantBlocks = options.descendantBlocks ?? [];
        this.basePlasma = options.basePlasma ?? 0;
        this.usedPlasma = options.usedPlasma ?? 0;
        this.changesHash = options.changesHash ?? EMPTY_HASH;
        this.confirmationDetail = options.confirmationDetail;
        this.pairedAccountBlock = options.pairedAccountBlock;
    }

    static fromJson(json: {[key: string]: any}): AccountBlock {
        checkWire(json, 0);
        return AccountBlock.parse(json);
    }

    private static parse(json: {[key: string]: any}): AccountBlock {
        return new AccountBlock({
            version: json.version,
            chainIdentifier: json.chainIdentifier,
            blockType: json.blockType,
            hash: Hash.parse(json.hash),
            previousHash: Hash.parse(json.previousHash),
            height: json.height,
            momentumAcknowledged: HashHeight.fromJson(json.momentumAcknowledged),
            address: Address.parse(json.address),
            toAddress: Address.parse(json.toAddress),
            amount: BigInt(json.amount.toString()),
            tokenStandard: TokenStandard.parse(json.tokenStandard),
            fromBlockHash: Hash.parse(json.fromBlockHash),
            data: decodeData(json.data),
            fusedPlasma: json.fusedPlasma,
            difficulty: json.difficulty,
            nonce: json.nonce,
            publicKey: decodeKeyOrSignature(json.publicKey, "publicKey"),
            signature: decodeKeyOrSignature(json.signature, "signature"),
            token: json.token ? Token.fromJson(json.token) : undefined,
            descendantBlocks: json.descendantBlocks
                ? json.descendantBlocks.map((block: {[key: string]: any}) => AccountBlock.parse(block))
                : undefined,
            basePlasma: json.basePlasma,
            usedPlasma: json.usedPlasma,
            changesHash: json.changesHash ? Hash.parse(json.changesHash) : undefined,
            confirmationDetail: json.confirmationDetail ? AccountBlockConfirmationDetail.fromJson(json.confirmationDetail) : undefined,
            pairedAccountBlock: json.pairedAccountBlock ? AccountBlock.parse(json.pairedAccountBlock) : undefined
        });
    }

    toJson(): {[key: string]: any} {
        return {
            ...super.toJson(),
            token: this.token?.toJson(),
            descendantBlocks: this.descendantBlocks.map((block: AccountBlock) => block.toJson()),
            basePlasma: this.basePlasma,
            usedPlasma: this.usedPlasma,
            changesHash: this.changesHash.toString(),
            confirmationDetail: this.confirmationDetail?.toJson(),
            pairedAccountBlock: this.pairedAccountBlock?.toJson(),
        };
    }

    isCompleted(): boolean {
        return this.confirmationDetail != null;
    }
}

export class AccountBlockList extends Model {
    constructor(
        public count: number = 0,
        public list: Array<AccountBlock> = [],
        public more: boolean = false
    ) {
        super()
    }

    static fromJson(json: {[key: string]: any}): AccountBlockList {
        return new AccountBlockList(
            json.count,
            json.list.map(AccountBlock.fromJson),
            json.more
        );
    }
}

