# Go crypto/ed25519 verifier fixture

`vectors.json` records the verdict of Go 1.24.1 `crypto/ed25519.Verify` for every input below. go-zenon (`zenon-network/go-zenon@667a69d9e9a418edf7580b08492ba5dcb9efd63a`, `wallet/crypto.go` `VerifySignature`) verifies account block signatures with that function. `test/crypto/crypto.spec.ts` requires `Crypto.verify` to match every verdict.

The expected values come from Go only. Nothing in this repository derives or updates them from the SDK under test. Treat the file as read-only evidence.

## Sources

| Input | Pin | SHA-256 |
|---|---|---|
| `ed25519vectors.json` (768 edge-case vectors) | `filippo.io/mostly-harmless/ed25519vectors@v0.0.0-20210322192420-30a2d7243a94`, repository commit `30a2d7243a949c5ec04d5026956319569200a40f` | `ed3dd0730ec5ef2dbfd629186fbefeb6299cbbf9a6ed94af0478f07291acacca` |
| `sign.input.gz` (128 ordinary valid vectors) | `golang/go@339c903a75c3fe936fb4ed6c355d15e6081d6af3` (go1.24.1), `src/crypto/ed25519/testdata/sign.input.gz` | `ae02ad0b05f2aa54bbc1a90cd87d1733932caa298a243e69d6623f27d1251d5c` |
| S ≥ L malleability case | same Go commit, `src/crypto/ed25519/ed25519_test.go` `TestMalleability` | literal in the generator |

Go 1.24.1 accepts 198 and rejects 570 of the edge-case vectors, accepts all 128 ordinary vectors, and rejects the malleability case.

## Fields

- `ed25519vectors[]`: `id` is the index in the source file; `publicKey` is `A`; `signature` is `R || S`; `message` is `M` as a UTF-8 string; `flags` are the source flags; `goVerify` is Go's verdict.
- `signInput[]`: `id` is `sign.input:<line>`; `messageHex` is the hex message; `signature` is the first 64 bytes of the source signature field.
- `malleability`: the single `TestMalleability` case.

## Regenerating

Download both sources at the pinned commits into a scratch directory, then run the generator with the pinned toolchain. It refuses any other Go version and any input whose SHA-256 differs.

```sh
cd test/fixtures/ed25519-go1.24.1/generator
GOTOOLCHAIN=go1.24.1 go run main.go /path/to/ed25519vectors.json /path/to/sign.input.gz > ../vectors.json
```
