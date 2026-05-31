import { PumpFunSDK } from 'pumpdotfun-sdk';
import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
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
} from './config';

interface CreateEvent {
  name: string;
  symbol: string;
  uri: string;
  mint: PublicKey;
  bondingCurve: PublicKey;
  user: PublicKey;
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

  // ── Position tracking ─────────────────────────────────────────────────────
  // Use positions.size (auto-decrements via removePosition when sold) for the
  // real count, plus pendingBuys for in-flight buys not yet in the map.
  // This prevents the stale-counter bug where positionsHeld stays at 3 after
  // all positions have been sold.
  const pendingBuys   = new Set<string>(); // mints currently being bought
  const processedMints = new Set<string>(); // dedup

  function activeCount(): number {
    return positions.size + pendingBuys.size;
  }

  logger.info('listener_init', {
    positions:    positions.size,
    maxPositions: MAX_POSITIONS,
    skipFilter:   SKIP_METADATA_FILTER,
  });
  logger.info('listener_start', { message: 'Subscribing to Pump.fun createEvent...' });

  sdk.addEventListener('createEvent', async (event: CreateEvent, slot: number, signature: string) => {
    const mint    = event.mint;
    const mintKey = mint.toBase58();
    const { name, symbol, uri } = event;

    // ── Dedup ──
    if (processedMints.has(mintKey)) return;
    processedMints.add(mintKey);

    logger.info('token_detected', { mint: mintKey, name, symbol, slot, signature });

    // ── Max positions check ──
    // Reserve slot immediately using pendingBuys so concurrent events are blocked.
    if (activeCount() >= MAX_POSITIONS) {
      logger.info('sniper_skip_max_positions', { mint: mintKey, name, active: activeCount(), max: MAX_POSITIONS });
      return;
    }
    pendingBuys.add(mintKey); // reserve slot

    // ── SOL balance ──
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

    // ── Metadata filter ──
    if (!SKIP_METADATA_FILTER) {
      const filter = await fetchAndFilter(uri, name, symbol);
      logger.info('filter_result', { mint: mintKey, name, passed: filter.passed, reason: filter.reason, socials: filter.socials });
      if (!filter.passed) {
        pendingBuys.delete(mintKey);
        return;
      }
    }

    // ── Buy ──
    const sig = await buyToken(sdk, connection, mint, name, undefined, false, true);
    pendingBuys.delete(mintKey); // always release from pending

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
            entryTime:         Date.now(),
            tpLevel:           0,
            lastSellAttemptAt: 0,
          });
          logger.info('position_recorded', { mint: mintKey, name, tokenAmount: rawBalance });
        } else {
          logger.warn('position_record_failed', { mint: mintKey, name });
        }
      }).catch((err) => {
        logger.warn('position_record_error', { mint: mintKey, name, error: String(err) });
      });
    }
    // no else needed — pendingBuys.delete already released the slot above
  });

  logger.info('listener_ready', {
    message: `Listening (max ${MAX_POSITIONS} positions, filter: ${SKIP_METADATA_FILTER ? 'OFF' : 'ON'})`,
  });
}
