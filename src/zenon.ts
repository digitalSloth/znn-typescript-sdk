import { Client, WsClient, newClient, type WsClientOptions } from "./client/index.js";
import { SubscribeApi, LedgerApi, StatsApi, EmbeddedApi } from "./api/index.js";
import { AccountBlockTemplate } from "./model/nom/accountBlock.js";
import { KeyPair } from "./wallet/index.js";
import { prepareBlock, send } from "./utilities/block.js";
import { prepareUnsigned } from "./utilities/unsignedBlock.js";
import type { AccountBlockPayerIdentity, PreparedUnsignedAccountBlock } from "./utilities/accountBlockSigning.js";
import { PowWorker, isPowWorkerSupported, type PowWorkerOptions } from "./pow/powWorker.js";
import {
    DEFAULT_CHAIN_ID, DEFAULT_NET_ID, DEFAULT_POW_BASE_PATH,
    getChainIdentifier, setChainIdentifier,
    getPowBasePath, setPowBasePath,
    getPowProvider, setPowProvider,
    type PowProvider
} from "./config.js";

export {
    ZNN_SDK_VERSION, DEFAULT_NET_ID, DEFAULT_CHAIN_ID, DEFAULT_POW_BASE_PATH,
    RPC_MAX_PAGE_SIZE, MEMORY_POOL_PAGE_SIZE
} from "./config.js";
export type { PowProvider } from "./config.js";

export class Zenon {
    static _singleton: Zenon;
    defaultServerUrl: string = "ws://127.0.0.1:35998";
    static get chainID(): number {
        return getChainIdentifier();
    }
    static set chainID(chainId: number) {
        setChainIdentifier(chainId);
    }
    static networkID: number = DEFAULT_NET_ID;
    static get powBasePath(): string {
        return getPowBasePath();
    }
    static set powBasePath(basePath: string) {
        setPowBasePath(basePath);
    }
    static get powProvider(): PowProvider | undefined {
        return getPowProvider();
    }
    static set powProvider(provider: PowProvider | undefined) {
        setPowProvider(provider);
    }
    static powWorker?: PowWorker;

    client?: Client;

    ledger: LedgerApi;
    stats: StatsApi;
    embedded: EmbeddedApi;
    subscribe: SubscribeApi;

    public static getInstance(): Zenon {
        if (!Zenon._singleton) {
            Zenon._singleton = new Zenon();
        }
        return Zenon._singleton;
    }

    private constructor() {
        this.ledger = new LedgerApi();
        this.stats = new StatsApi();
        this.embedded = new EmbeddedApi();
        this.subscribe = new SubscribeApi();
    }

    private _setClient(client: Client) {
        this.ledger.setClient(client);
        this.stats.setClient(client);
        this.embedded.setClient(client);

        // set client for subscribe environment only when the client is a WS Connection
        if (client instanceof WsClient) {
            this.subscribe.setClient(client);
        }
    }

    /**
     * Connects to `serverUrl`, closing any previous connection first. On
     * failure the client is cleared, so no socket keeps retrying the node.
     */
    async initialize(serverUrl = this.defaultServerUrl, timeout = 30000, wsOptions?: WsClientOptions) {
        this.clearConnection();
        const client = newClient(serverUrl);
        this.client = client;

        // If it's a WebSocket client, initialize it
        if (client instanceof WsClient) {
            try {
                await client.initialize(serverUrl, timeout, wsOptions);
            } catch (err) {
                // A newer initialize() or clearConnection() may own this.client now.
                if (this.client === client) this.clearConnection();
                throw err;
            }
        }

        this._setClient(client);
    }

    public clearConnection() {
        if (this.client instanceof WsClient) {
            this.client.stop();
        }
        this.client = undefined;
    }

    async send(
        transaction: AccountBlockTemplate,
        currentKeyPair: KeyPair
    ): Promise<AccountBlockTemplate> {
        return send(
            Zenon.getInstance(),
            transaction,
            currentKeyPair
        );
    }

    /**
     * Prepare a block for publishing (autofill, PoW, hash, signature) without
     * publishing it. Use this when you need to control the connection lifecycle
     * around PoW, then call `ledger.publishRawTransaction` yourself.
     */
    async prepareBlock(
        transaction: AccountBlockTemplate,
        currentKeyPair: KeyPair
    ): Promise<AccountBlockTemplate> {
        return prepareBlock(
            Zenon.getInstance(),
            transaction,
            currentKeyPair
        );
    }

