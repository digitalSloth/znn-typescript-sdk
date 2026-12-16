/**
 * Proof of Work module for generating PoW nonces
 * Uses WebAssembly compiled from znn-pow-links-cpp
 */

import { isNode } from "../utilities/global.js";
import { Logger } from "../utilities/logger.js";
import { getPowBasePath } from "../config.js";
import { resolvePowUrls } from "./powWorker.js";

let powModule: any = null;
let initPromise: Promise<void> | null = null;

const logger = Logger.globalLogger();

// The WASM module divides by the difficulty, so 0 would trap it.
function validateDifficulty(difficulty: number): void {
    if (!Number.isSafeInteger(difficulty) || difficulty <= 0) {
        throw new Error(`Invalid difficulty: must be a positive integer, got ${difficulty}`);
    }
}

/**
 * Initialize the PoW WASM module.
 * Must be called before using generate() or benchmark().
 * In browser environments, call Zenon.setPowBasePath() first if needed.
 */
export async function init(): Promise<void> {
    if (powModule) {
        return; // Already initialized
    }

    if (initPromise) {
        return initPromise; // Initialization in progress
    }

    initPromise = (async () => {
        try {
            if (isNode()) {
                logger.info("[PoW Init] Node.js environment");

                // Import pow.js module using Node.js path resolution
                // @ts-ignore
                const { fileURLToPath, pathToFileURL } = await import(/* webpackIgnore: true */ /* @vite-ignore */ "node:url");
                // @ts-ignore
                const { dirname, join } = await import(/* webpackIgnore: true */ /* @vite-ignore */ "node:path");

                // dist/pow/pow.js and the CLI bundle dist/cli/cli.cjs both sit
                // two levels below lib/. The CLI build defines import.meta.url
                // from Node's __filename (webpack.cli.config.cjs), so these
                // names must not shadow __filename.
                const moduleFile = fileURLToPath(import.meta.url);
                const moduleDir = dirname(moduleFile);

                const powJsPath = join(moduleDir, "../../lib/pow.js");
                const powJsUrl = pathToFileURL(powJsPath);
                // tsx rewrites .js imports from .ts files to .ts, which
                // would point at a lib/pow.ts that does not exist. A URL
                // fragment stops the rewrite and Node ignores it.
                powJsUrl.hash = "#znn-pow-module";
                const powModuleImport = await import(
                    /* webpackIgnore: true */
                    /* @vite-ignore */
                    powJsUrl.href
                );
                const createPowModule = powModuleImport.default;

                // The glue loads pow.wasm from its own directory.
                powModule = await createPowModule();

            } else {
                logger.info("[PoW Init] Browser environment");

                const basePath = getPowBasePath() || "./";
                const { powJsUrl, powWasmUrl } = resolvePowUrls(basePath);

                logger.info(`[PoW Init] Loading from: ${powJsUrl}`);

                const powModuleImport = await import(
                    /* webpackIgnore: true */
                    /* @vite-ignore */
                    powJsUrl
                );
                const createPowModule = powModuleImport.default;

                // Create module with custom locateFile for WASM
                powModule = await createPowModule({
                    locateFile: (path: string) => {
                        if (path.endsWith(".wasm")) {
                            return powWasmUrl;
                        }
                        return path;
                    }
                });
            }

            logger.info("[PoW Init] Initialization complete");
        } catch (error) {
            initPromise = null; // Reset on error to allow retry
            const errorMsg = error instanceof Error ? error.message : String(error);
            throw new Error(`Failed to initialize PoW module: ${errorMsg}`);
        }
    })();

    return initPromise;
}

/**
 * Generate a PoW nonce for the given hash and difficulty
 *
 * @param hash - 32-byte hash as hex string or Uint8Array
 * @param difficulty - PoW difficulty level (higher = more computation)
 * @returns 8-byte nonce as hex string
 *
 * @example
 * ```typescript
 * await initPoW();
 * const hash = "a1b2c3d4..."; // 64 character hex string (32 bytes)
 * const nonce = await generatePoW(hash, 75000);
 * ```
 */
export async function generate(
    hash: string | Uint8Array,
    difficulty: number
): Promise<string> {
    if (!powModule) {
        await init();
    }

    // Convert Uint8Array to hex string if needed
    let hashHex: string;
    if (hash instanceof Uint8Array) {
        hashHex = Array.from(hash)
            .map(b => b.toString(16).padStart(2, "0"))
            .join("");
    } else {
        hashHex = hash.replace(/^0x/, ""); // Remove 0x prefix if present
    }

    // Validate input
    if (hashHex.length !== 64) {
        throw new Error(`Invalid hash length: expected 64 hex characters, got ${hashHex.length}`);
    }

    // The WASM module parses the hash with strtol, which turns non-hex input
    // into a different hash without an error.
    if (!/^[0-9a-fA-F]+$/.test(hashHex)) {
        throw new Error("Invalid hash: expected hex characters only");
    }

    validateDifficulty(difficulty);

    try {
        return powModule.generate(hashHex, difficulty);
    } catch (error) {
        throw new Error(`PoW generation failed: ${error}`);
    }
}

/**
 * Benchmark the PoW implementation with a random hash
 * Useful for testing performance
 *
 * @param difficulty - PoW difficulty level
 * @returns 8-byte nonce as hex string
 *
 * @example
 * ```typescript
 * await initPoW();
 * const start = Date.now();
 * await benchmarkPoW(75000);
 * console.log(`PoW took ${Date.now() - start}ms`);
 * ```
 */
export async function benchmark(difficulty: number): Promise<string> {
    if (!powModule) {
        await init();
    }

    validateDifficulty(difficulty);

    try {
        return powModule.benchmark(difficulty);
    } catch (error) {
        throw new Error(`PoW benchmark failed: ${error}`);
    }
}

/**
 * Check if the PoW module has been initialized
 */
export function isInitialized(): boolean {
    return powModule !== null;
}

// Re-export for convenience
export { init as initPoW };
