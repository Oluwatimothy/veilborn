import { ZamaSDK, indexedDBStorage, memoryStorage, sepolia as zamaSepolia, isRetryable } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/viem";
import { web } from "@zama-fhe/sdk/web";
import type { Hex } from "viem";
import { VEILBORN, publicClient, walletClient } from "./chain";

let sdkPromise: Promise<ZamaSDK> | null = null;

function storage() {
  try {
    return typeof indexedDB !== "undefined" ? indexedDBStorage : memoryStorage;
  } catch {
    return memoryStorage;
  }
}

/** Lazily boots the Zama SDK so the first paint never waits on WASM. */
export function getSdk(): Promise<ZamaSDK> {
  if (!sdkPromise) {
    sdkPromise = Promise.resolve().then(
      () =>
        new ZamaSDK(
          createConfig({
            chains: [zamaSepolia],
            // viem's client types differ by chain generic only
            publicClient: publicClient as never,
            walletClient: walletClient as never,
            storage: storage(),
            relayers: { [zamaSepolia.id]: web() },
          }),
        ),
    );
  }
  return sdkPromise;
}

function toBig(v: unknown): bigint {
  if (typeof v === "boolean") return v ? 1n : 0n;
  if (typeof v === "bigint") return v;
  if (typeof v === "number") return BigInt(v);
  if (typeof v === "string") return v === "true" ? 1n : v === "false" ? 0n : BigInt(v);
  throw new Error("Unexpected clear value");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function pick<T>(map: Record<string, T>, handle: string): T | undefined {
  return map[handle] ?? map[handle.toLowerCase()] ?? map[(handle as string).toUpperCase()];
}

/**
 * The relayer can lag the chain by a few blocks right after a transaction and
 * answer "not authorized". Back off and retry instead of surfacing a scary error.
 */
async function withRetry<T>(fn: () => Promise<T>, budgetMs = 90_000): Promise<T> {
  const start = Date.now();
  let last: unknown;
  for (let i = 0; Date.now() - start < budgetMs; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const msg = String((e as Error)?.message ?? e);
      // A refused signature will not fix itself; everything else on testnet usually does.
      if (/reject|denied|user refused|signing/i.test(msg) && !isRetryable(e)) throw e;
      await sleep(Math.min(1500 * (i + 1), 6000));
    }
  }
  throw last;
}

/** Private read: only works for handles this wallet is allowed to see. One silent signature, then cached. */
export async function decryptMine(handles: Hex[]): Promise<Record<string, bigint>> {
  const live = handles.filter((h) => !/^0x0+$/.test(h));
  if (!live.length) return {};
  const sdk = await getSdk();
  const res = await withRetry(() =>
    sdk.decryption.decryptValues(live.map((encryptedValue) => ({ encryptedValue, contractAddress: VEILBORN }))),
  );
  const out: Record<string, bigint> = {};
  for (const h of live) {
    const v = pick(res as unknown as Record<string, unknown>, h);
    if (v !== undefined && v !== null) out[h.toLowerCase()] = toBig(v);
  }
  return out;
}

/** Public read with the KMS proof the contract checks onchain. */
export async function decryptPublic(handle: Hex): Promise<{ value: bigint; proof: Hex }> {
  const sdk = await getSdk();
  const res = await withRetry(() => sdk.decryption.decryptPublicValues([handle]), 150_000);
  const raw = pick(res.clearValues as Record<string, unknown>, handle);
  const value = toBig(raw);
  return { value, proof: res.decryptionProof as Hex };
}
