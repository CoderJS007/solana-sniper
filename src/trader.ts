import { PumpFunSDK } from 'pumpdotfun-sdk';
import { Connection, PublicKey, VersionedTransaction, Transaction, SystemProgram } from '@solana/web3.js';
import axios from 'axios';
import bs58 from 'bs58';
import { wallet, BUY_AMOUNT_LAMPORTS, SLIPPAGE_BPS, PRIORITY_FEE_MICROLAMPORTS, JITO_TIP_LAMPORTS } from './config';
import { logger } from './logger';

const PRIORITY_FEES = { unitLimit: 250_000, unitPrice: PRIORITY_FEE_MICROLAMPORTS };

const SOL_MINT           = 'So11111111111111111111111111111111111111112';
const TOKEN_2022_PROGRAM = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');

// ── Jito bundle engine ───────────────────────────────────────────────────────
// A bundle = [swap tx, tip tx]. Jito validators are incentivised to include
// both atomically in the next block (~400ms). Without a tip, submission is
// best-effort; with a tip it's a priority guarantee.
const JITO_BUNDLE_ENDPOINTS = [
  'https://mainnet.block-engine.jito.wtf/api/v1/bundles',
  'https://ny.mainnet.block-engine.jito.wtf/api/v1/bundles',
  'https://amsterdam.mainnet.block-engine.jito.wtf/api/v1/bundles',
];

// Official Jito tip accounts — pick one at random per bundle
const JITO_TIP_ACCOUNTS = [
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
  'HFqU5x63VTqvLcvLkjjTpRmRBWKHsRmpFVFuqJqKqVHm',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
  'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1ORaWFQQa6D',
];

async function sendViaJito(swapTxBytes: Uint8Array, connection: Connection): Promise<string | null> {
  try {
    const vtx     = VersionedTransaction.deserialize(swapTxBytes);
    const swapSig = bs58.encode(vtx.signatures[0]);

    // ⚠️ Use the swap tx's OWN blockhash for the tip tx.
    // Jito validates all txs in a bundle have valid blockhashes.
    // If the tip uses a different (potentially older) blockhash it gets rejected.
    const swapBlockhash = vtx.message.recentBlockhash;
    const tipAccount    = new PublicKey(JITO_TIP_ACCOUNTS[Math.floor(Math.random() * JITO_TIP_ACCOUNTS.length)]);

    const tipTx = new Transaction({ feePayer: wallet.publicKey, recentBlockhash: swapBlockhash });
    tipTx.add(SystemProgram.transfer({
      fromPubkey: wallet.publicKey,
      toPubkey:   tipAccount,
      lamports:   JITO_TIP_LAMPORTS,
    }));
    tipTx.sign(wallet);

    const swapB58 = bs58.encode(swapTxBytes);
    const tipB58  = bs58.encode(tipTx.serialize());

    for (const ep of JITO_BUNDLE_ENDPOINTS) {
      try {
        const res = await axios.post(ep, {
          jsonrpc: '2.0', id: 1, method: 'sendBundle',
          params: [[swapB58, tipB58]],
        }, { timeout: 8_000 });

        if (res.data?.result) {
          logger.info('jito_bundle_sent', { bundleId: res.data.result, endpoint: ep.split('/')[2] });
          return swapSig;
        }
      } catch { continue; }
    }
  } catch { /* fall through to standard RPC */ }
  return null;
}

// Jupiter endpoints. quote-api.jup.ag has no DNS record on most networks — removed.
const JUPITER_ENDPOINTS = [
  { quote: 'https://api.jup.ag/swap/v1/quote', swap: 'https://api.jup.ag/swap/v1/swap' },
];

// ── Jupiter rate-limit semaphore ─────────────────────────────────────────────
// Limits concurrent Jupiter API calls to 1 at a time so parallel buy/sell
// attempts queue up instead of all hitting the endpoint simultaneously.
const JUPITER_CONCURRENCY = 2;
let   jupiterActive        = 0;
const jupiterQueue: Array<() => void> = [];

