# APEX Network – mining platform

## Run
    npm install
    cp .env.example .env     # set JWT_SECRET and TREASURY_SECRET
    npm start                # http://localhost:3000

## How it works
- **Mining**: 24h server-timed cycle, 6 APEX per cycle (edit `CYCLE_REWARD` in server.js). Client timers are display-only.
- **Transfers**: member-to-member is instant (internal ledger). Withdraw sends SPL tokens of mint
  `7BUe4Nv6HqQqDAkHLjZ89pvDAiCAChPj66dzYDQvpump` from your treasury wallet to the user's Solana address; failures auto-refund.
- **Security**: bcrypt, httpOnly SameSite=Strict JWT cookie, helmet CSP, rate limits, input validation,
  atomic balance updates, parameterized SQL. Run behind HTTPS.

## Before launch
- The treasury key is the biggest risk: use a dedicated wallet holding only what you can afford to pay out, keep it out of git.
- Receiving on-chain deposits is not included (needs a deposit-watcher); balances are earned by mining/tasks/transfers.
- Add email verification, password reset and admin monitoring for production. Get legal advice on token distribution rules in your jurisdiction.
- Colors live in `:root` in public/style.css; swap in the official APEX palette and logo.
