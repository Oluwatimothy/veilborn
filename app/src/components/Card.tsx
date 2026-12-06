import { useEffect, useRef, useState, type ReactNode } from "react";
import { SPECIES, artFor, creatureName, roman } from "../lib/bestiary";
import type { Creature, Element } from "../lib/game";

export function Glyph({ element }: { element: Element }) {
  // Hand-drawn element marks: a flame, a wave, a sprig.
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg viewBox="0 0 24 24" className="glyph" aria-hidden>
      {element === 0 && (
        <path {...common} d="M12 21c-4 0-6.5-2.6-6.5-6 0-3.6 3-5.4 3.8-9 2.4 1.4 3.2 3.6 3 5.6 1-.6 1.8-1.8 2-3.2 2 1.8 3.2 4 3.2 6.6 0 3.4-2.5 6-5.5 6z" />
      )}
      {element === 1 && (
        <path {...common} d="M3 9.5c2.2-2 4.3-2 6.5 0s4.3 2 6.5 0 4.3-2 5 0M3 15c2.2-2 4.3-2 6.5 0s4.3 2 6.5 0 4.3-2 5 0" />
      )}
      {element === 2 && (
        <path {...common} d="M12 21V9m0 4c-3.5 0-6-2.4-6-6 3.6 0 6 2.4 6 6zm0-2c3.2 0 5.6-2.2 5.6-5.6-3.4 0-5.6 2.2-5.6 5.6z" />
      )}
    </svg>
  );
}

/** An irregular wax blob, stable per card so seals don't look stamped by a machine. */
function waxPath(seed: number) {
  const pts: string[] = [];
  const n = 18;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const jitter = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453;
    const r = 44 + (jitter - Math.floor(jitter)) * 6;
    pts.push(`${50 + Math.cos(a) * r},${50 + Math.sin(a) * r}`);
  }
  return `M${pts.join("L")}Z`;
}

export type SealState = "sealed" | "pending" | "open" | "public";

interface SealProps {
  seed: number;
  value?: number | null;
  publicValue?: number;
  onPeekStart?: () => void;
  interactive?: boolean;
  mark?: string;
}

/** Press and hold to peek, like lifting the corner of your hole cards. Release to reseal. */
export function Seal({ seed, value, publicValue, onPeekStart, interactive = true, mark = "V" }: SealProps) {
  const [held, setHeld] = useState(false);
  const isPublic = publicValue !== undefined && publicValue > 0;
  const known = typeof value === "number";
  const state: SealState = isPublic ? "public" : held && known ? "open" : held && !known ? "pending" : "sealed";

  const start = (e: React.PointerEvent | React.KeyboardEvent) => {
    if (!interactive || isPublic) return;
    e.stopPropagation();
    setHeld(true);
    onPeekStart?.();
  };
  const end = () => setHeld(false);

  useEffect(() => {
    if (!held) return;
    const up = () => setHeld(false);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [held]);

  const shown = isPublic ? (publicValue === 255 ? 0 : publicValue) : value;

  return (
    <div
      className={`seal ${state}`}
      role={interactive && !isPublic ? "button" : undefined}
      tabIndex={interactive && !isPublic ? 0 : -1}
      aria-label={isPublic ? `Power ${shown}, unveiled to everyone` : "Sealed power. Press and hold to peek."}
      onPointerDown={start}
      onKeyDown={(e) => (e.key === " " || e.key === "Enter") && !e.repeat && start(e)}
      onKeyUp={(e) => (e.key === " " || e.key === "Enter") && end()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {!isPublic && (
        <svg viewBox="0 0 100 100" aria-hidden>
          <path className="wax" d={waxPath(seed)} />
          <circle className="wax-ring" cx="50" cy="50" r="31" />
          <text className="wax-mark" x="50" y="62" textAnchor="middle" fontSize="34">
            {mark}
          </text>
        </svg>
      )}
      <span className="value">{shown ?? ""}</span>
    </div>
  );
}

interface CardProps {
  c: Creature;
  power?: number | null;
  onPeek?: () => void;
  peekable?: boolean;
  selected?: boolean;
  dim?: boolean;
  onClick?: () => void;
  ownerTag?: string;
  children?: ReactNode;
  hint?: string;
}

export function Card({ c, power, onPeek, peekable = false, selected, dim, onClick, ownerTag, children, hint }: CardProps) {
  const sp = SPECIES[c.species];
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={ref}
      className={`card${onClick ? " clickable" : ""}${selected ? " selected" : ""}${dim ? " dim" : ""}`}
      data-el={c.element}
      onClick={onClick}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={(e) => onClick && e.key === "Enter" && onClick()}
      aria-pressed={onClick ? !!selected : undefined}
    >
      {ownerTag && <span className="owner-tag">{ownerTag}</span>}
      <div className="frame">
        <div className="top">
          <span>No. {roman(c.id + 1)}</span>
          <Glyph element={c.element} />
        </div>
        <div className="art" style={{ maskImage: `url(${artFor(c.species)})`, WebkitMaskImage: `url(${artFor(c.species)})` }} />
        <div>
          <p className="name">{creatureName(c.species, c.id)}</p>
          <div className="latin">{sp?.latin}</div>
          <div className="foot" style={{ marginTop: "3cqi" }}>
            <div className="record">
              <b>{c.wins}</b> won
              <br />
              <b>{c.losses}</b> lost
            </div>
            <Seal
              seed={c.id + 1}
              value={power}
              publicValue={c.unveiledPower || undefined}
              interactive={peekable}
              onPeekStart={onPeek}
            />
          </div>
        </div>
      </div>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}
