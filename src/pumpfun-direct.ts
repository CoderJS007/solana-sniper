/**
 * Direct Pump.fun program interaction — bypasses the SDK's hardcoded SPL Token
 * program so Token-2022 mints work correctly on the bonding curve.
 *
 * The SDK's IDL says token_program = SPL Token (legacy) but the on-chain
 * program accepts TOKEN_2022_PROGRAM_ID when the mint is Token-2022.
 * Jupiter knows this; now we do too.
 */
import {
  PublicKey,
  Transaction,
  TransactionInstruction,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  Connection,
  ComputeBudgetProgram,
} from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountInstruction,
} from '@solana/spl-token';
import { PumpFunSDK } from 'pumpdotfun-sdk';
import { logger } from './logger';
import { wallet, SLIPPAGE_BPS, PRIORITY_FEE_MICROLAMPORTS } from './config';

// ── Constants ────────────────────────────────────────────────────────────────
const PUMP_PROGRAM   = new PublicKey('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P');
const EVENT_AUTH     = new PublicKey('Ce6TQqeHC9p8KetsN6JsjHK7UTZk7nasjjnr7XxXp9F1');

// From IDL discriminators
const BUY_DISC  = Buffer.from([102,  6,  61,  18,   1, 218, 235, 234]);
const SELL_DISC = Buffer.from([ 51, 230, 133, 164,   1, 127, 131, 173]);

// ── Helpers ──────────────────────────────────────────────────────────────────
function u64LE(v: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
}

function addSlippage(amount: bigint, bps: bigint, isBuy: boolean): bigint {
  return isBuy
    ? amount + (amount * bps) / 10000n   // max cost = amount + X%
    : amount - (amount * bps) / 10000n;  // min output = amount - X%
}

function globalPDA(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('global')], PUMP_PROGRAM)[0];
}

function bondingCurvePDA(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('bonding-curve'), mint.toBuffer()], PUMP_PROGRAM
  )[0];
}

function priorityIxs() {
  return [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_FEE_MICROLAMPORTS }),
  ];
}

async function sendTx(connection: Connection, tx: Transaction): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('processed');
  tx.recentBlockhash = blockhash;
  tx.feePayer = wallet.publicKey;
  tx.sign(wallet);
  const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 3 });
  await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'processed');
  return sig;
}

