import './suppress-warnings';
/**
 * Manual buy script — buys a specific token by mint address.
 * Usage: npm run buy -- <mint_address> [sol_amount]
 * Examples:
 *   npm run buy -- 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU
 *   npm run buy -- 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU 0.5
 */
import 'dotenv/config';
import { Connection, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import { AnchorProvider } from '@coral-xyz/anchor';
import { PumpFunSDK } from 'pumpdotfun-sdk';
import NodeWallet from '@coral-xyz/anchor/dist/cjs/nodewallet';
import { RPC_URL, WSS_URL, wallet, BUY_AMOUNT_LAMPORTS } from './config';
import { buyToken } from './trader';
import { logger } from './logger';

async function main(): Promise<void> {
  const mintArg = process.argv[2];
  const solArg  = process.argv[3];

  if (!mintArg) {
    console.error('Usage: npm run buy -- <mint_address> [sol_amount]');
    process.exit(1);
  }

  let mint: PublicKey;
  try {
    mint = new PublicKey(mintArg);
  } catch {
    console.error('Invalid mint address:', mintArg);
    process.exit(1);
  }

  let lamportsOverride: bigint | undefined;
  if (solArg !== undefined) {
    const parsed = parseFloat(solArg);
    if (isNaN(parsed) || parsed <= 0) {
      console.error('Invalid SOL amount — must be a positive number, e.g. 0.5');
      process.exit(1);
    }
    lamportsOverride = BigInt(Math.round(parsed * LAMPORTS_PER_SOL));
  }

  const effectiveLamports = lamportsOverride ?? BUY_AMOUNT_LAMPORTS;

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

  logger.info('manual_buy_start', {
    mint: mint.toBase58(),
    wallet: wallet.publicKey.toBase58(),
    sol: (Number(effectiveLamports) / 1e9).toFixed(4),
    source: lamportsOverride !== undefined ? 'arg' : 'env',
  });

  const sig = await buyToken(sdk, connection, mint, mint.toBase58(), lamportsOverride, true);
  if (sig) {
    console.log(`\nBuy submitted: https://solscan.io/tx/${sig}`);
  } else {
    console.error('\nBuy failed — check trades.log for details');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Buy failed:', err);
  process.exit(1);
});
