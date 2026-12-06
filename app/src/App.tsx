import { useCallback, useEffect, useMemo, useState } from "react";
import { Card, Seal } from "./components/Card";
import { Duel } from "./components/Duel";
import { ELEMENTS, SPECIES, artFor, creatureName } from "./lib/bestiary";
import { account, addrUrl, short, txUrl } from "./lib/chain";
import { beats, claimStarter, fuse, openPack, recordUnveil, requestUnveil, welcome, type Creature } from "./lib/game";
import { useGame } from "./state";

const DISCLAIMER = "This project is not audited, endorsed or operated by Zama. Use at your own risk.";
const me = account.address.toLowerCase();
const WILDS = String(import.meta.env.VITE_WILDS_ADDRESS ?? "").toLowerCase();

function useToast() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 5200);
    return () => clearTimeout(t);
  }, [msg]);
  return [msg, setMsg] as const;
}

const errText = (e: unknown) => {
  const m = String((e as Error)?.message ?? e);
  if (/insufficient funds/i.test(m)) return "This wallet is out of Sepolia gas.";
  return m.split("\n")[0].slice(0, 160);
};

export default function App() {
  const g = useGame();
  const [toast, setToast] = useToast();
  const [ritual, setRitual] = useState<null | { phase: "opening" | "dealt" | "failed"; ids: number[]; hash?: string; error?: string }>(null);

  const startRitual = useCallback(
    async (kind: "starter" | "pack") => {
      setRitual({ phase: "opening", ids: [] });
      try {
        let res: { hash: string; ids: number[] };
        if (kind === "starter") {
          try {
            res = await welcome();
          } catch (e) {
            // No steward available: fall back to paying for it ourselves if this wallet has gas.
            if (g.player && g.player.eth > 0n) res = await claimStarter();
            else throw e;
          }
        } else {
          res = await openPack();
        }
        await g.refresh();
        setRitual({ phase: "dealt", ids: res.ids, hash: res.hash });
      } catch (e) {
        setRitual({ phase: "failed", ids: [], error: errText(e) });
      }
    },
    [g],
  );

  if (!g.loaded) return <Loading />;

  if (ritual) {
    return (
      <PackRitual
        ritual={ritual}
        cards={g.cards}
        powers={g.powers}
        onPeek={g.peekAll}
        onRetry={() => startRitual(g.player?.hasStarter ? "pack" : "starter")}
        onDone={() => setRitual(null)}
      />
    );
  }

  if (!g.player?.hasStarter) {
    return <Frontispiece offline={g.offline} onBegin={() => startRitual("starter")} />;
  }

  return <Table g={g} toast={toast} setToast={setToast} onPack={() => startRitual("pack")} />;
}

function Loading() {
  return (
    <div className="ritual">
      <div className="stage">
        <div className="status">Opening the folio…</div>
      </div>
    </div>
  );
}

// ───────────────────────────── Frontispiece ─────────────────────────────

function Frontispiece({ onBegin, offline }: { onBegin: () => void; offline: boolean }) {
  const show = [6, 1, 8];
  return (
    <main className="frontis">
      <div className="plate">
        <div className="kicker">A field guide to the unmeasured</div>
        <h1>Veilborn</h1>
        <div className="specimens" aria-hidden>
          {show.map((s, i) => (
            <div
              key={s}
              className="specimen"
              style={{
                maskImage: `url(${artFor(s)})`,
                WebkitMaskImage: `url(${artFor(s)})`,
                backgroundColor: ["var(--ember)", "var(--tide)", "var(--moss)"][i],
              }}
            />
          ))}
        </div>
        <p className="lede">Every creature's strength is sealed onchain. Your rivals can't see it, the chain can't see it, and neither can we.</p>
        <button className="btn" onClick={onBegin} disabled={offline}>
          Open your first pack
        </button>
        <div className="faint" style={{ marginTop: 12, fontSize: 15 }}>
          Free. No wallet to install. Plays on Ethereum Sepolia.
        </div>
        <div className="rules">
          <div>
            <b>Sealed</b>Each creature is born with a power from 1 to 64, rolled by encrypted onchain randomness. Only you can peek at yours.
          </div>
          <div>
            <b>Blind battles</b>Pick any rival. The contract compares two hidden powers and announces only the winner. Nothing else ever leaks.
          </div>
          <div>
            <b>Read the record</b>All anyone can see is a creature's wins and losses. Decide who is bluffing.
          </div>
        </div>
      </div>
      <div className="colophon">{DISCLAIMER}</div>
    </main>
  );
}

// ───────────────────────────── Pack ritual ─────────────────────────────

