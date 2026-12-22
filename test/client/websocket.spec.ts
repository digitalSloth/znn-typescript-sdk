import { expect } from "chai";
import { WebsocketStatus, WsClient } from "../../src/client/websocket.js";
import { ZnnClientException } from "../../src/client/errors.js";
import { deadNode, liveNode, reply, rpcNode } from "./test-nodes.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const FAST_RETRY = { reconnect_interval: 50 };

async function rejection(promise: Promise<unknown>): Promise<Error> {
    try {
        await promise;
    } catch (err) {
        return err as Error;
    }
    throw new Error("expected the promise to reject");
}
describe("WsClient", () => {
    it("should create subscription streams and dispatch notifications", () => {
        const client = new WsClient("ws://localhost");
        const stream = client.newSubscription("sub-1");
        let payload: any[] | null = null;

        stream.onNotification((data) => {
            payload = data;
        });

        client.subscriptions.handleGlobalNotification({
            subscription: "sub-1",
            result: ["update", 1]
        });

        expect(payload).to.deep.equal(["update", 1]);
    });

    it("should throw when sending without a connection", async () => {
        const client = new WsClient("ws://localhost");
        let error: Error | null = null;

        try {
            await client.sendRequest("ledger.getFrontierMomentum", []);
        } catch (err) {
            error = err as Error;
        }

        expect(error).to.exist;
        expect(error!.message).to.equal("No connection to the Zenon node (code=NETWORK_ERROR)");
    });

    it("should forward calls to the websocket client", async () => {
        const client = new WsClient("ws://localhost");
        const calls: Array<{ method: string; params?: any[] }> = [];

        (client as any)._wsRpc2Client = {
            call: async (method: string, params?: any[]) => {
                calls.push({ method, params });
                return "ok";
            }
        };

        const result = await client.sendRequest("ledger.getFrontierMomentum", [1]);

        expect(result).to.equal("ok");
        expect(calls).to.deep.equal([{ method: "ledger.getFrontierMomentum", params: [1] }]);
    });

    it("should wrap websocket errors in ZnnClientException", async () => {
        const client = new WsClient("ws://localhost");
        (client as any)._wsRpc2Client = {
            call: async () => {
                throw { code: 500, message: "Server error", data: { info: "boom" } };
            }
        };

        let error: ZnnClientException | null = null;
        try {
            await client.sendRequest("ledger.getFrontierMomentum", []);
        } catch (err) {
            error = err as ZnnClientException;
        }

        expect(error).to.be.instanceOf(ZnnClientException);
        expect(error!.code).to.equal(500);
        expect(error!.method).to.equal("ledger.getFrontierMomentum");
        expect(error!.data).to.deep.equal({ info: "boom" });
        // The node replied, so the outcome is known.
        expect(error!.outcomeUnknown).to.equal(false);
    });

    it("should clear subscriptions and stop without a websocket client", () => {
        const client = new WsClient("ws://localhost");
        const stream = client.newSubscription("sub-1");
        stream.onNotification(() => undefined);

        client.stop();

        expect(client.subscriptions.callbacks.size).to.equal(0);
    });

    it("should restart when running and closed", async () => {
        const client = new WsClient("ws://localhost");
        let restarted = false;

        (client as any)._websocketIntendedState = 2;
        (client as any)._wsRpc2Client = { ready: false };
        (client as any).initialize = async () => {
            restarted = true;
        };

        await client.restart();

        expect(restarted).to.equal(true);
    });

    it("should not restart when not running", async () => {
        const client = new WsClient("ws://localhost");
        let restarted = false;

        (client as any)._websocketIntendedState = 0;
        (client as any).initialize = async () => {
            restarted = true;
        };

        await client.restart();

        expect(restarted).to.equal(false);
    });

    describe("connection lifecycle", () => {
        it("stops retrying an unreachable node once the connect times out", async () => {
            const node = await deadNode();
            const client = new WsClient(node.url);

            const err = await rejection(client.initialize(node.url, 300, FAST_RETRY));
            const attempts = node.connections();
            await wait(300);

            expect(attempts).to.be.greaterThan(1);
            expect(node.connections()).to.equal(attempts);
            expect(err).to.be.instanceOf(Error);
            expect(err.message).to.equal("Timeout after 0.3 seconds");
            expect(client.status()).to.equal(WebsocketStatus.Stopped);
            await node.close();
        });

        it("rejects a pending connect on stop() and stops retrying", async () => {
            const node = await deadNode();
            const client = new WsClient(node.url);

            const pending = rejection(client.initialize(node.url, 5000, FAST_RETRY));
            await wait(200);
            client.stop();
            const err = await pending;
            const attempts = node.connections();
            await wait(300);

            expect(err.message).to.equal("Connection stopped");
            expect(node.connections()).to.equal(attempts);
            await node.close();
        });

        it("stops retrying the old node when initialize() targets a new one", async () => {
            const dead = await deadNode();
            const live = await liveNode();
            const client = new WsClient(dead.url);

            const first = rejection(client.initialize(dead.url, 5000, FAST_RETRY));
            await wait(200);
            await client.initialize(live.url, 1000, FAST_RETRY);
            const attempts = dead.connections();
            await wait(300);

            expect((await first).message).to.equal("Connection replaced by a new initialize()");
            expect(dead.connections()).to.equal(attempts);
            expect(client.status()).to.equal(WebsocketStatus.Running);
            client.stop();
            await dead.close();
            await live.close();
        });

        it("stops reconnecting to a node that went down on stop()", async () => {
            const node = await liveNode(1);
            const client = new WsClient(node.url);
            const closes: number[] = [];
            client.onClose((code) => closes.push(code));

            await client.initialize(node.url, 1000, FAST_RETRY);
            node.dropAll();
            await wait(300);
            client.stop();
            const attempts = node.connections();
            await wait(300);

            expect(attempts).to.be.greaterThan(2);
            expect(closes[0]).to.equal(1006);
            expect(node.connections()).to.equal(attempts);
            await node.close();
        });

        it("reports Running once open and Stopped after stop()", async () => {
            const node = await liveNode();
            const client = new WsClient(node.url);
            expect(client.status()).to.equal(WebsocketStatus.Uninitialized);

            const connecting = client.initialize(node.url, 1000);
            expect(client.status()).to.equal(WebsocketStatus.Connecting);
            await connecting;
            expect(client.status()).to.equal(WebsocketStatus.Running);
            client.stop();
            expect(client.status()).to.equal(WebsocketStatus.Stopped);
            await node.close();
        });

        it("does not report the close that stop() causes", async () => {
            const node = await liveNode();
            const client = new WsClient(node.url);
            let closes = 0;
            client.onClose(() => closes++);

            await client.initialize(node.url, 1000);
            client.stop();
            await wait(100);

            expect(closes).to.equal(0);
            await node.close();
        });

        it("stops calling a removed close listener", async () => {
            const node = await liveNode();
            const client = new WsClient(node.url);
            let closes = 0;
            const remove = client.onClose(() => closes++);

            await client.initialize(node.url, 1000, { reconnect: false });
            remove();
            node.dropAll();
            await wait(100);

            expect(closes).to.equal(0);
            client.stop();
            await node.close();
        });

        it("throws on requests after stop()", async () => {
            const node = await liveNode();
            const client = new WsClient(node.url);
            await client.initialize(node.url, 1000);
            client.stop();

            const err = await rejection(client.sendRequest("ledger.getFrontierMomentum", []));

            expect(err.message).to.equal("No connection to the Zenon node (code=NETWORK_ERROR)");
            await node.close();
        });
    });

    describe("in-flight requests", () => {
        it("resolves with the node's reply", async () => {
            const node = await rpcNode((request, socket) => reply(socket, request, { height: 7 }));
            const client = new WsClient(node.url);
            await client.initialize(node.url, 1000, FAST_RETRY);

            expect(await client.sendRequest("ledger.getFrontierMomentum", [])).to.deep.equal({ height: 7 });
            client.stop();
            await node.close();
        });

        it("rejects a request when the connection drops before the reply", async () => {
            const node = await rpcNode((_request, socket) => socket.terminate());
            const client = new WsClient(node.url);
            await client.initialize(node.url, 1000, FAST_RETRY);

            const err = await rejection(client.sendRequest("ledger.publishRawTransaction", [{}]));

            expect(err).to.be.instanceOf(ZnnClientException);
            expect(err.message).to.equal("Connection closed before the node replied (code 1006)");
            expect((err as ZnnClientException).method).to.equal("ledger.publishRawTransaction");
            expect((err as ZnnClientException).outcomeUnknown).to.equal(true);
            client.stop();
            await node.close();
        });

        it("rejects a request still waiting for a reply on stop()", async () => {
            const node = await rpcNode(() => undefined);
            const client = new WsClient(node.url);
            await client.initialize(node.url, 1000, FAST_RETRY);

            const pending = rejection(client.sendRequest("ledger.getFrontierMomentum", []));
            await wait(50);
            client.stop();
            const err = await pending;

            expect(err).to.be.instanceOf(ZnnClientException);
            expect(err.message).to.equal("Connection stopped");
            expect((err as ZnnClientException).outcomeUnknown).to.equal(true);
            await node.close();
        });

        it("rejects a request still waiting for a reply when initialize() replaces the connection", async () => {
            const silent = await rpcNode(() => undefined);
            const next = await liveNode();
            const client = new WsClient(silent.url);
            await client.initialize(silent.url, 1000, FAST_RETRY);

            const pending = rejection(client.sendRequest("ledger.getFrontierMomentum", []));
            await wait(50);
            await client.initialize(next.url, 1000, FAST_RETRY);
            const err = await pending;

            expect(err).to.be.instanceOf(ZnnClientException);
            expect(err.message).to.equal("Connection replaced by a new initialize()");
            expect((err as ZnnClientException).outcomeUnknown).to.equal(true);
            client.stop();
            await silent.close();
            await next.close();
        });

        it("rejects a request the node does not answer within request_timeout", async () => {
            const node = await rpcNode(() => undefined);
            const client = new WsClient(node.url);
            await client.initialize(node.url, 1000, { ...FAST_RETRY, request_timeout: 200 });

            const started = Date.now();
            const err = await rejection(client.sendRequest("ledger.getFrontierMomentum", []));

            expect(err).to.be.instanceOf(ZnnClientException);
            expect(err.message).to.equal("Request timed out after 0.2 seconds");
            expect((err as ZnnClientException).code).to.equal(-1); // the same code as an HTTP timeout
            expect((err as ZnnClientException).outcomeUnknown).to.equal(true);
            expect(Date.now() - started).to.be.at.least(190);
            expect(client.status()).to.equal(WebsocketStatus.Running);
            client.stop();
            await node.close();
        });

        it("keeps answering later requests after one times out", async () => {
            const node = await rpcNode((request, socket) => {
                const delay = request.method === "slow" ? 300 : 0;
                setTimeout(() => reply(socket, request, request.method), delay);
            });
            const client = new WsClient(node.url);
            await client.initialize(node.url, 1000, { ...FAST_RETRY, request_timeout: 100 });

            const err = await rejection(client.sendRequest("slow", []));
            const result = await client.sendRequest("fast", []);
            await wait(300);

            expect(err.message).to.equal("Request timed out after 0.1 seconds");
            expect(result).to.equal("fast");
            client.stop();
            await node.close();
        });

        describe("after restart()", () => {
            // The first request drops the connection; reconnect is off, so the
            // client stays Running with a closed socket until restart().
            async function droppedClient(options: object) {
                const node = await rpcNode((request, socket) => {
                    if (request.method === "drop") socket.terminate();
                });
                const client = new WsClient(node.url);
                await client.initialize(node.url, 1000, { reconnect: false, ...options });
                await rejection(client.sendRequest("drop", []));
                return { node, client };
            }

            // Fails fast instead of waiting out the 30 s default.
            const settled = (promise: Promise<unknown>) =>
                Promise.race([rejection(promise), wait(1000).then(() => new Error("still waiting after 1 s"))]);

            // Cleans up in finally, so a failed assertion cannot leave an
            // open socket that keeps the test run alive.
            it("keeps the request_timeout from initialize()", async () => {
                const { node, client } = await droppedClient({ request_timeout: 150 });
                try {
                    await client.restart();
                    const err = await settled(client.sendRequest("ledger.getFrontierMomentum", []));

                    expect(err.message).to.equal("Request timed out after 0.15 seconds");
                    expect(client.status()).to.equal(WebsocketStatus.Running);
                } finally {
                    client.stop();
                    await node.close();
                }
            });

            it("uses the options passed to restart() instead", async () => {
                const { node, client } = await droppedClient({ request_timeout: 150 });
                try {
                    await client.restart({ request_timeout: 100 });
                    const err = await settled(client.sendRequest("ledger.getFrontierMomentum", []));

                    expect(err.message).to.equal("Request timed out after 0.1 seconds");
                } finally {
                    client.stop();
                    await node.close();
                }
            });
        });

        it("waits without a limit when request_timeout is 0", async () => {
            const node = await rpcNode((request, socket) => {
                setTimeout(() => reply(socket, request, "late"), 300);
            });
            const client = new WsClient(node.url);
            await client.initialize(node.url, 1000, { ...FAST_RETRY, request_timeout: 0 });

            expect(await client.sendRequest("ledger.getFrontierMomentum", [])).to.equal("late");
            client.stop();
            await node.close();
        });

        for (const request_timeout of [Infinity, 2 ** 31, 1500.5]) {
            it(`does not time out at once when request_timeout is ${request_timeout}`, async () => {
                const node = await rpcNode((request, socket) => {
                    setTimeout(() => reply(socket, request, "late"), 50);
                });
                const client = new WsClient(node.url);
                try {
                    await client.initialize(node.url, 1000, { ...FAST_RETRY, request_timeout });
                    expect(await client.sendRequest("ledger.getFrontierMomentum", [])).to.equal("late");
                } finally {
                    client.stop();
                    await node.close();
                }
            });
        }
    });
});
