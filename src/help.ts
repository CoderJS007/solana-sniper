import './suppress-warnings';
const CYAN   = '\x1b[36m';
const GREEN  = '\x1b[32m';
const YELLOW = '\x1b[33m';
const MAGENTA= '\x1b[35m';
const BOLD   = '\x1b[1m';
const DIM    = '\x1b[2m';
const RESET  = '\x1b[0m';

console.log(`
${BOLD}Solana Pump.fun Sniper Bot${RESET}
${DIM}Target: Pump.fun launches | Chain: Solana mainnet | Currency: SOL${RESET}

${CYAN}${BOLD}━━ WALLET COMMANDS (local) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  ${GREEN}npm run balance${RESET}
      Show wallet SOL balance (USD value) and all token positions.

  ${GREEN}npm run buy -- <mint> [sol_amount]${RESET}
      Manually buy any token. Works on bonding curve and Raydium.
        npm run buy -- <mint>           (uses BUY_AMOUNT_SOL from .env)
        npm run buy -- <mint> 0.05      (override amount)

  ${GREEN}npm run sell -- <mint> [percentage]${RESET}
      Manually sell tokens. Loops until fully exited (handles overflow).
        npm run sell -- <mint>          (100% — full exit)
        npm run sell -- <mint> 50       (50% partial sell)

${CYAN}${BOLD}━━ BOT COMMANDS (local — runs on THIS machine) ━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  ${GREEN}npm start${RESET}
      Start the sniper locally. Detection via PumpPortal WebSocket.
      Set ${YELLOW}DRY_RUN=true${RESET} in .env to simulate without spending SOL.

${CYAN}${BOLD}━━ VPS COMMANDS (from laptop — talks to 2.25.154.90) ━━━━━━━━━━━━━━━━━━${RESET}

  ${GREEN}npm run deploy${RESET}
      Push all code + .env to VPS, compile TypeScript, restart bot.

  ${GREEN}npm run deploy:env${RESET}
      Push only .env settings to VPS and restart. Use for tuning.

  ${GREEN}npm run logs${RESET}
      Stream live bot logs from VPS. Ctrl+C to stop.

  ${GREEN}npm run status${RESET}
      VPS bot status (online/stopped, uptime) + last 5 log lines.

  ${GREEN}npm run vps:stop${RESET}
      Stop the VPS bot immediately.

  ${GREEN}npm run vps:start${RESET}
      Start the VPS bot.

  ${GREEN}npm run vps:restart${RESET}
      Restart the VPS bot (use after manual config edits on the server).

  ${GREEN}npm run drain${RESET}
      Stop new buys on VPS. Existing positions close by bot rules (TP/SL/timeout).
      Safe graceful wind-down without force-selling.

  ${GREEN}npm run drain:cancel${RESET}
      Resume normal buying after drain.

${CYAN}${BOLD}━━ VPS TERMINAL (Hostinger web terminal or SSH) ━━━━━━━━━━━━━━━━━━━━━━━${RESET}
  ${DIM}Access: hpanel.hostinger.com → VPS → Web Terminal${RESET}
  ${DIM}SSH:    ssh -i ~/.ssh/sniper_vps root@2.25.154.90${RESET}

  ${GREEN}pm2 start sniper${RESET}       start the bot
  ${GREEN}pm2 stop sniper${RESET}        stop the bot
  ${GREEN}pm2 restart sniper${RESET}     restart the bot
  ${GREEN}pm2 status${RESET}             process status
  ${GREEN}pm2 logs sniper${RESET}        live logs in VPS terminal
  ${GREEN}tail -f /root/sniper/trades.log${RESET}  raw JSON event log

${CYAN}${BOLD}━━ CONFIGURATION (.env) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  ${YELLOW}DRY_RUN${RESET}                 true = simulate, no real trades      ${DIM}(current: false)${RESET}
  ${YELLOW}BUY_AMOUNT_SOL${RESET}          SOL per trade                        ${DIM}(current: 0.06)${RESET}
  ${YELLOW}SLIPPAGE_BPS${RESET}            Slippage (9000 = 90%)                ${DIM}(current: 9000)${RESET}
  ${YELLOW}PRIORITY_FEE_MICROLAMPORTS${RESET} Priority fee per CU               ${DIM}(current: 100000)${RESET}
  ${YELLOW}JITO_TIP_LAMPORTS${RESET}       Tip for Jito bundle priority         ${DIM}(current: 100000)${RESET}
  ${YELLOW}MAX_POSITIONS${RESET}           Max open positions at once           ${DIM}(current: 3)${RESET}
  ${YELLOW}MIN_SOL_RESERVE${RESET}         SOL floor, won't buy below this      ${DIM}(current: 0.03)${RESET}
  ${YELLOW}SKIP_METADATA_FILTER${RESET}    true = skip Twitter/website check    ${DIM}(current: false)${RESET}

${CYAN}${BOLD}━━ PUMPPORTAL FILTERS (zero-latency, event data only) ━━━━━━━━━━━━━━━━${RESET}

  ${YELLOW}MAX_CREATOR_BUY_PCT${RESET}     Block if creator bought >X% of curve ${DIM}(current: 10)${RESET}
                          ${DIM}(bundled rug detection — creator front-runs buyers)${RESET}
  ${YELLOW}MAX_ENTRY_MC_SOL${RESET}        Skip if MC already above X SOL       ${DIM}(current: 50)${RESET}
                          ${DIM}(pump.fun genesis ≈ 28 SOL — avoid already-pumped tokens)${RESET}

  ${DIM}Serial rugger detection (built-in, not configurable):${RESET}
  ${DIM}  Block creators who launch 3+ tokens within 10 minutes${RESET}

${CYAN}${BOLD}━━ AUTO-SELL SETTINGS (.env) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  ${YELLOW}TAKE_PROFIT_1_PCT=50${RESET}    +50% gain → sell 100%
  ${YELLOW}STOP_LOSS_PCT=5${RESET}         Sell all if price drops 5% below entry
  ${YELLOW}STOP_LOSS_GRACE_MS=0${RESET}    No grace period (fires immediately at -5%)
  ${YELLOW}AUTO_SELL_TIMEOUT_MS=15000${RESET} Sell all after 15s if price < +10%

${CYAN}${BOLD}━━ HOW THE BOT WORKS ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  ${BOLD}Detection${RESET}  PumpPortal WebSocket (pumpportal.fun) — pre-parsed events
             with market cap, creator buy %, and virtual reserves included

  ${BOLD}Filters${RESET}    Zero-latency (event data, no RPC):
             1. No name/symbol → skip
             2. MC already > ${YELLOW}MAX_ENTRY_MC_SOL${RESET} SOL → skip (already pumped)
             3. Creator launched 3+ tokens in 10min → skip (serial rugger)
             4. Creator bought >${YELLOW}MAX_CREATOR_BUY_PCT${RESET}% of curve → skip (bundled rug)
             5. No Twitter/website (if ${YELLOW}SKIP_METADATA_FILTER=false${RESET}) → skip

  ${BOLD}Buy${RESET}        Jito bundle (priority landing) + standard RPC fallback
             Both fired simultaneously — first to land wins

  ${BOLD}Monitor${RESET}    Real-time: tradeEvent WebSocket recalculates position value
             using AMM formula on every bonding curve trade (~ms latency)

  ${BOLD}Sell${RESET}       TP/SL fires within ~500ms of threshold being crossed
             Fallback poll every 30s for graduated (Raydium) tokens

  ${BOLD}Dry Run${RESET}    ${MAGENTA}DRY_RUN=true${RESET} → simulates buys/sells, logs to trades.log
             Use to test filter quality before spending real SOL

${CYAN}${BOLD}━━ SETUP INFO ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}

  VPS:       ${GREEN}2.25.154.90${RESET}  (Hostinger KVM1, Boston US, close to Helius)
  Wallet:    ${GREEN}9LXnkECzzq6hq5GvSTnFRy7CcbjmLdaWPWU6adfQreBp${RESET}
  Detection: PumpPortal WebSocket (replaces Helius + pump SDK event parsing)
  GitHub:    github.com/CoderJS007/solana-sniper

  Typical workflow:
    Edit code/settings → ${GREEN}npm run deploy${RESET} or ${GREEN}npm run deploy:env${RESET}
    Monitor live      → ${GREEN}npm run logs${RESET}
    Wind down safely  → ${GREEN}npm run drain${RESET}
    Test settings     → set ${YELLOW}DRY_RUN=true${RESET} → ${GREEN}npm start${RESET} → analyze trades.log
`);
