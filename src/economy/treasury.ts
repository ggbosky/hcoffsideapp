import type { LedgerKind, WorldState } from "../domain";

export interface TreasuryPosting {
  delta: number;
  kind: LedgerKind;
  reason: string;
  at: string;
  episode: number | null;
  refId: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Zaúčtuje pohyb v klubové kase (čistá funkce – vrací nový stav).
 * Kladné pohyby zvyšují `totalRaised` (od toho se odvíjí prahové milníky),
 * záporné `totalSpent`.
 */
export function postToTreasury(world: WorldState, p: TreasuryPosting): WorldState {
  if (p.delta === 0) return world;
  const next = structuredClone(world);
  const t = next.treasury;
  t.balance = round2(t.balance + p.delta);
  if (p.delta > 0) t.totalRaised = round2(t.totalRaised + p.delta);
  else t.totalSpent = round2(t.totalSpent - p.delta);
  t.ledger.push({ at: p.at, kind: p.kind, delta: p.delta, balanceAfter: t.balance, reason: p.reason, episode: p.episode, refId: p.refId });
  next.updatedAt = p.at;
  return next;
}

export const canAfford = (world: WorldState, cost: number) => world.treasury.balance >= cost;
