# Çilingir Pro

Multi-tenant locksmith field operations MVP: Root firma/hesap yönetimi, tenant-scoped admin and worker accounts, job intake and resolution, customer history lookup, Socket.IO location sharing, PWA push notifications, server-side reminders, and an Android WebView shell.

## Stack and isolation

- Node.js 20, Express, Socket.IO, SQLite (`better-sqlite3`), bcrypt password hashes, JWT in an HttpOnly/SameSite cookie.
- Tenant IDs are enforced in every company data query; workers are additionally restricted to their assigned jobs. Root accounts do not belong to a tenant.
- PWA uses a service worker, Web Push (VAPID), Leaflet/OpenStreetMap, and a mobile-first dark interface.
- SQLite is a pragmatic single-server choice for a Synology deployment. Keep the database on a local persistent volume with backups; do not put SQLite on a network filesystem.

## Run locally or on Synology

1. Install Node.js 20+ (or Docker/Container Manager).
2. Copy `.env.example` to `.env`. Set a random `JWT_SECRET` (32+ characters), `ROOT_EMAIL`, and strong `ROOT_PASSWORD` (12+ characters). Set `COOKIE_SECURE=true` when HTTPS is terminated by your trusted reverse proxy.
3. Generate push keys with `npx web-push generate-vapid-keys`; place the public/private values and a `VAPID_SUBJECT` in `.env`. Push reminders and event notifications require VAPID keys and user permission.
4. Run `npm install && npm start`, or `docker compose up -d --build`. Persist `/app/data` (compose maps it to `./data`). The first startup creates the root account only when no root user exists.
5. Configure the Synology reverse proxy to forward HTTPS and WebSocket upgrade traffic to port 3000. Use a trusted certificate. Never expose the app directly over plain internet HTTP.
6. Visit the HTTPS URL, sign in with the bootstrap root account, create a tenant and its initial manager, then have the manager create worker accounts.

The first login credentials are not stored in the repository. Change bootstrap credentials safely before exposing the service. Back up `data/cilingir-pro.db` and test restore procedures.

## Android WebView wrapper

The `android/` directory contains a minimal Android Studio project shell. Set `APP_URL` to the deployed HTTPS origin, build a signed APK from Android Studio, and do not load untrusted origins. Web geolocation works while the WebView/app is active and permission is granted. Continuous background location while the app is minimized requires an Android foreground location service, explicit runtime permissions, and Play distribution disclosures; this starter intentionally does not claim that a WebView alone provides reliable background tracking.

## Functional scope and operational notes

- Root creates a tenant and the tenant's admin together. Tenant admins can add workers.
- Admins see tenant-wide jobs and worker locations; workers see only assigned jobs and can report their location. Browser location sharing requires HTTPS and the user's location permission.
- Phone lookups are tenant-scoped. Job resolution requires a detail and a non-negative fee.
- Web Push is delivered when the browser supports Push API, the user opted in, and VAPID is configured. A worker's device may require installing the PWA / allowing notifications.
- The 15/30-minute reminder scheduler runs in the Node process. For high availability or multiple server replicas, move scheduling to a durable job queue and use a shared database.
- Leaflet and map tiles use public CDN/OpenStreetMap endpoints; review their usage policy and self-host assets/tiles if required.
- Before production SaaS use, add managed secrets, account recovery and rotation, audit logs, tenant lifecycle controls, rate limits per API, database encryption/backups, monitoring, and a security review.