function PackRitual({
  ritual,
  cards,
  powers,
  onPeek,
  onRetry,
  onDone,
}: {
  ritual: { phase: "opening" | "dealt" | "failed"; ids: number[]; hash?: string; error?: string };
  cards: Creature[];
  powers: Record<number, number>;
  onPeek: () => Promise<void>;
  onRetry: () => void;
  onDone: () => void;
}) {
  const dealt = ritual.ids.map((id) => cards.find((c) => c.id === id)).filter(Boolean) as Creature[];
  const [peeked, setPeeked] = useState(false);
  const peek = () => {
    setPeeked(true);
    onPeek().catch(() => {});
  };
  return (
    <div className="ritual" role="dialog" aria-modal aria-label="Opening a pack">
      <div className="stage">
        {ritual.phase === "opening" && (
          <>
            <div className="parcel" aria-hidden>
              <Seal seed={7} interactive={false} />
            </div>
            <div className="status" aria-live="polite">
              Three creatures are being born in the dark.
              <small>Their power is rolled by FHE randomness inside the transaction. Nobody sees it.</small>
            </div>
          </>
        )}
        {ritual.phase === "dealt" && (
          <>
            <div className="dealt">
              {dealt.map((c) => (
                <Card key={c.id} c={c} power={powers[c.id]} peekable onPeek={peek} />
              ))}
            </div>
            <div className="status" aria-live="polite">
              {peeked ? "Only you will ever see that number." : "Press and hold a seal to peek."}
              <small>
                {peeked ? "Let go and it seals again." : "Your strength is sealed from everyone else."}
                {ritual.hash && (
                  <>
                    {" "}
                    ·{" "}
                    <a href={txUrl(ritual.hash)} target="_blank" rel="noreferrer">
                      birth transaction
                    </a>
                  </>
                )}
              </small>
            </div>
            <button className="btn" onClick={onDone} style={{ marginTop: 18 }}>
              Take them to the arena
            </button>
          </>
        )}
        {ritual.phase === "failed" && (
          <>
            <div className="status">The pack would not open.</div>
            <p className="muted">{ritual.error}</p>
            <div className="drawer-actions" style={{ justifyContent: "center" }}>
              <button className="btn" onClick={onRetry}>
                Try again
              </button>
              <button className="btn ghost" onClick={onDone}>
                Back
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ───────────────────────────── Table ─────────────────────────────

type G = ReturnType<typeof useGame>;

function Table({ g, toast, setToast, onPack }: { g: G; toast: string | null; setToast: (s: string) => void; onPack: () => void }) {
  const [selected, setSelected] = useState<number | null>(null);
  const [duel, setDuel] = useState<{ a: number; d: number; key: number } | null>(null);
  const [fusing, setFusing] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "edge" | "fresh" | "proven">("all");
  const [now, setNow] = useState(() => Date.now() / 1000);
  const [manual, setManual] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, []);

  // Default to your strongest creature (once you've peeked) so the first fight is a fair one.
  const [userPicked, setUserPicked] = useState(false);
  useEffect(() => {
    if (!g.mine.length) return setSelected(null);
    const known = g.mine.filter((c) => g.powers[c.id] !== undefined);
    const strongest = known.length ? known.reduce((a, b) => (g.powers[b.id] > g.powers[a.id] ? b : a)) : g.mine[0];
    const gone = selected !== null && !g.mine.some((c) => c.id === selected);
    if (selected === null || gone || !userPicked) {
      if (strongest.id !== selected) setSelected(strongest.id);
    }
  }, [g.mine, g.powers, selected, userPicked]);

  const mineSel = g.mine.find((c) => c.id === selected) ?? null;
  const byId = useMemo(() => new Map(g.cards.map((c) => [c.id, c])), [g.cards]);

  const arena = useMemo(() => {
    let list = g.others.slice();
    if (mineSel && filter === "edge") list = list.filter((c) => beats(mineSel.element, c.element));
    if (filter === "fresh") list = list.filter((c) => c.wins + c.losses === 0);
    if (filter === "proven") list = list.filter((c) => c.wins >= 3);
    return list.sort((x, y) => y.bornAt - x.bornAt);
  }, [g.others, mineSel, filter]);

  const freeIn = Math.max(0, (g.player?.freeAt ?? 0) - now);
  const fmt = (s: number) => `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;

  const peekPurse = () => g.peekAll().catch(() => setToast("Couldn't reach the decryption service. Try again."));

  async function doFuse(a: number, b: number) {
    setBusy("Binding two creatures into one…");
    try {
      const { id } = await fuse(a, b);
      await g.refresh();
      setSelected(id ?? null);
      setToast("A new creature was born from two. Its power is at least the stronger's.");
    } catch (e) {
      setToast(errText(e));
    } finally {
      setBusy(null);
      setFusing(null);
    }
  }

  async function doUnveil(c: Creature) {
    if (!confirm("Unveil this creature's power to everyone, forever? Rivals will know exactly what they face.")) return;
    setBusy("Breaking the seal in public…");
    try {
      const handle = await requestUnveil(c.id);
      const p = await recordUnveil(c.id, handle);
      await g.refresh();
      setToast(`Unveiled. Everyone now knows its power is ${p}.`);
    } catch (e) {
      setToast(errText(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="shell">
      <header className="masthead">
        <h1 className="wordmark">Veilborn</h1>
        <div className="meta">
          <button className="purse" onPointerDown={peekPurse} title="Your Shards are an ERC-7984 confidential token. Only you can read the balance.">
            <span className="sc muted" style={{ fontSize: 15 }}>
              Shards
            </span>
            <span className={`amount${g.shards === null ? " sealed" : ""}`}>{g.shards ?? "···"}</span>
          </button>
          <a className="mono faint" href={addrUrl(account.address)} target="_blank" rel="noreferrer">
            {short(account.address)}
          </a>
          <button className="linkish" onClick={() => setManual((m) => !m)} style={{ fontSize: 16 }}>
            {manual ? "Close the manual" : "How it works"}
          </button>
        </div>
      </header>

      {manual && <Manual />}

      <div className="table">
        <div>
          <div className="section-head">
            <h2>Your folio</h2>
            <span className="aside">
              {fusing !== null ? "Pick a second creature to bind with." : "Tap a creature to send it. Hold a seal to peek."}
            </span>
          </div>
          <div className="section-rule" />
          <div className="folio">
            {g.mine.map((c) => (
              <Card
                key={c.id}
                c={c}
                power={g.powers[c.id]}
                peekable
                onPeek={() => g.peekAll().catch(() => setToast("Couldn't reach the decryption service. Try again."))}
                selected={selected === c.id}
                dim={fusing !== null && fusing === c.id}
                onClick={() => {
                  if (fusing !== null && fusing !== c.id) return doFuse(fusing, c.id);
                  setUserPicked(true);
                  setSelected(c.id);
                }}
              />
            ))}
          </div>

          <div className="drawer-actions">
            <button className="btn" onClick={onPack} disabled={!!busy}>
              {freeIn <= 0 ? "Open a free pack" : "Open a pack · 5 Shards"}
            </button>
            {freeIn > 0 && <span className="faint">next free pack in {fmt(freeIn)}</span>}
            <span style={{ flex: 1 }} />
            {mineSel && fusing === null && g.mine.length >= 2 && (
              <button className="btn ghost small" onClick={() => setFusing(mineSel.id)} disabled={!!busy}>
                Fuse
              </button>
            )}
            {fusing !== null && (
              <button className="btn ghost small" onClick={() => setFusing(null)}>
                Cancel fusing
              </button>
            )}
            {mineSel && !mineSel.unveiledPower && (
              <button className="btn ghost small" onClick={() => doUnveil(mineSel)} disabled={!!busy}>
                Unveil
              </button>
            )}
          </div>
          {busy && <div className="notice">{busy}</div>}

          <div className="section-head">
            <h2>The arena</h2>
            <span className="aside">
              {mineSel ? `${creatureName(mineSel.species, mineSel.id)} is ready.` : "Choose one of yours first."} Their keepers needn't be online.
            </span>
          </div>
          <div className="section-rule" />
          <div className="arena-tools">
            {(
              [
                ["all", "Everyone"],
                ["edge", "Element edge"],
                ["fresh", "Untested"],
                ["proven", "Three wins or more"],
              ] as const
            ).map(([k, label]) => (
              <button key={k} className="chip" aria-pressed={filter === k} onClick={() => setFilter(k)}>
                {label}
              </button>
            ))}
            <span className="faint" style={{ marginLeft: "auto" }}>
              {arena.length} creatures
            </span>
          </div>
          {arena.length === 0 ? (
            <div className="empty">No rivals match. Try another filter.</div>
          ) : (
            <div className="folio">
              {arena.map((c) => {
                const edge = mineSel ? (beats(mineSel.element, c.element) ? "good" : beats(c.element, mineSel.element) ? "bad" : null) : null;
                const wild = c.owner.toLowerCase() === WILDS;
                return (
                  <Card key={c.id} c={c} ownerTag={wild ? "Wild" : short(c.owner)}>
                    <div className="matchup">
                      <button
                        className="btn"
                        disabled={!mineSel || !!busy}
                        onClick={() => mineSel && setDuel({ a: mineSel.id, d: c.id, key: Date.now() })}
                        title={edge === "good" ? "Your element has the edge: +10" : edge === "bad" ? "Their element has the edge: +10 to them" : "No element edge"}
                      >
                        Challenge{edge === "good" ? " ▲" : edge === "bad" ? " ▼" : ""}
                      </button>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>

        <aside className="ledger-col">
          <div className="section-head">
            <h2>Ledger</h2>
          </div>
          <div className="section-rule" />
          <Ledger g={g} byId={byId} />
        </aside>
      </div>

      <footer className="colophon" style={{ marginTop: 60 }}>
        {DISCLAIMER} Your game wallet lives in this browser only.
      </footer>

      {duel && byId.get(duel.a) && byId.get(duel.d) && (
        <Duel
          key={duel.key}
          attacker={byId.get(duel.a)!}
          defender={byId.get(duel.d)!}
          myPower={g.powers[duel.a]}
          onSettled={() => g.refresh()}
          onRematch={() => {
            g.refreshShards().catch(() => {});
            setDuel({ ...duel, key: Date.now() });
          }}
          onClose={(changed) => {
            setDuel(null);
            if (changed) {
              g.refresh();
              g.refreshShards().catch(() => {});
            }
          }}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}

function Ledger({ g, byId }: { g: G; byId: Map<number, Creature> }) {
  if (!g.battles.length) return <div className="empty">No battles yet. Be the first name in the ledger.</div>;
  const ago = (t: number) => {
    const s = Math.max(1, Math.floor(Date.now() / 1000 - t));
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    if (s < 86400) return `${Math.floor(s / 3600)}h`;
    return `${Math.floor(s / 86400)}d`;
  };
  const nm = (id: number) => {
    const c = byId.get(id);
    return c ? SPECIES[c.species].name : `No. ${id + 1}`;
  };
  return (
    <div className="ledger">
      <ol>
        {g.battles.map((b) => {
          const mine = b.challenger.toLowerCase() === me || b.defenderOwner.toLowerCase() === me;
          return (
            <li key={b.id} className={mine ? "mine" : ""}>
              <span className="line">
                {b.settled ? (
                  b.attackerWon ? (
                    <>
                      <b>{nm(b.attacker)}</b> overcame <b>{nm(b.defender)}</b>
                    </>
                  ) : (
                    <>
                      <b>{nm(b.defender)}</b> held against <b>{nm(b.attacker)}</b>
                    </>
                  )
                ) : (
                  <>
                    <b>{nm(b.attacker)}</b> challenged <b>{nm(b.defender)}</b>
                    <span className="faint"> · awaiting proof</span>
                  </>
                )}
              </span>
              <span className="when">{ago(b.at)}</span>
              <span className="sub">
                {short(b.challenger)} → {short(b.defenderOwner)}
                {b.challenger.toLowerCase() === me ? " · you attacked" : b.defenderOwner.toLowerCase() === me ? " · you defended" : ""}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Manual() {
  return (
    <section className="manual notice" style={{ marginTop: 22 }}>
      <h3 style={{ marginTop: 4 }}>What is secret, and from whom</h3>
      <p>
        <b>Power</b> is an encrypted number on Ethereum Sepolia, rolled with Zama's FHE randomness when the creature is born. Only its keeper can
        decrypt it. <b>Shards</b> are an ERC-7984 confidential token: nobody can see how many you hold. <b>Battles</b> add each side's power, a
        hidden fury roll of 0 to 15 and a +10 element edge ({ELEMENTS.map((e) => e.name).join(" › ")} › {ELEMENTS[0].name}), compare them as
        ciphertexts, and publish one bit: who won. The Zama KMS signs that bit, and the contract checks the signature before any record changes.
      </p>
      <h3>Why it can't exist on a normal chain</h3>
      <p>
        A creature's power is used in every fight it ever has and is never revealed. On a transparent chain the first rival would read it. With
        commit-reveal it would have to be revealed at the first fight. Here the contract fights for you while you're away, without ever learning
        what it's comparing.
      </p>
      <h3>Moves</h3>
      <p>
        <b>Challenge</b> costs 1 Shard; a win pays 3, a successful defence pays its keeper 1. <b>Fuse</b> two creatures into one with the stronger
        power plus a hidden surge of 0 to 7. <b>Unveil</b> publishes a power forever: a known monster scares challengers off, a known weakling
        gets hunted. Packs are free every 6 hours, otherwise 5 Shards.
      </p>
    </section>
  );
}
