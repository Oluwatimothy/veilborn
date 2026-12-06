// End-to-end round on live Sepolia + Zama relayer, timed. Usage: node scripts/e2e.ts
import { createPublicClient, createWalletClient, decodeEventLog, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { ZamaSDK, memoryStorage, sepolia as zSepolia } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/viem";
import { node } from "@zama-fhe/sdk/node";
import { veilbornAbi as abi } from "../src/lib/abi.ts";
import welcome from "../api/welcome.ts";

const G = process.env.VEILBORN_ADDRESS as Hex;
const transport = http(process.env.RPC ?? "https://ethereum-sepolia-rpc.publicnode.com");
const pc = createPublicClient({ chain: sepolia, transport, pollingInterval: 1000 });
const acct = privateKeyToAccount(generatePrivateKey());
const wc = createWalletClient({ account: acct, chain: sepolia, transport });
const t0 = Date.now();
const lap = (label: string, since: number) => console.log(`${label.padEnd(34)} ${((Date.now() - since) / 1000).toFixed(1)}s`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function retry<T>(f: () => Promise<T>, n = 12): Promise<T> {
  for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= n) throw e; await sleep(1500); } }
}
const ev = (r: { logs: readonly { data: Hex; topics: readonly Hex[] }[] }) => r.logs.flatMap((l) => { try { return [decodeEventLog({ abi, data: l.data, topics: l.topics as [Hex, ...Hex[]] })]; } catch { return []; } });

console.log("player", acct.address);
let s = Date.now();
let hash: Hex | undefined;
await welcome({ method: "POST", headers: {}, body: { player: acct.address } }, {
  status() { return this as never; }, setHeader() {}, json(b: { hash?: Hex; error?: string }) { if (!b.hash) throw new Error(b.error); hash = b.hash; },
} as never);
const wr = await pc.waitForTransactionReceipt({ hash: hash! });
const ids = ev(wr).filter((e) => e.eventName === "CardBorn").map((e) => Number((e.args as { cardId: bigint }).cardId));
lap("welcome (pack + gas drip)", s); console.log("  cards", ids, "eth", await pc.getBalance({ address: acct.address }));

const sdk = new ZamaSDK(createConfig({ chains: [zSepolia], publicClient: pc as never, walletClient: wc as never, storage: memoryStorage, relayers: { [zSepolia.id]: node() } }));
s = Date.now();
const handles = await Promise.all(ids.map(async (id) => ((await pc.retry(() => pc.readContract({ address: G, abi, functionName: "getCard", args: [BigInt(id)], blockNumber: wr.blockNumber }))) as [unknown, Hex])[1]));
const bal = (await retry(() => pc.readContract({ address: G, abi, functionName: "confidentialBalanceOf", args: [acct.address], blockNumber: wr.blockNumber }))) as Hex;
const clear = await retry(() => sdk.decryption.decryptValues([...handles, bal].map((encryptedValue) => ({ encryptedValue, contractAddress: G }))));
lap("peek 3 powers + shards (user decrypt)", s);
console.log("  powers", handles.map((h) => clear[h]), "shards", clear[bal]);

const total = Number(await pc.readContract({ address: G, abi, functionName: "totalCards" }));
const target = 0; // a wild card
s = Date.now();
const ch = await wc.writeContract({ address: G, abi, functionName: "challenge", args: [BigInt(ids[0]), BigInt(target)] });
const cr = await pc.waitForTransactionReceipt({ hash: ch });
const bs = ev(cr).find((e) => e.eventName === "BattleStarted")!.args as { battleId: bigint; resultHandle: Hex };
lap("challenge tx mined", s); console.log("  gas", cr.gasUsed, "of", total, "cards");
s = Date.now();
const pub = await retry(() => sdk.decryption.decryptPublicValues([bs.resultHandle]));
const won = Boolean(pub.clearValues[bs.resultHandle]);
lap("public decrypt of outcome", s); console.log("  attacker won:", won);
s = Date.now();
const st = await wc.writeContract({ address: G, abi, functionName: "settle", args: [bs.battleId, won, pub.decryptionProof] });
const sr = await pc.waitForTransactionReceipt({ hash: st });
lap("settle with KMS proof", s); console.log("  status", sr.status);
lap("TOTAL", t0);
process.exit(0);
