# Setting Up Live Shared Sync (Supabase — Free Tier)

Your scrapbook now supports **real-time shared sync** using a free Supabase project. Once connected, whenever you add, edit, favorite, or delete a memory (photos, videos, audio, notes, files, map pins, and couple settings), **your partner sees it live on her device — and vice versa**.

## Step 1 — Create a free Supabase project (1 minute)
1. Go to https://supabase.com and sign in.
2. Click **New project**, pick any name (e.g., `love-scrapbook`), choose a region near you, and create it (free plan, no credit card needed).

## Step 2 — Run the database setup script
1. In your Supabase project, open **SQL Editor** → **New query**.
2. Open [`supabase-setup.sql`](supabase-setup.sql), copy everything, paste it into the SQL Editor, and click **Run**.
   - This creates the private tables, Row Level Security (RLS), secret-code RPC functions, private `memory-media` storage bucket (50 MB max per file), and live Realtime subscriptions.

## Step 3 — Enable Anonymous Sign-Ins
1. In your Supabase Dashboard, go to **Authentication** → **Providers** (or **Sign In / Providers**).
2. Turn **Anonymous Sign-Ins** **ON** and click **Save**.
   - No emails or passwords are required — this just lets Supabase issue a private session token so only people who know your **shared secret code** can read or upload memories.

## Step 4 — Paste your Project URL & Key into `config.js`
1. Go to **Project Settings** → **API** (or **API Keys**).
2. Copy:
   - **Project URL** (`https://xxxxxxxxxxxx.supabase.co`)
   - **Publishable key** (`sb_publishable_...`) *or* legacy **anon public key** (`eyJ...`)
3. Paste them into [`config.js`](config.js):
   ```js
   window.LOVE_CONFIG = {
       supabaseUrl: 'https://YOUR-PROJECT.supabase.co',
       supabaseAnonKey: 'YOUR-PUBLISHABLE-OR-ANON-KEY'
   };
   ```
4. Commit and push to GitHub so GitHub Pages serves the updated site.
   > **Tip:** Putting the URL and key in `config.js` means your partner **never** has to enter any technical settings — she just opens your link and enters your shared secret code!

## Step 5 — Create & share your secret vault code
1. Open `MyLove.html` (or your GitHub Pages link).
2. Click **Unlock Vault** in the top bar → switch to **Create Vault**.
3. Pick who you are, choose a **secret code** (6+ characters), and click **Create Shared Vault**.
   - If you already saved memories locally in your browser, you'll see a one-click **Upload** button inside the Vault modal to move them into your shared vault!
4. Send your partner the website link + your secret code.
5. On her device, she clicks **Unlock Vault**, picks her name, enters the same secret code — and you're both synced live!

## Security & Privacy Notes
- All database rows (`memories`, `vault_settings`) and media files (`memory-media` bucket) are protected by **Row Level Security** and are private — nobody can read your photos or notes without knowing your secret code.
- Your secret code is stored hashed with `bcrypt` in Postgres (`pgcrypto`).
- Choose a strong, memorable secret code (8+ characters recommended).
- You can change your secret code anytime from the **Shared Vault** modal.
