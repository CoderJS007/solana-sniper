import { PumpFunSDK } from 'pumpdotfun-sdk';
import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
import WebSocket from 'ws';
import fs from 'fs';
import path from 'path';
import { fetchAndFilter } from './metadata';
import { buyToken } from './trader';
import { logger } from './logger';
import { addPosition, findRawBalance, positions } from './positions';
import {
  wallet,
  BUY_AMOUNT_LAMPORTS,
  MIN_SOL_RESERVE_LAMPORTS,
  MAX_POSITIONS,
  SKIP_METADATA_FILTER,
  PUMPPORTAL_WS,
  MAX_CREATOR_BUY_PCT,
  MAX_ENTRY_MC_SOL,
  DRY_RUN,
} from './config';

// AMM formula: tokens received for `buyLamports` SOL given current reserves
function calcSimTokenAmount(buyLamports: bigint, vSol: bigint, vTokens: bigint): bigint {
  if (vSol === 0n || vTokens === 0n) return 0n;
  const n = vSol * vTokens;
  const i = vSol + buyLamports;
  const r = n / i + 1n;
  const s = vTokens - r;
  return s > 0n ? s : 0n;
}

// ── PumpPortal event (richer than pumpdotfun-sdk createEvent) ─────────────────
// Includes market cap, creator initial buy, and virtual reserves — all in the
// event itself, no extra RPC calls needed.
interface PumpPortalEvent {
  signature:             string;
  mint:                  string;
  traderPublicKey:       string;   // creator wallet
  txType:                string;   // "create" for new tokens
  initialBuy:            number;   // SOL spent by creator at launch (lamports)
  bondingCurveKey:       string;
  vTokensInBondingCurve: number;   // virtual token reserves
  vSolInBondingCurve:    number;   // virtual SOL reserves (lamports)
  marketCapSol:          number;   // market cap in SOL at detection time
  name:                  string;
  symbol:                string;
  uri:                   string;
  pool:                  string;
  slot?:                 number;
}

// ── Creator repeat-rug detection ──────────────────────────────────────────────
const CREATOR_REPEAT_MAX = 3;
const CREATOR_WINDOW_MS  = 10 * 60 * 1000;
const creatorHistory     = new Map<string, number[]>();

function checkCreator(creator: string, now: number): { ok: boolean; reason?: string } {
  const history = creatorHistory.get(creator) ?? [];
  const recent  = history.filter(t => now - t < CREATOR_WINDOW_MS);
  recent.push(now);
  creatorHistory.set(creator, recent);
  if (recent.length > CREATOR_REPEAT_MAX) {
    return { ok: false, reason: `serial rugger: ${recent.length} tokens in 10min from ${creator.slice(0, 8)}` };
  }
  return { ok: true };
}

// ── Creator initial-buy check (bundled rug detection) ─────────────────────────
function checkInitialBuy(initialBuyLamports: number, vSolLamports: number): { ok: boolean; reason?: string } {
  if (initialBuyLamports <= 0 || vSolLamports <= 0) return { ok: true };
  const pct = (initialBuyLamports / vSolLamports) * 100;
  if (pct > MAX_CREATOR_BUY_PCT) {
    return {
      ok: false,
      reason: `creator bought ${pct.toFixed(0)}% of curve at launch (${(initialBuyLamports / 1e9).toFixed(3)} SOL) — bundled rug`,
    };
  }
  return { ok: true };
}

