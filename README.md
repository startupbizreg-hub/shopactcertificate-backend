# shopactcertificate.com backend

Node.js + Express + PostgreSQL backend for the Shop Act licence filing portal. Handles lead capture, Razorpay payment processing (with webhook verification), and a JWT-protected admin API.

---

## What's in here

```
backend/
├── server.js               main entry — middleware order, route mounting
├── package.json
├── .env.example            copy to .env, fill in your values
├── db/
│   ├── schema.sql          PostgreSQL schema (applications, admin_users, history…)
│   ├── pool.js             connection pool
│   ├── migrate.js          applies schema.sql
│   └── seed.js             creates first admin user
├── middleware/
│   └── auth.js             JWT verification for admin routes
└── routes/
    ├── leads.js            POST /api/leads, /api/verify-payment
    ├── webhook.js          POST /api/razorpay-webhook (signature verified)
    └── admin.js            login, applications, status, notes, stats
```

---

## API surface

### Public (no auth)

| Method | Path                          | Purpose                                         |
|--------|-------------------------------|-------------------------------------------------|
| POST   | `/api/leads`                  | Submit application + create Razorpay order     |
| POST   | `/api/verify-payment`         | Verify client-side Razorpay signature          |
| POST   | `/api/razorpay-webhook`       | Server-to-server webhook from Razorpay         |
| GET    | `/health`                     | Liveness check                                  |

### Admin (requires `Authorization: Bearer <jwt>`)

| Method | Path                                          | Purpose                              |
|--------|-----------------------------------------------|--------------------------------------|
| POST   | `/api/admin/login`                            | Returns JWT                          |
| GET    | `/api/admin/me`                               | Current user info                    |
| GET    | `/api/admin/stats`                            | Dashboard counters                   |
| GET    | `/api/admin/applications?status=&search=`     | List applications                    |
| GET    | `/api/admin/applications/:id`                 | Detail + notes + history             |
| PATCH  | `/api/admin/applications/:id/status`          | Change status (audited)              |
| POST   | `/api/admin/applications/:id/notes`           | Add internal note                    |

---

## Deployment — recommended path (Railway + Cloudflare Pages)

This is the simplest route for a non-developer. Total monthly cost: roughly ₹400-500. No servers to manage.

### Step 1 — Get the code into GitHub (one-time)

1. Create a free GitHub account at github.com if you don't have one.
2. Create a new private repository called `shopactcertificate-backend`.
3. Upload all the files in this folder to that repo. The web UI lets you drag and drop — no Git knowledge needed.

### Step 2 — Deploy backend + database to Railway

1. Go to **railway.com** → Sign up with your GitHub account.
2. Click **"New Project"** → **"Deploy from GitHub repo"** → pick `shopactcertificate-backend`.
3. Railway auto-detects Node.js. It will start building.
4. While that's running, click **"New"** → **"Database"** → **"Add PostgreSQL"**. Railway creates a Postgres database and auto-injects `DATABASE_URL` into your service.
5. Click your service → **"Variables"** tab → add the rest of the environment variables:

   ```
   NODE_ENV=production
   FRONTEND_URL=https://shopactcertificate.com,https://www.shopactcertificate.com
   JWT_SECRET=<paste a long random string here>
   JWT_EXPIRES_IN=7d
   RAZORPAY_KEY_ID=<from Razorpay dashboard>
   RAZORPAY_KEY_SECRET=<from Razorpay dashboard>
   RAZORPAY_WEBHOOK_SECRET=<created in step 5 below>
   ADMIN_EMAIL=admin@shopactcertificate.com
   ADMIN_PASSWORD=<a strong 16+ char password, ONE-TIME use>
   ADMIN_NAME=Mahima
   ```

   To generate a strong `JWT_SECRET`, open any terminal (or even an online "random hex string generator") and produce ~96 characters.

6. Click **"Settings"** → **"Networking"** → **"Generate Domain"**. Railway gives you something like `shopact-backend-production.up.railway.app`. Note it down — this is your backend URL.

7. Run migrations and seed (one time only). In the Railway service, open **"Settings"** → scroll to **"Custom Start Command"** and temporarily set it to `npm run migrate && npm run seed && npm start`. After the first successful boot, change it back to `npm start` and remove `ADMIN_PASSWORD` from your variables.

   **Or**, easier: open the Railway service shell (the terminal icon) and run `npm run migrate` then `npm run seed` manually.

### Step 3 — Point your custom backend domain (optional but nicer)

1. In Cloudflare DNS for `shopactcertificate.com`, add a CNAME:
   `api` → `shopact-backend-production.up.railway.app` (proxied: orange cloud OFF for Railway, or ON if you want Cloudflare in front — both work, OFF is simpler).
