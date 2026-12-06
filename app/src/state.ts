import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Hex } from "viem";
import { account } from "./lib/chain";
import {
  decryptMine,
  readArena,
  readBattles,
  readHandles,
  readPlayer,
  revealOutcome,
  settle,
  type BattleRow,
  type Creature,
} from "./lib/game";

export interface Me {
  hasStarter: boolean;
  freeAt: number;
  balanceHandle: Hex;
  eth: bigint;
}

const me = account.address.toLowerCase();

export function useGame() {
  const [player, setPlayer] = useState<Me | null>(null);
  const [cards, setCards] = useState<Creature[]>([]);
  const [battles, setBattles] = useState<BattleRow[]>([]);
  const [powers, setPowers] = useState<Record<number, number>>({});
  const [shards, setShards] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [offline, setOffline] = useState(false);
  const handles = useRef<Record<number, Hex>>({});
  const peeking = useRef<Promise<void> | null>(null);
  const settling = useRef<Set<number>>(new Set());

  const refresh = useCallback(async () => {
    try {
      const [p, arena, ledger] = await Promise.all([readPlayer(account.address), readArena(), readBattles()]);
      setPlayer(p);
      setCards(arena);
      setBattles(ledger);
      setOffline(false);
    } catch (e) {
      console.warn("refresh failed", e);
      setOffline(true);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 9_000);
    const onVis = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [refresh]);

  const mine = useMemo(() => cards.filter((c) => c.owner.toLowerCase() === me), [cards]);
  const others = useMemo(() => cards.filter((c) => c.owner.toLowerCase() !== me), [cards]);

  /** One silent signature unseals every card you own and your Shard purse. */
  const peekAll = useCallback(async () => {
    if (peeking.current) return peeking.current;
    const run = (async () => {
      const ids = mine.map((c) => c.id).filter((id) => powers[id] === undefined);
      const fresh = await readHandles(ids);
      Object.assign(handles.current, fresh);
      const list = [...Object.values(fresh)];
      const bal = player?.balanceHandle;
      if (bal && !/^0x0+$/.test(bal)) list.push(bal);
      const clear = await decryptMine(list);
      setPowers((prev) => {
        const next = { ...prev };
        for (const id of ids) {
          const h = fresh[id]?.toLowerCase();
          if (h && clear[h] !== undefined) next[id] = Number(clear[h]);
        }
        return next;
      });
      if (bal) setShards(clear[bal.toLowerCase()] !== undefined ? Number(clear[bal.toLowerCase()]) : 0);
    })();
    peeking.current = run.finally(() => {
      peeking.current = null;
    });
    return peeking.current;
  }, [mine, powers, player]);

  const refreshShards = useCallback(async () => {
    const p = await readPlayer(account.address);
    setPlayer(p);
    if (/^0x0+$/.test(p.balanceHandle)) return setShards(0);
    const clear = await decryptMine([p.balanceHandle]);
    setShards(Number(clear[p.balanceHandle.toLowerCase()] ?? 0));
  }, []);

  /** Records only change once a proof lands onchain. Any client may post it; ours does so quietly. */
  useEffect(() => {
    const now = Date.now() / 1000;
    const stale = battles.filter((b) => !b.settled && now - b.at > 20 && !settling.current.has(b.id)).slice(0, 1);
    for (const b of stale) {
      settling.current.add(b.id);
      (async () => {
        try {
          const { attackerWon, proof } = await revealOutcome(b.result);
          await settle(b.id, attackerWon, proof);
          refresh();
        } catch {
          setTimeout(() => settling.current.delete(b.id), 60_000);
        }
      })();
    }
  }, [battles, refresh]);

  return {
    player,
    cards,
    mine,
    others,
    battles,
    powers,
    setPowers,
    shards,
    loaded,
    offline,
    refresh,
    peekAll,
    refreshShards,
    settling,
  };
}
