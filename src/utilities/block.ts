import { Buffer } from "buffer";
import { GetRequiredPowParam, GetRequiredPowResponse } from "../model/embedded/plasma.js";
import { Momentum } from "../model/nom/momentum.js";
import { AccountBlockTemplate, BlockTypeEnum } from "../model/nom/accountBlock.js";
import { type Address, EMPTY_HASH, Hash, HashHeight } from "../model/primitives/index.js";
import { generate as generatePoW } from "../pow/pow.js";
import { KeyPair } from "../wallet/keyPair.js";
import { getPowProvider } from "../config.js";
import type { Zenon } from "../zenon.js";
import { getTxHash, normalizeAccountBlockAmount } from "./accountBlockHash.js";
import { Logger } from "./logger.js";
import { ZnnBlockUtilitiesException, ZnnPlasmaException } from "./errors.js";

const logger = Logger.globalLogger();

export { getTxHash };

// Dynamic Plasma prices are fixed-point numbers scaled by this factor (1000 = 1.0x).
const PRICE_SCALE_FACTOR = 1000n;

export function isSendBlock(blockType?: number): boolean {
    return [BlockTypeEnum.UserSend, BlockTypeEnum.ContractSend].includes(blockType!);
}

export function isReceiveBlock(blockType: number): boolean {
    return [BlockTypeEnum.UserReceive, BlockTypeEnum.GenesisReceive, BlockTypeEnum.ContractReceive].includes(
        blockType!
    );
}

function getTxSignature(keyPair: KeyPair, transaction: AccountBlockTemplate): Buffer {
    return keyPair.sign(transaction.hash.getBytes());
}

function getPoWData(transaction: AccountBlockTemplate): Hash {
    return Hash.digest(Buffer.concat([
        transaction.address.getBytes(),
        transaction.previousHash.getBytes()
    ]));
}

async function autofillTxParameters(
    zenonInstance: Zenon,
    accountBlockTemplate: AccountBlockTemplate
): Promise<Momentum> {
    const frontierAccountBlock = await zenonInstance.ledger.getFrontierAccountBlock(accountBlockTemplate.address);
    const frontierMomentum = await zenonInstance.ledger.getFrontierMomentum();
    let height = 1;
    let previousHash: Hash = EMPTY_HASH;

    if (frontierAccountBlock) {
        height = frontierAccountBlock.height + 1;
        previousHash = frontierAccountBlock.hash;
    }

    accountBlockTemplate.height = height;
    accountBlockTemplate.previousHash = previousHash;
    accountBlockTemplate.momentumAcknowledged = new HashHeight(frontierMomentum.hash, frontierMomentum.height);

    return frontierMomentum;
}

/**
 * Internal. Sets the payer, autofills the chain fields and checks receive
 * blocks. Not re-exported from src/index.ts.
 */
export async function checkAndSetFields(
    zenonInstance: Zenon,
    transaction: AccountBlockTemplate,
    address: Address,
    publicKey: Buffer
): Promise<Momentum> {
    transaction.address = address;
    transaction.publicKey = publicKey;

    const frontierMomentum = await autofillTxParameters(zenonInstance, transaction);

    if (isReceiveBlock(transaction.blockType)) {
        // Compare by value: a zero hash from Hash.parse is a different object.
        if (transaction.fromBlockHash.toString() === EMPTY_HASH.toString()) {
            throw new ZnnBlockUtilitiesException("fromBlockHash cannot be empty for receive blocks");
        }

        const sendBlock = await zenonInstance.ledger.getAccountBlockByHash(transaction.fromBlockHash);

        if (sendBlock === null) {
            throw new ZnnBlockUtilitiesException(`Send block not found: ${transaction.fromBlockHash}`);
        }

        if (sendBlock.toAddress.toString() !== transaction.address.toString()) {
            throw new ZnnBlockUtilitiesException(
                `Send block toAddress (${sendBlock.toAddress}) does not match transaction address (${transaction.address})`
            );
        }

        if (transaction.data.length > 0) {
            throw new ZnnBlockUtilitiesException("Receive blocks cannot have data");
        }
    }

    if (transaction.difficulty > 0 && transaction.nonce === "") {
        throw new ZnnBlockUtilitiesException("Nonce is required when difficulty is set");
    }

    return frontierMomentum;
}

/**
 * The fused plasma a block must carry when no PoW is needed.
 *
 * Under Dynamic Plasma the node requires `ceil(basePlasma * nextFusionPrice / 1000)`
 * (see go-zenon `GetRequiredPoWForAccountBlock`), which exceeds `basePlasma` once the
 * fusion price rises above 1000. The quote's own `requiredFusedPlasma` is used when
 * the node returns it, since the node priced it at the frontier it quoted against.
 * Older nodes omit it, so the amount is computed from the frontier momentum's price.
 * Throws rather than signing an under-funded block when the price or the quote is
 * malformed or inconsistent.
 */
