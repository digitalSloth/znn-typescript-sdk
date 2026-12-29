import { expect } from "chai";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { HttpClient } from "../../src/client/http.js";
import { ZnnClientException } from "../../src/client/errors.js";
import { Zenon } from "../../src/zenon.js";

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void;

/** A local HTTP "node" that hands every request, body read, to `handler`. */
async function httpNode(handler: Handler) {
    let received = 0;
    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => (body += chunk));
        req.on("end", () => {
            received++;
            handler(req, res, body);
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return {
        url: `http://127.0.0.1:${port}`,
        received: () => received,
        close: () => {
            server.closeAllConnections();
            return new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

function reply(res: http.ServerResponse, body: string, payload: object): void {
    const { id } = JSON.parse(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, ...payload }));
}

async function rejection(promise: Promise<unknown>): Promise<ZnnClientException> {
    try {
        await promise;
    } catch (err) {
        return err as ZnnClientException;
    }
    throw new Error("expected the promise to reject");
}

describe("HttpClient", () => {
    describe("against a local HTTP node", () => {
        it("POSTs a JSON-RPC 2.0 request with the method and params", async () => {
            const seen: Array<{ method?: string; contentType?: string; body: any }> = [];
            const node = await httpNode((req, res, body) => {
                seen.push({ method: req.method, contentType: req.headers["content-type"], body: JSON.parse(body) });
                reply(res, body, { result: "ok" });
            });
            try {
                const client = new HttpClient(node.url);
                expect(await client.sendRequest("ledger.getFrontierMomentum", [1, 2])).to.equal("ok");
                await client.sendRequest("stats.syncInfo");

                expect(seen.map((s) => s.method)).to.deep.equal(["POST", "POST"]);
                expect(seen[0].contentType).to.equal("application/json");
                expect(seen[0].body).to.include({ jsonrpc: "2.0", method: "ledger.getFrontierMomentum" });
                expect(seen[0].body.params).to.deep.equal([1, 2]);
                expect(seen[1].body.params).to.deep.equal([]);
                expect(seen[1].body.id).to.not.equal(seen[0].body.id);
            } finally {
                await node.close();
            }
        });

        it("resolves with a null result", async () => {
            const node = await httpNode((_req, res, body) => reply(res, body, { result: null }));
            try {
                expect(await new HttpClient(node.url).sendRequest("ledger.getAccountBlockByHash", ["00"])).to.equal(null);
            } finally {
                await node.close();
            }
        });

        it("resolves with the node's reply", async () => {
            const node = await httpNode((_req, res, body) => reply(res, body, { result: { height: 7 } }));
            try {
                const client = new HttpClient(node.url);
                expect(await client.sendRequest("ledger.getFrontierMomentum", [])).to.deep.equal({ height: 7 });
            } finally {
                await node.close();
            }
        });

        it("rejects a request the node does not answer within request_timeout", async () => {
            const node = await httpNode(() => undefined);
            try {
                const client = new HttpClient(node.url, { request_timeout: 200 });
                const started = Date.now();
                const err = await rejection(client.sendRequest("ledger.publishRawTransaction", [{}]));

                expect(err).to.be.instanceOf(ZnnClientException);
                expect(err.message).to.equal("Request timed out after 0.2 seconds");
                expect(err.code).to.equal(-1); // the same code as a WebSocket timeout
                expect(err.outcomeUnknown).to.equal(true);
                expect(err.method).to.equal("ledger.publishRawTransaction");
                expect(Date.now() - started).to.be.within(190, 1500);
                expect(node.received()).to.equal(1);
            } finally {
                await node.close();
            }
        });

        it("rejects a JSON response that is not JSON-RPC without waiting for request_timeout", async () => {
            const node = await httpNode((_req, res) => {
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ status: "ok" }));
            });
            try {
                const client = new HttpClient(node.url, { request_timeout: 5000 });
                const started = Date.now();
                const err = await rejection(client.sendRequest("ledger.getFrontierMomentum", []));

                expect(err).to.be.instanceOf(ZnnClientException);
                expect(err.message).to.equal("Bad response format");
                expect(err.code).to.equal(7979);
                expect(err.outcomeUnknown).to.equal(true);
                expect(Date.now() - started).to.be.below(1000);
            } finally {
                await node.close();
            }
        });

        it("sets outcomeUnknown when the connection drops after the node read the request", async () => {
            const node = await httpNode((req) => req.socket.destroy());
            try {
                const err = await rejection(new HttpClient(node.url).sendRequest("ledger.publishRawTransaction", [{}]));

                expect(err).to.be.instanceOf(ZnnClientException);
                expect(err.outcomeUnknown).to.equal(true);
                expect(node.received()).to.equal(1);
            } finally {
                await node.close();
            }
        });

        it("leaves nothing behind that rejects later when a request fails", async () => {
            const node = await httpNode((req) => req.socket.destroy());
            const unhandled: unknown[] = [];
            const onUnhandled = (reason: unknown) => unhandled.push(reason);
            process.on("unhandledRejection", onUnhandled);
            try {
                const client = new HttpClient(node.url, { request_timeout: 100 });
                await rejection(client.sendRequest("ledger.getFrontierMomentum", []));
                await new Promise((resolve) => setTimeout(resolve, 250));

                expect(unhandled).to.deep.equal([]);
            } finally {
                process.off("unhandledRejection", onUnhandled);
                await node.close();
            }
        });

        it("sets outcomeUnknown for a response that is not JSON, such as a proxy's 502 page", async () => {
            const node = await httpNode((_req, res) => {
                res.writeHead(502, { "content-type": "text/html" });
                res.end("<h1>Bad gateway</h1>");
            });
            try {
                const err = await rejection(new HttpClient(node.url).sendRequest("ledger.publishRawTransaction", [{}]));

                expect(err.code).to.equal(7979);
                expect(err.outcomeUnknown).to.equal(true);
            } finally {
                await node.close();
            }
        });

        for (const error of ["Gateway Timeout", { code: 504, message: "upstream timeout" }]) {
            it(`sets outcomeUnknown for a gateway's JSON error body: ${JSON.stringify(error)}`, async () => {
                const node = await httpNode((_req, res) => {
                    res.writeHead(504, { "content-type": "application/json" });
                    res.end(JSON.stringify({ error }));
                });
                try {
                    const err = await rejection(new HttpClient(node.url).sendRequest("ledger.publishRawTransaction", [{}]));

                    expect(err.message).to.equal("Bad response format");
                    expect(err.code).to.equal(7979);
                    expect(err.outcomeUnknown).to.equal(true);
                } finally {
                    await node.close();
                }
            });
        }

        it("sets outcomeUnknown for a reply that carries another request's id", async () => {
            const node = await httpNode((_req, res, body) => reply(res, body, { id: 999, result: null }));
            try {
                const err = await rejection(new HttpClient(node.url).sendRequest("ledger.publishRawTransaction", [{}]));

                expect(err.code).to.equal(7979);
                expect(err.outcomeUnknown).to.equal(true);
            } finally {
                await node.close();
            }
        });

        it("rejects with the node's error even on a non-2xx status", async () => {
            const node = await httpNode((_req, res, body) => {
                const { id } = JSON.parse(body);
                res.writeHead(500, { "content-type": "application/json" });
                res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: "internal error" } }));
            });
            try {
                const err = await rejection(new HttpClient(node.url).sendRequest("ledger.getFrontierMomentum", []));

                expect(err.code).to.equal(-32603);
                expect(err.message).to.equal("internal error");
                expect(err.outcomeUnknown).to.equal(false);
            } finally {
                await node.close();
            }
        });

        it("leaves outcomeUnknown false when the node replies with an error", async () => {
            const node = await httpNode((_req, res, body) =>
                reply(res, body, { error: { code: -32000, message: "invalid block", data: { reason: "nonce" } } }));
            try {
                const err = await rejection(new HttpClient(node.url).sendRequest("ledger.publishRawTransaction", [{}]));

                expect(err).to.be.instanceOf(ZnnClientException);
                expect(err.code).to.equal(-32000);
                expect(err.message).to.equal("invalid block");
                expect(err.method).to.equal("ledger.publishRawTransaction");
                expect(err.data).to.deep.equal({ reason: "nonce" });
                expect(err.outcomeUnknown).to.equal(false);
            } finally {
                await node.close();
            }
        });

        it("leaves outcomeUnknown false when the connection is refused", async () => {
            const node = await httpNode(() => undefined);
            await node.close();

            const err = await rejection(new HttpClient(node.url).sendRequest("ledger.publishRawTransaction", [{}]));

            expect(err).to.be.instanceOf(ZnnClientException);
            expect(err.outcomeUnknown).to.equal(false);
        });

        it("waits without a limit when request_timeout is 0", async () => {
            const node = await httpNode((_req, res, body) => {
                setTimeout(() => reply(res, body, { result: "late" }), 300);
            });
            try {
                const client = new HttpClient(node.url, { request_timeout: 0 });
                expect(await client.sendRequest("ledger.getFrontierMomentum", [])).to.equal("late");
            } finally {
                await node.close();
            }
        });

        it("takes request_timeout from Zenon.initialize for an HTTP URL", async () => {
            const node = await httpNode(() => undefined);
            const zenon = Zenon.getInstance();
            try {
                await zenon.initialize(node.url, 1000, { request_timeout: 150 });
                const err = await rejection(zenon.client!.sendRequest("ledger.getFrontierMomentum", []));

                expect(err.message).to.equal("Request timed out after 0.15 seconds");
                expect(err.outcomeUnknown).to.equal(true);
            } finally {
                zenon.clearConnection();
                await node.close();
            }
        });
    });
});
