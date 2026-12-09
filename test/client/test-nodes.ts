import net from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

/** A TCP server that drops every connection: an unreachable node to the client. */
export async function deadNode() {
    let connections = 0;
    const server = net.createServer((socket) => {
        connections++;
        socket.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;
    return {
        url: `ws://127.0.0.1:${port}`,
        connections: () => connections,
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

/**
 * A websocket server that keeps the first `keep` connections open and drops
 * every later one right after the handshake.
 */
export async function liveNode(keep = Infinity) {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((resolve) => server.once("listening", resolve));
    let connections = 0;
    server.on("connection", (socket) => {
        connections++;
        if (connections > keep) socket.terminate();
    });
    const { port } = server.address() as net.AddressInfo;
    return {
        url: `ws://127.0.0.1:${port}`,
        connections: () => connections,
        dropAll: () => server.clients.forEach((socket) => socket.terminate()),
        close: () => {
            server.clients.forEach((socket) => socket.terminate());
            return new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

export interface RpcRequest {
    id: number;
    method: string;
    params?: unknown[];
}

/**
 * A websocket server that hands every JSON-RPC request to `onRequest`,
 * which decides whether to reply, stay silent or drop the connection.
 */
export async function rpcNode(onRequest: (request: RpcRequest, socket: WebSocket) => void) {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((resolve) => server.once("listening", resolve));
    server.on("connection", (socket) => {
        socket.on("message", (data) => onRequest(JSON.parse(data.toString()), socket));
    });
    const { port } = server.address() as net.AddressInfo;
    return {
        url: `ws://127.0.0.1:${port}`,
        close: () => {
            server.clients.forEach((socket) => socket.terminate());
            return new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

/** Sends a JSON-RPC result for `request` on `socket`. */
export function reply(socket: WebSocket, request: RpcRequest, result: unknown): void {
    socket.send(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
}
