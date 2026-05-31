import './suppress-warnings';
/**
 * Manual sell script — sells a percentage of your token holdings.
 * Usage: npm run sell -- <mint_address> [percentage]
 * Examples:
 *   npm run sell -- 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU          (sells 100%)
 *   npm run sell -- 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU 50       (sells 50%)
 */
import 'dotenv/config';
import { Connection, PublicKey } from '@solana/web3.js';
import { AnchorProvider } from '@coral-xyz/anchor';
import { PumpFunSDK } from 'pumpdotfun-sdk';
import NodeWallet from '@coral-xyz/anchor/dist/cjs/nodewallet';
import { RPC_URL, WSS_URL, wallet } from './config';
import { sellToken } from './trader';
import { findRawBalance, removePosition, loadPositions } from './positions';
import { logger } from './logger';

async function main(): Promise<void> {
  const mintArg = process.argv[2];
  const pctArg  = process.argv[3];

  if (!mintArg) {
    console.error('Usage: npm run sell -- <mint_address> [percentage 1-100]');
    process.exit(1);
  }

  let mint: PublicKey;
  try {
    mint = new PublicKey(mintArg);
  } catch {
    console.error('Invalid mint address:', mintArg);
    process.exit(1);
  }

  let sellPct = 100;
  if (pctArg !== undefined) {
    sellPct = parseFloat(pctArg);
    if (isNaN(sellPct) || sellPct <= 0 || sellPct > 100) {
      console.error('Percentage must be a number between 1 and 100');
      process.exit(1);
    }
  }

  const connection = new Connection(RPC_URL, {
    commitment: 'processed',
    wsEndpoint: WSS_URL,
  });

  const provider = new AnchorProvider(
    connection,
    new NodeWallet(wallet),
    { commitment: 'processed' },
  );

  const sdk = new PumpFunSDK(provider);

  const rawBalance = await findRawBalance(connection, mint, wallet.publicKey);
  if (!rawBalance) {
    logger.error('sell_no_balance', {
      mint: mint.toBase58(),
      message: 'No token account found (checked SPL Token and Token-2022) — you may not hold this token',
    });
    process.exit(1);
  }

  const fullBalance = BigInt(rawBalance);
  if (fullBalance === 0n) {
    logger.warn('sell_zero_balance', { mint: mint.toBase58(), message: 'Balance is zero' });
    process.exit(0);
  }

  // For percentage sells (< 100%) just execute once
  if (sellPct < 100) {
    const tokenAmount = BigInt(Math.floor(Number(fullBalance) * sellPct / 100));
    const sig = await sellToken(sdk, connection, mint, tokenAmount, mint.toBase58());
    if (sig) {
      console.log(`\nSell submitted: https://solscan.io/tx/${sig}`);
    } else {
      console.error('\nSell failed — check trades.log for details');
      process.exit(1);
    }
    return;
  }

  // For 100% sells: loop until wallet is empty.
  // Necessary when overflow forces partial chunks — each iteration sells what it can.
  const MAX_ROUNDS = 25;
  let round = 0;
  let totalTxs = 0;

  while (round < MAX_ROUNDS) {
    const currentRaw = await findRawBalance(connection, mint, wallet.publicKey);
    const remaining  = currentRaw ? BigInt(currentRaw) : 0n;

    if (remaining === 0n) {
      if (totalTxs > 0) console.log('\nFully exited.');
      break;
    }

    const sig = await sellToken(sdk, connection, mint, remaining, mint.toBase58());
    if (!sig) {
      console.error('\nSell failed — check trades.log for details');
      process.exit(1);
    }

    totalTxs++;
    console.log(`Sell ${totalTxs}: https://solscan.io/tx/${sig}`);
    round++;

    // If we sold everything in one shot, no need to loop
    const afterRaw = await findRawBalance(connection, mint, wallet.publicKey);
    if (!afterRaw || BigInt(afterRaw) === 0n) {
      console.log('\nFully exited.');
      // Remove from positions.json so auto-sell stops watching this token
      loadPositions();
      removePosition(mint.toBase58());
      break;
    }
    // Still balance remaining (partial chunk) — loop back
  }
}

main().catch((err) => {
  console.error('Sell failed:', err);
  process.exit(1);
});
