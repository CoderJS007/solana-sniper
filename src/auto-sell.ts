import { Connection, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import axios from 'axios';
import { PumpFunSDK } from 'pumpdotfun-sdk';
import { positions, removePosition, Position } from './positions';
import { sellToken } from './trader';
import { logger } from './logger';
import {
  AUTO_SELL_TIMEOUT_MS,
  STOP_LOSS_GRACE_MS,
  STOP_LOSS_PCT,
  TP_LEVELS,
  DRY_RUN,
} from './config';

const SOL_MINT         = 'So11111111111111111111111111111111111111112';
const SELL_DEBOUNCE_MS = 1_000;  // reduced from 3s — faster retry after 429 fast-fail
const FALLBACK_MS      = 30_000;

const JUPITER_ENDPOINTS = [
  'https://api.jup.ag/swap/v1/quote',
];

interface TradeEvent {
  mint:                 PublicKey;
  virtualSolReserves:   { toString(): string };
  virtualTokenReserves: { toString(): string };
}

// ── AMM formula — exact SOL receivable selling `tokenAmount` at current curve state ──
function calcSolOut(tokenAmount: bigint, vSol: bigint, vTokens: bigint): bigint {
  if (vTokens === 0n) return 0n;
  return (vSol * tokenAmount) / (vTokens + tokenAmount);
}

// ── Price-based P&L ─────────────────────────────────────────────────────────
// Scales the current value of REMAINING tokens back to the full original position size.
// This means all TP thresholds are always relative to the original entry price,
// regardless of how many tokens remain after earlier partial sells.
//
// Example: bought 1000 tokens for 0.025 SOL (0.000025 SOL/token)
//   After TP1 sold 500 tokens: tokenAmount = 500, originalAmount = 1000
//   If remaining 500 tokens are now worth 0.020 SOL:
//     → scaled = 0.020 * 1000 / 500 = 0.040 SOL (what 1000 tokens would be worth)
//     → pnlPct = (0.040 - 0.025) / 0.025 * 100 = +60%
//   So TP2 (+100%) correctly hasn't fired yet, even though we hold fewer tokens.
function pricePnl(pos: Position, currentForRemaining: bigint): number {
  if (pos.tokenAmount === 0n) return 0;
  const scaled = (currentForRemaining * pos.originalAmount) / pos.tokenAmount;
  return (Number(scaled - pos.entryLamports) / Number(pos.entryLamports)) * 100;
}

// Jupiter quote — used for graduated tokens / fallback poll only
async function jupiterQuote(mint: string, tokenAmount: bigint): Promise<bigint | null> {
  for (const ep of JUPITER_ENDPOINTS) {
    try {
      const res = await axios.get(ep, {
        params: { inputMint: mint, outputMint: SOL_MINT, amount: tokenAmount.toString(), slippageBps: 300 },
        timeout: 5_000,
      });
      const raw = res.data?.outAmount;
      if (raw != null) return BigInt(raw);
    } catch { continue; }
  }
  return null;
}

// ── Shared rule evaluator ────────────────────────────────────────────────────
async function evaluateAndAct(
  pos: Position,
  mintKey: string,
  currentForRemaining: bigint,
  sdk: PumpFunSDK,
  connection: Connection,
): Promise<void> {
  const now     = Date.now();
  const elapsed = now - pos.entryTime;

  if (now - pos.lastSellAttemptAt < SELL_DEBOUNCE_MS) return;

  const pnlPct = pricePnl(pos, currentForRemaining);

  logger.info('position_check', {
    name:       pos.name,
    pnlPct:     pnlPct.toFixed(1) + '%',
    tpLevel:    pos.tpLevel,
    currentSol: (Number(currentForRemaining) / LAMPORTS_PER_SOL).toFixed(5),
    elapsedSec: Math.round(elapsed / 1000),
  });

  let reason:       string | null = null;
  let tokensToSell: bigint        = 0n;
  let isFullExit                  = false;

  // ── Take-profit ladder ──
  const nextTp = TP_LEVELS[pos.tpLevel];
  if (nextTp && pnlPct >= nextTp.triggerPct) {
    reason = `TP${pos.tpLevel + 1} +${pnlPct.toFixed(1)}% → sell ${nextTp.sellPct}% of position`;
    tokensToSell = (pos.originalAmount * BigInt(nextTp.sellPct)) / 100n;
    if (tokensToSell > pos.tokenAmount) tokensToSell = pos.tokenAmount;
    isFullExit = tokensToSell >= pos.tokenAmount;

  // ── Stop loss ──
  } else if (pnlPct <= -STOP_LOSS_PCT && elapsed >= STOP_LOSS_GRACE_MS) {
    reason       = `SL ${pnlPct.toFixed(1)}%`;
    tokensToSell = pos.tokenAmount;
    isFullExit   = true;

  // ── Timeout ──
  } else if (elapsed >= AUTO_SELL_TIMEOUT_MS && pnlPct < 10) {
    reason       = `timeout ${Math.round(elapsed / 1000)}s (${pnlPct.toFixed(1)}%)`;
    tokensToSell = pos.tokenAmount;
    isFullExit   = true;
  }

  if (!reason || tokensToSell === 0n) return;

  // Lock against concurrent sell triggers for the full duration of the sell+confirm.
  // Setting to far-future means the debounce blocks ALL new events while sell is in flight.
  // Reset to `now` on failure so normal retry resumes; on success, position is removed.
  pos.lastSellAttemptAt = now + 60_000;
  logger.info('auto_sell_trigger', { name: pos.name, reason, tokensToSell: tokensToSell.toString(), dryRun: DRY_RUN });

  // ── Dry-run: log the simulated sell without sending a transaction ──
  if (DRY_RUN) {
    const solBack    = (Number(currentForRemaining) / LAMPORTS_PER_SOL).toFixed(4);
    const solSpent   = (Number(pos.entryLamports) / LAMPORTS_PER_SOL).toFixed(4);
    const holdSec    = Math.round(elapsed / 1000);
    console.log(`\x1b[35m[DRY SELL]\x1b[0m ${pos.name} | ${reason} | pnl=${pnlPct.toFixed(1)}% ~${solBack} SOL back`);
    logger.trade('dry_sell', {
      mint: mintKey, name: pos.name, reason,
      pnlPct:   pnlPct.toFixed(1),
      solSpent, solBack,
      holdSec,
      outcome:  pnlPct >= 0 ? 'profit' : 'loss',
    });
    if (isFullExit) {
      removePosition(mintKey);
    } else {
      pos.tpLevel++;
      pos.tokenAmount -= tokensToSell;
    }
    return;
  }

  const sig = await sellToken(sdk, connection, new PublicKey(mintKey), tokensToSell, pos.name);

  if (sig) {
    const colour = pnlPct >= 0 ? '\x1b[32m' : '\x1b[31m';
    console.log(`${colour}[SELL]\x1b[0m ${pos.name} | ${reason}\n       https://solscan.io/tx/${sig}`);

    if (isFullExit) {
      removePosition(mintKey);
    } else {
      pos.tpLevel++;
      pos.tokenAmount -= tokensToSell;
    }
  } else {
    pos.lastSellAttemptAt = now;
  }
}

// ── Main entry point ─────────────────────────────────────────────────────────
export function startAutoSellMonitor(sdk: PumpFunSDK, connection: Connection): void {
  const tpSummary = TP_LEVELS.map((t, i) =>
    `TP${i + 1}:+${t.triggerPct}%→sell ${t.sellPct}%`
  ).join(' | ');

  logger.info('auto_sell_start', {
    mode:        'realtime tradeEvent + 30s fallback',
    slGraceSec:   STOP_LOSS_GRACE_MS / 1000,
    stopLossPct: `-${STOP_LOSS_PCT}%`,
    levels:       tpSummary,
    timeoutSec:   AUTO_SELL_TIMEOUT_MS / 1000,
  });

  // ── Real-time: fires on every bonding curve trade ──
  sdk.addEventListener('tradeEvent', async (event: TradeEvent) => {
    const mintKey = event.mint.toBase58();
    const pos     = positions.get(mintKey);
    if (!pos) return;

    const vSol    = BigInt(event.virtualSolReserves.toString());
    const vTokens = BigInt(event.virtualTokenReserves.toString());
    const current = calcSolOut(pos.tokenAmount, vSol, vTokens);

    await evaluateAndAct(pos, mintKey, current, sdk, connection);
  });

  // ── Fallback poll every 30s — timeout detection + graduated tokens ──
  setInterval(async () => {
    if (positions.size === 0) return;

    await Promise.all(Array.from(positions.keys()).map(async (mintKey) => {
      const pos = positions.get(mintKey);
      if (!pos) return;
      if (Date.now() - pos.entryTime < FALLBACK_MS) return;

      const current = await jupiterQuote(mintKey, pos.tokenAmount);
      if (!current) return;

      await evaluateAndAct(pos, mintKey, current, sdk, connection);
    }));
  }, FALLBACK_MS);
}
