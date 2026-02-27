# ContentFlow — AI Content Repurposer

Turn one piece of content into a week of social media posts.

## Quick Start

```bash
cd tools/repurpose/webapp
npm install
OPENAI_API_KEY=sk-... node server.js
```

Visit http://localhost:3000 (app) or http://localhost:3000/launch (landing page)

## Deploy to Vercel

```bash
npm i -g vercel
cd tools/repurpose/webapp
vercel

# Set secrets:
vercel secrets add openai-api-key sk-...
```

## Routes

| Route | Description |
|-------|-------------|
| `/` | Main app (content repurposer) |
| `/launch` | Marketing landing page with waitlist |
| `/api/generate` | POST — generate repurposed content |
| `/api/fetch-transcript` | POST — YouTube transcript extraction |
| `/api/waitlist` | POST — email waitlist signup |
| `/api/usage` | GET — check free tier usage |
| `/api/health` | GET — health check |

## Free Tier

- 3 generations per month (IP-based tracking)
- Unlimited if user provides their own API key (BYOK)
- Waitlist emails stored in `data/waitlist.json`

## Pricing Model

- **Free**: 3/month, all platforms
- **Creator ($29/mo)**: Unlimited (Stripe integration ready)
- **Service ($200-500/mo)**: Done-for-you packages (manual)

## Tech Stack

- Express.js (Node 18+)
- OpenAI GPT-4o-mini / Anthropic Claude
- Zero dependencies beyond Express
- File-based storage (upgrade to DB later)