    /**
     * Prepare a block for an external signer: autofill it for `payer`, set
     * Plasma or generate PoW exactly as `prepareBlock` does, and hash it,
     * without signing. Sign the returned `hash` with the payer's key, then
     * call `attachAccountBlockSignature` and publish the result. For a
     * multisig payer, collect signatures with `signBlock` and attach them
     * with `attachMultisigAuth`.
     *
     * Unlike `prepareBlock`, `transaction` is not modified; the prepared
     * block is available as a copy from the returned handle's `block`, and
     * its `amount` is always a bigint.
     */
    async prepareUnsigned(
        transaction: AccountBlockTemplate,
        payer: AccountBlockPayerIdentity
    ): Promise<PreparedUnsignedAccountBlock> {
        return prepareUnsigned(
            Zenon.getInstance(),
            transaction,
            payer
        );
    }

    public static setNetworkID(networkId: number = DEFAULT_NET_ID): void {
    	this.networkID = networkId;
    }

    public static getNetworkID(): number {
    	return this.networkID;
    }

    public static setChainID(chainId: number = DEFAULT_CHAIN_ID): void {
    	this.chainID = chainId;
    }

    public static getChainIdentifier(): number {
    	return this.chainID;
    }

    public static setPowBasePath(basePath: string = DEFAULT_POW_BASE_PATH): void {
        // Ensure trailing slash
        if (!basePath.endsWith("/")) {
            basePath += "/";
        }

        // Ensure valid module specifier for browsers (must start with /, ./, or ../)
        // Skip if already valid or is a full URL
        if (!basePath.startsWith("/") &&
            !basePath.startsWith("./") &&
            !basePath.startsWith("../") &&
            !basePath.startsWith("http://") &&
            !basePath.startsWith("https://")) {
            basePath = "./" + basePath;
        }

        this.powBasePath = basePath;
    }

    public static getPowBasePath(): string {
        return this.powBasePath;
    }

    /**
     * Register a custom Proof-of-Work provider. When set, it is used instead of
     * the built-in WASM module during `send`/`prepareBlock`. Supply one backed
     * by a Web Worker to run PoW off the main thread, so the WebSocket
     * heartbeat and reconnect timers keep running during generation.
     */
    public static setPowProvider(provider: PowProvider): void {
        this.powProvider = provider;
    }

    public static getPowProvider(): PowProvider | undefined {
        return this.powProvider;
    }

    /**
     * Remove a previously registered PoW provider, restoring the built-in
     * WASM-based generator. Also stops the managed PoW worker, if one is
     * running.
     */
    public static clearPowProvider(): void {
        this.powProvider = undefined;
        this.stopPowWorker();
    }

    /**
     * Register the SDK's built-in Web Worker as the PoW provider. PoW then runs
     * off the main thread, keeping the WebSocket connection alive and the UI
     * responsive during generation. Browser-only.
     *
     * Uses the current PoW base path (see {@link setPowBasePath}) to locate
     * `pow.js` / `pow.wasm`, so call {@link setPowBasePath} first if needed. The
     * worker is created lazily on the first transaction that requires PoW.
     *
     * Pass `createWorker` where a blob: worker cannot import `pow.js`, such
     * as browser extension pages. See {@link PowWorkerOptions.createWorker}.
     *
     * @returns the managed {@link PowWorker} instance.
     */
    public static usePowWorker(options: Pick<PowWorkerOptions, "createWorker"> = {}): PowWorker {
        if (!isPowWorkerSupported()) {
            throw new Error("usePowWorker is only supported in browser environments with Web Worker support");
        }

        this.stopPowWorker();
        this.powWorker = new PowWorker({ basePath: this.getPowBasePath(), createWorker: options.createWorker });
        this.powProvider = this.powWorker.generate;
        return this.powWorker;
    }

    /**
     * Stop the managed PoW worker (if running) and clear it as the provider.
     */
    public static stopPowWorker(): void {
        if (this.powWorker) {
            // Only clear the provider if it still points at the worker we own.
            if (this.powProvider === this.powWorker.generate) {
                this.powProvider = undefined;
            }
            this.powWorker.terminate();
            this.powWorker = undefined;
        }
    }
}
