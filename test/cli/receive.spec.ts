import { expect } from "chai";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { Transactions as TransactionsType } from "../../cli/transactions/transactions.js";
import { AccountBlockTemplate } from "../../src/model/nom/accountBlock.js";
import { Address, EMPTY_ADDRESS, Hash, QSR_ZTS, TokenStandard, ZNN_ZTS } from "../../src/model/primitives/index.js";
import { extractNumberDecimals } from "../../src/utilities/amounts.js";

const A = "a".repeat(64);
const B = "b".repeat(64);
const REFUSED = "not enough plasma for account-block";

describe("CLI receive commands", () => {
    // Runs the actual CLI source against an account kept in memory, so no
    // wallet, key or node is touched.
    const source = readFileSync(new URL("../../cli/transactions/transactions.ts", import.meta.url), "utf8");
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
    }).outputText;

    let Transactions: typeof TransactionsType;
    let waiting: string[]; // hashes the node lists as unreceived
    let received: string[]; // hashes received, in order
    let refuseOnce: Set<string>; // hashes the node refuses the first time
    let failNextLookup: boolean;
    let building: boolean;
    let warnings: string[];
    let connectionsCleared: number;
    let notify: (data: Array<{ hash: string }>) => void;
    let poll: (() => void) | undefined; // the interval callback, undefined when none is set
    let interrupt: (() => void) | undefined; // the SIGINT handler

    const turn = () => new Promise((resolve) => setTimeout(resolve, 1));
    const until = async (condition: () => boolean) => {
        for (let i = 0; i < 500 && !condition(); i++) await turn();
    };

    beforeEach(() => {
        waiting = [];
        received = [];
        refuseOnce = new Set();
        failNextLookup = false;
        building = false;
        warnings = [];
        connectionsCleared = 0;
        poll = undefined;
        interrupt = undefined;

        const keyPair = { getAddress: () => EMPTY_ADDRESS };
        const zenon = {
            initialize: async () => undefined,
            clearConnection: () => { connectionsCleared++; },
            subscribe: {
                toUnreceivedAccountBlocksByAddress: async () => ({
                    onNotification: (callback: typeof notify) => { notify = callback; }
                })
            },
            ledger: {
                getUnreceivedBlocksByAddress: async () => {
                    await turn();
                    if (failNextLookup) {
                        failNextLookup = false;
                        throw new Error("socket not ready");
                    }
                    const list = waiting.map((hash) => ({ hash: Hash.parse(hash), amount: 1n, tokenStandard: ZNN_ZTS }));
                    return { count: list.length, list };
                }
            },
            // Like the node, refuses a block built on the same frontier as another.
            send: async (block: AccountBlockTemplate) => {
                if (building) throw new Error("account-block prevHeight is cemented but has different hash");
                building = true;
                try {
                    await turn();
                    const hash = block.fromBlockHash.toString();
                    if (refuseOnce.delete(hash)) throw new Error(REFUSED);
                    waiting = waiting.filter((other) => other !== hash);
                    received.push(hash);
                    return block;
                } finally {
                    building = false;
                }
            }
        };
        const imports: Record<string, unknown> = {
            "../../src/zenon": { Zenon: { getInstance: () => zenon } },
            "../../src/model/primitives": { Address, TokenStandard, Hash, ZNN_ZTS, QSR_ZTS },
            "../../src/model/nom/accountBlock": { AccountBlockTemplate },
            "../../src/utilities/amounts": { extractNumberDecimals },
            "../wallet/manager": { Manager: { walletExists: () => true, dumpMnemonic: async () => "" } },
            "../../src/wallet": { KeyStore: { fromMnemonic: () => ({ getKeyPair: () => keyPair }) } },
            "../../src/utilities/logger": {
                Logger: { globalLogger: () => ({ info: () => {}, warn: (message: string) => warnings.push(message) }) }
            }
        };
        const exported: { Transactions?: typeof TransactionsType } = {};
        runInNewContext(compiled, {
            exports: exported,
            Error,
            process: { on: (_event: string, handler: () => void) => { interrupt = handler; } },
            setInterval: (callback: () => void) => {
                poll = callback;
                return 1;
            },
            clearInterval: () => { poll = undefined; },
            require: (specifier: string) => {
                if (!Object.prototype.hasOwnProperty.call(imports, specifier)) {
                    throw new Error(`Unexpected CLI import: ${specifier}`);
                }
                return imports[specifier];
            }
        }, { filename: "cli/transactions/transactions.ts" });
        Transactions = exported.Transactions!;
    });

    // A failed test must not leave the command waiting for Ctrl+C.
    afterEach(() => interrupt?.());

    describe("autoReceive", () => {
        let finished: Promise<void>;
        const listen = async () => {
            finished = Transactions.autoReceive("stub-wallet", "", "", 0);
            await until(() => interrupt !== undefined);
        };
        // Adds blocks to the node's list and sends the notification for them.
        const arrive = (...hashes: string[]) => {
            waiting.push(...hashes);
            notify(hashes.map((hash) => ({ hash })));
        };

        it("receives every block that one notification lists", async () => {
            await listen();
            arrive(A, B);
            await until(() => received.length === 2);

            expect(received).to.deep.equal([A, B]);
        });

        it("receives the blocks of two notifications one after another", async () => {
            await listen();
            arrive(A);
            arrive(B);
            await until(() => received.length === 2);

            expect(received).to.deep.equal([A, B]);
            expect(warnings).to.deep.equal([]);
        });

        it("goes on after a refused block and tries it again later", async () => {
            refuseOnce.add(A);
            await listen();
            arrive(A, B);
            await until(() => received.length === 1);

            expect(received).to.deep.equal([B]);
            expect(warnings).to.deep.equal([`✗ Could not receive ${A}, trying again later: ${REFUSED}`]);

            poll!();
            await until(() => received.length === 2);
            expect(received).to.deep.equal([B, A]);
        });

        it("receives blocks that arrive without a notification", async () => {
            await listen();
            waiting.push(A);
            poll!();
            await until(() => received.length === 1);

            expect(received).to.deep.equal([A]);
        });

        it("receives what was waiting before it started", async () => {
            waiting.push(A);
            await listen();
            await until(() => received.length === 1);

            expect(received).to.deep.equal([A]);
        });

        it("keeps running when it cannot reach the node", async () => {
            failNextLookup = true;
            await listen();
            await until(() => warnings.length === 1);
            expect(warnings).to.deep.equal(["✗ Could not check for transactions, trying again later: socket not ready"]);

            arrive(A);
            await until(() => received.length === 1);
            expect(received).to.deep.equal([A]);
        });

        it("stops on Ctrl+C", async () => {
            await listen();
            interrupt!();
            await finished;

            expect(poll).to.equal(undefined);
            expect(connectionsCleared).to.equal(1);
        });
    });

    describe("receiveAll", () => {
        const receiveAll = () => Transactions.receiveAll("stub-wallet", "", "", 0);

        it("receives everything that is waiting", async () => {
            waiting = [A, B];
            await receiveAll();

            expect(received).to.deep.equal([A, B]);
            expect(connectionsCleared).to.equal(1);
        });

        it("stops at the first block that fails", async () => {
            waiting = [A, B];
            refuseOnce.add(A);
            const error = await receiveAll().then(() => undefined, (err: Error) => err);

            expect(error?.message).to.equal(`Receive failed: ${REFUSED}`);
            expect(received).to.deep.equal([]);
            expect(connectionsCleared).to.equal(1);
        });
    });
});
