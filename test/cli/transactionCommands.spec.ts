import { expect } from "chai";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { Command } from "commander";

const requireFromTest = createRequire(import.meta.url);

describe("CLI tx commands", () => {
    // Load the real command definitions with stubbed wallet storage and
    // transactions, so no wallet file, key or node is touched.
    const source = readFileSync(new URL("../../cli/transactionCommands.ts", import.meta.url), "utf8");
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
    }).outputText;

    let walletPath: string | undefined;
    let calls: Array<{ method: string; walletPath: string | undefined }>;
    let createTransactionCommands: () => Command;

    beforeEach(() => {
        walletPath = undefined;
        calls = [];
        const record = (method: string) => async () => {
            calls.push({ method, walletPath });
        };
        const imports: Record<string, unknown> = {
            commander: requireFromTest("commander"),
            "./transactions/transactions": {
                Transactions: {
                    send: record("send"),
                    receive: record("receive"),
                    receiveAll: record("receiveAll"),
                    autoReceive: record("autoReceive")
                }
            },
            "./wallet/manager": {
                Manager: {
                    setWalletPath: (path?: string) => {
                        walletPath = path;
                    }
                }
            },
            "../src/utilities/logger": { Logger: { globalLogger: () => ({ warn: () => {}, info: () => {} }) } }
        };
        const exported: { createTransactionCommands?: () => Command } = {};
        runInNewContext(compiled, {
            exports: exported,
            // A command that fails calls process.exit(1). The real one would
            // stop mocha before the failed test is reported.
            process: {
                exit: (code: number) => {
                    throw new Error(`process.exit(${code})`);
                }
            },
            require: (specifier: string) => {
                if (!Object.prototype.hasOwnProperty.call(imports, specifier)) {
                    throw new Error(`Unexpected CLI import: ${specifier}`);
                }
                return imports[specifier];
            }
        }, { filename: "cli/transactionCommands.ts" });
        createTransactionCommands = exported.createTransactionCommands!;
    });

    const run = (args: string[]) => {
        const tx = createTransactionCommands();
        // Commander calls process.exit too, for example on an unknown option,
        // unless exitOverride makes it throw.
        for (const command of [tx, ...tx.commands]) command.exitOverride();
        return tx.parseAsync(args, { from: "user" });
    };

    const WALLET = ["-w", "z1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsggv2f", "-p", "stub"];
    const commands: Array<[string, string[]]> = [
        ["send", ["send", "z1qxemdeddedxplasmaxxxxxxxxxxxxxxxxsctrp", "1", "znn", ...WALLET]],
        ["receive", ["receive", "ab".repeat(32), ...WALLET]],
        ["receiveAll", ["receiveAll", ...WALLET]],
        ["autoReceive", ["autoReceive", ...WALLET]]
    ];

    for (const [method, args] of commands) {
        it(`tx ${method} uses --wallet-path before it reads the wallet`, async () => {
            await run([...args, "--wallet-path", "/custom/wallets"]);

            expect(calls).to.deep.equal([{ method, walletPath: "/custom/wallets" }]);
        });

        it(`tx ${method} keeps the default wallet directory without --wallet-path`, async () => {
            await run(args);

            expect(calls).to.deep.equal([{ method, walletPath: undefined }]);
        });
    }
});