2. In Railway → service → **"Settings"** → **"Networking"** → **"Custom Domain"** → add `api.shopactcertificate.com`.
3. Now your backend is `https://api.shopactcertificate.com`.

### Step 4 — Deploy the frontend to Cloudflare Pages

Your existing static frontend (or the React prototype Claude built earlier) goes here.

1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**.
2. Pick the repo containing your frontend HTML/JS files.
3. Build settings — for static HTML: leave build command empty, output directory `/`. For a React app built with Vite: build command `npm run build`, output `dist`.
4. Deploy. Cloudflare gives you `your-project.pages.dev`.
5. **Custom domain**: in Pages settings, add `shopactcertificate.com` and `www.shopactcertificate.com`. Cloudflare auto-creates the DNS records.

### Step 5 — Configure Razorpay

1. **Razorpay Dashboard** → **Settings** → **API Keys** → copy Key ID and Key Secret into Railway env vars.
2. **Settings** → **Webhooks** → **Add New Webhook**:
   - **URL**: `https://api.shopactcertificate.com/api/razorpay-webhook` (or the Railway-generated URL)
   - **Active Events**: tick `payment.captured` and `payment.failed`
   - **Secret**: Razorpay generates one. Copy it into `RAZORPAY_WEBHOOK_SECRET` in Railway.
3. Hit **"Test Webhook"** in Razorpay — it should return 200 OK.

### Step 6 — Update frontend to call the real API

In your frontend code, replace any `fetch('/api/leads', …)` with:

```js
fetch('https://api.shopactcertificate.com/api/leads', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ applicationData, services, totalAmount }),
})
```

Then for Razorpay checkout:

```js
const r = await fetch('https://api.shopactcertificate.com/api/leads', { ... }).then(r => r.json());
// r = { applicationId, razorpayOrderId, amount, currency, keyId }

const razorpay = new Razorpay({
  key: r.keyId,
  amount: r.amount,
  currency: r.currency,
  order_id: r.razorpayOrderId,
  name: 'Shop Act Licence Portal',
  handler: async (response) => {
    // response = { razorpay_order_id, razorpay_payment_id, razorpay_signature }
    const v = await fetch('https://api.shopactcertificate.com/api/verify-payment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(response),
    }).then(r => r.json());

    if (v.verified) {
      window.location.href = '/success.html?id=' + v.application.id;
    }
  },
});
razorpay.open();
```

---

## Local development

You only need this if you (or a developer) want to test the API on your laptop.

1. Install Node.js 20+ and PostgreSQL 14+.
2. Create a database: `createdb shopact`.
3. `cp .env.example .env` and fill in `DATABASE_URL=postgresql://localhost:5432/shopact`, plus your Razorpay TEST keys and a JWT secret.
4. `npm install`
5. `npm run migrate` — creates tables.
6. `npm run seed` — creates admin user from `ADMIN_EMAIL`/`ADMIN_PASSWORD`.
7. `npm run dev` — server runs on `http://localhost:4000` with auto-reload.

For local webhook testing, install **ngrok** and run `ngrok http 4000`. Use the public URL it gives you in Razorpay's webhook config.

---

## Operations checklist

- [ ] First admin user seeded; `ADMIN_PASSWORD` removed from environment.
- [ ] `JWT_SECRET` is at least 64 random characters and was never sent over chat or email.
- [ ] Razorpay webhook URL configured and tested (`payment.captured`, `payment.failed`).
- [ ] CORS `FRONTEND_URL` matches your real frontend domains exactly.
- [ ] Database backups enabled (Railway → Postgres service → Backups).
- [ ] Frontend points to `https://api.shopactcertificate.com` (or whatever your backend URL is).
- [ ] Test mode Razorpay keys work end-to-end before swapping to live keys.
- [ ] Monitor `webhook_log` table for the first few real payments to confirm the webhook is firing.

---

## Why not GoDaddy for this?

GoDaddy shared hosting runs PHP/MySQL on cPanel — it cannot reliably run a Node.js + PostgreSQL backend. GoDaddy VPS plans can, but you'd then own all the Linux administration: installing Node, Postgres, Nginx, Let's Encrypt, configuring systemd, log rotation, security updates. None of that is hard for a developer; all of it is significant work for a non-developer.

Your domain stays at GoDaddy regardless — only the *hosting* moves. DNS at Cloudflare is unchanged.

---

## What's not in this backend yet (deliberately)

These are next steps once you're running:

- **Email confirmations** (Resend or Postmark are easy to wire in)
- **WhatsApp notifications** (Gupshup or Twilio)
- **Form-G PDF generation** (pdf-lib + a Form-G template)
- **Document upload** for customer attachments (S3 or Cloudflare R2)
- **Multi-staff roles** (the schema supports it; UI doesn't yet)
- **Refund handling** (Razorpay refund API)

Ask Claude to add any of these when you're ready.
