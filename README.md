# Veilborn

**A creature card battler where every creature's power is sealed onchain.** Your rivals can't see it, the chain can't see it, and neither can we.

Built on the Zama Protocol (FHEVM) and deployed on Ethereum Sepolia for the Zama Developer Program, Mainnet Season 5: Confidential Gaming.

> This project is not audited, endorsed or operated by Zama. Use at your own risk.

- **Play:** https://veilborn-phi.vercel.app (no wallet needed)
- **Contract:** [`0x047A53dCdA277d5dd77eAF0EA31fD03BA333b0e2`](https://sepolia.etherscan.io/address/0x047A53dCdA277d5dd77eAF0EA31fD03BA333b0e2) on Sepolia
- **Video:** _link added at submission_

---

## The game in one minute

1. **Open a pack.** Three creatures are born. Everyone sees the creature's species, its element (Ember, Tide, Moss) and its battle record. Its **power, from 1 to 64, is an encrypted number** rolled by FHE randomness inside the transaction.
2. **Peek.** Press and hold a creature's wax seal to read its power. Only you can decrypt it. Let go and it seals again.
3. **Challenge anyone.** Send one of your creatures against any creature in the arena. The other keeper doesn't need to be online, because the contract fights for them. Powers are compared as ciphertexts, with a hidden fury roll of 0 to 15 on each side and a +10 bonus for the stronger element (Ember beats Moss, Moss beats Tide, Tide beats Ember). **One bit is ever revealed: who won.**
4. **Read the record, then decide.** All anyone can learn about a rival is its wins and losses. A creature with seven wins might be a monster, or it might have only ever fought weaklings.

There's no wallet to install and nothing to fund. The first pack is sponsored and comes with enough Sepolia gas to play.

### Moves

| Move | What it does | Cost |
|---|---|---|
| Challenge | Blind battle against any rival creature | 1 Shard; a win pays 3, a successful defence pays its keeper 1 |
| Open pack | Three new sealed creatures | Free every 6 hours, otherwise 5 Shards |
| Fuse | Two of your creatures become one: `max(a, b) +` a hidden surge of 0 to 7 | Both creatures |
| Unveil | Publish a creature's power to everyone, forever. A known monster scares challengers off; a known weakling gets hunted | Free |

**Shards** are an **ERC-7984 confidential token** (OpenZeppelin Confidential Contracts). Nobody can see how many you hold.

---

## Why this game can only exist with FHE

The judging question is: *would the game break if the state were public?* Here it would break immediately.

| Approach | What goes wrong |
|---|---|
| Plain onchain state | Every power is readable on a block explorer. The first rival picks only fights it can win. |
| Commit-reveal | A power is used in **every** battle the creature ever fights, against opponents who arrive while you're offline. Commit-reveal would force a reveal at the first fight, and from then on it's public. |
| Off-chain server | The operator knows every power and can rig battles or leak them. Players have to trust it. |
| **FHE (Veilborn)** | The power stays encrypted for its whole life, is compared against many opponents without the owner present, and leaks one bit per battle. The developer never sees it either. |

### What is secret, and from whom

| Data | Owner | Rival players | Public / chain | Developer |
|---|---|---|---|---|
| Creature power | ✅ decrypt on demand | ❌ | ❌ (ciphertext handle) | ❌ |
| Fury roll per battle | ❌ | ❌ | ❌ | ❌ |
| Battle outcome | ✅ | ✅ | ✅ one bit, KMS-signed | ✅ |
| Shard balance | ✅ | ❌ | ❌ (ERC-7984) | ❌ |
| Species, element, record | ✅ | ✅ | ✅ | ✅ |
| Unveiled power (opt-in) | ✅ | ✅ | ✅ | ✅ |

---

## How it works

```mermaid
sequenceDiagram
    autonumber
    participant P as Player (browser)
    participant S as Steward API
    participant V as Veilborn.sol
    participant Z as Zama coprocessors + KMS

    P->>S: POST /api/welcome (fresh game wallet)
    S->>V: welcome(player) + gas drip
    V->>Z: FHE.randEuint8(64) ×3 → powers (allowThis, allow(player))
    Note over V: 10 Shards minted as ERC-7984 (encrypted)
    P->>Z: user decrypt (EIP-712, one silent signature)
    Z-->>P: powers, only for this wallet
    P->>V: challenge(myCard, rivalCard)
    V->>Z: power + randEuint8(16) (+10 edge) vs same → FHE.gt
    Note over V: rewards minted with FHE.select before anyone knows the result
    V->>V: makePubliclyDecryptable(result)
    P->>Z: public decrypt(result)
    Z-->>P: attackerWon + KMS proof
    P->>V: settle(battleId, attackerWon, proof)
    V->>V: FHE.checkSignatures → update records
```

**Design decisions worth noting**

- **Rewards settle inside the battle transaction.** Winner and defender rewards are minted with `FHE.select(won, …)` before anyone knows the result, so there's no claim step and no window in which a loser can refuse to pay.
- **Encrypted balances can't be checked with `require`.** Fees use a confidential "try burn": `paid = (burned == fee)` is folded into the result, so a broke attacker silently loses and a pack bought without funds is born powerless. The balance never leaks either way.
- **One bit of leakage per battle, by design.** The record (wins and losses) is the only public signal, and the hidden fury roll means even a run of results doesn't pin down an exact power.
- **Anyone can settle.** `settle()` accepts any caller, because the KMS proof makes a forged outcome impossible. Every open client quietly settles stale battles, so records never get stuck.
- **No popups.** A per-browser game wallet signs locally. The SDK's EIP-712 decryption permit is signed silently and cached.
- **Sponsored onboarding.** `welcome(player)` is payable. The steward pays for the first pack and forwards a small gas drip in the same transaction.

### Measured on Sepolia (Dec 2026)

| Step | Time |
|---|---|
| Sponsored welcome (pack + drip) | ~13 s |
| Peek 3 powers + Shard balance (user decrypt) | ~7 s |
| Challenge mined | ~6 s |
| Public decrypt of the outcome | ~8 s |
| Settle with KMS proof | ~15 s, in the background |

The battle animation covers the ~14 s a player waits for a result.

---

## Repository

```
contracts/   Hardhat + FHEVM: Veilborn.sol, tests, deploy script
app/         Vite + React frontend, viem, @zama-fhe/sdk (web transport)
app/api/     Serverless steward for sponsored onboarding
```

### Contracts

```bash
cd contracts
npm install
npx hardhat test            # 14 tests on the FHEVM mock
npx hardhat deploy --network sepolia   # needs DEPLOYER_KEY (and optional SEPOLIA_RPC)
```

The tests cover the starter pack and its confidential balance, sponsored onboarding, owner-only decryption, battles that settle with a KMS proof, rejection of forged outcomes, ownership rules, a broke attacker auto-losing, paid and free packs, powerless unpaid packs, fusion bounds, and unveiling with a proof.

### App

```bash
cd app
npm install
cp .env.example .env.local   # fill in the addresses and STEWARD_KEY
npm run dev
node scripts/e2e.ts          # full round on live Sepolia, timed
```

---

## Known limitations

- **The game wallet lives in the browser.** It's a testnet convenience. Clearing site data loses it.
- **Species and element come from `prevrandao`.** They're cosmetic and public by design. Only power uses FHE randomness.
- **The bound for `randEuint8` must be a power of two.** Power is uniform over 1 to 64 and fury over 0 to 15.
- **Outcomes leak one bit per battle.** A determined player can probe a rival with creatures of known power and narrow its range. That's part of the game, and the fury roll and the Unveil choice exist to shape it.
- **The steward's rate limit is best-effort** (per IP, per warm instance). It's enough for a testnet demo, not for mainnet.

## License

BSD-3-Clause-Clear. Creature engravings are public-domain natural history plates (sources in `app/public/creatures/SOURCES.md`).