// ── Direct buy ───────────────────────────────────────────────────────────────
export async function directPumpBuy(
  sdk: PumpFunSDK,
  connection: Connection,
  mint: PublicKey,
  buyAmountLamports: bigint,
  name: string,
  tokenProgramId: PublicKey = TOKEN_2022_PROGRAM_ID,
): Promise<string | null> {
  try {
    const curve = await sdk.getBondingCurveAccount(mint, 'processed');
    if (!curve) {
      logger.warn('direct_buy_no_curve', { mint: mint.toBase58(), name });
      return null;
    }
    if (curve.complete) {
      logger.warn('direct_buy_graduated', { mint: mint.toBase58(), name });
      return null;
    }

    const global = await sdk.getGlobalAccount('processed');

    const tokenAmount = curve.getBuyPrice(buyAmountLamports);
    const maxSolCost  = addSlippage(buyAmountLamports, SLIPPAGE_BPS, true);

    const curvePDA    = bondingCurvePDA(mint);
    const curvATA     = getAssociatedTokenAddressSync(mint, curvePDA,          true,  tokenProgramId);
    const userATA     = getAssociatedTokenAddressSync(mint, wallet.publicKey,  false, tokenProgramId);

    const tx = new Transaction();
    tx.add(...priorityIxs());
    // Note: do NOT pre-create the user ATA here.
    // The Pump.fun program internally calls InitializeAccount3 on Token-2022
    // to create the user's token account. Pre-creating it causes a conflict
    // (account already initialized error on Instruction 3).

    // Buy instruction — accounts must match IDL order exactly
    tx.add(new TransactionInstruction({
      programId: PUMP_PROGRAM,
      keys: [
        { pubkey: globalPDA(),           isSigner: false, isWritable: false },
        { pubkey: global.feeRecipient,   isSigner: false, isWritable: true  },
        { pubkey: mint,                  isSigner: false, isWritable: false },
        { pubkey: curvePDA,              isSigner: false, isWritable: true  },
        { pubkey: curvATA,               isSigner: false, isWritable: true  },
        { pubkey: userATA,               isSigner: false, isWritable: true  },
        { pubkey: wallet.publicKey,      isSigner: true,  isWritable: true  },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: tokenProgramId,        isSigner: false, isWritable: false },
        { pubkey: SYSVAR_RENT_PUBKEY,    isSigner: false, isWritable: false },
        { pubkey: EVENT_AUTH,            isSigner: false, isWritable: false },
        { pubkey: PUMP_PROGRAM,          isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([BUY_DISC, u64LE(tokenAmount), u64LE(maxSolCost)]),
    }));

    const sig = await sendTx(connection, tx);
    logger.trade('direct_buy_success', { mint: mint.toBase58(), name, signature: sig });
    return sig;

  } catch (err) {
    logger.warn('direct_buy_failed', { mint: mint.toBase58(), name, error: String(err).slice(0, 200) });
    return null;
  }
}

// ── Direct sell ──────────────────────────────────────────────────────────────
export async function directPumpSell(
  sdk: PumpFunSDK,
  connection: Connection,
  mint: PublicKey,
  sellTokenAmount: bigint,
  name: string,
  tokenProgramId: PublicKey = TOKEN_2022_PROGRAM_ID,
): Promise<string | null> {
  try {
    const curve  = await sdk.getBondingCurveAccount(mint, 'processed');
    if (!curve || curve.complete) return null; // graduated → caller uses Jupiter

    const global = await sdk.getGlobalAccount('processed');

    const minSol        = curve.getSellPrice(sellTokenAmount, global.feeBasisPoints);
    const minSolSlipped = addSlippage(minSol, SLIPPAGE_BPS, false);

    const curvePDA = bondingCurvePDA(mint);
    const curvATA  = getAssociatedTokenAddressSync(mint, curvePDA,         true,  tokenProgramId);
    const userATA  = getAssociatedTokenAddressSync(mint, wallet.publicKey, false, tokenProgramId);

    const tx = new Transaction();
    tx.add(...priorityIxs());

    // Sell instruction — accounts must match IDL order exactly (note: different from buy)
    tx.add(new TransactionInstruction({
      programId: PUMP_PROGRAM,
      keys: [
        { pubkey: globalPDA(),              isSigner: false, isWritable: false },
        { pubkey: global.feeRecipient,      isSigner: false, isWritable: true  },
        { pubkey: mint,                     isSigner: false, isWritable: false },
        { pubkey: curvePDA,                 isSigner: false, isWritable: true  },
        { pubkey: curvATA,                  isSigner: false, isWritable: true  },
        { pubkey: userATA,                  isSigner: false, isWritable: true  },
        { pubkey: wallet.publicKey,         isSigner: true,  isWritable: true  },
        { pubkey: SystemProgram.programId,  isSigner: false, isWritable: false },
        { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: tokenProgramId,           isSigner: false, isWritable: false },
        { pubkey: EVENT_AUTH,               isSigner: false, isWritable: false },
        { pubkey: PUMP_PROGRAM,             isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([SELL_DISC, u64LE(sellTokenAmount), u64LE(minSolSlipped)]),
    }));

    const sig = await sendTx(connection, tx);
    logger.trade('direct_sell_success', { mint: mint.toBase58(), name, signature: sig });
    return sig;

  } catch (err) {
    logger.warn('direct_sell_failed', { mint: mint.toBase58(), name, error: String(err).slice(0, 200) });
    return null;
  }
}

// ── Token program detection ───────────────────────────────────────────────────
// Returns which token program owns this mint. Defaults to TOKEN_2022_PROGRAM_ID
// if the check fails (since virtually all new pump.fun tokens are Token-2022).
export async function detectTokenProgram(
  connection: Connection,
  mint: PublicKey,
): Promise<PublicKey> {
  try {
    const info = await connection.getAccountInfo(mint, 'processed');
    if (info?.owner.equals(TOKEN_PROGRAM_ID)) return TOKEN_PROGRAM_ID;
  } catch { /* fall through */ }
  return TOKEN_2022_PROGRAM_ID;
}
