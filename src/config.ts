// SDK-wide constants and settings. This module imports nothing, so the
// API, client, model, PoW and utility layers read these values here
// instead of importing zenon.ts, which imports those layers.

/**
 * A pluggable Proof-of-Work provider.
 *
 * Receives the PoW data as a 64-character hex string and the required
 * difficulty, and resolves to the 8-byte nonce as a hex string. Register one
 * via {@link Zenon.setPowProvider} to run PoW off the main thread (e.g. in a
 * Web Worker), keeping the WebSocket heartbeat and reconnect timers alive
 * during generation.
 */
export type PowProvider = (hashHex: string, difficulty: number) => Promise<string>;

// Network
export const ZNN_SDK_VERSION: string = "0.0.10";
export const DEFAULT_NET_ID: number = 1;
export const DEFAULT_CHAIN_ID: number = 1;
export const DEFAULT_POW_BASE_PATH: string = "/";

// RPC
export const RPC_MAX_PAGE_SIZE: number = 1024;
export const MEMORY_POOL_PAGE_SIZE: number = 50;

// Settings. Zenon's static setters validate and write these.
let chainIdentifier: number = DEFAULT_CHAIN_ID;
let powBasePath: string = DEFAULT_POW_BASE_PATH;
let powProvider: PowProvider | undefined;

export function getChainIdentifier(): number {
    return chainIdentifier;
}

export function setChainIdentifier(chainId: number): void {
    chainIdentifier = chainId;
}

export function getPowBasePath(): string {
    return powBasePath;
}

export function setPowBasePath(basePath: string): void {
    powBasePath = basePath;
}

export function getPowProvider(): PowProvider | undefined {
    return powProvider;
}

export function setPowProvider(provider: PowProvider | undefined): void {
    powProvider = provider;
}