function jupiterAcquire(): Promise<void> {
  return new Promise(resolve => {
    if (jupiterActive < JUPITER_CONCURRENCY) {
      jupiterActive++;
      resolve();
    } else {
      jupiterQueue.push(resolve);
    }
  });
}

function jupiterRelease(): void {
  const next = jupiterQueue.shift();
  if (next) {
    next();
  } else {
    jupiterActive--;
  }
}

function isNetworkError(err: unknown): boolean {
  const msg = String(err);
  return msg.includes('ENOTFOUND') || msg.includes('ECONNREFUSED') || msg.includes('ECONNRESET') || msg.includes('ETIMEDOUT');
}

function isPumpOverflow(err: unknown): boolean {
  const msg = String(err);
  return msg.includes('0x1788') || msg.includes('6024') || msg.toLowerCase().includes('overflow');
}

const OVERFLOW_DIVISORS = [1n, 2n, 4n, 10n, 100n, 1000n];

async function jupiterSwap(
  connection: Connection,
  inputMint: string,
  outputMint: string,
  amount: bigint,
  logBase: string,
  mint: PublicKey,
  name: string,
): Promise<string | null> {
  let lastErr         = '';
  let retriedAfter400 = false;

  await jupiterAcquire();
  try {
    for (const ep of JUPITER_ENDPOINTS) {
      for (const divisor of OVERFLOW_DIVISORS) {
        const tryAmount = amount / divisor;
        if (tryAmount === 0n) break;

        try {
          const quoteRes = await axios.get(ep.quote, {
            params: {
              inputMint,
              outputMint,
              amount:      tryAmount.toString(),
              slippageBps: Number(SLIPPAGE_BPS),
              maxAccounts: 40,
            },
            timeout: 10_000,
          });

          const swapRes = await axios.post(ep.swap, {
            quoteResponse:             quoteRes.data,
            userPublicKey:             wallet.publicKey.toBase58(),
            prioritizationFeeLamports: PRIORITY_FEE_MICROLAMPORTS,
            wrapAndUnwrapSol:          true,
          }, { timeout: 10_000 });

          const { swapTransaction } = swapRes.data as { swapTransaction: string };
          const tx = VersionedTransaction.deserialize(Buffer.from(swapTransaction, 'base64'));
          tx.sign([wallet]);

          const raw = tx.serialize();
          // Submit to Jito (priority) AND standard RPC simultaneously.
          // Same signed tx = same signature = only one lands. Jito wins if faster.
          // Standard RPC is the safety net ensuring it always lands.
          const [jitoSig] = await Promise.allSettled([sendViaJito(raw, connection)]);
          const sig = (jitoSig.status === 'fulfilled' && jitoSig.value)
            ? jitoSig.value
            : await connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 3 });
          // Also fire to standard RPC in parallel (no-op if Jito already landed)
          connection.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 3 }).catch(() => {});

          try {
            await connection.confirmTransaction(sig, 'confirmed');
          } catch (confirmErr) {
            const confirmErrStr = String(confirmErr);
            if (confirmErrStr.includes('TransactionExpiredTimeoutError') || confirmErrStr.includes('was not confirmed')) {
              // Timeout ≠ failure — check if it actually landed
              const status = await connection.getSignatureStatus(sig);
              const conf   = status?.value?.confirmationStatus;
              if (conf === 'confirmed' || conf === 'finalized') {
                logger.info(`${logBase}_late_confirm`, { mint: mint.toBase58(), name, signature: sig, message: 'Tx confirmed after timeout poll' });
              } else {
                // Genuinely didn't land
                throw confirmErr;
              }
            } else {
              throw confirmErr;
            }
          }

          if (divisor > 1n) {
            logger.warn(`${logBase}_partial`, { mint: mint.toBase58(), name, divisor: divisor.toString(), amountSold: tryAmount.toString(), message: 'Overflow — sold partial chunk, run sell again for remainder' });
          }
          logger.trade(`${logBase}_success`, { mint: mint.toBase58(), name, signature: sig, amount: tryAmount.toString(), endpoint: ep.quote });
          return sig;
        } catch (err) {
          lastErr = String(err);
          if (isPumpOverflow(err)) {
            logger.warn(`${logBase}_overflow_try_smaller`, { mint: mint.toBase58(), name, divisor: divisor.toString() });
            continue;
          }
          if (isNetworkError(err)) {
            logger.warn(`${logBase}_endpoint_unreachable`, { endpoint: ep.quote, message: 'Trying next Jupiter endpoint...' });
            break;
          }
          if (lastErr.includes('status code 429')) {
            // Rate limited — release semaphore immediately (don't block the queue).
            // The auto-sell tradeEvent will re-trigger the sell on the next price update.
            // Only retry with a wait for BUY calls (logBase starts with 'buy'), not sells.
            if (logBase.startsWith('buy') && !retriedAfter400) {
              retriedAfter400 = true;
              logger.warn(`${logBase}_rate_limited`, { mint: mint.toBase58(), name, message: 'Jupiter 429 — retrying in 1s' });
              await new Promise(r => setTimeout(r, 1_000));
              continue;
            }
            logger.warn(`${logBase}_rate_limited_skip`, { mint: mint.toBase58(), name, message: 'Jupiter 429 — releasing queue, sell will retry on next price event' });
            break;
          }
          if (lastErr.includes('status code 400') && !retriedAfter400) {
            retriedAfter400 = true;
            logger.warn(`${logBase}_not_indexed`, { mint: mint.toBase58(), name, message: 'Jupiter 400 — token not indexed yet, retrying in 3s' });
            await new Promise(r => setTimeout(r, 3_000));
            continue;
          }
          // 0x7d6 = Pump.fun V2 creator_vault PDA mismatch — Jupiter routing bug for new program
          // Not our error; skip silently until Jupiter updates their routing
          if (lastErr.includes('0x7d6')) {
            logger.warn(`${logBase}_pumpfun_v2_skip`, { mint: mint.toBase58(), name, message: 'Pump.fun V2 program — Jupiter routing not yet updated, skipping' });
            break;
          }
          logger.warn(`${logBase}_api_error`, { mint: mint.toBase58(), name, endpoint: ep.quote, error: lastErr.slice(0, 200) });
          break;
        }
      }
    }

    logger.error(`${logBase}_failed`, {
      mint:  mint.toBase58(),
      name,
      error: lastErr,
      hint:  isNetworkError(lastErr) ? 'Jupiter unreachable — check DNS (1.1.1.1 or 8.8.8.8)' : undefined,
    });
    return null;
  } finally {
    jupiterRelease();
  }
}

