import './suppress-warnings';
import 'dotenv/config';
import { Connection } from '@solana/web3.js';
import { AnchorProvider } from '@coral-xyz/anchor';
import { PumpFunSDK } from 'pumpdotfun-sdk';
import NodeWallet from '@coral-xyz/anchor/dist/cjs/nodewallet';
import { RPC_URL, WSS_URL, wallet, BUY_AMOUNT_LAMPORTS, SLIPPAGE_BPS, MAX_POSITIONS, MIN_SOL_RESERVE_LAMPORTS, SKIP_METADATA_FILTER } from './config';
import { startListener } from './listener';
import { startAutoSellMonitor } from './auto-sell';
import { loadPositions, positions } from './positions';
import { logger } from './logger';

async function main(): Promise<void> {
  // Reload positions saved before last restart
  loadPositions();
  if (positions.size > 0) {
    logger.info('positions_restored', { count: positions.size, mints: Array.from(positions.keys()) });
  }

  logger.info('bot_start', {
    wallet:         wallet.publicKey.toBase58(),
    buyAmountSol:   (Number(BUY_AMOUNT_LAMPORTS) / 1e9).toFixed(4),
    slippageBps:    SLIPPAGE_BPS.toString(),
    maxPositions:   MAX_POSITIONS,
    minSolReserve:  (Number(MIN_SOL_RESERVE_LAMPORTS) / 1e9).toFixed(3),
    skipFilter:     SKIP_METADATA_FILTER,
  });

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

  await startListener(sdk, connection);
  startAutoSellMonitor(sdk, connection);

  process.on('SIGINT', () => {
    logger.info('bot_stop', { message: 'Received SIGINT, shutting down' });
    process.exit(0);
  });

  // Suppress known @coral-xyz/anchor log parser bug — fires when the WebSocket
  // receives logs from unrelated programs that confuse the Anchor event parser.
  // Non-fatal: the bot continues running; we just swallow the noise.
  const ANCHOR_STACK_BUG = 'Expected the stack to have elements';
  process.on('uncaughtException', (err) => {
    if (err.message?.includes(ANCHOR_STACK_BUG)) return;
    logger.error('uncaught_exception', { error: String(err) });
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    if (String(reason).includes(ANCHOR_STACK_BUG)) return;
    logger.error('unhandled_rejection', { error: String(reason) });
  });
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
