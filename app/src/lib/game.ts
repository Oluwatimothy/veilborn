import { decodeEventLog, type Address, type Hex } from "viem";
import { veilbornAbi } from "./abi";
import { VEILBORN, account, publicClient, walletClient } from "./chain";

export type Element = 0 | 1 | 2; // Ember, Tide, Moss

export interface Creature {
  id: number;
  owner: Address;
  species: number;
  element: Element;
  wins: number;
  losses: number;
  bornAt: number;
  unveiledPower: number; // 0 = veiled, 255 = unveiled dud
  unveiling: boolean;
  handle: Hex;
}

export interface BattleRow {
  id: number;
  attacker: number;
  defender: number;
  challenger: Address;
  defenderOwner: Address;
  at: number;
  settled: boolean;
  attackerWon: boolean;
  result: Hex;
}

const ZERO = "0x0000000000000000000000000000000000000000";
const c = { address: VEILBORN, abi: veilbornAbi } as const;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Read-your-writes on a load-balanced public RPC: some backends lag a few blocks.
 * Every read is pinned to the newest block we know exists (our own receipts included),
 * and a backend that hasn't reached it yet is simply retried.
 */
let floor = 0n;
const raise = (n: bigint) => {
  if (n > floor) floor = n;
};
async function head() {
  try {
    raise(await publicClient.getBlockNumber({ cacheTime: 0 }));
  } catch {
    /* keep the old floor */
  }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function read<T>(cfg: any): Promise<T> {
  let last: unknown;
  for (let i = 0; i < 12; i++) {
    try {
      return (await publicClient.readContract({ ...c, ...cfg, ...(floor ? { blockNumber: floor } : {}) })) as T;
    } catch (e) {
      last = e;
      await sleep(Math.min(600 * (i + 1), 2500));
    }
  }
  throw last;
}

export const beats = (a: Element, b: Element) => (a === 0 && b === 2) || (a === 1 && b === 0) || (a === 2 && b === 1);

export async function readArena(): Promise<Creature[]> {
  await head();
  const total = Number(await read<bigint>({ functionName: "totalCards" }));
  const pages: Promise<readonly unknown[]>[] = [];
  for (let s = 0; s < total; s += 150) {
    pages.push(read<readonly unknown[]>({ functionName: "getCards", args: [BigInt(s), 150n] }));
  }
  const rows = (await Promise.all(pages)).flat() as {
    owner: Address;
    species: number;
    element: number;
    wins: number;
    losses: number;
    bornAt: bigint;
    unveiledPower: number;
    unveiling: boolean;
  }[];
  return rows
    .map((r, i) => ({
      id: i,
      owner: r.owner,
      species: Number(r.species),
      element: Number(r.element) as Element,
      wins: Number(r.wins),
      losses: Number(r.losses),
      bornAt: Number(r.bornAt),
      unveiledPower: Number(r.unveiledPower),
      unveiling: r.unveiling,
      handle: "0x" as Hex,
    }))
    .filter((x) => x.owner !== ZERO);
}

/** Power handles are only needed for the player's own cards. */
export async function readHandles(ids: number[]): Promise<Record<number, Hex>> {
  const out: Record<number, Hex> = {};
  await Promise.all(
    ids.map(async (id) => {
      const [, handle] = await read<readonly [unknown, Hex]>({ functionName: "getCard", args: [BigInt(id)] });
      out[id] = handle;
    }),
  );
  return out;
}

export async function readBattles(limit = 40): Promise<BattleRow[]> {
  const total = Number(await read<bigint>({ functionName: "totalBattles" }));
  const start = Math.max(0, total - limit);
  const rows = await read<
    readonly {
    attacker: number;
    defender: number;
    challenger: Address;
    defenderOwner: Address;
    at: bigint;
    settled: boolean;
    attackerWon: boolean;
    result: Hex;
  }[]
  >({ functionName: "getBattles", args: [BigInt(start), BigInt(limit)] });
  return rows
    .map((r, i) => ({
      id: start + i,
      attacker: Number(r.attacker),
      defender: Number(r.defender),
      challenger: r.challenger,
      defenderOwner: r.defenderOwner,
      at: Number(r.at),
      settled: r.settled,
      attackerWon: r.attackerWon,
      result: r.result,
    }))
    .reverse();
}

export async function readPlayer(addr: Address) {
  await head();
  const [hasStarter, freeAt, balanceHandle, eth] = await Promise.all([
    read<boolean>({ functionName: "hasStarter", args: [addr] }),
    read<bigint>({ functionName: "freePackReadyAt", args: [addr] }),
    read<Hex>({ functionName: "confidentialBalanceOf", args: [addr] }),
    publicClient.getBalance({ address: addr, ...(floor ? { blockNumber: floor } : {}) }).catch(() => 0n),
  ]);
  return { hasStarter: hasStarter as boolean, freeAt: Number(freeAt), balanceHandle: balanceHandle as Hex, eth };
}

// ───────────────────────────── writes ─────────────────────────────

/** Sepolia's floor tip is ~0.001 gwei and such transactions can sit unmined. A small fixed tip keeps battles snappy. */
const TIP = 20_000_000n; // 0.02 gwei

async function fees() {
  const block = await publicClient.getBlock();
  const base = block.baseFeePerGas ?? 1_000_000n;
  return { maxPriorityFeePerGas: TIP, maxFeePerGas: base * 2n + TIP };
}

async function send(functionName: string, args: readonly unknown[] = []) {
  const hash = await walletClient.writeContract({
    ...c,
    functionName: functionName as never,
    args: args as never,
    account,
    chain: walletClient.chain,
    ...(await fees()),
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 });
  raise(receipt.blockNumber);
  if (receipt.status !== "success") throw new Error("The transaction was reverted.");
  return { hash, receipt };
}

function events(receipt: { logs: readonly { address: string; data: Hex; topics: readonly Hex[] }[] }) {
  const out: { eventName: string; args: Record<string, unknown> }[] = [];
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== VEILBORN.toLowerCase()) continue;
    try {
      const d = decodeEventLog({ abi: veilbornAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
      out.push({ eventName: d.eventName, args: d.args as unknown as Record<string, unknown> });
    } catch {
      /* foreign event */
    }
  }
  return out;
}

const bornIds = (r: Parameters<typeof events>[0]) =>
  events(r)
    .filter((e) => e.eventName === "CardBorn")
    .map((e) => Number(e.args.cardId as bigint));

/** Sponsored onboarding: our steward pays for the first pack and drips gas to this wallet. */
export async function welcome(): Promise<{ hash: Hex; ids: number[] }> {
  const res = await fetch("/api/welcome", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ player: account.address }),
  });
  const body = (await res.json().catch(() => ({}))) as { hash?: Hex; error?: string };
  if (!res.ok || !body.hash) throw new Error(body.error ?? "The gate keeper is busy. Try again in a moment.");
  const receipt = await publicClient.waitForTransactionReceipt({ hash: body.hash, timeout: 180_000 });
  raise(receipt.blockNumber);
  return { hash: body.hash, ids: bornIds(receipt) };
}