export async function startListener(sdk: PumpFunSDK, connection: Connection): Promise<void> {
  // ── Balance cache ─────────────────────────────────────────────────────────
  const BALANCE_TTL_MS = 60_000;
  let cachedLamports   = await connection.getBalance(wallet.publicKey, 'processed');
  let balanceFetchedAt = Date.now();

  async function getBalance(): Promise<number> {
    if (Date.now() - balanceFetchedAt < BALANCE_TTL_MS) return cachedLamports;
    cachedLamports   = await connection.getBalance(wallet.publicKey, 'processed');
    balanceFetchedAt = Date.now();
    return cachedLamports;
  }

  function deductBalance(): void {
    cachedLamports -= Number(BUY_AMOUNT_LAMPORTS) + 5_000_000;
  }

  const pendingBuys    = new Set<string>();
  const processedMints = new Set<string>();

  function activeCount(): number {
    return positions.size + pendingBuys.size;
  }

  // ── Drain mode ────────────────────────────────────────────────────────────
  // When drain.flag exists: no new buys, existing positions close by bot rules.
  // Create:  npm run drain         (or: touch /root/sniper/drain.flag on VPS)
  // Cancel:  npm run drain:cancel  (or: rm /root/sniper/drain.flag on VPS)
  const DRAIN_FLAG = path.join(process.cwd(), 'drain.flag');
  let wasDraining  = false;

  function isDraining(): boolean {
    return fs.existsSync(DRAIN_FLAG);
  }

  // ── PumpPortal WebSocket with auto-reconnect ──────────────────────────────
  function connectPumpPortal(): void {
    const ws = new WebSocket(PUMPPORTAL_WS);

    ws.on('open', () => {
      ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
      logger.info('pumpportal_connected', { url: PUMPPORTAL_WS });
    });

    ws.on('message', async (raw) => {
      let event: PumpPortalEvent;
      try {
        event = JSON.parse(raw.toString());
      } catch { return; }

      // Only process new token creation events
      if (event.txType !== 'create' || !event.mint) return;

      const mintKey = event.mint;
      const { name, symbol, uri } = event;
      const now = Date.now();

      // ── Dedup ──
      if (processedMints.has(mintKey)) return;
      processedMints.add(mintKey);

      // ── Drain mode: no new buys ──
      if (isDraining()) {
        const open = activeCount();
        if (!wasDraining) {
          wasDraining = true;
          console.log(`\x1b[33m[DRAIN]\x1b[0m Active — no new buys. ${open} position(s) closing by bot rules.`);
        }
        if (open === 0) {
          console.log('\x1b[33m[DRAIN]\x1b[0m All positions closed. Safe to stop bot.');
        }
        return;
      }
      wasDraining = false;

      logger.info('token_detected', {
        mint: mintKey, name, symbol,
        mcSol: event.marketCapSol?.toFixed(1),
        creator: event.traderPublicKey?.slice(0, 8),
      });

      // ── Zero-latency pre-filters (all use event data, no RPC) ──

      // 1. No name/symbol = throwaway
      if (!name || !symbol) {
        logger.info('sniper_skip_no_name', { mint: mintKey });
        return;
      }

      // 2. Token already pumped above genesis price range
      if (event.marketCapSol && event.marketCapSol > MAX_ENTRY_MC_SOL) {
        logger.info('sniper_skip_mc_too_high', { mint: mintKey, name, mcSol: event.marketCapSol.toFixed(1), max: MAX_ENTRY_MC_SOL });
        return;
      }

      // 3. Serial rugger (creator launched 3+ tokens in last 10 min)
      const creatorCheck = checkCreator(event.traderPublicKey, now);
      if (!creatorCheck.ok) {
        logger.warn('sniper_skip_repeat_creator', { mint: mintKey, name, reason: creatorCheck.reason });
        return;
      }

      // 4. Creator bought too much of the bonding curve at launch (bundled rug)
      const buyCheck = checkInitialBuy(event.initialBuy, event.vSolInBondingCurve);
      if (!buyCheck.ok) {
        logger.warn('sniper_skip_bundled_rug', { mint: mintKey, name, reason: buyCheck.reason });
        return;
      }

      // ── Max positions ──
      if (activeCount() >= MAX_POSITIONS) {
        logger.info('sniper_skip_max_positions', { mint: mintKey, name, active: activeCount(), max: MAX_POSITIONS });
        return;
      }
      pendingBuys.add(mintKey);

      // ── SOL balance (skipped in dry run — no real SOL spent) ──
      if (!DRY_RUN) {
        const lamports = await getBalance();
        const required = BUY_AMOUNT_LAMPORTS + MIN_SOL_RESERVE_LAMPORTS;
        if (BigInt(lamports) < required) {
          pendingBuys.delete(mintKey);
          logger.warn('sniper_low_sol', {
            mint: mintKey, name,
            balance:  (lamports / LAMPORTS_PER_SOL).toFixed(4),
            required: (Number(required) / LAMPORTS_PER_SOL).toFixed(4),
          });
          return;
        }
      }

      // ── Social filter ──
      if (!SKIP_METADATA_FILTER) {
        const filter = await fetchAndFilter(uri, name, symbol);
        logger.info('filter_result', { mint: mintKey, name, passed: filter.passed, reason: filter.reason, socials: filter.socials });
        if (!filter.passed) {
          pendingBuys.delete(mintKey);
          return;
        }
      }

      // ── Buy (or simulate) ──
      const mint = new PublicKey(mintKey);

      if (DRY_RUN) {
        // Simulate the buy using PumpPortal reserve data — no real transaction sent
        const vSol    = BigInt(Math.round(event.vSolInBondingCurve   ?? 30_000_000_000));
        const vTokens = BigInt(Math.round(event.vTokensInBondingCurve ?? 1_073_000_190_000_000));
        const simTokens = calcSimTokenAmount(BUY_AMOUNT_LAMPORTS, vSol, vTokens);
        pendingBuys.delete(mintKey);
        const solAmt = (Number(BUY_AMOUNT_LAMPORTS) / 1e9).toFixed(3);
        console.log(`\x1b[35m[DRY BUY]\x1b[0m ${name} (${mintKey}) — simulated ${solAmt} SOL`);
        logger.trade('dry_buy', {
          mint: mintKey, name, solSpent: solAmt,
          mcSol: event.marketCapSol?.toFixed(1),
          creator: event.traderPublicKey?.slice(0, 8),
          initialBuySol: event.initialBuy ? (event.initialBuy / 1e9).toFixed(3) : '0',
        });
        addPosition({
          mint:              mintKey,
          name,
          entryLamports:     BUY_AMOUNT_LAMPORTS,
          originalAmount:    simTokens,
          tokenAmount:       simTokens,
          entryTime:         now,
          tpLevel:           0,
          lastSellAttemptAt: 0,
        });
        return;
      }

      const sig = await buyToken(sdk, connection, mint, name, undefined, false, true);
      pendingBuys.delete(mintKey);

      if (sig) {
        deductBalance();
        console.log(`\x1b[32m[BUY]\x1b[0m ${name} (${mintKey})\n      https://solscan.io/tx/${sig}`);

        findRawBalance(connection, mint, wallet.publicKey).then((rawBalance) => {
          if (rawBalance) {
            const tokenAmount = BigInt(rawBalance);
            addPosition({
              mint:              mintKey,
              name,
              entryLamports:     BUY_AMOUNT_LAMPORTS,
              originalAmount:    tokenAmount,
              tokenAmount,
              entryTime:         now,
              tpLevel:           0,
              lastSellAttemptAt: 0,
            });
          } else {
            logger.warn('position_record_failed', { mint: mintKey, name });
          }
        }).catch((err) => {
          logger.warn('position_record_error', { mint: mintKey, name, error: String(err) });
        });
      }
    });

    ws.on('close', () => {
      logger.warn('pumpportal_disconnected', { message: 'Reconnecting in 2s...' });
      setTimeout(connectPumpPortal, 2_000);
    });

    ws.on('error', (err) => {
      logger.warn('pumpportal_error', { error: String(err) });
      ws.close();
    });
  }

  logger.info('listener_init', {
    positions:    positions.size,
    maxPositions: MAX_POSITIONS,
    skipFilter:   SKIP_METADATA_FILTER,
    source:       'PumpPortal WebSocket',
  });

  connectPumpPortal();

  logger.info('listener_ready', {
    message: `Listening via PumpPortal (max ${MAX_POSITIONS} positions, filter: ${SKIP_METADATA_FILTER ? 'OFF' : 'ON'})`,
  });
}
