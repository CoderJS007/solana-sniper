import './suppress-warnings';
const CYAN   = '\x1b[36m';
const GREEN  = '\x1b[32m';
const YELLOW = '\x1b[33m';
const BOLD   = '\x1b[1m';
const DIM    = '\x1b[2m';
const RESET  = '\x1b[0m';

console.log(`
${BOLD}Solana Pump.fun Sniper Bot${RESET}
${DIM}Target: Pump.fun launches | Chain: Solana mainnet | Currency: SOL${RESET}

${CYAN}${BOLD}━━ WALLET COMMANDS (local) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  ${GREEN}npm run balance${RESET}
      Show wallet SOL balance (with USD value) and all token positions.
      Queries both SPL Token and Token-2022 accounts.

  ${GREEN}npm run buy -- <mint> [sol_amount]${RESET}
      Manually buy any token by mint address. Works on bonding curve
      and graduated (Raydium) tokens. sol_amount overrides .env default.
        npm run buy -- <mint>
        npm run buy -- <mint> 0.05

  ${GREEN}npm run sell -- <mint> [percentage]${RESET}
      Manually sell tokens. Loops until fully exited (handles overflow).
      Percentage defaults to 100. Works on bonding curve and Raydium.
        npm run sell -- <mint>
        npm run sell -- <mint> 50

${CYAN}${BOLD}━━ BOT COMMANDS (local — runs bot on THIS machine) ━━━━━━━━━━━━━━━━━━━━━━${RESET}
  ${DIM}Note: Use these only for local testing. The VPS runs the bot 24/7.${RESET}

  ${GREEN}npm start${RESET}
      Start the sniper on your local machine.
      Detects new Pump.fun launches, filters by socials, buys and auto-sells.
      Ctrl+C to stop.

${CYAN}${BOLD}━━ VPS COMMANDS (from laptop — talks to the cloud server) ━━━━━━━━━━━━━━━${RESET}
  ${DIM}The VPS at 2.25.154.90 runs the bot 24/7. Use these to manage it.${RESET}

  ${GREEN}npm run deploy${RESET}
      Push all code changes to VPS, compile TypeScript, restart the bot.
      Use this after editing any source file.

  ${GREEN}npm run deploy:env${RESET}
      Push only .env to VPS and restart. Use this when you only change
      settings (buy amount, TPs, slippage) — faster than full deploy.

  ${GREEN}npm run logs${RESET}
      Stream live logs from the VPS bot. Press Ctrl+C to stop.

  ${GREEN}npm run status${RESET}
      Show VPS bot status (online/stopped, uptime, restarts) and last 5 log lines.

${CYAN}${BOLD}━━ VPS TERMINAL COMMANDS (Hostinger web terminal or SSH) ━━━━━━━━━━━━━━━${RESET}
  ${DIM}Open: hpanel.hostinger.com → VPS → Web Terminal${RESET}
  ${DIM}SSH:  ssh -i ~/.ssh/sniper_vps root@2.25.154.90${RESET}

  ${GREEN}pm2 start sniper${RESET}     start the bot
  ${GREEN}pm2 stop sniper${RESET}      stop the bot
  ${GREEN}pm2 restart sniper${RESET}   restart the bot
  ${GREEN}pm2 status${RESET}           process status (pid, uptime, restart count)
  ${GREEN}pm2 logs sniper${RESET}      stream live logs from within the VPS

  ${GREEN}nano /root/sniper/.env${RESET}       edit settings directly on server
  ${GREEN}cat /root/sniper/trades.log${RESET}  view full trade history on server

${CYAN}${BOLD}━━ CONFIGURATION (.env) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  ${YELLOW}HELIUS_RPC_URL${RESET}              Helius HTTP RPC endpoint
  ${YELLOW}HELIUS_WSS_URL${RESET}              Helius WebSocket (https:// auto-corrected to wss://)
  ${YELLOW}WALLET_PRIVATE_KEY${RESET}          Base58-encoded private key (never share this)
  ${YELLOW}BUY_AMOUNT_SOL${RESET}              SOL to spend per trade            ${DIM}(current: 0.025)${RESET}
  ${YELLOW}SLIPPAGE_BPS${RESET}                Slippage in basis points          ${DIM}(current: 9000 = 90%)${RESET}
  ${YELLOW}PRIORITY_FEE_MICROLAMPORTS${RESET}  Priority fee per compute unit     ${DIM}(current: 100000)${RESET}

  ${YELLOW}MAX_POSITIONS${RESET}               Max tokens to hold at once        ${DIM}(current: 1)${RESET}
  ${YELLOW}MIN_SOL_RESERVE${RESET}             SOL floor — won't buy below this  ${DIM}(current: 0.01)${RESET}
  ${YELLOW}METADATA_TIMEOUT_MS${RESET}         Max ms to wait for token metadata ${DIM}(current: 1500)${RESET}
  ${YELLOW}SKIP_METADATA_FILTER${RESET}        true = buy everything (max speed) ${DIM}(current: false)${RESET}

${CYAN}${BOLD}━━ AUTO-SELL SETTINGS (.env) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  ${YELLOW}TAKE_PROFIT_1_PCT=50${RESET}    +50% gain  → sell 90% of position
  ${YELLOW}TAKE_PROFIT_2_PCT=900${RESET}   +900% (10x) → sell remaining 10%
  ${YELLOW}STOP_LOSS_PCT=0${RESET}         Sell ALL if price falls to or below entry
  ${YELLOW}STOP_LOSS_GRACE_MS=30000${RESET} SL is blocked for first 30s after buy
                           ${DIM}(prevents false trigger from buy/sell spread)${RESET}
  ${YELLOW}AUTO_SELL_TIMEOUT_MS=60000${RESET} Sell ALL after 1 min if price < +10%

${CYAN}${BOLD}━━ HOW THE BOT WORKS ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  Detection  Helius WebSocket fires on every new Pump.fun token creation
  Filter     Fetches metadata URI, checks for Twitter or website link
  Buy        Routes through Jupiter (handles both SPL Token and Token-2022)
  Monitor    Real-time: tradeEvent WebSocket fires on every bonding curve trade,
             position value recalculated from AMM formula (no HTTP call needed)
  Sell       TP/SL fires within ~500ms of price crossing threshold
  Fallback   30s poll handles timeout exits and graduated (Raydium) tokens

${CYAN}${BOLD}━━ SETUP INFO ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  VPS:      ${GREEN}2.25.154.90${RESET}  (Hostinger KVM1, Boston US)
  Wallet:   ${GREEN}9LXnkECzzq6hq5GvSTnFRy7CcbjmLdaWPWU6adfQreBp${RESET}
  RPC:      Helius mainnet (api-key: 5e932907...)

  Typical workflow:
    Edit code or .env here with Claude
    ${GREEN}npm run deploy${RESET}      — push code changes + restart VPS bot
    ${GREEN}npm run deploy:env${RESET}  — push settings only + restart VPS bot
    ${GREEN}npm run logs${RESET}        — monitor live from laptop
`);