function getRequiredFusedPlasma(
    response: GetRequiredPowResponse,
    frontierMomentum: Momentum
): number {
    const { requiredFusedPlasma } = response;

    if (requiredFusedPlasma !== undefined) {
        // Written as a negation so a NaN or missing bound also fails.
        const consistent = Number.isSafeInteger(requiredFusedPlasma)
            && requiredFusedPlasma >= response.basePlasma
            && requiredFusedPlasma <= response.availablePlasma;
        if (!consistent) {
            throw new ZnnPlasmaException(
                `Invalid requiredFusedPlasma in a zero-difficulty quote: ${requiredFusedPlasma} ` +
                `(basePlasma ${response.basePlasma}, availablePlasma ${response.availablePlasma})`
            );
        }
        return requiredFusedPlasma;
    }

    const { nextFusionPrice } = frontierMomentum;

    // The protocol minimum is 1.0x; a lower or missing price means the node isn't running Dynamic Plasma.
    if (nextFusionPrice === undefined || !Number.isSafeInteger(nextFusionPrice) || nextFusionPrice < PRICE_SCALE_FACTOR) {
        throw new ZnnPlasmaException(
            `Invalid nextFusionPrice on frontier momentum: ${nextFusionPrice}`
        );
    }

    const required =
        (BigInt(response.basePlasma) * BigInt(nextFusionPrice) + PRICE_SCALE_FACTOR - 1n) / PRICE_SCALE_FACTOR;

    if (required > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new ZnnPlasmaException(`Required fused plasma is out of range: ${required}`);
    }

    // A zero-difficulty quote means the account already holds enough plasma; if it
    // doesn't cover the price-scaled amount the quote and momentum price disagree.
    if (BigInt(response.availablePlasma) < required) {
        throw new ZnnPlasmaException(
            `Available plasma (${response.availablePlasma}) is below the required fused plasma ` +
            `(${required}) at fusion price ${nextFusionPrice}, but the node quoted no PoW`
        );
    }

    return Number(required);
}

/**
 * Internal. Sets Plasma, or difficulty and the PoW nonce. Not re-exported
 * from src/index.ts.
 */
export async function setDifficulty(
    zenonInstance: Zenon,
    transaction: AccountBlockTemplate,
    frontierMomentum: Momentum
): Promise<AccountBlockTemplate> {
    const powParam = new GetRequiredPowParam(
        transaction.address,
        transaction.blockType,
        transaction.toAddress,
        transaction.data
    );
    const response = await zenonInstance.embedded.plasma.getRequiredPoWForAccountBlock(powParam);

    if (response.requiredDifficulty !== 0) {
        transaction.fusedPlasma = response.availablePlasma;
        transaction.difficulty = response.requiredDifficulty;
        const powData = getPoWData(transaction);
        logger.info(`Generating Plasma for block: hash=${powData}`, {
            difficulty: transaction.difficulty,
        });

        // Generate the PoW nonce. If the consumer has registered a custom PoW
        // provider (e.g. one backed by a Web Worker), use it so the work can run
        // off the main thread; otherwise fall back to the built-in WASM module.
        const provider = getPowProvider();
        const nonce = provider
            ? await provider(powData.toString(), transaction.difficulty)
            : await generatePoW(powData.toString(), transaction.difficulty);

        // getTxHash decodes the nonce with Buffer.from(hex), which drops
        // non-hex input without an error, so check the provider's answer.
        if (typeof nonce !== "string" || !/^[0-9a-fA-F]{16}$/.test(nonce)) {
            throw new ZnnBlockUtilitiesException(
                `PoW returned an invalid nonce: expected 16 hex characters, got ${JSON.stringify(nonce)}`
            );
        }
        transaction.nonce = nonce;

        logger.info(`PoW generated: nonce=${transaction.nonce}`);
    } else {
        transaction.fusedPlasma = getRequiredFusedPlasma(response, frontierMomentum);
        transaction.difficulty = 0;
        transaction.nonce = "0000000000000000";
    }

    return transaction;
}

function setHashAndSignature(
    transaction: AccountBlockTemplate,
    currentKeyPair: KeyPair
): AccountBlockTemplate {
    transaction.hash = getTxHash(transaction);
    transaction.signature = getTxSignature(currentKeyPair, transaction);
    return transaction;
}

/**
 * Prepare an account block for publishing without sending it: autofill the
 * fields, run PoW (if required), and set the hash and signature.
 *
 * This is the publish-free portion of {@link send}. It lets consumers control
 * the connection lifecycle around PoW — for example, verifying or restarting
 * the WebSocket connection between preparing the block and publishing it.
 *
 * `amount` is checked and converted to a bigint first, as in
 * `prepareUnsigned`: a negative, fractional, out-of-range or malformed amount
 * throws `ZnnAccountBlockException` (`INVALID_TEMPLATE` / `input`) before any
 * request is made.
 */
export async function prepareBlock(
    zenonInstance: Zenon,
    transaction: AccountBlockTemplate,
    currentKeyPair: KeyPair
): Promise<AccountBlockTemplate> {
    // Otherwise the hash would cover a different value than the JSON amount
    // the node parses, and the node would refuse the signed block.
    transaction.amount = normalizeAccountBlockAmount(transaction.amount, "input");
    const frontierMomentum = await checkAndSetFields(
        zenonInstance,
        transaction,
        currentKeyPair.getAddress(),
        currentKeyPair.getPublicKey()
    );
    transaction = await setDifficulty(zenonInstance, transaction, frontierMomentum);
    transaction = setHashAndSignature(transaction, currentKeyPair);
    return transaction;
}

export async function send(
    zenonInstance: Zenon,
    transaction: AccountBlockTemplate,
    currentKeyPair: KeyPair
): Promise<AccountBlockTemplate> {
    transaction = await prepareBlock(zenonInstance, transaction, currentKeyPair);
    return zenonInstance.ledger.publishRawTransaction(transaction);
}