export async function buyToken(
  sdk: PumpFunSDK,
  connection: Connection,
  mint: PublicKey,
  name: string,
  lamportsOverride?: bigint,
  allowGraduated = false,
  fastMode = false,
): Promise<string | null> {
  const lamports = lamportsOverride ?? BUY_AMOUNT_LAMPORTS;

  // Fast path (sniper listener) — skip all checks, straight to Jupiter
  if (fastMode) {
    return jupiterSwap(connection, SOL_MINT, mint.toBase58(), lamports, 'buy_jupiter', mint, name);
  }

  // Manual buy — check curve and token program
  const [curve, mintInfo] = await Promise.all([
    sdk.getBondingCurveAccount(mint, 'confirmed').catch(() => null),
    connection.getAccountInfo(mint, 'confirmed').catch(() => null),
  ]);

  const isToken2022 = mintInfo?.owner.equals(TOKEN_2022_PROGRAM) ?? false;

  if (!curve) {
    if (allowGraduated) {
      logger.warn('buy_no_curve_jupiter', { mint: mint.toBase58(), name });
      return jupiterSwap(connection, SOL_MINT, mint.toBase58(), lamports, 'buy_jupiter', mint, name);
    }
    logger.warn('buy_no_curve', { mint: mint.toBase58(), name });
    return null;
  }

  if (curve.complete) {
    if (allowGraduated) {
      logger.warn('buy_graduated_jupiter', { mint: mint.toBase58(), name });
      return jupiterSwap(connection, SOL_MINT, mint.toBase58(), lamports, 'buy_jupiter', mint, name);
    }
    logger.warn('buy_curve_complete', { mint: mint.toBase58(), name });
    return null;
  }

  if (isToken2022) {
    // Token-2022 on bonding curve → Jupiter (SDK incompatible with Token-2022)
    return jupiterSwap(connection, SOL_MINT, mint.toBase58(), lamports, 'buy_jupiter', mint, name);
  }

  // Legacy SPL Token on bonding curve → Pump.fun SDK (fastest path)
  try {
    const result = await sdk.buy(wallet, mint, lamports, SLIPPAGE_BPS, PRIORITY_FEES);
    if (result.success) {
      logger.trade('buy_success', { mint: mint.toBase58(), name, signature: result.signature, sol: (Number(lamports) / 1e9).toFixed(4) });
      return result.signature ?? null;
    }
    logger.error('buy_failed', { mint: mint.toBase58(), name, error: String((result as Record<string, unknown>).error ?? 'unknown') });
    return null;
  } catch (err) {
    logger.error('buy_exception', { mint: mint.toBase58(), name, error: String(err) });
    return null;
  }
}

