// Fixed Settlement protocol constants, mirroring go-zenon vm/constants/settlement.go.
// Sizes are in bytes unless noted.
// WASM default of runtimeConfig.max_call_payload; Settlement enforces the domain's value at the receive.
export const MaxCallPayload = 1024 * 8;
export const MaxChunkData = 1024 * 15;
// The largest CallL2 payload or batch commitment Settlement accepts at send.
export const MaxOnChainCommitmentSize = 1024 * 15;
// Momentum heights.
export const ChunkedInputExpiryWindow = 2880;
// WASM default of runtimeConfig.max_input_gas; Settlement enforces the domain's value at the receive.
export const MaxInputGas = 100_000_000n;
// Steps in one MerkleProof, for any batch root.
export const MaxMerkleProofDepth = 22;
// Asset entries in one batch commitment's asset flow summary.
export const MaxAssetsPerBatch = 16;
// Percent of each settled fee burned.
export const FeeBurnShare = 30;

// Enumerations of SPEC §27.11. Each value is a `u8` on the wire.
export const DomainClass = { EXECUTION: 0, BRIDGE: 1, MESSAGING: 2 } as const;
export const RuntimeKind = { WASM: 0, EVM: 1 } as const;
export const InputSource = { L1_NATIVE: 0, L1_RELAYED: 1 } as const;
export const ExecProfile = { ATTESTATION: 0, ZK_VALIDITY: 2 } as const;
export const ForeignProfile = { NONE: 0, COMMITTEE: 1, LIGHT_CLIENT: 2, ZK_CONSENSUS: 3 } as const;
export const ProposerPolicy = { SINGLE: 0, ROUND_ROBIN: 3 } as const;
export const FinalityModel = { DELAY: 0, PROOF_VERIFIED: 2 } as const;
export const DomainStatus = { ACTIVE: 0, PAUSED: 1 } as const;
export const BatchState = { SUBMITTED: 0 } as const;
export const ExecutorStatus = { ACTIVE: 0 } as const;
export const PauseScope = { PAUSE_SUBMIT: 0, PAUSE_RELAY: 1 } as const;
export const UpgradePolicy = { IMMUTABLE: 0, OWNER_UPGRADEABLE: 1 } as const;
// Best-effort off-chain publication, content-addressed by DAHash,
// is the only approved value.
export const DAMode = { BEST_EFFORT: 0 } as const;
// Which meter a runtimeConfig's storage fees charge.
export const StorageFees = { SETTLEMENT_QUOTA: 0, RUNTIME: 1 } as const;
