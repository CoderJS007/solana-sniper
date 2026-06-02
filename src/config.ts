import 'dotenv/config';
import { Keypair, LAMPORTS_PER_SOL } from '@solana/web3.js';
import bs58 from 'bs58';

function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

export const RPC_URL = requireEnv('HELIUS_RPC_URL');
// Auto-correct https:// → wss:// in case both env vars were set to the same value
export const WSS_URL = requireEnv('HELIUS_WSS_URL').replace(/^https?:\/\//, 'wss://');

export const wallet = Keypair.fromSecretKey(
  bs58.decode(requireEnv('WALLET_PRIVATE_KEY'))
);

export const BUY_AMOUNT_LAMPORTS = BigInt(
  Math.round(parseFloat(process.env.BUY_AMOUNT_SOL ?? '0.1') * LAMPORTS_PER_SOL)
);

// Slippage in basis points (1000 = 10%)
export const SLIPPAGE_BPS = BigInt(process.env.SLIPPAGE_BPS ?? '1000');

// microlamports per compute unit for priority fees
export const PRIORITY_FEE_MICROLAMPORTS = parseInt(
  process.env.PRIORITY_FEE_MICROLAMPORTS ?? '100000'
);

// Jito tip in lamports paid per transaction bundle (100000 = 0.0001 SOL ≈ $0.008)
// Higher tip = stronger priority guarantee on hot launches
export const JITO_TIP_LAMPORTS = parseInt(process.env.JITO_TIP_LAMPORTS ?? '100000');

// Max token positions to hold at once (sniper stops buying when reached)
export const MAX_POSITIONS = parseInt(process.env.MAX_POSITIONS ?? '3');

// SOL to keep in reserve at all times — won't buy if balance would drop below this
export const MIN_SOL_RESERVE_LAMPORTS = BigInt(
  Math.round(parseFloat(process.env.MIN_SOL_RESERVE ?? '0.05') * LAMPORTS_PER_SOL)
);

// Max ms to wait for token metadata URI before giving up (shorter = faster snipe)
export const METADATA_TIMEOUT_MS = parseInt(process.env.METADATA_TIMEOUT_MS ?? '1500');

// Skip Twitter/website check entirely — buys every new launch, maximum speed
export const SKIP_METADATA_FILTER = process.env.SKIP_METADATA_FILTER === 'true';

// Dry-run mode — detect and simulate everything but never send real transactions.
// Safe for testing filters and settings without spending SOL.
export const DRY_RUN = process.env.DRY_RUN === 'true';

// PumpPortal WebSocket — richer events with MC + reserves + creator buy (no RPC needed)
export const PUMPPORTAL_WS = process.env.PUMPPORTAL_WS ?? 'wss://pumpportal.fun/api/data';

// Block if creator bought more than this % of the bonding curve at launch
// (pump.fun genesis virtual SOL = ~30 SOL → 10% = 3 SOL initial buy = suspicious)
export const MAX_CREATOR_BUY_PCT = parseFloat(process.env.MAX_CREATOR_BUY_PCT ?? '10');

// Only snipe genesis-price tokens — skip if already pumped above this MC (in SOL)
// pump.fun genesis MC ≈ 28 SOL. 50 SOL = ~1.8x already moved before we see it.
export const MAX_ENTRY_MC_SOL = parseFloat(process.env.MAX_ENTRY_MC_SOL ?? '50');

// ── Auto-sell settings ───────────────────────────────────────────────────────

// Sell ALL if no meaningful movement (< 10% gain) within this window
export const AUTO_SELL_TIMEOUT_MS = parseInt(process.env.AUTO_SELL_TIMEOUT_MS ?? '120000');

// Grace period (ms) after buy before stop-loss can trigger.
// Pump.fun bonding curves have an 8-12% buy/sell spread — without this the SL fires
// immediately on the spread even if the token isn't actually dumping.
export const STOP_LOSS_GRACE_MS = parseInt(process.env.STOP_LOSS_GRACE_MS ?? '30000');

// Sell ALL remaining if price drops this % below ORIGINAL entry (after grace period).
// 0 = sell the moment price touches entry. Increase if stop-loss triggers too early.
export const STOP_LOSS_PCT = parseFloat(process.env.STOP_LOSS_PCT ?? '0');

// Take-profit ladder — all percentages are relative to the ORIGINAL entry price.
// triggerPct: price gain % that fires this level
// sellPct:    percentage of the ORIGINAL token amount to sell at this level
export const TP_LEVELS = [
  { triggerPct: parseFloat(process.env.TAKE_PROFIT_1_PCT ?? '50'), sellPct: 100 },  // 1.5x → sell everything
];
