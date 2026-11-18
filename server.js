const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const Database = require('better-sqlite3');
const { Server } = require('socket.io');
const webpush = require('web-push');
require('dotenv').config();

const required = ['JWT_SECRET'];
for (const key of required) if (!process.env[key] || process.env[key].length < 32) throw new Error(`${key} must be set to a random value of at least 32 characters`);
const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const db = new Database(path.join(dataDir, 'cilingir-pro.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
 CREATE TABLE IF NOT EXISTS tenants (id INTEGER PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, tenant_id INTEGER REFERENCES tenants(id) ON DELETE CASCADE, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('root','admin','worker')), active INTEGER NOT NULL DEFAULT 1, reminder_minutes INTEGER NOT NULL DEFAULT 15 CHECK(reminder_minutes IN (15,30)), last_reminder_at INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, created_by INTEGER NOT NULL REFERENCES users(id), assigned_to INTEGER NOT NULL REFERENCES users(id), customer_name TEXT NOT NULL, phone TEXT NOT NULL, address TEXT NOT NULL, category TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')), resolution TEXT, fee REAL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, resolved_at TEXT);
 CREATE INDEX IF NOT EXISTS jobs_tenant_status ON jobs(tenant_id,status,created_at);
 CREATE INDEX IF NOT EXISTS jobs_phone ON jobs(tenant_id,phone);
 CREATE TABLE IF NOT EXISTS push_subscriptions (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, endpoint TEXT NOT NULL UNIQUE, subscription_json TEXT NOT NULL);
`);
if (process.env.ROOT_EMAIL && process.env.ROOT_PASSWORD && !db.prepare("SELECT id FROM users WHERE role='root' LIMIT 1").get()) {
  const hash = bcrypt.hashSync(process.env.ROOT_PASSWORD, 12);
  db.prepare("INSERT INTO users(tenant_id,name,email,password_hash,role) VALUES(NULL,'Root Admin',?,?, 'root')").run(process.env.ROOT_EMAIL, hash);
  console.log('Initial root account created. Change its password after first login.');
}
if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@example.com', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false }, maxHttpBufferSize: 1e5 });
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '32kb' }));
app.use(cookieParser());
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(__dirname, 'public')));
const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', path: '/', maxAge: 7 * 86400000 };
function tokenFor(user) { return jwt.sign({ sub: user.id }, process.env.JWT_SECRET, { expiresIn: '7d', issuer: 'cilingir-pro' }); }
function getUser(req) {
  try { const token = req.cookies.session; if (!token) return null; const p = jwt.verify(token, process.env.JWT_SECRET, { issuer: 'cilingir-pro' }); return db.prepare('SELECT id,tenant_id,name,email,role,active,reminder_minutes FROM users WHERE id=? AND active=1').get(p.sub) || null; } catch { return null; }
}
function auth(req,res,next) { const user=getUser(req); if(!user) return res.status(401).json({error:'Oturum açmanız gerekiyor.'}); req.user=user; next(); }
function roles(...allowed) { return (req,res,next) => allowed.includes(req.user.role) ? next() : res.status(403).json({error:'Bu işlem için yetkiniz yok.'}); }
function text(v,max=300) { return typeof v==='string' ? v.trim().slice(0,max) : ''; }
function normalizedPhone(v) { const digits=String(v||'').replace(/\D/g,''); return digits.length===10 ? `+90${digits}` : digits.startsWith('90') && digits.length===12 ? `+${digits}` : digits.startsWith('0') && digits.length===11 ? `+90${digits.slice(1)}` : digits ? `+${digits}` : ''; }
function safeUser(u) { return {id:u.id,tenantId:u.tenant_id,name:u.name,email:u.email,role:u.role,reminderMinutes:u.reminder_minutes}; }
function tenantRoom(user) { return `tenant:${user.tenant_id}`; }
function userJobs(user, status) {
  const where = user.role==='worker' ? 'tenant_id=? AND assigned_to=? AND status=?' : 'tenant_id=? AND status=?';
  const params = user.role==='worker' ? [user.tenant_id,user.id,status] : [user.tenant_id,status];
  return db.prepare(`SELECT j.*,u.name AS assignee_name FROM jobs j JOIN users u ON u.id=j.assigned_to WHERE ${where} ORDER BY j.created_at DESC`).all(...params);
}
async function sendPushToUsers(ids, payload) {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return;
  const unique=[...new Set(ids)];
  for(const id of unique) {
    const subs=db.prepare('SELECT id,subscription_json FROM push_subscriptions WHERE user_id=?').all(id);
    for(const s of subs) try { await webpush.sendNotification(JSON.parse(s.subscription_json), JSON.stringify(payload)); } catch(e) { if(e.statusCode===404||e.statusCode===410) db.prepare('DELETE FROM push_subscriptions WHERE id=?').run(s.id); }
  }
}
function companyUserIds(tenantId, excludeId) { return db.prepare("SELECT id FROM users WHERE tenant_id=? AND active=1 AND role IN ('admin','worker') AND id<>COALESCE(?, -1)").all(tenantId,excludeId).map(x=>x.id); }

app.get('/api/config', (req,res)=>res.json({vapidPublicKey:process.env.VAPID_PUBLIC_KEY||null}));
app.post('/api/auth/login', (req,res)=>{
  const email=text(req.body?.email,254), password=String(req.body?.password||'');
  const user=db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE AND active=1').get(email);
  if(!user || !bcrypt.compareSync(password,user.password_hash)) return res.status(401).json({error:'E-posta veya şifre hatalı.'});
  res.cookie('session',tokenFor(user),cookieOptions).json({user:safeUser(user)});
});
app.post('/api/auth/logout',(req,res)=>res.clearCookie('session',{...cookieOptions,maxAge:undefined}).json({ok:true}));
app.get('/api/me',auth,(req,res)=>res.json({user:safeUser(req.user)}));
app.get('/api/root/tenants',auth,roles('root'),(req,res)=>res.json(db.prepare('SELECT t.id,t.name,t.slug,t.created_at,u.name AS admin_name,u.email AS admin_email FROM tenants t LEFT JOIN users u ON u.tenant_id=t.id AND u.role=\'admin\' ORDER BY t.id DESC').all()));
app.post('/api/root/tenants',auth,roles('root'),(req,res)=>{
  const name=text(req.body?.companyName,100), slug=text(req.body?.slug,50).toLowerCase().replace(/[^a-z0-9-]/g,'-'), adminName=text(req.body?.adminName,100), email=text(req.body?.email,254), password=String(req.body?.password||'');
  if(!name||!slug||!adminName||!email||password.length<12) return res.status(400).json({error:'Tüm alanlar zorunludur; yönetici şifresi en az 12 karakter olmalıdır.'});
  try { const create=db.transaction(()=>{const t=db.prepare('INSERT INTO tenants(name,slug) VALUES(?,?)').run(name,slug); db.prepare("INSERT INTO users(tenant_id,name,email,password_hash,role) VALUES(?,?,?,?, 'admin')").run(t.lastInsertRowid,adminName,email,bcrypt.hashSync(password,12)); return t.lastInsertRowid;}); const id=create(); res.status(201).json({id}); }
  catch(e){res.status(409).json({error:'Firma kodu veya e-posta kullanımda.'});}
});
app.get('/api/users',auth,roles('admin'),(req,res)=>res.json(db.prepare("SELECT id,name,email,role,active FROM users WHERE tenant_id=? AND role='worker' ORDER BY name").all(req.user.tenant_id)));
app.post('/api/users',auth,roles('admin'),(req,res)=>{
 const name=text(req.body?.name,100),email=text(req.body?.email,254),password=String(req.body?.password||'');
 if(!name||!email||password.length<12) return res.status(400).json({error:'Ad, e-posta ve en az 12 karakterli şifre zorunludur.'});
 try { const r=db.prepare("INSERT INTO users(tenant_id,name,email,password_hash,role) VALUES(?,?,?,?,'worker')").run(req.user.tenant_id,name,email,bcrypt.hashSync(password,12)); res.status(201).json({id:r.lastInsertRowid}); } catch {res.status(409).json({error:'Bu e-posta zaten kullanımda.'});}
});
app.get('/api/customers/lookup',auth,roles('admin','worker'),(req,res)=>{const phone=normalizedPhone(req.query.phone); if(phone.length<10) return res.json({found:false}); const row=db.prepare('SELECT customer_name,address,phone FROM jobs WHERE tenant_id=? AND phone=? ORDER BY id DESC LIMIT 1').get(req.user.tenant_id,phone); res.json(row?{found:true,...row}:{found:false});});
app.get('/api/jobs',auth,roles('admin','worker'),(req,res)=>{const status=req.query.status==='resolved'?'resolved':'open'; res.json(userJobs(req.user,status));});
const categories=['Kapı Açma','Araba Kumandası Yapımı','Araba Anahtarı Yapımı','Araba Kapısı Açma','Kapı Hidrolik Arızası','Kilit / Göbek Değişimi','Çelik Kasa Açma','Diğer'];
app.get('/api/categories',auth,(req,res)=>res.json(categories));
app.post('/api/jobs',auth,roles('admin','worker'),(req,res)=>{
 const customer=text(req.body?.customerName,100)||'Müşteri',phone=normalizedPhone(req.body?.phone),address=text(req.body?.address,300),category=text(req.body?.category,80),notes=text(req.body?.notes,1000);
 const assignedTo=req.user.role==='worker'?req.user.id:Number(req.body?.assignedTo||0);
 if(!phone||phone.length<10||!address||!categories.includes(category)) return res.status(400).json({error:'Telefon, adres ve geçerli hizmet kategorisi zorunludur.'});
 const assignee=db.prepare("SELECT id FROM users WHERE id=? AND tenant_id=? AND active=1 AND role IN ('worker','admin')").get(assignedTo,req.user.tenant_id);
 if(!assignee) return res.status(400).json({error:'Atanan personel bulunamadı.'});
 const r=db.prepare('INSERT INTO jobs(tenant_id,created_by,assigned_to,customer_name,phone,address,category,notes) VALUES(?,?,?,?,?,?,?,?)').run(req.user.tenant_id,req.user.id,assignedTo,customer,phone,address,category,notes);
 const job=db.prepare('SELECT j.*,u.name AS assignee_name FROM jobs j JOIN users u ON u.id=j.assigned_to WHERE j.id=?').get(r.lastInsertRowid);
 io.to(tenantRoom(req.user)).emit('job:created',job);
 sendPushToUsers(companyUserIds(req.user.tenant_id,req.user.id),{title:'Yeni iş kaydı',body:`${customer} · ${category}`,url:'/'});
 res.status(201).json(job);
});
app.post('/api/jobs/:id/resolve',auth,roles('admin','worker'),(req,res)=>{
 const id=Number(req.params.id), resolution=text(req.body?.resolution,1000), fee=Number(req.body?.fee);
 if(!resolution||!Number.isFinite(fee)||fee<0||fee>10000000) return res.status(400).json({error:'İşlem detayı ve geçerli ücret zorunludur.'});
 const job=db.prepare("SELECT * FROM jobs WHERE id=? AND tenant_id=? AND status='open'").get(id,req.user.tenant_id);
 if(!job || (req.user.role==='worker'&&job.assigned_to!==req.user.id)) return res.status(404).json({error:'Açık iş bulunamadı.'});
 db.prepare("UPDATE jobs SET status='resolved',resolution=?,fee=?,resolved_at=CURRENT_TIMESTAMP WHERE id=? AND tenant_id=? AND status='open'").run(resolution,fee,id,req.user.tenant_id);
 const updated=db.prepare('SELECT j.*,u.name AS assignee_name FROM jobs j JOIN users u ON u.id=j.assigned_to WHERE j.id=?').get(id);
 io.to(tenantRoom(req.user)).emit('job:resolved',updated);
 sendPushToUsers(companyUserIds(req.user.tenant_id,req.user.id),{title:'İş çözüldü',body:`${updated.customer_name} · ${fee} TL`,url:'/'});
 res.json(updated);
});
app.get('/api/reminders',auth,(req,res)=>res.json({minutes:req.user.reminder_minutes}));
app.put('/api/reminders',auth,(req,res)=>{const minutes=Number(req.body?.minutes);if(![15,30].includes(minutes))return res.status(400).json({error:'Hatırlatma 15 veya 30 dakika olmalıdır.'});db.prepare('UPDATE users SET reminder_minutes=?,last_reminder_at=0 WHERE id=?').run(minutes,req.user.id);res.json({minutes});});
app.post('/api/push/subscribe',auth,(req,res)=>{if(!req.body?.endpoint||!req.body?.keys) return res.status(400).json({error:'Geçersiz push aboneliği.'});db.prepare('INSERT INTO push_subscriptions(user_id,endpoint,subscription_json) VALUES(?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,subscription_json=excluded.subscription_json').run(req.user.id,req.body.endpoint,JSON.stringify(req.body));res.status(201).json({ok:true});});
app.post('/api/push/unsubscribe',auth,(req,res)=>{db.prepare('DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?').run(req.user.id,String(req.body?.endpoint||''));res.json({ok:true});});
app.get('/api/locations',auth,roles('admin'),(req,res)=>{const rows=io.engine.clientsCount; void rows; res.json([...latestLocations.values()].filter(x=>x.tenantId===req.user.tenant_id));});
const latestLocations=new Map();
function socketUser(socket,next){try{const token=socket.request.headers.cookie?.split(';').map(s=>s.trim()).find(s=>s.startsWith('session='))?.slice(8);const p=jwt.verify(decodeURIComponent(token||''),process.env.JWT_SECRET,{issuer:'cilingir-pro'});const u=db.prepare('SELECT id,tenant_id,name,role,active FROM users WHERE id=? AND active=1').get(p.sub);if(!u)throw Error();socket.user=u;next();}catch{next(new Error('unauthorized'));}}
io.use(socketUser);
io.on('connection',socket=>{const u=socket.user;if(u.tenant_id)socket.join(tenantRoom(u));socket.on('location:update',point=>{if(u.role!=='worker'||!u.tenant_id)return;const lat=Number(point?.lat),lng=Number(point?.lng);if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)return;const location={userId:u.id,name:u.name,tenantId:u.tenant_id,lat,lng,updatedAt:Date.now()};latestLocations.set(u.id,location);io.to(tenantRoom(u)).emit('location:updated',location);});socket.on('disconnect',()=>{if(u.role==='worker')io.to(tenantRoom(u)).emit('location:offline',{userId:u.id});});});
// Browser push is used for background notifications. Reminders are generated server-side while the service is running.
setInterval(async()=>{if(!process.env.VAPID_PUBLIC_KEY||!process.env.VAPID_PRIVATE_KEY)return;const now=Date.now();const users=db.prepare("SELECT * FROM users WHERE active=1 AND role IN ('admin','worker') AND tenant_id IS NOT NULL AND last_reminder_at <= ?").all(now-60000);for(const u of users){const elapsed=now-u.last_reminder_at;if(elapsed<u.reminder_minutes*60000)continue;const count=u.role==='worker'?db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE tenant_id=? AND assigned_to=? AND status='open'").get(u.tenant_id,u.id).n:db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE tenant_id=? AND status='open'").get(u.tenant_id).n;if(count){await sendPushToUsers([u.id],{title:'Bekleyen iş hatırlatıcısı',body:`${count} açık iş bekliyor.`,url:'/'});}db.prepare('UPDATE users SET last_reminder_at=? WHERE id=?').run(now,u.id);}},60000);
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
const port=Number(process.env.PORT)||3000;
server.listen(port,'0.0.0.0',()=>console.log(`Çilingir Pro listening on ${port}`));
