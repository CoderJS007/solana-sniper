import './suppress-warnings';
/**
 * Balance check — shows SOL balance (with USD value) and token positions held.
 * Queries both SPL Token and Token-2022 accounts.
 * Usage: npm run balance
 */
import 'dotenv/config';
import { Connection, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import axios from 'axios';
import { RPC_URL, WSS_URL, wallet } from './config';

const CYAN   = '\x1b[36m';
const GREEN  = '\x1b[32m';
const YELLOW = '\x1b[33m';
const BOLD   = '\x1b[1m';
const DIM    = '\x1b[2m';
const RESET  = '\x1b[0m';

const SPL_TOKEN_PROGRAM   = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const TOKEN_2022_PROGRAM  = new PublicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');

async function fetchSolPrice(): Promise<number | null> {
  try {
    const res = await axios.get<{ solana: { usd: number } }>(
      'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd',
      { timeout: 4000 },
    );
    return res.data?.solana?.usd ?? null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const connection = new Connection(RPC_URL, {
    commitment: 'confirmed',
    wsEndpoint: WSS_URL,
  });

  const pubkey = wallet.publicKey;
  console.log(`\n${BOLD}Wallet:${RESET} ${CYAN}${pubkey.toBase58()}${RESET}`);

  // Fetch SOL balance, price, and both token program accounts in parallel
  const [lamports, solPrice, splAccounts, t22Accounts] = await Promise.all([
    connection.getBalance(pubkey),
    fetchSolPrice(),
    connection.getParsedTokenAccountsByOwner(pubkey, { programId: SPL_TOKEN_PROGRAM }),
    connection.getParsedTokenAccountsByOwner(pubkey, { programId: TOKEN_2022_PROGRAM }),
  ]);

  const sol = lamports / LAMPORTS_PER_SOL;
  const usdStr = solPrice !== null
    ? `  ($${(sol * solPrice).toFixed(2)} USD @ $${solPrice.toFixed(2)}/SOL)`
    : '  (USD price unavailable)';

  const solColor   = sol < 0.2 ? YELLOW : GREEN;
  const lowWarning = sol < 0.2 ? `  ${YELLOW}⚠ Low — may not cover buy + fees${RESET}` : '';
  console.log(`${BOLD}SOL Balance:${RESET} ${solColor}${sol.toFixed(6)} SOL${RESET}${usdStr}${lowWarning}`);

  // Merge both token program results and filter out zero-balance accounts
  const allAccounts = [
    ...splAccounts.value.map(a => ({ ...a, tokenType: 'SPL' as const })),
    ...t22Accounts.value.map(a => ({ ...a, tokenType: 'Token-2022' as const })),
  ].filter(a => parseInt(a.account.data.parsed.info.tokenAmount.amount) > 0);

  if (allAccounts.length === 0) {
    console.log(`${BOLD}Token Positions:${RESET} none\n`);
    return;
  }

  console.log(`${BOLD}Token Positions (${allAccounts.length}):${RESET}`);
  for (const pos of allAccounts) {
    const info       = pos.account.data.parsed.info;
    const mint       = info.mint as string;
    const uiAmount   = info.tokenAmount.uiAmount as number ?? 0;
    const rawAmount  = info.tokenAmount.amount as string;
    const typeLabel  = pos.tokenType === 'Token-2022'
      ? `${DIM}[Token-2022]${RESET} `
      : '';
    console.log(
      `  ${typeLabel}${CYAN}${mint}${RESET}` +
      `  amount: ${GREEN}${uiAmount.toLocaleString()}${RESET}` +
      `  (raw: ${rawAmount})`,
    );
  }
  console.log();
}

main().catch((err) => {
  console.error('Balance check failed:', err);
  process.exit(1);
});
