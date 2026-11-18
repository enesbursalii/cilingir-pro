# Çilingir Pro

Multi-tenant locksmith field operations MVP: Root firma/hesap yönetimi, tenant-scoped admin and worker accounts, job intake and resolution, customer history lookup, Socket.IO location sharing, PWA push notifications, server-side reminders, and an Android WebView shell.

## Run locally or on Synology

Use Node.js 20+ or Docker/Container Manager. The application listens on **port 1122**.

### Docker (recommended for Synology)

1. Clone the repository and enter its folder.
2. Copy `.env.example` to `.env`.
3. Set a unique random `JWT_SECRET` of at least 32 characters, `ROOT_EMAIL`, and a strong `ROOT_PASSWORD` of at least 12 characters. Keep `.env` private.
4. If HTTPS terminates at your Synology reverse proxy, set `COOKIE_SECURE=true`.
5. Run `docker compose up -d --build`.
6. Configure Synology Reverse Proxy to forward HTTPS and WebSocket traffic to `127.0.0.1:1122` (or the NAS LAN address on port 1122). Persist the `./data` folder.
7. Open the public HTTPS address and log in with `ROOT_EMAIL` and `ROOT_PASSWORD` from `.env`. Root can create a company and its first manager; the manager can then add field workers.

Check startup output with `docker compose logs -f cilingir-pro`. The first startup creates the root account if no root account exists. Changing the bootstrap password in `.env` later does not change an already-created account.

### Run directly with Node.js

```sh
cp .env.example .env
# Edit .env and set JWT_SECRET, ROOT_EMAIL, ROOT_PASSWORD
npm install
npm start
```

Open `http://localhost:1122` for local testing. Browser GPS and push notifications need HTTPS (localhost is an exception for development).

### Push notifications

Generate VAPID keys using `npx web-push generate-vapid-keys`, then set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` in `.env` and restart. Users must enable notifications in the app. Push/reminders need VAPID configuration and a running server process.

## Stack and isolation

- Node.js 20, Express, Socket.IO, SQLite (`better-sqlite3`), bcrypt password hashes, JWT in an HttpOnly/SameSite cookie.
- Tenant IDs are used in company data queries; workers are additionally restricted to their assigned jobs.
- PWA uses a service worker, Web Push (VAPID), Leaflet/OpenStreetMap, and a mobile-first dark interface.
- SQLite is suitable for a single-server setup; keep its data on a local persistent volume, back it up, and do not place it on a network filesystem.

## Android WebView wrapper

Open the `android/` directory in Android Studio. The starter WebView currently points at `https://cilingir.dellserver.myds.me`; change `appUrl` in `android/app/src/main/java/com/enesbursali/cilingirpro/MainActivity.kt` if your HTTPS domain differs. Build an APK from Android Studio. WebView geolocation requires HTTPS and user permission. Reliable location tracking while the app is backgrounded requires a native Android foreground service; a WebView by itself does not provide it.

## Notes

The index page is the app interface: it initially shows sign-in, then displays Root, Manager, or Worker screens after authentication. It is not a public marketing landing page. For production SaaS use, complete a security review, add audit logs, account recovery, tenant lifecycle controls, monitoring, and tested backup/restore procedures. Review third-party map/CDN usage policies.
