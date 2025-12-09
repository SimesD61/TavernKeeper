# The Pizza Tavern AI Chatbot

A conversational AI chatbot for The Pizza Tavern (Winchester, UK) built with Cloudflare Workers, Hono.js, and Workers AI.

## Features

- 🤖 **AI-Powered Chat** - Uses Llama 3 8B Instruct model via Cloudflare Workers AI
- ⏰ **Time-Aware** - Knows current shop status (open/closed/happy hour/BOGO deals)
- 📋 **Auto-Updated Menu** - Daily scraping of website for menu, hours, and special offers
- 💾 **R2 Caching** - Persistent menu storage with automatic updates
- 🎨 **Dark Mode UI** - Clean, modern chat interface
- ⚡ **Edge Computing** - Fast responses via Cloudflare's global network

## Tech Stack

- **Runtime**: Cloudflare Workers
- **Framework**: Hono.js
- **AI Model**: @cf/meta/llama-3-8b-instruct
- **Storage**: Cloudflare R2
- **Language**: TypeScript

## Setup

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Enable R2** in your Cloudflare Dashboard

3. **Create R2 bucket**:
   ```bash
   wrangler r2 bucket create pizza-tavern
   ```

4. **Run locally**:
   ```bash
   npm run dev
   ```

5. **Deploy to production**:
   ```bash
   npm run deploy
   ```

## Configuration

The bot is configured via `wrangler.toml`:
- **Cron Schedule**: Daily at 3 AM UK time (`0 3 * * *`)
- **R2 Bucket**: `pizza-tavern`
- **AI Binding**: Cloudflare Workers AI

## Endpoints

- `/` - Chat interface
- `/chat` - Chat API (POST)
- `/admin/refresh-menu` - Manual menu cache refresh

## Menu Caching

The system automatically:
1. Fetches https://www.thepizzatavern.co.uk and https://www.thepizzatavern.co.uk/menu
2. Extracts menu items, prices, opening hours, and special offers
3. Stores in R2 as JSON
4. Updates daily via cron trigger

## Shop Hours

- **Monday**: CLOSED
- **Tuesday**: 17:00-22:30
- **Wednesday-Friday**: 15:00-22:30 (Happy Hour 17:00-19:00)
- **Saturday**: 12:30-22:30 (BOGO 13:00-15:00)
- **Sunday**: 11:00-15:00 Brunch, 15:00-21:30 Main Menu

## License

MIT
