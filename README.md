# ZNN TypeScript SDK

[![Version](https://img.shields.io/github/v/tag/digitalSloth/znn-typescript-sdk?label=version)](https://github.com/digitalSloth/znn-typescript-sdk/tags)
[![Tests](https://github.com/digitalSloth/znn-typescript-sdk/actions/workflows/tests.yml/badge.svg?branch=main)](https://github.com/digitalSloth/znn-typescript-sdk/actions/workflows/tests.yml)
[![Coverage](https://github.com/digitalSloth/znn-typescript-sdk/actions/workflows/coverage.yml/badge.svg?branch=main)](https://github.com/digitalSloth/znn-typescript-sdk/actions/workflows/coverage.yml)

A TypeScript/JavaScript SDK for interacting with the Zenon Network of Momentum (NoM).

## Features

- 🚀 **Modern ESM-first architecture** – Optimized for tree-shaking and modern JavaScript
- 🔌 **Dual protocol support** – HTTP and WebSocket connections
- 💼 **Wallet management** – Create, import, and manage wallets with BIP39 mnemonic support
- 🔐 **Transaction signing** – Sign and send transactions with automatic PoW generation
- ⌨️ **CLI Included** – CLI for wallet management and sending transactions
- 📡 **Real-time subscriptions** – Subscribe to momentums and account blocks via WebSocket
- 🌐 **Universal** – Works in Node.js and browsers (ESM)
- 📝 **TypeScript native** – Full type definitions included

---

## Installation

```bash
npm install znn-typescript-sdk
```

## Quick Start

### Node.js

```javascript
import { Zenon } from 'znn-typescript-sdk';

const zenon = Zenon.getInstance();
await zenon.initialize('wss://node.zenonhub.io:35998');
```

### Browser

```bash
npm create vite@latest my-zenon-app -- --template vanilla
cd my-zenon-app
npm install znn-typescript-sdk
npm run dev
```

```javascript
import { Zenon } from 'znn-typescript-sdk';

const zenon = Zenon.getInstance();
await zenon.initialize('wss://node.zenonhub.io:35998');
```

#### Browser Builds

The SDK ships as modular ESM only and is imported from `znn-typescript-sdk` in any bundler (Vite, Rollup, Webpack). `KeyFile` loads its Argon2 implementation as a dynamic chunk, so set `output.publicPath` (or the Vite equivalent) for wallet unlock to work.

#### Browser PoW Configuration

The Proof of Work (PoW) module requires two external files in browser environments: `pow.js` and `pow.wasm`. These files must be accessible at runtime.

**Setup:**

1. The PoW files are located in `node_modules/znn-typescript-sdk/lib`
2. Set the base path before any operations that require PoW:

```javascript
import { Zenon } from 'znn-typescript-sdk';

// Point to where pow.js and pow.wasm are located
Zenon.setPowBasePath('node_modules/znn-typescript-sdk/lib');

// Now you can send transactions (which use PoW)
const zenon = Zenon.getInstance();
await zenon.initialize('wss://node.zenonhub.io:35998');
const tx = await zenon.send(blockTemplate, keyPair);
```

**Alternative – Copy to Public Folder:**

For production apps, copy the PoW files to your public/static folder:

```bash
cp node_modules/znn-typescript-sdk/lib/pow.* public/
```

Then set the path:

```javascript
Zenon.setPowBasePath('/'); // or 'assets' for relative paths
```

> **Note:** Node.js environments don't need this configuration – PoW files are loaded automatically from the installation directory.

### Connection Options

- **HTTP**: `https://node.zenonhub.io:35997` - For simple API calls
- **WebSocket**: `wss://node.zenonhub.io:35998` - For real-time subscriptions and transactions

---

## Core Classes

The main entry point is the `Zenon` singleton.

```javascript
import { Zenon } from 'znn-typescript-sdk';

const zenon = Zenon.getInstance();
```

### Static Methods

These methods configure SDK-level settings and should be called before initializing the Zenon instance.

##### `Zenon.setNetworkID(networkId: number): void`

Set the network ID. Default is `1`. The SDK only stores it: transactions do not contain it. To sign transactions for another network, use [`Zenon.setChainID`](#zenonsetchainidchainid-number-void).

```javascript
Zenon.setNetworkID(3);
```

##### `Zenon.getNetworkID(): number`

Get the current network ID.

```javascript
const networkId = Zenon.getNetworkID();
```

##### `Zenon.setChainID(chainId: number): void`

Set the chain ID for transaction signing. Default is `1`.

```javascript
Zenon.setChainID(100); // Set to custom chain
```

##### `Zenon.getChainIdentifier(): number`

Get the current chain ID.

```javascript
const chainId = Zenon.getChainIdentifier();
```

##### `Zenon.setPowBasePath(basePath: string): void`

Set the base path for loading PoW files in browser environments. Only needed for browser usage. The path is automatically normalized to meet browser module specifier requirements (adding `./` prefix and `/` suffix as needed).

```javascript
// Before initialization in browser
// These are all valid and will be normalized automatically:
Zenon.setPowBasePath('node_modules/znn-typescript-sdk/lib');
Zenon.setPowBasePath('/assets');
Zenon.setPowBasePath('./public');
```

##### `Zenon.getPowBasePath(): string`

Get the current PoW base path.

```javascript
const path = Zenon.getPowBasePath();
```

##### Running PoW off the main thread

By default, PoW runs **synchronously on the main thread**. In the browser this blocks the event loop for the full duration of generation, which freezes the UI and starves the WebSocket heartbeat/reconnect timers — long PoW can cause the node to drop the connection before the transaction is published. Moving PoW to a **Web Worker** fixes both problems. There are two ways to do this:

- `Zenon.usePowWorker()` — the SDK's built-in, managed worker (simplest).
- `Zenon.setPowProvider()` — supply your own provider (full control).

##### `Zenon.usePowWorker(): PowWorker`

Register the SDK's built-in Web Worker as the PoW provider. PoW then runs off the main thread automatically — no worker file or app-side code required. Browser-only.

The worker locates `pow.js` / `pow.wasm` using the current [PoW base path](#zenonsetpowbasepathbasepath-string-void), so call `setPowBasePath` first if needed. The worker is created lazily on the first transaction that requires PoW. It takes an optional `{ createWorker }` to start a worker from your own origin instead (see below).

```javascript
import { Zenon } from 'znn-typescript-sdk';

Zenon.setPowBasePath('/');   // where pow.js / pow.wasm are served
Zenon.usePowWorker();        // PoW now runs in a Web Worker

// send() runs PoW off the main thread; the WebSocket stays connected
const tx = await zenon.send(blockTemplate, keyPair);
```

> **CSP note:** the built-in worker is spawned from a `Blob` URL and imports the
> same-origin PoW assets. The relevant directives are `worker-src 'self' blob:`,
> `script-src 'self' 'wasm-unsafe-eval'`, and `connect-src 'self'`. The shipped
> PoW loader is built without dynamic JavaScript execution and does not require
> `'unsafe-eval'`. If your CSP forbids blob workers, start the worker from your
> own origin with `createWorker` (below).

###### Workers served from your own origin (`createWorker`)

Where a `blob:` worker cannot import `pow.js`, start the worker from a script on your own origin instead. Browser extension pages need this: a `blob:` worker there cannot import `pow.js`. A strict CSP without `blob:` in `worker-src` needs it too. The worker script calls `servePowRequests()`, which answers the same messages as the built-in worker and loads `pow.js` / `pow.wasm` from `basePath`, resolved against the worker script's URL (default `/`).

```typescript
// pow.worker.ts: bundled as its own file on your origin
import { servePowRequests } from 'znn-typescript-sdk';

servePowRequests({ basePath: '/' });
```

```typescript
// app code
import { Zenon } from 'znn-typescript-sdk';

Zenon.usePowWorker({
  createWorker: () => new Worker(new URL('./pow.worker.ts', import.meta.url), { type: 'module' }),
});
```

For a Manifest V3 extension, serve `pow.js` and `pow.wasm` from the extension root. The default extension page CSP needs only `script-src 'self' 'wasm-unsafe-eval'`, with no sandbox page and no `'unsafe-eval'`.

Call `Zenon.stopPowWorker()` to terminate the worker and clear the provider. `clearPowProvider()` also stops it.

##### `Zenon.setPowProvider(provider: PowProvider): void`

Register a custom Proof of Work provider. When set, it is used instead of the built-in WASM module during `send` and `prepareBlock`. Use this when `usePowWorker` doesn't fit (e.g. a shared worker, a native module, or a remote PoW service). For a strict CSP or a browser extension, `usePowWorker` with `createWorker` is usually enough.

The provider receives the PoW data as a 64-character hex string and the required difficulty, and resolves to the 8-byte nonce as a hex string. `send` and `prepareBlock` reject a nonce that is not exactly 16 hex characters:

```typescript
import { Zenon, type PowProvider } from 'znn-typescript-sdk';

// Example: a provider backed by your own Web Worker
const worker = new Worker(new URL('./pow.worker.js', import.meta.url), { type: 'module' });

const provider: PowProvider = (hashHex, difficulty) =>
  new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const onMessage = (e: MessageEvent) => {
      if (e.data.id !== id) return;
      worker.removeEventListener('message', onMessage);
      e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.nonce);
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage({ id, hashHex, difficulty });
  });

Zenon.setPowProvider(provider);

// send() now runs PoW in the worker; the WebSocket stays connected
const tx = await zenon.send(blockTemplate, keyPair);
```

##### `Zenon.getPowProvider(): PowProvider | undefined`

Get the currently registered PoW provider, or `undefined` if none is set (the built-in WASM module is used).

##### `Zenon.clearPowProvider(): void`

Remove a previously registered PoW provider, restoring the built-in WASM-based generator.

### Instance Methods

##### `initialize(url: string, timeout?: number, wsOptions?: WsClientOptions): Promise<void>`

Connect to a Zenon node via HTTP or WebSocket.

```javascript
// WebSocket (for subscriptions and transactions)
await zenon.initialize('wss://node.zenonhub.io:35998');

// HTTP (for simple requests)
await zenon.initialize('https://node.zenonhub.io:35997');
```

`initialize` closes any connection the instance already holds before it connects. If the node does not answer within `timeout` (default 30 s), it rejects with `Error: Timeout after <n> seconds`, closes the socket, and clears `zenon.client`, so nothing keeps retrying the unreachable node. This applies to WebSocket connections. For an HTTP URL, `initialize` sends no request, so it resolves even if the node is down, and the first request rejects instead.

Each request waits up to `wsOptions.request_timeout` milliseconds for its reply (default 30000, `0` for no limit), on WebSocket and HTTP connections alike. On a WebSocket connection, a request also rejects when the connection drops or is closed before the reply arrives. On an HTTP connection, it also rejects when the connection fails after it was opened or the response is not a JSON-RPC reply, such as a proxy's 502 page. Such a rejection is a `ZnnClientException` with `outcomeUnknown` set to `true`. If `send` or `ledger.publishRawTransaction` rejects this way, the node may still have accepted the block: look it up with `ledger.getAccountBlockByHash(block.hash)` before sending it again. `outcomeUnknown` is `false` when the node replied with an error, or when the request could not have been sent. In Node.js that includes an HTTP connection that was refused or whose host did not resolve. A browser's `fetch` does not say why it failed, so there every failed HTTP request has `outcomeUnknown` set to `true`.

> **Note:** WebSocket connections automatically reconnect if dropped, and the default settings are suitable for most use cases. However, reconnect (like all timers) cannot run while the main thread is blocked. The built-in PoW generator is synchronous, so long PoW can starve the heartbeat/reconnect machinery and the node may close the connection before the transaction publishes. To avoid this, run PoW off the main thread with [`Zenon.usePowWorker`](#zenonusepowworker-powworker) (or a custom [`setPowProvider`](#zenonsetpowproviderprovider-powprovider-void)).

##### `clearConnection(): void`

Disconnect and clean up resources. It also cancels any scheduled reconnect, and a connect or request still in progress rejects with `Connection stopped`.

```javascript
zenon.clearConnection();
```

##### Connection status and drops

For a WebSocket connection, `zenon.client` is a `WsClient`. `status()` returns a `WebsocketStatus`: `Uninitialized`, `Connecting`, `Running` or `Stopped`. `onClose(listener)` calls the listener with the close code each time an open connection drops, including drops the client then reconnects from. It does not report the close that `clearConnection()` or a new `initialize()` causes. It returns a function that removes the listener.

```typescript
import { WebsocketStatus, WsClient, Zenon } from 'znn-typescript-sdk';

const zenon = Zenon.getInstance();
await zenon.initialize('wss://node.zenonhub.io:35998');

if (zenon.client instanceof WsClient) {
  const stopWatching = zenon.client.onClose((code) => console.warn('Node connection dropped', code));
  console.log(zenon.client.status() === WebsocketStatus.Running); // true
}
```

##### `send(blockTemplate: AccountBlockTemplate, keyPair: KeyPair): Promise<AccountBlockTemplate>`

Sign and send a transaction. Automatically generates PoW if needed.

```javascript
const tx = await zenon.send(blockTemplate, keyPair);
console.log('Hash:', tx.hash.toString());
```

Send several transactions from one account one after another, and wait for each `send`. Every block builds on the account's previous one, so if you start them at the same time, the node accepts only one.

`send` and `prepareBlock` first check `blockTemplate.amount` and convert it to a `bigint`. It must be a `bigint`, an integer `number`, or a decimal or `0x`-hex string from 0 to 2^256-1. Anything else, such as `-1`, `1.5` or `"1e3"`, throws a `ZnnAccountBlockException` with code `INVALID_TEMPLATE` before any request is sent. `zenon.prepareUnsigned` applies the same check.

##### `prepareBlock(blockTemplate: AccountBlockTemplate, keyPair: KeyPair): Promise<AccountBlockTemplate>`

Prepare a block for publishing — autofill fields, run PoW (if required), and set the hash and signature — **without** publishing it. This is the publish-free portion of `send`, and lets you control the connection lifecycle around PoW. For example, you can verify or restart the WebSocket connection after PoW completes but before publishing:

```javascript
const prepared = await zenon.prepareBlock(blockTemplate, keyPair);

// Ensure the connection is healthy after PoW, then publish yourself
await zenon.ledger.publishRawTransaction(prepared);
```

> **Tip:** Combine `prepareBlock` with `Zenon.setPowProvider` (a Web Worker provider) to keep the connection alive *during* PoW as well as control publishing afterward.

---

## Documentation

- **[Examples](./docs/examples.md)** – Complete working examples
- **[API Overview](./docs/api-overview.md)** – All API methods and embedded contract calls
- **[Utilities](./docs/utilities.md)** – Utilities and constants for common tasks
- **[CLI Tool](./docs/cli.md)** – Command-line interface
- **[Wallet Management](./docs/wallet.md)** – Creating and managing wallets
- **[Building WASM](./docs/build-wasm.md)** – Rebuilding the PoW module from source

---

## Development

```bash
git clone https://github.com/digitalSloth/znn-typescript-sdk.git
cd znn-typescript-sdk
npm install
npm run build
npm test
```

## Requirements

- Node.js 20+ (ESM support)
- Modern browser with WebAssembly support
- Bundler for browser production apps (Vite, Webpack, etc.)


## License

MIT

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## Links

- [Zenon Network](https://zenon.network)
- [Zenon GitHub](https://github.com/zenon-network)
- [Zenon Info](https://zenon.info)
- [Development Forum](https://forum.hypercore.one)
- [Zenon Hub Explorer](https://zenonhub.io)
