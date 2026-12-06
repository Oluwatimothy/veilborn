import { useEffect, useRef, useState } from "react";
import type { Hex } from "viem";
import { ELEMENTS, creatureName } from "../lib/bestiary";
import { short, txUrl } from "../lib/chain";
import { beats, challenge, revealOutcome, settle, type Creature } from "../lib/game";
import { Card } from "./Card";

type Phase = "march" | "weigh" | "won" | "lost" | "error";

const LINES: Record<Phase, string> = {
  march: "Your creature steps into the ring.",
  weigh: "The chain weighs two secrets it cannot read.",
  won: "Victory. Neither strength was ever shown.",
  lost: "Defeat. Their secret held, and so did yours.",
  error: "The ring went quiet.",
};

interface Props {
  attacker: Creature;
  defender: Creature;
  myPower?: number | null;
  onClose: (changed: boolean) => void;
  onRematch: () => void;
  onSettled: () => void;
}

export function Duel({ attacker, defender, myPower, onClose, onRematch, onSettled }: Props) {
  const [phase, setPhase] = useState<Phase>("march");
  const [tx, setTx] = useState<Hex | null>(null);
  const [proof, setProof] = useState<Hex | null>(null);
  const [err, setErr] = useState<string>("");
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const { hash, battleId, handle } = await challenge(attacker.id, defender.id);
        setTx(hash);
        setPhase("weigh");
        const { attackerWon, proof } = await revealOutcome(handle);
        setProof(proof);
        setPhase(attackerWon ? "won" : "lost");
        // Make the record permanent onchain without making the player wait for it.
        settle(battleId, attackerWon, proof)
          .then(onSettled)
          .catch(() => {
            /* any client can settle later */
          });
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        setErr(/insufficient funds/i.test(msg) ? "Your wallet is out of gas. Top it up from the purse menu." : msg.split("\n")[0].slice(0, 180));
        setPhase("error");
      }
    })();
  }, [attacker.id, defender.id, onSettled]);

  const done = phase === "won" || phase === "lost";
  const edge = beats(attacker.element, defender.element) ? "good" : beats(defender.element, attacker.element) ? "bad" : null;
  const step = { march: 1, weigh: 2, won: 3, lost: 3, error: 0 }[phase];

  return (
    <div className={`duel${phase === "weigh" ? " clash" : ""}`} role="dialog" aria-modal aria-label="Battle">
      <div style={{ width: "100%" }}>
        <div className="ring">
          <div className={`side left${phase === "lost" ? " loser" : ""}`}>
            <Card c={attacker} power={myPower} peekable />
          </div>
          <div className="vs" style={{ visibility: done ? "hidden" : "visible" }}>
            vs
          </div>
          <div className={`side right${phase === "won" ? " loser" : ""}`}>
            <Card c={defender} />
          </div>
        </div>

        <div className="narration" aria-live="polite">
          {done && (
            <div style={{ position: "relative", height: 0 }}>
              <span className={`stamp ${phase === "won" ? "win" : "loss"}`} style={{ top: -170 }}>
                {phase === "won" ? "Victorious" : "Repelled"}
              </span>
            </div>
          )}
          <div className="line">{phase === "error" ? err || LINES.error : LINES[phase]}</div>
          {phase === "march" && (
            <div className="muted" style={{ marginTop: 8, fontSize: 16 }}>
              {creatureName(attacker.species, attacker.id)} against {creatureName(defender.species, defender.id)}
              {edge === "good" && <> · {ELEMENTS[attacker.element].name} {ELEMENTS[attacker.element].verb} {ELEMENTS[defender.element].name}, +10</>}
              {edge === "bad" && <> · {ELEMENTS[defender.element].name} {ELEMENTS[defender.element].verb} {ELEMENTS[attacker.element].name}, +10 to them</>}
            </div>
          )}
          {phase === "weigh" && (
            <div className="muted" style={{ marginTop: 8, fontSize: 16 }}>
              Each side rolls a hidden fury of 0 to 15. Only the winner will be revealed.
            </div>
          )}
          {phase === "won" && <div className="muted" style={{ marginTop: 8 }}>3 Shards slipped into your sealed purse.</div>}
          {phase === "lost" && <div className="muted" style={{ marginTop: 8 }}>The defender's keeper earns a Shard. Yours cost one.</div>}
          {done && proof && (
            <div className="proof">
              Outcome signed by the Zama KMS · proof {short(proof)} · verified onchain by FHE.checkSignatures
            </div>
          )}
          <div className="steps" aria-hidden>
            {[1, 2, 3].map((s) => (
              <span key={s} className={s <= step ? "on" : ""} />
            ))}
          </div>
          <div className="actions">
            {done && (
              <>
                <button className="btn" onClick={onRematch} autoFocus>
                  Fight again
                </button>
                <button className="btn ghost" onClick={() => onClose(true)}>
                  Back to the table
                </button>
              </>
            )}
            {phase === "error" && (
              <button className="btn ghost" onClick={() => onClose(false)} autoFocus>
                Back to the table
              </button>
            )}
            {tx && (
              <a className="linkish" href={txUrl(tx)} target="_blank" rel="noreferrer" style={{ alignSelf: "center", fontSize: 15 }}>
                See the transaction
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