export async function sellToken(
  sdk: PumpFunSDK,
  connection: Connection,
  mint: PublicKey,
  tokenAmount: bigint,
  name: string,
): Promise<string | null> {
  logger.info('sell_attempt', { mint: mint.toBase58(), name, tokenAmount: tokenAmount.toString() });

  const [curve, mintInfo] = await Promise.all([
    sdk.getBondingCurveAccount(mint, 'confirmed').catch(() => null),
    connection.getAccountInfo(mint, 'confirmed').catch(() => null),
  ]);

  const isToken2022 = mintInfo?.owner.equals(TOKEN_2022_PROGRAM) ?? false;
  const graduated   = !curve || curve.complete;

  // Token-2022 or graduated → Jupiter
  if (isToken2022 || graduated) {
    const reason = isToken2022 ? 'Token-2022 mint' : 'graduated to Raydium';
    logger.info('sell_jupiter_route', { mint: mint.toBase58(), name, reason });
    return jupiterSwap(connection, mint.toBase58(), SOL_MINT, tokenAmount, 'sell_jupiter', mint, name);
  }

  // Legacy SPL Token on bonding curve → Pump.fun SDK
  try {
    const result = await sdk.sell(wallet, mint, tokenAmount, SLIPPAGE_BPS, PRIORITY_FEES);
    if (result.success) {
      logger.trade('sell_success', { mint: mint.toBase58(), name, signature: result.signature, tokenAmount: tokenAmount.toString() });
      return result.signature ?? null;
    }
    const errStr = String((result as Record<string, unknown>).error ?? '');
    if (errStr.toLowerCase().includes('complete')) {
      logger.warn('sell_graduated_fallback', { mint: mint.toBase58(), name });
      return jupiterSwap(connection, mint.toBase58(), SOL_MINT, tokenAmount, 'sell_jupiter', mint, name);
    }
    logger.error('sell_failed', { mint: mint.toBase58(), name, error: errStr });
    return null;
  } catch (err) {
    const errStr = String(err);
    if (errStr.toLowerCase().includes('complete')) {
      logger.warn('sell_graduated_fallback', { mint: mint.toBase58(), name });
      return jupiterSwap(connection, mint.toBase58(), SOL_MINT, tokenAmount, 'sell_jupiter', mint, name);
    }
    logger.error('sell_exception', { mint: mint.toBase58(), name, error: errStr });
    return null;
  }
}