export async function claimStarter() {
  const { hash, receipt } = await send("claimStarter");
  return { hash, ids: bornIds(receipt) };
}

export async function openPack() {
  const { hash, receipt } = await send("openPack");
  return { hash, ids: bornIds(receipt) };
}

export async function fuse(a: number, b: number) {
  const { hash, receipt } = await send("fuse", [BigInt(a), BigInt(b)]);
  return { hash, id: bornIds(receipt)[0] };
}

export async function challenge(attacker: number, defender: number) {
  const { hash, receipt } = await send("challenge", [BigInt(attacker), BigInt(defender)]);
  const ev = events(receipt).find((e) => e.eventName === "BattleStarted");
  if (!ev) throw new Error("Battle event missing from the receipt.");
  return { hash, battleId: Number(ev.args.battleId as bigint), handle: ev.args.resultHandle as Hex };
}

/** Reads the outcome through the Zama KMS. The value comes with a proof the contract can verify. */
export async function revealOutcome(handle: Hex) {
  const { value, proof } = await decryptPublic(handle);
  return { attackerWon: value === 1n, proof };
}

/** Writes the verified outcome onchain so records update. Anyone may do it; we do it quietly. */
export async function settle(battleId: number, attackerWon: boolean, proof: Hex) {
  return send("settle", [BigInt(battleId), attackerWon, proof]);
}

export async function requestUnveil(id: number) {
  const { receipt } = await send("requestUnveil", [BigInt(id)]);
  const ev = events(receipt).find((e) => e.eventName === "UnveilRequested");
  return ev!.args.powerHandle as Hex;
}

export async function recordUnveil(id: number, handle: Hex) {
  const { value, proof } = await decryptPublic(handle);
  await send("recordUnveil", [BigInt(id), Number(value), proof]);
  return Number(value);
}

/** The FHE runtime (WASM) is loaded on first use so the first paint never waits for it. */
const fhe = () => import("./fhe");
export const decryptMine = async (h: Hex[]) => (await fhe()).decryptMine(h);
const decryptPublic = async (h: Hex) => (await fhe()).decryptPublic(h);
