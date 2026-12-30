"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// @ts-nocheck
require("dotenv/config");
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const pg_1 = require("pg");
const node_crypto_1 = __importDefault(require("node:crypto"));
const multer_1 = __importDefault(require("multer"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const client_s3_1 = require("@aws-sdk/client-s3");
const app = (0, express_1.default)();
const port = Number(process.env.PORT || 4000);
const pool = new pg_1.Pool({ connectionString: process.env.DATABASE_URL });
const JWT_SECRET = process.env.JWT_SECRET || 'change-this-secret-in-production';
const uploadDir = process.env.UPLOAD_DIR || node_path_1.default.resolve(process.cwd(), 'storage');
node_fs_1.default.mkdirSync(uploadDir, { recursive: true });
const upload = (0, multer_1.default)({ dest: uploadDir, limits: { fileSize: 200 * 1024 * 1024 } });
const ddexAssetUpload = (0, multer_1.default)({ dest: uploadDir, limits: { fileSize: 500 * 1024 * 1024, files: 1 } });
// ===== V10.4.22 Cloudflare R2 — armazenamento permanente =====
const R2_ENDPOINT = String(process.env.R2_ENDPOINT || '').trim().replace(/\/$/, '');
const R2_ACCESS_KEY_ID = String(process.env.R2_ACCESS_KEY_ID || '').trim();
const R2_SECRET_ACCESS_KEY = String(process.env.R2_SECRET_ACCESS_KEY || '').trim();
const R2_BUCKET = String(process.env.R2_BUCKET || 'babulo-play-media').trim();
const R2_ENABLED = Boolean(R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET);
const r2 = R2_ENABLED ? new client_s3_1.S3Client({ region: 'auto', endpoint: R2_ENDPOINT, credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY } }) : null;
if (R2_ENABLED)
    console.log(`Cloudflare R2 ativo: bucket=${R2_BUCKET}`);
else
    console.warn('Cloudflare R2 não configurado completamente; armazenamento local será usado como fallback.');
function storageKeyFromValue(value) {
    const raw = String(value || '').split('?')[0];
    const marker = '/media/';
    const i = raw.indexOf(marker);
    const key = i >= 0 ? raw.slice(i + marker.length) : raw.replace(/^\/+/, '');
    if (!key || key.includes('..') || key.includes('\\'))
        return '';
    return key;
}
async function putR2File(key, filePath, contentType) {
    if (!r2)
        return false;
    const stat = await node_fs_1.default.promises.stat(filePath);
    await r2.send(new client_s3_1.PutObjectCommand({ Bucket: R2_BUCKET, Key: key, Body: node_fs_1.default.createReadStream(filePath), ContentLength: stat.size, ContentType: contentType || 'application/octet-stream' }));
    return true;
}
async function putR2Text(key, text, contentType = 'text/plain; charset=utf-8') {
    if (!r2)
        return false;
    await r2.send(new client_s3_1.PutObjectCommand({ Bucket: R2_BUCKET, Key: key, Body: text, ContentType: contentType }));
    return true;
}
async function deleteStorageObject(key) {
    const safe = storageKeyFromValue(key);
    if (!safe)
        return;
    if (r2) {
        try {
            await r2.send(new client_s3_1.DeleteObjectCommand({ Bucket: R2_BUCKET, Key: safe }));
        }
        catch (e) {
            console.warn('Falha ao apagar objeto R2:', e);
        }
    }
    const fp = node_path_1.default.join(uploadDir, node_path_1.default.basename(safe));
    try {
        if (node_fs_1.default.existsSync(fp))
            await node_fs_1.default.promises.unlink(fp);
    }
    catch { }
}
async function storageObjectExists(key) {
    const safe = storageKeyFromValue(key);
    if (!safe)
        return false;
    if (r2) {
        try {
            await r2.send(new client_s3_1.HeadObjectCommand({ Bucket: R2_BUCKET, Key: safe }));
            return true;
        }
        catch { }
    }
    return node_fs_1.default.existsSync(node_path_1.default.join(uploadDir, node_path_1.default.basename(safe)));
}
async function storageObjectBuffer(key) {
    const safe = storageKeyFromValue(key);
    if (!safe)
        throw new Error('Ficheiro inválido.');
    if (r2) {
        const out = await r2.send(new client_s3_1.GetObjectCommand({ Bucket: R2_BUCKET, Key: safe }));
        const body = out.Body;
        if (!body)
            throw new Error('Ficheiro vazio no R2.');
        if (typeof body.transformToByteArray === 'function')
            return Buffer.from(await body.transformToByteArray());
        const chunks = [];
        for await (const chunk of body)
            chunks.push(Buffer.from(chunk));
        return Buffer.concat(chunks);
    }
    const fp = node_path_1.default.join(uploadDir, node_path_1.default.basename(safe));
    if (!node_fs_1.default.existsSync(fp))
        throw new Error('Ficheiro não encontrado no armazenamento.');
    return node_fs_1.default.promises.readFile(fp);
}
async function storageObjectPathForProcessing(key) {
    const safe = storageKeyFromValue(key);
    if (!safe)
        throw new Error('Ficheiro inválido.');
    const local = node_path_1.default.join(uploadDir, `r2-process-${node_crypto_1.default.randomUUID()}-${node_path_1.default.basename(safe)}`);
    if (r2) {
        const b = await storageObjectBuffer(safe);
        await node_fs_1.default.promises.writeFile(local, b);
        return { path: local, temporary: true };
    }
    const fp = node_path_1.default.join(uploadDir, node_path_1.default.basename(safe));
    if (!node_fs_1.default.existsSync(fp))
        throw new Error('Ficheiro não encontrado no armazenamento.');
    return { path: fp, temporary: false };
}
async function ensureDatabaseSchema() {
    if (!process.env.DATABASE_URL) {
        console.warn('DATABASE_URL não definido; a API continuará sem inicializar o schema.');
        return;
    }
    const rootDir = node_path_1.default.resolve(__dirname, '../../../');
    const schemaPath = node_path_1.default.join(rootDir, 'packages/db/schema.sql');
    const migrationsDir = node_path_1.default.join(rootDir, 'packages/db/migrations');
    try {
        if (!node_fs_1.default.existsSync(schemaPath)) {
            throw new Error(`Schema não encontrado em ${schemaPath}`);
        }
        // O schema principal contém comandos psql \\i, que não são aceites pelo driver pg.
        // Executamos o schema base e, em seguida, as migrações SQL de forma idempotente.
        const schema = node_fs_1.default.readFileSync(schemaPath, 'utf8')
            .replace(/^\s*\\i\s+.*$/gm, '')
            .trim();
        await pool.query(schema);
        for (const file of ['001_preflight_isrc.sql', '002_rights_approval.sql', '003_royalties_ledger.sql', '004_payment_engine.sql', '005_distribution_engine.sql', '006_track_metadata.sql', '007_track_order.sql', '008_release_payment.sql', '009_v103_media_distribution.sql', '010_wallet_release_payments.sql', '011_artist_idle_sessions.sql', '012_artist_auth_sessions.sql', '013_v104_analytics.sql', '014_owner_bootstrap.sql', '015_admin_user_management.sql', '016_admin_permissions.sql', '017_secure_auth.sql', '018_admin_profile.sql', '019_financial_approvals.sql', '020_owner_finance_control.sql', '021_owner_advertising.sql', '022_admin_profile_extended.sql', '023_admin_module_permissions.sql', '024_rights_splits_payouts.sql', '025_rights_matching_scan.sql', '026_existing_artist_email_verification.sql', '027_admin_payroll_attendance.sql', '028_admin_attendance_workflow.sql', '029_admin_attendance_notifications.sql', '030_admin_advertising_workflow.sql', '031_account_management_approvals.sql', '032_admin_internal_email_verification.sql', '033_artist_mapping_distribution.sql', '034_distribution_engine_jobs.sql', '035_ddex_delivery.sql', '036_distribution_partner_connectors.sql', '037_artist_profile_sync.sql', '038_artist_platform_profile_visual_identity.sql', '039_babulo_play_distribution_destination.sql', '040_ddex_inbound_gateway.sql', '041_ddex_inbound_assets_publication.sql', '042_ddex_owner_review_persistence.sql', '043_artist_follows.sql', '044_artist_blocks_reports.sql', '045_artist_social_links.sql', '046_artist_gallery_images.sql', '047_artist_playlists.sql', '048_signup_profile_consents.sql']) {
            const migrationPath = node_path_1.default.join(migrationsDir, file);
            if (!node_fs_1.default.existsSync(migrationPath))
                throw new Error(`Migração não encontrada: ${migrationPath}`);
            await pool.query(node_fs_1.default.readFileSync(migrationPath, 'utf8'));
        }
        console.log('BaBuLo DB schema verified and migrations applied.');
    }
    catch (error) {
        console.error('Database schema initialization failed:', error);
        throw error;
    }
}
async function bootstrapFirstOwner() {
    const enabled = String(process.env.BOOTSTRAP_OWNER_ENABLED || '').toLowerCase() === 'true';
    if (!enabled)
        return;
    const email = String(process.env.BOOTSTRAP_OWNER_EMAIL || '').trim().toLowerCase();
    const password = String(process.env.BOOTSTRAP_OWNER_PASSWORD || '');
    if (!email || !email.includes('@'))
        throw new Error('BOOTSTRAP_OWNER_EMAIL inválido.');
    if (password.length < 12)
        throw new Error('BOOTSTRAP_OWNER_PASSWORD deve ter pelo menos 12 caracteres.');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const marker = (await client.query("select key from system_settings where key='owner_bootstrap_completed' limit 1")).rows[0];
        if (marker) {
            await client.query('ROLLBACK');
            console.log('Owner bootstrap já foi concluído anteriormente; nenhum novo OWNER será criado.');
            return;
        }
        const existing = (await client.query("select id from users where role='OWNER' limit 1")).rows[0];
        if (existing) {
            await client.query("insert into system_settings(key,value) values('owner_bootstrap_completed','existing_owner') on conflict (key) do nothing");
            await client.query('COMMIT');
            console.log('Já existe um OWNER; bootstrap inicial não criou outra conta.');
            return;
        }
        const duplicate = (await client.query('select id from users where lower(email)=lower($1) limit 1', [email])).rows[0];
        if (duplicate)
            throw new Error('BOOTSTRAP_OWNER_EMAIL já pertence a uma conta existente.');
        const user = (await client.query(`insert into users(email,password_hash,role,status,email_verified) values($1,$2,'OWNER','ACTIVE',true) returning id,email,role,created_at`, [email, hashPassword(password)])).rows[0];
        await client.query("insert into system_settings(key,value) values('owner_bootstrap_completed',$1)", [user.id]);
        await client.query('COMMIT');
        console.log('Primeiro OWNER criado com sucesso pelo bootstrap seguro do Render.');
    }
    catch (error) {
        try {
            await client.query('ROLLBACK');
        }
        catch { }
        throw error;
    }
    finally {
        client.release();
    }
}
app.use((0, cors_1.default)({ origin: process.env.WEB_ORIGIN || 'http://localhost:3000' }));
app.use(express_1.default.json({ limit: '2mb' }));
app.use(express_1.default.text({ type: ['application/xml', 'text/xml'], limit: '2mb' }));
app.use('/media', express_1.default.static(uploadDir));
app.get('/media/:key', async (req, res) => {
    const key = storageKeyFromValue(req.params.key);
    if (!key)
        return res.status(400).send('Ficheiro inválido.');
    const local = node_path_1.default.join(uploadDir, node_path_1.default.basename(key));
    try {
        if (!r2 && node_fs_1.default.existsSync(local))
            return node_fs_1.default.createReadStream(local).pipe(res);
        if (!r2)
            return res.status(404).send('Ficheiro não encontrado.');
        const range = String(req.headers.range || '').match(/bytes=(\d*)-(\d*)/);
        let start, end;
        if (range) {
            if (range[1])
                start = Number(range[1]);
            if (range[2])
                end = Number(range[2]);
        }
        const head = await r2.send(new client_s3_1.HeadObjectCommand({ Bucket: R2_BUCKET, Key: key }));
        const size = Number(head.ContentLength || 0);
        if (start !== undefined && start >= size)
            return res.status(416).setHeader('Content-Range', `bytes */${size}`).end();
        if (start !== undefined) {
            end = end === undefined ? size - 1 : Math.min(end, size - 1);
            res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${size}`).setHeader('Accept-Ranges', 'bytes').setHeader('Content-Length', end - start + 1);
        }
        else
            res.setHeader('Content-Length', size);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Type', head.ContentType || 'application/octet-stream');
        const out = await r2.send(new client_s3_1.GetObjectCommand({ Bucket: R2_BUCKET, Key: key, Range: start !== undefined ? `bytes=${start}-${end}` : undefined }));
        const body = out.Body;
        if (!body)
            return res.status(404).end();
        body.pipe(res);
    }
    catch (e) {
        console.error('Media storage error:', e);
        if (!res.headersSent)
            res.status(404).send('Ficheiro não encontrado.');
    }
});
function hashPassword(password) {
    const salt = node_crypto_1.default.randomBytes(16).toString('hex');
    const derived = node_crypto_1.default.scryptSync(password, salt, 64).toString('hex');
    return `scrypt$${salt}$${derived}`;
}
function verifyPassword(password, stored) {
    const [, salt, key] = stored.split('$');
    if (!salt || !key)
        return false;
    const derived = node_crypto_1.default.scryptSync(password, salt, 64).toString('hex');
    return node_crypto_1.default.timingSafeEqual(Buffer.from(derived, 'hex'), Buffer.from(key, 'hex'));
}
function randomToken(bytes = 32) { return node_crypto_1.default.randomBytes(bytes).toString('hex'); }
function hashToken(value) { return node_crypto_1.default.createHash('sha256').update(value).digest('hex'); }
function base32Encode(buf) { const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0, out = ''; for (const byte of buf) {
    val = (val << 8) | byte;
    bits += 8;
    while (bits >= 5) {
        out += alphabet[(val >>> (bits - 5)) & 31];
        bits -= 5;
    }
} if (bits > 0)
    out += alphabet[(val << (5 - bits)) & 31]; return out; }
function base32Decode(input) { const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0, out = []; for (const c of input.replace(/=+$/, '').toUpperCase()) {
    const n = alphabet.indexOf(c);
    if (n < 0)
        continue;
    val = (val << 5) | n;
    bits += 5;
    if (bits >= 8) {
        out.push((val >>> (bits - 8)) & 255);
        bits -= 8;
    }
} return Buffer.from(out); }
function totp(secret, counter) { const key = base32Decode(secret); const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter)); const h = node_crypto_1.default.createHmac('sha1', key).update(msg).digest(); const off = h[h.length - 1] & 15; const code = ((h[off] & 127) << 24) | ((h[off + 1] & 255) << 16) | ((h[off + 2] & 255) << 8) | (h[off + 3] & 255); return String(code % 1000000).padStart(6, '0'); }
function verifyTotp(secret, code) { const now = Math.floor(Date.now() / 1000 / 30); return [-1, 0, 1].some(delta => node_crypto_1.default.timingSafeEqual(Buffer.from(totp(secret, now + delta)), Buffer.from(String(code).padStart(6, '0')))); }
function encryptSecret(value) { const key = node_crypto_1.default.createHash('sha256').update(JWT_SECRET).digest(); const iv = node_crypto_1.default.randomBytes(12); const cipher = node_crypto_1.default.createCipheriv('aes-256-gcm', key, iv); const enc = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return [iv.toString('hex'), cipher.getAuthTag().toString('hex'), enc.toString('hex')].join('$'); }
function decryptSecret(value) { const [ivHex, tagHex, dataHex] = String(value || '').split('$'); if (!ivHex || !tagHex || !dataHex)
    throw new Error('Segredo 2FA inválido'); const key = node_crypto_1.default.createHash('sha256').update(JWT_SECRET).digest(); const decipher = node_crypto_1.default.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex')); decipher.setAuthTag(Buffer.from(tagHex, 'hex')); return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8'); }
function sessionIdleLimit(role) { return role === 'ADMIN' || role === 'OWNER' ? 20 * 60 * 1000 : role === 'ARTIST' ? 30 * 60 * 1000 : 60 * 60 * 1000; }
async function sendEmail(to, subject, text) {
    const key = String(process.env.RESEND_API_KEY || '');
    const from = String(process.env.AUTH_FROM_EMAIL || '');
    if (!key || !from) {
        console.log(`[BaBuLo AUTH EMAIL DEV] Para: ${to} | ${subject} | ${text}`);
        return false;
    }
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to, subject, text }) });
    if (!r.ok) {
        const body = await r.text();
        console.error('Falha ao enviar email:', body);
        return false;
    }
    return true;
}
function publicWebUrl(pathname, token) { return `${String(process.env.WEB_ORIGIN || 'http://localhost:3000').replace(/\/$/, '')}${pathname}?token=${encodeURIComponent(token)}`; }
function b64(value) { return Buffer.from(value).toString('base64url'); }
function tokenFor(user, sid) {
    const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = b64(JSON.stringify({ sub: user.id, role: user.role, sid, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 }));
    const signature = node_crypto_1.default.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
    return `${header}.${payload}.${signature}`;
}
function decodeToken(token) {
    const [header, payload, signature] = token.split('.');
    if (!header || !payload || !signature)
        return null;
    const expected = node_crypto_1.default.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
    if (signature.length !== expected.length || !node_crypto_1.default.timingSafeEqual(Buffer.from(signature), Buffer.from(expected)))
        return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.exp || data.exp < Math.floor(Date.now() / 1000))
        return null;
    return data;
}
async function auth(req, res, next) {
    const value = req.headers.authorization;
    if (!value?.startsWith('Bearer '))
        return res.status(401).json({ error: 'Autenticação necessária' });
    const decoded = decodeToken(value.slice(7));
    if (!decoded?.sid)
        return res.status(401).json({ error: 'Sessão inválida ou expirada' });
    try {
        const row = (await pool.query('select role,status from users where id=$1 limit 1', [decoded.sub])).rows[0];
        if (!row || row.status !== 'ACTIVE')
            return res.status(401).json({ error: 'Conta inativa ou não encontrada' });
        const role = String(row.role || decoded.role);
        const session = (await pool.query('select last_activity_at,revoked_at from auth_sessions where id=$1 and user_id=$2 limit 1', [decoded.sid, decoded.sub])).rows[0];
        if (!session || session.revoked_at)
            return res.status(401).json({ error: 'Sessão encerrada. Faça login novamente.' });
        const idleLimit = sessionIdleLimit(role);
        const last = session.last_activity_at ? new Date(session.last_activity_at).getTime() : 0;
        if (last && Date.now() - last >= idleLimit) {
            await pool.query('update auth_sessions set revoked_at=now() where id=$1', [decoded.sid]);
            return res.status(401).json({ error: 'Sessão expirada por inatividade. Faça login novamente.' });
        }
        if (!last || Date.now() - last >= 60 * 1000)
            await pool.query('update auth_sessions set last_activity_at=now() where id=$1 and revoked_at is null', [decoded.sid]);
        req.user = { id: decoded.sub, role };
        next();
    }
    catch (error) {
        console.error('auth session check failed:', error);
        return res.status(500).json({ error: 'Não foi possível validar a sessão' });
    }
}
function artistOnly(req, res, next) {
    if (!['ARTIST', 'ADMIN', 'OWNER'].includes(req.user?.role || ''))
        return res.status(403).json({ error: 'Acesso reservado a artistas' });
    next();
}
function adminOnly(req, res, next) {
    if (!['ADMIN', 'OWNER'].includes(req.user?.role || ''))
        return res.status(403).json({ error: 'Acesso reservado à administração' });
    next();
}
function ownerOnly(req, res, next) {
    if (req.user?.role !== 'OWNER')
        return res.status(403).json({ error: 'Apenas o OWNER pode aprovar operações financeiras.' });
    next();
}
const ADMIN_PERMISSIONS = ['USERS', 'ARTISTS', 'TEAM', 'RELEASES', 'FINANCE', 'WITHDRAWALS', 'MODERATION', 'ANALYTICS', 'ADS', 'SECURITY', 'SETTINGS'];
function requireAnyAdminPermission(permissions) {
    return async (req, res, next) => {
        if (req.user?.role === 'OWNER')
            return next();
        if (req.user?.role !== 'ADMIN')
            return res.status(403).json({ error: 'Acesso reservado à administração' });
        try {
            const row = (await pool.query('select admin_permissions from users where id=$1 and role=\'ADMIN\'', [req.user.id])).rows[0];
            const current = Array.isArray(row?.admin_permissions) ? row.admin_permissions : ADMIN_PERMISSIONS;
            if (!permissions.some(p => current.includes(p)))
                return res.status(403).json({ error: 'Este ADMIN não tem a função necessária para esta operação.' });
            next();
        }
        catch (e) {
            console.error(e);
            res.status(500).json({ error: 'Não foi possível validar as permissões do ADMIN' });
        }
    };
}
function requireAdminPermission(permission) {
    return async (req, res, next) => {
        if (req.user?.role === 'OWNER')
            return next();
        if (req.user?.role !== 'ADMIN')
            return res.status(403).json({ error: 'Acesso reservado à administração' });
        try {
            const row = (await pool.query("select admin_permissions from users where id=$1 and role='ADMIN'", [req.user.id])).rows[0];
            const permissions = Array.isArray(row?.admin_permissions) ? row.admin_permissions : ADMIN_PERMISSIONS;
            if (!permissions.includes(permission))
                return res.status(403).json({ error: `Este ADMIN não tem a função/permissão: ${permission}.` });
            next();
        }
        catch (e) {
            console.error(e);
            res.status(500).json({ error: 'Não foi possível validar as permissões do ADMIN' });
        }
    };
}
function requireAdminOnlyPermission(permission) {
    return async (req, res, next) => {
        if (req.user?.role !== 'ADMIN')
            return res.status(403).json({ error: 'Esta operação é exclusiva do ADMIN responsável pela Publicidade.' });
        try {
            const row = (await pool.query("select admin_permissions from users where id=$1 and role='ADMIN'", [req.user.id])).rows[0];
            const permissions = Array.isArray(row?.admin_permissions) ? row.admin_permissions : ADMIN_PERMISSIONS;
            if (!permissions.includes(permission))
                return res.status(403).json({ error: `Este ADMIN não tem a função/permissão: ${permission}.` });
            next();
        }
        catch (e) {
            console.error(e);
            res.status(500).json({ error: 'Não foi possível validar as permissões do ADMIN' });
        }
    };
}
async function audit(actorUserId, action, entityType, entityId, details = {}) {
    try {
        await pool.query(`insert into audit_logs(actor_user_id,action,entity_type,entity_id,details) values($1,$2,$3,$4,$5)`, [actorUserId || null, action, entityType, entityId || null, JSON.stringify(details)]);
    }
    catch (e) {
        console.error('audit log failed', e);
    }
}
const RIGHTS_ROLES = ['RIGHTS_HOLDER', 'ARTIST', 'COMPOSER', 'LYRICIST', 'PRODUCER', 'PERFORMER', 'PUBLISHER', 'LABEL'];
const RIGHTS_CATEGORIES = ['MASTER', 'COMPOSITION', 'LYRICS', 'PRODUCTION', 'PERFORMANCE', 'OTHER'];
const RIGHT_TYPES = ['STREAMING', 'DOWNLOAD', 'DISTRIBUTION', 'VIDEO', 'ADS', 'SYNC'];
const PAYMENT_METHODS = ['WALLET', 'MULTICAIXA_EXPRESS', 'MULTICAIXA_REFERENCE', 'VISA', 'MASTERCARD'];
const PAYMENT_STATUSES = ['PENDING', 'PAID', 'FAILED', 'CANCELLED', 'REFUNDED'];
function makePaymentReference() { return `BBP-${Date.now()}-${node_crypto_1.default.randomBytes(3).toString('hex').toUpperCase()}`; }
app.get('/api/health', async (_req, res) => { try {
    await pool.query('select 1');
    res.json({ ok: true, service: 'babulo-api' });
}
catch {
    res.status(503).json({ ok: false });
} });
app.post('/api/auth/register', async (req, res) => {
    const { email, phone, password, role = 'LISTENER', stageName, fullName, birthDate, gender, termsAccepted, marketingEmails = false, dataSharing = false } = req.body || {};
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const normalizedName = String(fullName || '').trim();
    const normalizedStage = String(stageName || '').trim();
    const safeRole = ['LISTENER', 'ARTIST'].includes(role) ? role : 'LISTENER';
    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail))
        return res.status(400).json({ error: 'Informe um email válido' });
    if (!password || String(password).length < 10 || !/[A-Za-zÀ-ÿ]/.test(String(password)) || !/[0-9#?!&@]/.test(String(password)))
        return res.status(400).json({ error: 'A palavra-passe deve ter pelo menos 10 caracteres, uma letra e um número ou carácter especial' });
    if (!normalizedName)
        return res.status(400).json({ error: 'Informe o teu nome' });
    if (!birthDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(birthDate)) || Number.isNaN(Date.parse(birthDate)) || new Date(birthDate) >= new Date())
        return res.status(400).json({ error: 'Informe uma data de nascimento válida' });
    const age = (Date.now() - new Date(birthDate).getTime()) / 31557600000;
    if (age < 13)
        return res.status(400).json({ error: 'É necessário ter pelo menos 13 anos para criar uma conta' });
    if (!['MALE', 'FEMALE', 'NON_BINARY', 'UNDISCLOSED'].includes(gender))
        return res.status(400).json({ error: 'Selecione uma opção de género' });
    if (safeRole === 'ARTIST' && !normalizedStage)
        return res.status(400).json({ error: 'Informe o nome artístico' });
    if (termsAccepted !== true)
        return res.status(400).json({ error: 'É necessário aceitar os Termos e Condições' });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const u = await client.query(`insert into users(email,phone,password_hash,role,email_verified,full_name,birth_date,gender) values($1,$2,$3,$4,false,$5,$6,$7) returning id,email,phone,role,full_name,birth_date,gender,created_at`, [normalizedEmail, phone || null, hashPassword(password), safeRole, normalizedName, birthDate, gender]);
        let artist = null;
        if (safeRole === 'ARTIST')
            artist = (await client.query(`insert into artists(user_id,stage_name,legal_name) values($1,$2,$3) returning id,stage_name`, [u.rows[0].id, normalizedStage, normalizedName])).rows[0];
        await client.query(`insert into user_consents(user_id,terms_version,marketing_emails,marketing_consent_at,data_sharing,data_sharing_consent_at,source_ip,user_agent)
      values($1,'2026-12-30', $2, case when $2 then now() else null end, $3, case when $3 then now() else null end, $4, $5)`, [u.rows[0].id, Boolean(marketingEmails), Boolean(dataSharing), req.ip || null, String(req.headers['user-agent'] || '').slice(0, 500)]);
        const raw = randomToken();
        await client.query(`insert into auth_email_tokens(id,user_id,token_hash,type,expires_at) values($1,$2,$3,'VERIFY_EMAIL',now()+interval '24 hours')`, [node_crypto_1.default.randomUUID(), u.rows[0].id, hashToken(raw)]);
        await client.query('COMMIT');
        const link = publicWebUrl('/', raw).replace('?token=', '?verify=');
        await sendEmail(normalizedEmail, 'Verifica o teu email — BaBuLo Play', `Bem-vindo à BaBuLo Play. Confirma o teu email neste link (válido por 24 horas): ${link}`);
        res.status(201).json({ ok: true, requiresEmailVerification: true, message: 'Conta criada. Verifica o teu email antes de entrar.', user: u.rows[0], artist });
    }
    catch (e) {
        await client.query('ROLLBACK');
        res.status(e.code === '23505' ? 409 : 500).json({ error: e.code === '23505' ? 'Email ou telefone já registado' : 'Não foi possível criar a conta' });
    }
    finally {
        client.release();
    }
});
app.post('/api/auth/login', async (req, res) => {
    const { email, phone, password } = req.body || {};
    if ((!email && !phone) || !password)
        return res.status(400).json({ error: 'Informe os dados de acesso' });
    const q = await pool.query(`select id,email,phone,password_hash,role,status,email_verified,mfa_enabled,full_name,birth_date,admin_title,admin_permissions from users where (email=$1 or phone=$2) limit 1`, [String(email || '').trim().toLowerCase() || null, phone || null]);
    const user = q.rows[0];
    if (!user || user.status !== 'ACTIVE' || !verifyPassword(password, user.password_hash))
        return res.status(401).json({ error: 'Credenciais inválidas' });
    if (!user.email_verified && !['ADMIN', 'OWNER'].includes(user.role))
        return res.status(403).json({ error: 'Verifica primeiro o teu email. Podes pedir um novo link de verificação.', code: 'EMAIL_NOT_VERIFIED' });
    delete user.password_hash;
    if (user.mfa_enabled) {
        const challenge = randomToken();
        await pool.query(`insert into auth_challenges(id,user_id,challenge_hash,type,expires_at) values($1,$2,$3,'LOGIN_2FA',now()+interval '10 minutes')`, [node_crypto_1.default.randomUUID(), user.id, hashToken(challenge)]);
        return res.json({ requires2FA: true, challenge });
    }
    const sid = node_crypto_1.default.randomUUID();
    await pool.query(`insert into auth_sessions(id,user_id,role,last_activity_at,user_agent_hash) values($1,$2,$3,now(),$4)`, [sid, user.id, user.role, hashToken(String(req.headers['user-agent'] || ''))]);
    res.json({ user, token: tokenFor(user, sid) });
});
app.post('/api/auth/verify-2fa', async (req, res) => {
    const { challenge, code } = req.body || {};
    if (!challenge || !code)
        return res.status(400).json({ error: 'Código 2FA obrigatório' });
    const row = (await pool.query(`select c.id,c.user_id,u.email,u.phone,u.role,u.status,u.mfa_secret_enc,u.full_name,u.birth_date,u.admin_title,u.admin_permissions from auth_challenges c join users u on u.id=c.user_id where c.challenge_hash=$1 and c.type='LOGIN_2FA' and c.used_at is null and c.expires_at>now() limit 1`, [hashToken(String(challenge))])).rows[0];
    if (!row || row.status !== 'ACTIVE')
        return res.status(401).json({ error: 'Desafio 2FA inválido ou expirado' });
    if (!verifyTotp(decryptSecret(row.mfa_secret_enc), String(code)))
        return res.status(401).json({ error: 'Código 2FA incorreto' });
    await pool.query('update auth_challenges set used_at=now() where id=$1', [row.id]);
    const sid = node_crypto_1.default.randomUUID();
    await pool.query(`insert into auth_sessions(id,user_id,role,last_activity_at,user_agent_hash) values($1,$2,$3,now(),$4)`, [sid, row.user_id, row.role, hashToken(String(req.headers['user-agent'] || ''))]);
    res.json({ user: { id: row.user_id, email: row.email, phone: row.phone, role: row.role, status: row.status, full_name: row.full_name, birth_date: row.birth_date, admin_title: row.admin_title, admin_permissions: row.admin_permissions }, token: tokenFor({ id: row.user_id, role: row.role }, sid) });
});
app.post('/api/auth/resend-verification', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email)
        return res.status(400).json({ error: 'Informe o email' });
    const u = (await pool.query(`select id,email,email_verified from users where lower(email)=lower($1) limit 1`, [email])).rows[0];
    if (u && !u.email_verified) {
        await pool.query(`update auth_email_tokens set used_at=now() where user_id=$1 and type='VERIFY_EMAIL' and used_at is null`, [u.id]);
        const raw = randomToken();
        await pool.query(`insert into auth_email_tokens(id,user_id,token_hash,type,expires_at) values($1,$2,$3,'VERIFY_EMAIL',now()+interval '24 hours')`, [node_crypto_1.default.randomUUID(), u.id, hashToken(raw)]);
        await sendEmail(email, 'Novo link de verificação — BaBuLo Play', `Confirma o teu email: ${publicWebUrl('/verify-email', raw)}`);
    }
    res.json({ ok: true, message: 'Se o email existir e ainda não estiver verificado, enviámos um novo link.' });
});
app.post('/api/auth/verify-email', async (req, res) => {
    const token = String(req.body?.token || '');
    if (!token)
        return res.status(400).json({ error: 'Token de verificação obrigatório' });
    const row = (await pool.query(`select id,user_id from auth_email_tokens where token_hash=$1 and type='VERIFY_EMAIL' and used_at is null and expires_at>now() limit 1`, [hashToken(token)])).rows[0];
    if (!row)
        return res.status(400).json({ error: 'Link de verificação inválido ou expirado' });
    await pool.query('update users set email_verified=true,updated_at=now() where id=$1', [row.user_id]);
    await pool.query('update auth_email_tokens set used_at=now() where id=$1', [row.id]);
    res.json({ ok: true, message: 'Email verificado com sucesso. Já podes entrar.' });
});
app.post('/api/auth/forgot-password', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email)
        return res.status(400).json({ error: 'Informe o email' });
    const u = (await pool.query(`select id,email from users where lower(email)=lower($1) and status<>'BLOCKED' limit 1`, [email])).rows[0];
    if (u) {
        await pool.query(`update auth_email_tokens set used_at=now() where user_id=$1 and type='RESET_PASSWORD' and used_at is null`, [u.id]);
        const raw = randomToken();
        await pool.query(`insert into auth_email_tokens(id,user_id,token_hash,type,expires_at) values($1,$2,$3,'RESET_PASSWORD',now()+interval '30 minutes')`, [node_crypto_1.default.randomUUID(), u.id, hashToken(raw)]);
        await sendEmail(email, 'Recuperação de palavra-passe — BaBuLo Play', `Redefine a tua palavra-passe (válido por 30 minutos): ${publicWebUrl('/', raw).replace('?token=', '?reset=')}`);
    }
    res.json({ ok: true, message: 'Se o email existir, receberás instruções para recuperar a palavra-passe.' });
});
app.post('/api/auth/reset-password', async (req, res) => {
    const { token, password } = req.body || {};
    if (!token || !password || String(password).length < 8)
        return res.status(400).json({ error: 'Token e palavra-passe de pelo menos 8 caracteres são obrigatórios' });
    const row = (await pool.query(`select id,user_id from auth_email_tokens where token_hash=$1 and type='RESET_PASSWORD' and used_at is null and expires_at>now() limit 1`, [hashToken(String(token))])).rows[0];
    if (!row)
        return res.status(400).json({ error: 'Link de recuperação inválido ou expirado' });
    await pool.query('update users set password_hash=$1,updated_at=now() where id=$2', [hashPassword(String(password)), row.user_id]);
    await pool.query('update auth_email_tokens set used_at=now() where id=$1', [row.id]);
    await pool.query('update auth_sessions set revoked_at=now() where user_id=$1 and revoked_at is null', [row.user_id]);
    res.json({ ok: true, message: 'Palavra-passe alterada. Todas as sessões anteriores foram encerradas.' });
});
app.get('/api/auth/sessions', auth, async (req, res) => { const rows = (await pool.query(`select id,role,created_at,last_activity_at,revoked_at from auth_sessions where user_id=$1 order by created_at desc`, [req.user.id])).rows; res.json({ sessions: rows }); });
app.post('/api/auth/sessions/revoke-all', auth, async (req, res) => { await pool.query(`update auth_sessions set revoked_at=now() where user_id=$1 and revoked_at is null`, [req.user.id]); res.json({ ok: true }); });
app.post('/api/auth/activity', auth, async (req, res) => { const decoded = decodeToken(String(req.headers.authorization || '').slice(7)); if (decoded?.sid)
    await pool.query('update auth_sessions set last_activity_at=now() where id=$1 and user_id=$2 and revoked_at is null', [decoded.sid, req.user.id]); res.json({ ok: true }); });
app.post('/api/auth/logout', auth, async (req, res) => { const decoded = decodeToken(String(req.headers.authorization || '').slice(7)); if (decoded?.sid)
    await pool.query('update auth_sessions set revoked_at=now() where id=$1 and user_id=$2', [decoded.sid, req.user.id]); res.json({ ok: true }); });
app.post('/api/auth/2fa/setup', auth, async (req, res) => {
    if (!['ADMIN', 'OWNER'].includes(req.user.role))
        return res.status(403).json({ error: '2FA é obrigatório apenas para ADMIN/OWNER.' });
    const secret = base32Encode(node_crypto_1.default.randomBytes(20));
    const enc = encryptSecret(secret);
    await pool.query('update users set mfa_secret_enc=$1,mfa_pending=true where id=$2', [enc, req.user.id]);
    const u = (await pool.query('select email from users where id=$1', [req.user.id])).rows[0];
    const issuer = 'BaBuLo Play';
    const uri = `otpauth://totp/${encodeURIComponent(issuer + ':' + u.email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
    res.json({ secret, otpauthUri: uri, message: 'Adiciona esta chave no Google Authenticator, Microsoft Authenticator ou app compatível e confirma com o código.' });
});
app.post('/api/auth/2fa/enable', auth, async (req, res) => { if (!['ADMIN', 'OWNER'].includes(req.user.role))
    return res.status(403).json({ error: 'Acesso reservado à administração' }); const row = (await pool.query('select mfa_secret_enc from users where id=$1', [req.user.id])).rows[0]; if (!row?.mfa_secret_enc)
    return res.status(400).json({ error: 'Primeiro inicia a configuração do 2FA' }); if (!verifyTotp(decryptSecret(row.mfa_secret_enc), String(req.body?.code || '')))
    return res.status(400).json({ error: 'Código 2FA incorreto' }); await pool.query('update users set mfa_enabled=true,mfa_pending=false where id=$1', [req.user.id]); res.json({ ok: true, message: '2FA ativado com sucesso.' }); });
app.post('/api/auth/2fa/disable', auth, async (req, res) => { if (!['ADMIN', 'OWNER'].includes(req.user.role))
    return res.status(403).json({ error: 'Acesso reservado à administração' }); const row = (await pool.query('select mfa_secret_enc,mfa_enabled from users where id=$1', [req.user.id])).rows[0]; if (!row?.mfa_enabled)
    return res.json({ ok: true }); if (!verifyTotp(decryptSecret(row.mfa_secret_enc), String(req.body?.code || '')))
    return res.status(400).json({ error: 'Código 2FA incorreto' }); await pool.query('update users set mfa_enabled=false,mfa_pending=false,mfa_secret_enc=null where id=$1', [req.user.id]); res.json({ ok: true, message: '2FA desativado.' }); });
app.get('/api/auth/me', auth, async (req, res) => {
    const q = await pool.query(`select id,email,phone,role,status,email_verified,phone_verified,mfa_enabled,full_name,birth_date,gender,height_cm,education,address,marital_status,profile_photo_url,admin_title,admin_permissions,created_at,updated_at from users where id=$1`, [req.user.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Utilizador não encontrado' });
    const artist = (await pool.query(`select id,stage_name,legal_name,bio,country,city,photo_url,verification_status from artists where user_id=$1`, [req.user.id])).rows[0] || null;
    res.json({ user: q.rows[0], artist });
});
// ===== V10.4.40: bloqueios e denúncias de artistas =====
app.get('/api/me/blocked-artists', auth, async (req, res) => {
    const q = await pool.query(`select b.artist_id as id,a.stage_name, b.created_at from artist_blocks b join artists a on a.id=b.artist_id where b.user_id=$1 order by b.created_at desc`, [req.user.id]);
    res.json({ blockedArtists: q.rows });
});
app.post('/api/artists/:id/block', auth, async (req, res) => {
    const artist = (await pool.query('select id from artists where id=$1', [req.params.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Artista não encontrado.' });
    if ((await pool.query('select user_id from artists where id=$1', [req.params.id])).rows[0]?.user_id === req.user.id)
        return res.status(400).json({ error: 'Não podes bloquear o teu próprio perfil.' });
    await pool.query('insert into artist_blocks(user_id,artist_id) values($1,$2) on conflict(user_id,artist_id) do nothing', [req.user.id, req.params.id]);
    await audit(req.user.id, 'ARTIST_BLOCKED', 'ARTIST', req.params.id, {});
    res.json({ ok: true, blocked: true, artistId: req.params.id });
});
app.delete('/api/artists/:id/block', auth, async (req, res) => {
    await pool.query('delete from artist_blocks where user_id=$1 and artist_id=$2', [req.user.id, req.params.id]);
    await audit(req.user.id, 'ARTIST_UNBLOCKED', 'ARTIST', req.params.id, {});
    res.json({ ok: true, blocked: false, artistId: req.params.id });
});
app.post('/api/artists/:id/report', auth, async (req, res) => {
    const artist = (await pool.query('select id from artists where id=$1', [req.params.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Artista não encontrado.' });
    const reason = String(req.body?.reason || '').trim().slice(0, 120);
    const description = String(req.body?.description || '').trim().slice(0, 2000);
    const allowed = ['Conteúdo impróprio', 'Impersonação ou perfil falso', 'Violação de direitos', 'Assédio ou discurso de ódio', 'Outro'];
    if (!allowed.includes(reason))
        return res.status(400).json({ error: 'Seleciona um motivo válido para a denúncia.' });
    const q = await pool.query(`insert into artist_reports(reporter_user_id,artist_id,reason,description) values($1,$2,$3,$4) returning id,status,created_at`, [req.user.id, req.params.id, reason, description || null]);
    await audit(req.user.id, 'ARTIST_REPORTED', 'ARTIST_REPORT', q.rows[0].id, { artistId: req.params.id, reason });
    res.status(201).json({ report: q.rows[0], message: 'Denúncia enviada à equipa de moderação.' });
});
app.get('/api/admin/artist-reports', auth, requireAdminPermission('MODERATION'), async (_req, res) => {
    const q = await pool.query(`select ar.id,ar.reason,ar.description,ar.status,ar.created_at,ar.decision_reason,ar.reviewed_at,a.id artist_id,a.stage_name artist_name,u.id reporter_id,coalesce(u.email,'Conta removida') reporter_email from artist_reports ar join artists a on a.id=ar.artist_id left join users u on u.id=ar.reporter_user_id order by case ar.status when 'PENDING' then 0 when 'IN_REVIEW' then 1 else 2 end,ar.created_at desc`);
    res.json({ reports: q.rows });
});
app.post('/api/admin/artist-reports/:id/decision', auth, requireAdminPermission('MODERATION'), async (req, res) => {
    const status = String(req.body?.status || '');
    const reason = String(req.body?.reason || '').trim().slice(0, 2000);
    if (!['IN_REVIEW', 'RESOLVED', 'DISMISSED', 'ACTION_TAKEN'].includes(status))
        return res.status(400).json({ error: 'Estado de moderação inválido.' });
    if (!reason)
        return res.status(400).json({ error: 'Indica o motivo/nota da decisão.' });
    const q = await pool.query(`update artist_reports set status=$1,decision_reason=$2,reviewed_by=$3,reviewed_at=now(),updated_at=now() where id=$4 returning id,status,decision_reason,reviewed_at`, [status, reason, req.user.id, req.params.id]);
    if (!q.rowCount)
        return res.status(404).json({ error: 'Denúncia não encontrada.' });
    await audit(req.user.id, 'ARTIST_REPORT_DECISION', 'ARTIST_REPORT', req.params.id, { status, reason });
    res.json({ report: q.rows[0] });
});
app.get('/api/genres', async (_req, res) => res.json({ genres: (await pool.query('select id,name from genres order by name')).rows }));
app.get('/api/artists', async (_req, res) => {
    try {
        const artists = await pool.query(`
      SELECT DISTINCT a.id, a.stage_name AS name,
        a.photo_url AS "imageUrl", a.country, a.city, a.bio
      FROM artists a
      JOIN releases r ON r.primary_artist_id = a.id
      WHERE r.status = 'PUBLISHED'
      ORDER BY a.stage_name
    `);
        res.json({ artists: artists.rows });
    }
    catch (error) {
        console.error('Erro ao carregar artistas:', error);
        res.status(500).json({ error: 'Não foi possível carregar os artistas.' });
    }
});
app.get('/api/artists/me/playlist-tracks', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id,stage_name from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado.' });
    const tracks = (await pool.query(`select distinct t.id,t.title from tracks t join releases r on r.id=t.primary_release_id left join track_artists ta on ta.track_id=t.id and ta.role='PRIMARY' where t.status='PUBLISHED' and r.status='PUBLISHED' and (r.primary_artist_id=$1 or ta.artist_id=$1) order by t.title`, [artist.id])).rows;
    res.json({ tracks });
});
app.get('/api/artists/me/playlists', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado.' });
    const playlists = (await pool.query(`select p.id,p.title,p.description,p.cover_url,p.created_at,count(pt.track_id)::int track_count from artist_playlists p left join artist_playlist_tracks pt on pt.playlist_id=p.id where p.artist_id=$1 group by p.id order by p.created_at desc`, [artist.id])).rows;
    res.json({ playlists });
});
app.post('/api/artists/me/playlists', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado.' });
    const title = String(req.body?.title || '').trim().slice(0, 120), description = String(req.body?.description || '').trim().slice(0, 1000), cover = String(req.body?.cover_url || '').trim().slice(0, 2000);
    const ids = Array.isArray(req.body?.track_ids) ? [...new Set(req.body.track_ids.map((x) => String(x)))].slice(0, 100) : [];
    if (!title)
        return res.status(400).json({ error: 'O nome da playlist é obrigatório.' });
    if (!ids.length)
        return res.status(400).json({ error: 'Seleciona pelo menos uma música.' });
    const allowed = await pool.query(`select distinct t.id from tracks t join releases r on r.id=t.primary_release_id left join track_artists ta on ta.track_id=t.id and ta.role='PRIMARY' where t.id=any($2::uuid[]) and t.status='PUBLISHED' and r.status='PUBLISHED' and (r.primary_artist_id=$1 or ta.artist_id=$1)`, [artist.id, ids]);
    if (allowed.rows.length !== ids.length)
        return res.status(400).json({ error: 'Uma ou mais músicas não pertencem ao teu catálogo publicado.' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        const p = (await client.query('insert into artist_playlists(artist_id,title,description,cover_url) values($1,$2,$3,$4) returning *', [artist.id, title, description || null, cover || null])).rows[0];
        for (let i = 0; i < ids.length; i++)
            await client.query('insert into artist_playlist_tracks(playlist_id,track_id,position) values($1,$2,$3)', [p.id, ids[i], i]);
        await client.query('commit');
        res.status(201).json({ playlist: p, message: 'Playlist criada.' });
    }
    catch (e) {
        await client.query('rollback');
        throw e;
    }
    finally {
        client.release();
    }
});
app.put('/api/artists/me/playlists/:id', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado.' });
    const title = String(req.body?.title || '').trim().slice(0, 120), description = String(req.body?.description || '').trim().slice(0, 1000), cover = String(req.body?.cover_url || '').trim().slice(0, 2000);
    const ids = Array.isArray(req.body?.track_ids) ? [...new Set(req.body.track_ids.map((x) => String(x)))].slice(0, 100) : [];
    if (!title)
        return res.status(400).json({ error: 'O nome da playlist é obrigatório.' });
    if (!ids.length)
        return res.status(400).json({ error: 'Seleciona pelo menos uma música.' });
    const exists = await pool.query('select id from artist_playlists where id=$1 and artist_id=$2', [req.params.id, artist.id]);
    if (!exists.rowCount)
        return res.status(404).json({ error: 'Playlist não encontrada.' });
    const allowed = await pool.query(`select distinct t.id from tracks t join releases r on r.id=t.primary_release_id left join track_artists ta on ta.track_id=t.id and ta.role='PRIMARY' where t.id=any($2::uuid[]) and t.status='PUBLISHED' and r.status='PUBLISHED' and (r.primary_artist_id=$1 or ta.artist_id=$1)`, [artist.id, ids]);
    if (allowed.rows.length !== ids.length)
        return res.status(400).json({ error: 'Uma ou mais músicas não pertencem ao teu catálogo publicado.' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        await client.query('update artist_playlists set title=$1,description=$2,cover_url=$3,updated_at=now() where id=$4 and artist_id=$5', [title, description || null, cover || null, req.params.id, artist.id]);
        await client.query('delete from artist_playlist_tracks where playlist_id=$1', [req.params.id]);
        for (let i = 0; i < ids.length; i++)
            await client.query('insert into artist_playlist_tracks(playlist_id,track_id,position) values($1,$2,$3)', [req.params.id, ids[i], i]);
        await client.query('commit');
        res.json({ ok: true, message: 'Playlist atualizada.' });
    }
    catch (e) {
        await client.query('rollback');
        throw e;
    }
    finally {
        client.release();
    }
});
app.delete('/api/artists/me/playlists/:id', auth, artistOnly, async (req, res) => {
    const q = await pool.query(`delete from artist_playlists p using artists a where p.artist_id=a.id and a.user_id=$1 and p.id=$2 returning p.id`, [req.user.id, req.params.id]);
    if (!q.rowCount)
        return res.status(404).json({ error: 'Playlist não encontrada.' });
    res.json({ ok: true });
});
app.get('/api/artists/:id', async (req, res) => {
    const artist = (await pool.query(`select id,stage_name,legal_name,bio,country,city,photo_url,gallery_images,verification_status,facebook_url,tiktok_url,twitter_url,youtube_url,instagram_url from artists where id=$1`, [req.params.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Artista não encontrado' });
    const releases = (await pool.query(`select id,title,type,cover_url,release_date,status from releases where primary_artist_id=$1 and status='PUBLISHED' order by release_date desc nulls last,created_at desc`, [req.params.id])).rows;
    const tracks = (await pool.query(`
    select distinct t.id,t.title,coalesce(g.name,'Música') genre,t.duration_ms "durationMs",
      coalesce(se.play_count,0)::int "playCount",
      r.cover_url "coverUrl",
      case when tf.storage_key is not null then '/media/'||tf.storage_key else null end "audioUrl"
    from tracks t
    left join track_artists ta on ta.track_id=t.id and ta.role='PRIMARY'
    left join artists linked_artist on linked_artist.id=ta.artist_id
    left join genres g on g.id=t.genre_id
    left join releases r on r.id=t.primary_release_id
    left join lateral (select count(*)::int play_count from stream_events se where se.track_id=t.id and se.is_valid=true) se on true
    left join lateral (
      select storage_key from track_files
      where track_id=t.id and file_type='AUDIO' and status='UPLOADED'
      order by created_at desc limit 1
    ) tf on true
    where t.status='PUBLISHED' and r.status='PUBLISHED'
      and (
        r.primary_artist_id=$1
        or ta.artist_id=$1
        or lower(trim(coalesce(linked_artist.stage_name,'')))=lower(trim(coalesce($2,'')))
      )
    order by coalesce(se.play_count,0) desc,t.title
  `, [req.params.id, artist.stage_name])).rows;
    const followers = (await pool.query('select count(*)::int as total from artist_follows where artist_id=$1', [req.params.id])).rows[0]?.total || 0;
    const monthlyListeners = (await pool.query(`select count(distinct coalesce(se.user_id::text,se.listener_key))::int total from stream_events se join tracks t on t.id=se.track_id left join track_artists ta on ta.track_id=t.id and ta.role='PRIMARY' where se.is_valid=true and se.occurred_at>=now()-interval '30 days' and (t.primary_release_id in (select id from releases where primary_artist_id=$1) or ta.artist_id=$1)`, [req.params.id])).rows[0]?.total || 0;
    const playlists = (await pool.query(`select p.id,p.title,p.description,p.cover_url,count(pt.track_id)::int track_count from artist_playlists p left join artist_playlist_tracks pt on pt.playlist_id=p.id where p.artist_id=$1 group by p.id order by p.created_at desc`, [req.params.id])).rows;
    for (const playlist of playlists) {
        playlist.tracks = (await pool.query(`select t.id,t.title,r.cover_url,case when tf.storage_key is not null then '/media/'||tf.storage_key else null end audio_url from artist_playlist_tracks pt join tracks t on t.id=pt.track_id join releases r on r.id=t.primary_release_id left join lateral(select storage_key from track_files where track_id=t.id and file_type='AUDIO' and status='UPLOADED' order by created_at desc limit 1) tf on true where pt.playlist_id=$1 and t.status='PUBLISHED' and r.status='PUBLISHED' order by pt.position`, [playlist.id])).rows;
    }
    res.json({ artist: { ...artist, followers, monthly_listeners: monthlyListeners }, releases, tracks, playlists });
});
app.post('/api/artists/:id/follow', auth, async (req, res) => {
    const artist = (await pool.query('select id from artists where id=$1', [req.params.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Artista não encontrado' });
    const existing = (await pool.query('select 1 from artist_follows where artist_id=$1 and user_id=$2', [req.params.id, req.user.id])).rowCount > 0;
    if (existing)
        await pool.query('delete from artist_follows where artist_id=$1 and user_id=$2', [req.params.id, req.user.id]);
    else
        await pool.query('insert into artist_follows(artist_id,user_id) values($1,$2) on conflict do nothing', [req.params.id, req.user.id]);
    const followers = (await pool.query('select count(*)::int as total from artist_follows where artist_id=$1', [req.params.id])).rows[0]?.total || 0;
    res.json({ following: !existing, followers });
});
app.get('/api/tracks', async (_req, res) => {
    try {
        const q = await pool.query(`select t.id,t.title,coalesce(a.stage_name,'Artista BaBuLo') artist,coalesce(g.name,'Música') genre,r.cover_url "coverUrl",case when tf.storage_key is not null then '/media/'||tf.storage_key else null end "audioUrl"
    from tracks t left join track_artists ta on ta.track_id=t.id and ta.role='PRIMARY' left join artists a on a.id=ta.artist_id left join genres g on g.id=t.genre_id left join releases r on r.id=t.primary_release_id
    left join lateral (select storage_key from track_files where track_id=t.id and file_type='AUDIO' and status='UPLOADED' order by created_at desc limit 1) tf on true
    where t.status='PUBLISHED' and r.status='PUBLISHED' order by t.created_at desc limit 100`);
        res.json({ tracks: q.rows });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível carregar o catálogo' });
    }
});
// ===== PESQUISA GLOBAL BABULO PLAY =====
app.get('/api/search', async (req, res) => {
    try {
        const term = String(req.query.q || '').trim().slice(0, 120);
        const normalized = term.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
        if (normalized.length < 2) {
            return res.json({ artists: [], tracks: [], releases: [] });
        }
        const like = `%${normalized}%`;
        const [artists, tracks, releases] = await Promise.all([
            pool.query(`
        SELECT DISTINCT a.id, a.stage_name AS name,
          a.photo_url AS "imageUrl", a.country
        FROM artists a
        JOIN releases r ON r.primary_artist_id = a.id
        WHERE r.status = 'PUBLISHED'
          AND regexp_replace(translate(lower(coalesce(a.stage_name,'')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9]', '', 'g') LIKE $1
        ORDER BY a.stage_name
        LIMIT 20
      `, [like]),
            pool.query(`
        SELECT DISTINCT t.id, t.title,
          COALESCE(a.stage_name, 'Artista BaBuLo') AS artist,
          COALESCE(g.name, 'Música') AS genre,
          r.cover_url AS "coverUrl"
        FROM tracks t
        LEFT JOIN track_artists ta ON ta.track_id = t.id AND ta.role = 'PRIMARY'
        LEFT JOIN artists a ON a.id = ta.artist_id
        LEFT JOIN genres g ON g.id = t.genre_id
        LEFT JOIN releases r ON r.id = t.primary_release_id
        WHERE t.status = 'PUBLISHED'
          AND r.status = 'PUBLISHED'
          AND (
            regexp_replace(translate(lower(coalesce(t.title,'')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9]', '', 'g') LIKE $1
            OR regexp_replace(translate(lower(coalesce(a.stage_name,'')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9]', '', 'g') LIKE $1
            OR regexp_replace(translate(lower(coalesce(g.name,'')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9]', '', 'g') LIKE $1
          )
        ORDER BY t.title
        LIMIT 30
      `, [like]),
            pool.query(`
        SELECT r.id, r.title, r.type,
          r.cover_url AS "coverUrl",
          r.release_date AS "releaseDate",
          a.stage_name AS artist
        FROM releases r
        LEFT JOIN artists a ON a.id = r.primary_artist_id
        WHERE r.status = 'PUBLISHED'
          AND r.type IN ('ALBUM', 'EP')
          AND (
            regexp_replace(translate(lower(coalesce(r.title,'')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9]', '', 'g') LIKE $1
            OR regexp_replace(translate(lower(coalesce(a.stage_name,'')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'), '[^a-z0-9]', '', 'g') LIKE $1
          )
        ORDER BY r.created_at DESC
        LIMIT 20
      `, [like])
        ]);
        res.json({
            artists: artists.rows,
            tracks: tracks.rows,
            releases: releases.rows
        });
    }
    catch (error) {
        console.error('Erro na pesquisa global:', error);
        res.status(500).json({ error: 'Não foi possível pesquisar o catálogo.' });
    }
});
// ===== PESQUISA DE CATÁLOGOS DDEX/ERN =====
app.get('/api/search/ddex', auth, adminOnly, async (req, res) => {
    try {
        const term = String(req.query.q || '').trim().slice(0, 120);
        if (term.length < 2) {
            return res.json({ messages: [] });
        }
        const like = `%${term}%`;
        const result = await pool.query(`
      SELECT
        id,
        partner_code,
        message_id,
        message_type,
        sender_name,
        status,
        release_count,
        received_at,
        reviewed_at,
        review_note,
        published_release_ids
      FROM inbound_ddex_messages
      WHERE partner_code ILIKE $1
        OR message_id ILIKE $1
        OR COALESCE(sender_name, '') ILIKE $1
        OR parsed_catalog::text ILIKE $1
      ORDER BY received_at DESC
      LIMIT 30
    `, [like]);
        res.json({ messages: result.rows });
    }
    catch (error) {
        console.error('Erro na pesquisa DDEX:', error);
        res.status(500).json({
            error: 'Não foi possível pesquisar os catálogos DDEX/ERN.'
        });
    }
});
app.post('/api/releases', auth, artistOnly, async (req, res) => {
    const { title, type = 'SINGLE', genreId, language, country, releaseDate, preReleaseDate, coverUrl, description, upc, ean, labelName, phonographicCopyright, copyrightText } = req.body || {};
    if (!title)
        return res.status(400).json({ error: 'O título do lançamento é obrigatório' });
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    if (!['SINGLE', 'EP', 'ALBUM', 'ALBUM_PRO'].includes(type))
        return res.status(400).json({ error: 'Tipo de lançamento inválido' });
    const q = await pool.query(`insert into releases(title,type,primary_artist_id,genre_id,language,country,release_date,pre_release_date,cover_url,description,upc,ean,label_name,phonographic_copyright,copyright_text) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning *`, [title, type, artist.id, genreId || null, language || null, country || null, releaseDate || null, preReleaseDate || null, coverUrl || null, description || null, upc || null, ean || null, labelName || null, phonographicCopyright || null, copyrightText || null]);
    res.status(201).json({ release: q.rows[0] });
});
app.put('/api/releases/:id', auth, artistOnly, async (req, res) => {
    const { title, type = 'SINGLE', genreId, language, country, releaseDate, preReleaseDate, coverUrl, description, upc, ean, labelName, phonographicCopyright, copyrightText } = req.body || {};
    const q = await pool.query(`update releases r set title=coalesce($1::text,r.title),type=coalesce($2::text,r.type),genre_id=$3::uuid,language=$4::text,country=$5::text,release_date=$6::date,pre_release_date=$7::date,cover_url=$8::text,description=$9::text,upc=$10::text,ean=$11::text,label_name=$12::text,phonographic_copyright=$13::text,copyright_text=$14::text where r.id=$15::uuid and exists(select 1 from artists a where a.id=r.primary_artist_id and a.user_id=$16::uuid) returning r.*`, [title || null, type, genreId || null, language || null, country || null, releaseDate || null, preReleaseDate || null, coverUrl || null, description || null, upc || null, ean || null, labelName || null, phonographicCopyright || null, copyrightText || null, req.params.id, req.user.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    res.json({ release: q.rows[0] });
});
app.get('/api/releases/:id/editor', auth, artistOnly, async (req, res) => {
    const release = (await pool.query(`select r.* from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    const tracks = (await pool.query(`select t.*,tf.storage_key,tf.format as file_format from tracks t left join track_files tf on tf.track_id=t.id and tf.file_type='AUDIO' where t.primary_release_id=$1 order by t.track_number nulls last,t.created_at`, [release.id])).rows;
    const rights = (await pool.query(`select * from rights_declarations where release_id=$1 order by created_at`, [release.id])).rows;
    const mappedTracks = tracks.map((t) => ({ ...t, audioUrl: t.storage_key ? `/media/${String(t.storage_key).split('/').pop()}` : '', audioName: t.storage_key ? String(t.storage_key).split('/').pop() : '', serverTrackId: t.id, serverRightId: (rights.find((r) => String(r.track_id) === String(t.id)) || {}).id || undefined }));
    res.json({ release, tracks: mappedTracks, rights });
});
app.get('/api/artists/me/releases', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    const q = await pool.query('select id,title,type,cover_url,release_date,status,created_at from releases where primary_artist_id=$1 order by created_at desc', [artist.id]);
    res.json({ releases: q.rows });
});
app.delete('/api/releases/:id', auth, artistOnly, async (req, res) => {
    const release = (await pool.query(`select r.id,r.title,r.type,r.status,r.cover_url from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    if (['PUBLISHED', 'TAKEN_DOWN'].includes(String(release.status)))
        return res.status(409).json({ error: 'Este lançamento já foi publicado e não pode ser eliminado daqui.' });
    const order = (await pool.query('select id from distribution_orders where release_id=$1 limit 1', [release.id])).rows[0];
    if (order)
        return res.status(409).json({ error: 'Este lançamento já tem uma ordem de distribuição e não pode ser eliminado.' });
    const files = (await pool.query(`select tf.storage_key from track_files tf join tracks t on t.id=tf.track_id where t.primary_release_id=$1`, [release.id])).rows;
    const coverKey = release.cover_url ? String(release.cover_url).split('/').pop() : '';
    await pool.query('delete from releases where id=$1', [release.id]);
    for (const f of files) {
        const key = storageKeyFromValue(String(f.storage_key || ''));
        if (key)
            await deleteStorageObject(key);
    }
    if (coverKey && coverKey.startsWith(String(req.user.id) + '-'))
        await deleteStorageObject(coverKey);
    await audit(req.user.id, 'RELEASE_DELETED', 'RELEASE', release.id, { title: release.title });
    res.json({ ok: true, id: release.id });
});
app.post('/api/tracks', auth, artistOnly, async (req, res) => {
    const { title, releaseId, trackNumber, genreId, language, version, durationMs, isExplicit = false, explicitReason, isrc, originalReleaseDate, fileUrl, fileType = 'AUDIO', composer, lyricist, producer, performer, publisher, featuredArtists = '', audioType = 'SONG', promoStartMs = 0, promoEndMs = 0, aiGenerated = 'NO', aiUsage = '', lyrics = '' } = req.body || {};
    if (!title || !releaseId)
        return res.status(400).json({ error: 'Título e lançamento são obrigatórios' });
    const safeAudioTypes = ['SONG', 'INSTRUMENTAL', 'ACAPELLA', 'LIVE', 'REMIX', 'COVER'];
    const safeAi = ['NO', 'PARTIAL', 'FULL'];
    if (!safeAudioTypes.includes(String(audioType)))
        return res.status(400).json({ error: 'Tipo de áudio inválido' });
    if (!safeAi.includes(String(aiGenerated)))
        return res.status(400).json({ error: 'Estado de IA inválido' });
    if (Math.max(0, Number(promoEndMs) || 0) - Math.max(0, Number(promoStartMs) || 0) !== 59000)
        return res.status(400).json({ error: 'O trecho promocional deve ter exatamente 59 segundos.' });
    const safeFeaturedArtists = Array.isArray(featuredArtists)
        ? featuredArtists.map((x) => String(x).trim()).filter(Boolean).slice(0, 20).join(', ')
        : String(featuredArtists || '').trim().slice(0, 2000);
    const safeAiUsage = Array.isArray(aiUsage)
        ? aiUsage.map((x) => String(x).trim()).filter(Boolean).slice(0, 20).join(', ')
        : String(aiUsage || '').trim().slice(0, 2000);
    const safeLyrics = String(lyrics || '').slice(0, 100000);
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    const release = (await pool.query('select id from releases where id=$1 and primary_artist_id=$2', [releaseId, artist?.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        const t = (await client.query(`insert into tracks(title,track_number,version,duration_ms,language,genre_id,is_explicit,explicit_reason,isrc,isrc_status,isrc_source,original_release_date,composer,lyricist,producer,performer,publisher,featured_artists,audio_type,ai_generated,ai_usage,lyrics,promo_start_ms,promo_end_ms,primary_release_id) values($1::text,$2::integer,$3::text,$4::integer,$5::text,$6::uuid,$7::boolean,$8::text,$9::text,$10::text,$11::text,$12::date,$13::text,$14::text,$15::text,$16::text,$17::text,$18::text,$19::text,$20::text,$21::text,$22::text,$23::integer,$24::integer,$25::uuid) returning *`, [title, trackNumber ? Number(trackNumber) : null, version || null, durationMs || null, language || null, genreId || null, Boolean(isExplicit), explicitReason || null, isrc || null, isrc ? 'ASSIGNED' : 'PENDING_ASSIGNMENT', isrc ? 'ARTIST_PROVIDED' : 'NOT_PROVIDED', originalReleaseDate || null, composer || null, lyricist || null, producer || null, performer || null, publisher || null, safeFeaturedArtists || null, String(audioType), String(aiGenerated), safeAiUsage || null, safeLyrics || null, Math.max(0, Number(promoStartMs) || 0), Math.max(0, Number(promoEndMs) || 0), releaseId])).rows[0];
        await client.query(`insert into track_artists(track_id,artist_id,role) values($1,$2,'PRIMARY')`, [t.id, artist.id]);
        if (fileUrl) {
            const storageKey = String(fileUrl).split('/').pop() || String(fileUrl);
            await client.query(`insert into track_files(track_id,storage_key,file_type,format,status) values($1,$2,$3,$4,'UPLOADED')`, [t.id, storageKey, fileType, 'unknown']);
        }
        await client.query('commit');
        res.status(201).json({ track: t });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível criar a música' });
    }
    finally {
        client.release();
    }
});
app.put('/api/tracks/:trackId', auth, artistOnly, async (req, res) => {
    const { title, trackNumber, genreId, language, version, durationMs, isExplicit = false, explicitReason, isrc, originalReleaseDate, composer, lyricist, producer, performer, publisher, featuredArtists = '', audioType = 'SONG', promoStartMs = 0, promoEndMs = 0, aiGenerated = 'NO', aiUsage = '', lyrics = '', fileUrl } = req.body || {};
    const t = (await pool.query(`select t.id,t.primary_release_id from tracks t join releases r on r.id=t.primary_release_id join artists a on a.id=r.primary_artist_id where t.id=$1 and a.user_id=$2`, [req.params.trackId, req.user.id])).rows[0];
    if (!t)
        return res.status(404).json({ error: 'Faixa não encontrada' });
    if (Math.max(0, Number(promoEndMs) || 0) - Math.max(0, Number(promoStartMs) || 0) !== 59000)
        return res.status(400).json({ error: 'O trecho promocional deve ter exatamente 59 segundos.' });
    const safeFeaturedArtists = Array.isArray(featuredArtists) ? featuredArtists.map((x) => String(x).trim()).filter(Boolean).slice(0, 20).join(', ') : String(featuredArtists || '').trim().slice(0, 2000);
    const safeAiUsage = Array.isArray(aiUsage) ? aiUsage.map((x) => String(x).trim()).filter(Boolean).slice(0, 20).join(', ') : String(aiUsage || '').trim().slice(0, 2000);
    const q = await pool.query(`update tracks set title=coalesce($1::text,title),track_number=$2::integer,genre_id=$3::uuid,language=$4::text,version=$5::text,duration_ms=$6::integer,is_explicit=$7::boolean,explicit_reason=$8::text,isrc=$9::text,isrc_status=case when $9::text is not null and $9::text<>'' then 'ASSIGNED' else isrc_status end,isrc_source=case when $9::text is not null and $9::text<>'' then 'ARTIST_PROVIDED' else isrc_source end,original_release_date=$10::date,composer=$11::text,lyricist=$12::text,producer=$13::text,performer=$14::text,publisher=$15::text,featured_artists=$16::text,audio_type=$17::text,ai_generated=$18::text,ai_usage=$19::text,lyrics=$20::text,promo_start_ms=$21::integer,promo_end_ms=$22::integer where id=$23::uuid returning *`, [title || null, trackNumber ? Number(trackNumber) : null, genreId || null, language || null, version || null, durationMs || null, Boolean(isExplicit), explicitReason || null, isrc || null, originalReleaseDate || null, composer || null, lyricist || null, producer || null, performer || null, publisher || null, safeFeaturedArtists || null, String(audioType), String(aiGenerated), safeAiUsage || null, String(lyrics || '').slice(0, 100000), Math.max(0, Number(promoStartMs) || 0), Math.max(0, Number(promoEndMs) || 0), t.id]);
    if (fileUrl) {
        const key = String(fileUrl).split('/').pop() || String(fileUrl);
        await pool.query(`delete from track_files where track_id=$1 and file_type='AUDIO'`, [t.id]);
        await pool.query(`insert into track_files(track_id,storage_key,file_type,format,status) values($1,$2,'AUDIO',$3,'UPLOADED')`, [t.id, key, 'unknown']);
    }
    res.json({ track: q.rows[0] });
});
app.get('/api/artists/me/profile', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query(`select id,stage_name,legal_name,bio,country,city,photo_url,gallery_images,verification_status,facebook_url,tiktok_url,twitter_url,youtube_url,instagram_url from artists where user_id=$1 limit 1`, [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    const profiles = (await pool.query(`select app.*,p.code,p.name from artist_platform_profiles app join distribution_platforms p on p.id=app.platform_id where app.artist_id=$1 order by p.name`, [artist.id])).rows;
    res.json({ artist, profiles });
});
app.put('/api/artists/me/profile', auth, artistOnly, async (req, res) => {
    const { stageName, legalName, bio, country, city, photoUrl, galleryImages, facebookUrl, tiktokUrl, twitterUrl, youtubeUrl, instagramUrl } = req.body || {};
    if (!String(stageName || '').trim())
        return res.status(400).json({ error: 'O nome artístico é obrigatório.' });
    const q = await pool.query(`update artists set stage_name=$1,legal_name=$2,bio=$3,country=$4,city=$5,photo_url=$6,gallery_images=$7::jsonb,facebook_url=$8,tiktok_url=$9,twitter_url=$10,youtube_url=$11,instagram_url=$12 where user_id=$13 returning id,stage_name,legal_name,bio,country,city,photo_url,gallery_images,verification_status,facebook_url,tiktok_url,twitter_url,youtube_url,instagram_url`, [String(stageName).trim().slice(0, 200), String(legalName || '').trim().slice(0, 200) || null, String(bio || '').trim().slice(0, 10000) || null, String(country || '').trim().slice(0, 100) || null, String(city || '').trim().slice(0, 100) || null, String(photoUrl || '').trim().slice(0, 1000) || null, JSON.stringify(Array.isArray(galleryImages) ? galleryImages.filter((v) => typeof v === 'string' && v.trim()).slice(0, 5) : []), ...[facebookUrl, tiktokUrl, twitterUrl, youtubeUrl, instagramUrl].map(v => String(v || '').trim().slice(0, 500) || null), req.user.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    const sync = await queueArtistProfileSync(q.rows[0].id, req.user.id);
    const profiles = (await pool.query(`select app.*,p.code,p.name from artist_platform_profiles app join distribution_platforms p on p.id=app.platform_id where app.artist_id=$1 order by p.name`, [q.rows[0].id])).rows;
    res.json({ artist: q.rows[0], profiles, syncQueued: sync.queued });
});
app.post('/api/artists/me/profile/verification-request', auth, artistOnly, async (req, res) => {
    const q = await pool.query(`update artists set verification_status=case when verification_status='VERIFIED' then 'VERIFIED' else 'PENDING_REVIEW' end where user_id=$1 returning id,stage_name,verification_status`, [req.user.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    await queueArtistProfileSync(q.rows[0].id, req.user.id);
    res.json({ artist: q.rows[0], message: q.rows[0].verification_status === 'VERIFIED' ? 'A conta já está verificada.' : 'Pedido de verificação enviado para análise.' });
});
app.put('/api/artists/me', auth, artistOnly, async (req, res) => {
    const { stageName, legalName, bio, country, city, photoUrl } = req.body || {};
    const q = await pool.query(`update artists set stage_name=coalesce($1,stage_name),legal_name=$2,bio=$3,country=$4,city=$5,photo_url=$6 where user_id=$7 returning id,stage_name,legal_name,bio,country,city,photo_url,verification_status`, [stageName, legalName || null, bio || null, country || null, city || null, photoUrl || null, req.user.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    res.json({ artist: q.rows[0] });
});
app.post('/api/uploads', auth, upload.single('file'), async (req, res) => {
    if (!req.file)
        return res.status(400).json({ error: 'Nenhum ficheiro enviado' });
    const kind = String(req.body?.kind || 'file');
    const ext = node_path_1.default.extname(req.file.originalname).toLowerCase();
    const audioExts = ['.wav', '.flac', '.mp3'];
    const imageExts = ['.jpg', '.jpeg', '.png'];
    if (kind === 'artist-gallery' && (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext) || !String(req.file.mimetype || '').startsWith('image/'))) {
        node_fs_1.default.unlinkSync(req.file.path);
        return res.status(400).json({ error: 'Fotografia inválida. Usa JPG, PNG ou WEBP.' });
    }
    if (kind === 'playlist-cover' && (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext) || !String(req.file.mimetype || '').startsWith('image/'))) {
        node_fs_1.default.unlinkSync(req.file.path);
        return res.status(400).json({ error: 'Capa inválida. Usa JPG, PNG ou WEBP.' });
    }
    if (kind === 'audio' && !audioExts.includes(ext)) {
        node_fs_1.default.unlinkSync(req.file.path);
        return res.status(400).json({ error: 'Áudio inválido. Use WAV, FLAC ou MP3.' });
    }
    if (kind === 'cover' && !imageExts.includes(ext)) {
        node_fs_1.default.unlinkSync(req.file.path);
        return res.status(400).json({ error: 'Capa inválida. Use JPG ou PNG.' });
    }
    if (kind === 'cover') {
        const d = imageDimensions(req.file.path);
        if (!d || d.width !== 600 || d.height !== 600) {
            node_fs_1.default.unlinkSync(req.file.path);
            return res.status(400).json({ error: d ? `Capa inválida: ${d.width}×${d.height}px. A BaBuLo Play exige exatamente 600×600px.` : 'Não foi possível ler as dimensões da capa.' });
        }
    }
    const finalName = `${req.user.id}-${Date.now()}-${node_crypto_1.default.randomUUID()}${ext}`;
    const finalPath = node_path_1.default.join(uploadDir, finalName);
    try {
        if (r2) {
            await putR2File(finalName, req.file.path, req.file.mimetype);
            await node_fs_1.default.promises.unlink(req.file.path).catch(() => { });
        }
        else
            node_fs_1.default.renameSync(req.file.path, finalPath);
    }
    catch (e) {
        await node_fs_1.default.promises.unlink(req.file.path).catch(() => { });
        console.error('R2 upload failed:', e);
        return res.status(502).json({ error: 'Não foi possível guardar o ficheiro no armazenamento permanente.' });
    }
    res.status(201).json({ file: { name: req.file.originalname, size: req.file.size, mimeType: req.file.mimetype, storageKey: finalName, url: `/media/${finalName}`, kind } });
});
app.delete('/api/uploads', auth, artistOnly, async (req, res) => {
    const key = String(req.query.key || '').split('/').pop() || '';
    if (!key || !key.startsWith(String(req.user.id) + '-'))
        return res.status(403).json({ error: 'Ficheiro não pertence à tua conta.' });
    await deleteStorageObject(key);
    await pool.query(`delete from track_files where storage_key=$1`, [key]);
    res.json({ ok: true });
});
app.delete('/api/tracks/:trackId/audio', auth, artistOnly, async (req, res) => {
    const q = await pool.query(`select tf.id,tf.storage_key,t.primary_release_id from track_files tf join tracks t on t.id=tf.track_id join releases r on r.id=t.primary_release_id join artists a on a.id=r.primary_artist_id where tf.track_id=$1 and tf.file_type='AUDIO' and a.user_id=$2 order by tf.created_at desc limit 1`, [req.params.trackId, req.user.id]);
    const f = q.rows[0];
    if (!f)
        return res.status(404).json({ error: 'Áudio não encontrado.' });
    await deleteStorageObject(String(f.storage_key || ''));
    await pool.query(`delete from track_files where id=$1`, [f.id]);
    await audit(req.user.id, 'TRACK_AUDIO_DELETED', 'TRACK', req.params.trackId);
    res.json({ ok: true });
});
function imageDimensions(filePath) {
    const b = node_fs_1.default.readFileSync(filePath);
    if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47)
        return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8) {
        let i = 2;
        const sof = [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf];
        while (i + 9 < b.length) {
            if (b[i] !== 0xff) {
                i++;
                continue;
            }
            const marker = b[i + 1];
            i += 2;
            if (marker === 0xd8 || marker === 0xd9)
                continue;
            if (i + 1 >= b.length)
                break;
            const len = b.readUInt16BE(i);
            if (len < 2 || i + len > b.length)
                break;
            if (sof.includes(marker) && len >= 7)
                return { height: b.readUInt16BE(i + 3), width: b.readUInt16BE(i + 5) };
            i += len;
        }
    }
    return null;
}
app.post('/api/releases/:id/preflight', auth, artistOnly, async (req, res) => {
    const release = (await pool.query(`select r.*,a.id artist_id from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    const tracks = (await pool.query(`select t.*,tf.storage_key from tracks t left join track_files tf on tf.track_id=t.id and tf.file_type='AUDIO' where t.primary_release_id=$1`, [release.id])).rows;
    const errors = [];
    if (!release.title)
        errors.push('Título do lançamento em falta.');
    if (!release.cover_url)
        errors.push('Capa não enviada.');
    if (!tracks.length)
        errors.push('O lançamento precisa de pelo menos uma faixa.');
    for (const t of tracks) {
        if (!t.title)
            errors.push('Uma faixa está sem título.');
        if (!t.storage_key)
            errors.push(`A faixa “${t.title}” não tem áudio enviado.`);
        if (Number(t.promo_end_ms) - Number(t.promo_start_ms) !== 59000)
            errors.push(`O trecho promocional da faixa “${t.title || 'Sem título'}” deve ter exatamente 59 segundos.`);
    }
    if (release.cover_url) {
        const key = storageKeyFromValue(String(release.cover_url));
        if (!await storageObjectExists(key))
            errors.push('Ficheiro da capa não encontrado no armazenamento.');
        else {
            let temp = null;
            try {
                temp = await storageObjectPathForProcessing(key);
                const d = imageDimensions(temp.path);
                if (!d)
                    errors.push('Não foi possível validar as dimensões da capa.');
                else if (d.width !== 600 || d.height !== 600)
                    errors.push(`A capa tem ${d.width}×${d.height}px. A BaBuLo Play exige exatamente 600×600px.`);
            }
            catch {
                errors.push('Não foi possível validar a capa no armazenamento.');
            }
            finally {
                if (temp?.temporary)
                    await node_fs_1.default.promises.unlink(temp.path).catch(() => { });
            }
        }
    }
    const status = errors.length ? 'FAILED' : 'PASSED';
    await pool.query(`update releases set preflight_status=$1,preflight_reason=$2,status=$3,submitted_at=case when $1='PASSED' then now() else submitted_at end where id=$4`, [status, errors.length ? errors.join(' ') : null, 'DRAFT', release.id]);
    res.json({ preflight: { status, errors }, releaseId: release.id });
});
// ===== Pagamento obrigatório por lançamento · V10.3 =====
const RELEASE_PAYMENT_PRODUCT = { SINGLE: 'DIST_SINGLE', EP: 'DIST_EP', ALBUM: 'DIST_ALBUM', ALBUM_PRO: 'DIST_ALBUM_PRO' };
const MAIN_PLATFORM_CODES = ['SPOTIFY', 'APPLE_MUSIC', 'YOUTUBE_MUSIC', 'AMAZON_MUSIC', 'DEEZER', 'PANDORA', 'BOOMPLAY', 'JOOX', 'SOUNDCLOUD', 'SHAZAM', 'TIKTOK', 'INSTAGRAM_MUSIC', 'FACEBOOK_MUSIC', 'ITUNES_STORE', 'YOUTUBE_SHORTS'];
const ALL_PLATFORM_CODES = ['SPOTIFY', 'APPLE_MUSIC', 'YOUTUBE_MUSIC', 'AMAZON_MUSIC', 'DEEZER', 'TIDAL', 'AUDIOMACK', 'BOOMPLAY', 'SOUNDCLOUD', 'PANDORA', 'IHEARTRADIO', 'NAPSTER', 'QOBUZ', 'ANGHAMI', 'JOOX', 'TENCENT_MUSIC', 'NETEASE_CLOUD_MUSIC', 'KKBOX', 'CLARO_MUSICA', 'AWA', 'TIKTOK', 'INSTAGRAM_MUSIC', 'FACEBOOK_MUSIC', 'YOUTUBE_SHORTS', 'SNAPCHAT', 'TRILLER', 'SHAZAM', 'ITUNES_STORE', 'AMAZON_DIGITAL_MUSIC', 'BEATPORT', 'TRAXSOURCE', '7DIGITAL', 'JUNO_DOWNLOAD'];
function platformPlanCodes(mode) { return mode === 'ALL' ? ALL_PLATFORM_CODES : MAIN_PLATFORM_CODES; }
app.get('/api/releases/:id/payment', auth, artistOnly, async (req, res) => {
    const release = (await pool.query(`select r.id,r.title,r.type,r.status,a.id artist_id from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    const productCode = RELEASE_PAYMENT_PRODUCT[String(release.type)];
    const product = (await pool.query(`select id,code,name,amount,currency,active from payment_products where code=$1 and service_type='DISTRIBUTION'`, [productCode])).rows[0];
    if (!product)
        return res.status(500).json({ error: 'Preço do lançamento não configurado' });
    const payment = (await pool.query(`select id,reference,amount,currency,payment_method,gateway,status,metadata,paid_at,created_at from payment_transactions where release_id=$1 order by created_at desc limit 1`, [release.id])).rows[0] || null;
    const selectedCodes = (payment?.metadata?.platformCodes || (payment?.metadata?.distributionMode === 'ALL' ? ALL_PLATFORM_CODES : payment?.metadata?.distributionMode === 'MAIN' ? MAIN_PLATFORM_CODES : [])).map((x) => String(x).toUpperCase());
    const mode = payment?.metadata?.distributionMode || 'CUSTOM';
    const fullExtra = mode === 'ALL' ? Math.round(Number(product.amount) * 0.5 * 100) / 100 : 0;
    const total = mode === 'ALL' ? Number(product.amount) + fullExtra : Number(product.amount);
    const platformRows = (await pool.query(`select id,code,name,active,requires_isrc,requires_upc,status from distribution_platforms where active=true order by case when code='BABULO_PLAY' then 0 else 1 end,name`)).rows;
    const wallet = Number((await pool.query(`select coalesce(sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount else 0 end),0) balance from financial_ledger where artist_id=$1`, [release.artist_id])).rows[0].balance || 0);
    const walletApplied = Number(payment?.metadata?.walletAmount || 0);
    const externalDue = Math.max(0, total - walletApplied);
    res.json({ release, product, payment, paid: Boolean(payment?.status === 'PAID'), wallet: { balance: wallet, applied: walletApplied, externalDue }, distribution: { mode, selectedCodes, platforms: platformRows, mainPlatformCodes: MAIN_PLATFORM_CODES, allPlatformCodes: ALL_PLATFORM_CODES, baseAmount: Number(product.amount), extraAllPlatforms: fullExtra, totalAmount: total, surchargePercent: mode === 'ALL' ? 50 : 0 } });
});
app.post('/api/releases/:id/payment', auth, artistOnly, async (req, res) => {
    const { paymentMethod = 'WALLET', fallbackPaymentMethod = 'MULTICAIXA_EXPRESS', distributionMode = 'CUSTOM', platformCodes = [] } = req.body || {};
    if (!PAYMENT_METHODS.includes(String(paymentMethod)))
        return res.status(400).json({ error: 'Método de pagamento inválido' });
    if (!['MULTICAIXA_EXPRESS', 'MULTICAIXA_REFERENCE', 'VISA', 'MASTERCARD'].includes(String(fallbackPaymentMethod)))
        return res.status(400).json({ error: 'Método para a diferença inválido' });
    const explicitPlatforms = Array.isArray(platformCodes) && platformCodes.length > 0;
    let effectiveDistributionMode = String(distributionMode);
    let selectedCodes = explicitPlatforms ? [...new Set(platformCodes.map((x) => String(x).trim().toUpperCase()).filter(Boolean))] : platformPlanCodes(effectiveDistributionMode);
    if (!explicitPlatforms && !['MAIN', 'ALL'].includes(effectiveDistributionMode))
        return res.status(400).json({ error: 'Seleciona pelo menos uma plataforma para o lançamento.' });
    if (explicitPlatforms)
        effectiveDistributionMode = 'CUSTOM';
    if (!selectedCodes.length)
        return res.status(400).json({ error: 'Seleciona pelo menos uma plataforma para o lançamento.' });
    const platformRows = (await pool.query(`select id,code,name,active from distribution_platforms where code=any($1::text[]) and active=true`, [selectedCodes])).rows;
    if (platformRows.length !== selectedCodes.length)
        return res.status(400).json({ error: 'Uma ou mais plataformas selecionadas não estão disponíveis.' });
    const release = (await pool.query(`select r.id,r.title,r.type,a.id artist_id from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    const productCode = RELEASE_PAYMENT_PRODUCT[String(release.type)];
    const product = (await pool.query(`select id,code,name,amount,currency from payment_products where code=$1 and service_type='DISTRIBUTION' and active=true`, [productCode])).rows[0];
    if (!product)
        return res.status(500).json({ error: 'Preço do lançamento não configurado' });
    const existingPaid = (await pool.query(`select id,reference,amount,currency,payment_method,gateway,status,metadata,paid_at,created_at from payment_transactions where release_id=$1 and service_type='DISTRIBUTION' and status='PAID' order by paid_at desc limit 1`, [release.id])).rows[0];
    const existingMode = existingPaid?.metadata?.distributionMode || null;
    if (existingPaid && (existingMode === 'CUSTOM' || effectiveDistributionMode === 'CUSTOM'))
        return res.json({ payment: existingPaid, paid: true, message: 'Pagamento deste lançamento já confirmado. Os destinos selecionados não podem ser alterados após o pagamento.' });
    if (existingPaid && existingMode === 'ALL')
        return res.json({ payment: existingPaid, paid: true, message: 'Pagamento e distribuição completa já confirmados.' });
    let amount = Number(product.amount);
    let paymentType = 'BASE';
    if (existingPaid && existingMode === 'MAIN' && effectiveDistributionMode === 'ALL') {
        amount = Math.round(Number(product.amount) * 0.5 * 100) / 100;
        paymentType = 'PLATFORM_UPGRADE';
    }
    else if (existingPaid && effectiveDistributionMode === 'MAIN')
        return res.json({ payment: existingPaid, paid: true, message: 'Pagamento base já confirmado.' });
    const pending = (await pool.query(`select id,reference,amount,currency,payment_method,gateway,status,metadata,paid_at,created_at from payment_transactions where release_id=$1 and status='PENDING' order by created_at desc limit 1`, [release.id])).rows[0];
    if (pending)
        return res.json({ payment: pending, paid: false, message: 'Já existe um pagamento pendente para este lançamento.' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        await client.query(`select id from artists where id=$1 for update`, [release.artist_id]);
        const bal = Number((await client.query(`select coalesce(sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount else 0 end),0) balance from financial_ledger where artist_id=$1`, [release.artist_id])).rows[0].balance || 0);
        const walletRequested = String(paymentMethod) === 'WALLET';
        const walletAmount = walletRequested ? Math.min(Math.max(0, bal), amount) : 0;
        const externalAmount = Math.max(0, amount - walletAmount);
        if (walletRequested && walletAmount <= 0) {
            await client.query('rollback');
            return res.status(400).json({ error: 'O teu saldo de streams não tem fundos disponíveis para este pagamento. Escolhe um método para pagar o valor.', walletBalance: bal, required: amount });
        }
        const effectiveMethod = externalAmount > 0 ? String(fallbackPaymentMethod) : 'WALLET';
        const reference = makePaymentReference();
        const gateway = effectiveMethod === 'WALLET' ? 'WALLET' : effectiveMethod === 'MULTICAIXA_EXPRESS' ? 'MULTICAIXA_EXPRESS' : effectiveMethod === 'MULTICAIXA_REFERENCE' ? 'MULTICAIXA' : 'CARD';
        const metadata = { releaseId: release.id, releaseTitle: release.title, productCode, productName: product.name, paymentInstructions: effectiveMethod === 'MULTICAIXA_REFERENCE' ? 'Use a referência apresentada para concluir o pagamento.' : effectiveMethod === 'WALLET' ? 'Pagamento efetuado com saldo acumulado dos streams.' : 'Conclua o pagamento pelo método selecionado e aguarde a confirmação.', distributionMode: effectiveDistributionMode, platformCodes: selectedCodes, surchargePercent: effectiveDistributionMode === 'ALL' ? 50 : 0, paymentType, walletAmount, externalAmount, totalAmount: amount };
        const status = externalAmount === 0 ? 'PAID' : 'PENDING';
        const q = await client.query(`insert into payment_transactions(user_id,product_id,release_id,service_type,payment_method,gateway,reference,idempotency_key,amount,currency,net_amount,status,metadata,paid_at) values($1::uuid,$2::uuid,$3::uuid,'DISTRIBUTION',$4::text,$5::text,$6::text,$7::text,$8::numeric,$9::text,$8::numeric,$10::text,$11::jsonb,case when $10='PAID' then now() else null end) returning id,reference,amount,currency,payment_method,gateway,status,metadata,paid_at,created_at`, [req.user.id, product.id, release.id, effectiveMethod, gateway, reference, node_crypto_1.default.randomUUID(), externalAmount, product.currency, status, JSON.stringify(metadata)]);
        if (walletAmount > 0) {
            const after = bal - walletAmount;
            await client.query(`insert into financial_ledger(artist_id,entry_type,reference_type,reference_id,amount,currency,balance_after,description) values($1,'DEBIT','RELEASE_PAYMENT',$2,$3,'AOA',$4,$5)`, [release.artist_id, q.rows[0].id, walletAmount, after, externalAmount > 0 ? 'Reserva de saldo dos streams para pagamento do lançamento' : 'Pagamento do lançamento com saldo dos streams']);
        }
        await client.query('commit');
        await audit(req.user.id, 'RELEASE_PAYMENT_CREATED', 'PAYMENT', q.rows[0].id, { releaseId: release.id, productCode, paymentMethod: effectiveMethod, distributionMode: effectiveDistributionMode, platformCodes: selectedCodes, paymentType, amount, walletAmount, externalAmount });
        res.status(201).json({ payment: q.rows[0], paid: status === 'PAID', wallet: { balance: bal - walletAmount, applied: walletAmount, externalDue: externalAmount }, message: status === 'PAID' ? '✓ Lançamento pago com o saldo dos streams.' : 'Saldo dos streams aplicado. Paga agora apenas a diferença.' });
    }
    catch (e) {
        try {
            await client.query('rollback');
        }
        catch { }
        console.error('release wallet payment error', e);
        res.status(500).json({ error: 'Não foi possível processar o pagamento do lançamento.' });
    }
    finally {
        client.release();
    }
});
app.post('/api/admin/payments/:id/confirm', auth, ownerOnly, async (req, res) => {
    const q = await pool.query(`update payment_transactions set status='PAID',paid_at=now(),updated_at=now(),reviewed_by=$2,reviewed_at=now(),review_reason=null where id=$1 and status='PENDING' returning id,release_id,status,paid_at,reference,amount,currency`, [req.params.id, req.user.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Pagamento pendente não encontrado' });
    await audit(req.user.id, 'RELEASE_PAYMENT_CONFIRMED', 'PAYMENT', q.rows[0].id, { releaseId: q.rows[0].release_id, approvedByOwner: true });
    res.json({ ok: true, payment: q.rows[0] });
});
app.post('/api/owner/payments/:id/decision', auth, ownerOnly, async (req, res) => {
    const { decision, reason } = req.body || {};
    if (!['APPROVED', 'REJECTED'].includes(decision))
        return res.status(400).json({ error: 'Decisão financeira inválida' });
    if (decision === 'REJECTED' && !String(reason || '').trim())
        return res.status(400).json({ error: 'Informe o motivo da rejeição do pagamento' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        const status = decision === 'APPROVED' ? 'PAID' : 'CANCELLED';
        const q = await client.query(`update payment_transactions set status=$1,paid_at=case when $1='PAID' then now() else null end,updated_at=now(),reviewed_by=$2,reviewed_at=now(),review_reason=$3,metadata=metadata || $4::jsonb where id=$5 and status='PENDING' returning id,release_id,user_id,status,paid_at,reference,amount,currency,payment_method,reviewed_at,review_reason,created_at,metadata`, [status, req.user.id, reason || null, JSON.stringify(decision === 'REJECTED' ? { ownerDecision: 'REJECTED', ownerDecisionReason: String(reason || '') } : { ownerDecision: 'APPROVED' }), req.params.id]);
        if (!q.rows[0]) {
            await client.query('rollback');
            return res.status(404).json({ error: 'Pagamento pendente não encontrado' });
        }
        const payment = q.rows[0];
        if (decision === 'REJECTED') {
            const walletAmount = Number(payment.metadata?.walletAmount || 0);
            const releaseId = payment.release_id;
            if (walletAmount > 0 && releaseId) {
                const artist = (await client.query(`select r.primary_artist_id artist_id from releases r where r.id=$1 limit 1`, [releaseId])).rows[0];
                if (artist?.artist_id) {
                    const bal = Number((await client.query(`select coalesce(sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount else 0 end),0) balance from financial_ledger where artist_id=$1`, [artist.artist_id])).rows[0].balance || 0);
                    await client.query(`insert into financial_ledger(artist_id,entry_type,reference_type,reference_id,amount,currency,balance_after,description) values($1,'CREDIT','RELEASE_PAYMENT',$2,$3,'AOA',$4,'Devolução de saldo dos streams após rejeição do pagamento')`, [artist.artist_id, payment.id, walletAmount, bal + walletAmount]);
                }
            }
        }
        await client.query('commit');
        await audit(req.user.id, decision === 'APPROVED' ? 'PAYMENT_APPROVED' : 'PAYMENT_REJECTED', 'PAYMENT', payment.id, { releaseId: payment.release_id, reason: reason || null, walletRefunded: decision === 'REJECTED' ? Number(payment.metadata?.walletAmount || 0) : 0 });
        res.json({ ok: true, payment });
    }
    catch (e) {
        await client.query('rollback');
        console.error('owner payment decision error', e);
        res.status(500).json({ error: 'Não foi possível guardar a decisão financeira' });
    }
    finally {
        client.release();
    }
});
app.get('/api/admin/payments/pending', auth, requireAdminPermission('FINANCE'), async (_req, res) => {
    const q = await pool.query(`select p.id,p.reference,p.amount,p.currency,p.payment_method,p.status,p.created_at,p.release_id,r.title release_title,a.stage_name from payment_transactions p left join releases r on r.id=p.release_id left join artists a on a.id=r.primary_artist_id where p.service_type='DISTRIBUTION' and p.status='PENDING' order by p.created_at asc`);
    res.json({ payments: q.rows });
});
// ===== Direitos V10.4.9: scan de áudio, matching e reserva de royalties =====
function normalizeStorageKey(value) {
    const raw = String(value || '').split('?')[0].split('/').pop() || '';
    if (!raw || raw.includes('..') || raw.includes('/') || raw.includes('\\'))
        return '';
    return raw;
}
async function runRightsScan(opts) {
    const key = normalizeStorageKey(opts.storageKey);
    if (!key)
        throw new Error('Ficheiro de áudio inválido.');
    const file = await storageObjectPathForProcessing(key);
    const fp = file.path;
    try {
        const sha256 = node_crypto_1.default.createHash('sha256').update(await node_fs_1.default.promises.readFile(fp)).digest('hex');
        const providerUrl = String(process.env.RIGHTS_MATCH_PROVIDER_URL || '').trim();
        let provider = 'INTERNAL', result = { status: 'NO_MATCH', confidence: 0, matches: [], reference: null };
        // Sem provedor externo, o motor interno só consegue reconhecer correspondências
        // já conhecidas pelo próprio BaBuLo. Isto não é uma prova de ausência de copyright.
        const known = (await pool.query(`select rm.holder_name,rm.holder_email,rm.country,rm.right_category,rm.isrc,rm.iswc,rm.ipi,rm.catalog_code,rm.match_type,rm.confidence,rm.confirmed,rm.royalty_percentage,rm.source,rm.source_reference from rights_scans rs join rights_matches rm on rm.scan_id=rs.id where rs.audio_sha256=$1 order by rm.created_at desc`, [sha256])).rows;
        if (known.length) {
            result = { status: known.some((x) => x.confirmed) ? 'CONFIRMED_MATCH' : 'POSSIBLE_MATCH', confidence: Math.max(...known.map((x) => Number(x.confidence || 0))), matches: known, reference: 'INTERNAL-SHA256' };
        }
        if (providerUrl) {
            provider = 'EXTERNAL';
            try {
                const r = await fetch(providerUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': process.env.RIGHTS_MATCH_PROVIDER_TOKEN ? `Bearer ${process.env.RIGHTS_MATCH_PROVIDER_TOKEN}` : '' }, body: JSON.stringify({ audioSha256: sha256, trackId: opts.trackId || null }) });
                if (r.ok) {
                    const d = await r.json();
                    result = { status: d.status || 'POSSIBLE_MATCH', confidence: Number(d.confidence || 0), matches: Array.isArray(d.matches) ? d.matches : [], reference: d.reference || null };
                }
                else
                    console.warn('RIGHTS_MATCH_PROVIDER devolveu', r.status);
            }
            catch (e) {
                console.warn('Falha no provedor externo de direitos:', e);
            }
        }
        const scan = (await pool.query(`insert into rights_scans(track_id,storage_key,audio_sha256,provider,status,result_status,confidence,provider_reference,created_by) values($1,$2,$3,$4,'COMPLETED',$5,$6,$7,$8) returning *`, [opts.trackId || null, key, sha256, provider, result.status, Number(result.confidence || 0), result.reference || null, opts.userId])).rows[0];
        for (const m of (result.matches || [])) {
            await pool.query(`insert into rights_matches(scan_id,holder_name,holder_email,country,right_category,isrc,iswc,ipi,catalog_code,match_type,confidence,confirmed,royalty_percentage,source,source_reference) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`, [scan.id, m.holderName || m.holder_name || null, m.holderEmail || m.holder_email || null, m.country || null, m.rightCategory || m.right_category || null, m.isrc || null, m.iswc || null, m.ipi || null, m.catalogCode || m.catalog_code || null, m.matchType || m.match_type || 'POSSIBLE', Number(m.confidence || 0), Boolean(m.confirmed), m.royaltyPercentage == null ? null : Number(m.royaltyPercentage), m.source || provider, m.sourceReference || result.reference || null]);
        }
        return { scanId: scan.id, sha256, provider, status: result.status, confidence: Number(result.confidence || 0), matches: result.matches || [], reference: result.reference || null, disclaimer: 'Uma correspondência automática identifica uma possível relação; não determina sozinha a titularidade jurídica nem a percentagem de royalties.' };
    }
    finally {
        if (file.temporary)
            await node_fs_1.default.promises.unlink(fp).catch(() => { });
    }
}
app.post('/api/rights/scan-upload', auth, artistOnly, async (req, res) => {
    try {
        const key = normalizeStorageKey(req.body?.storageKey);
        if (!key)
            return res.status(400).json({ error: 'storageKey é obrigatório.' });
        const trackId = req.body?.trackId ? String(req.body.trackId) : null;
        if (trackId) {
            const own = (await pool.query(`select t.id from tracks t join releases r on r.id=t.primary_release_id join artists a on a.id=r.primary_artist_id where t.id=$1 and a.user_id=$2`, [trackId, req.user.id])).rows[0];
            if (!own)
                return res.status(404).json({ error: 'Faixa não encontrada.' });
        }
        const result = await runRightsScan({ storageKey: key, trackId, userId: req.user.id });
        res.json(result);
    }
    catch (e) {
        console.error('rights scan error', e);
        res.status(400).json({ error: e.message || 'Não foi possível verificar os direitos.' });
    }
});
app.get('/api/tracks/:trackId/rights-scan', auth, artistOnly, async (req, res) => {
    const own = (await pool.query(`select t.id from tracks t join releases r on r.id=t.primary_release_id join artists a on a.id=r.primary_artist_id where t.id=$1 and a.user_id=$2`, [req.params.trackId, req.user.id])).rows[0];
    if (!own)
        return res.status(404).json({ error: 'Faixa não encontrada.' });
    const scan = (await pool.query(`select rs.*,coalesce(json_agg(json_build_object('holderName',rm.holder_name,'holderEmail',rm.holder_email,'country',rm.country,'rightCategory',rm.right_category,'isrc',rm.isrc,'iswc',rm.iswc,'ipi',rm.ipi,'catalogCode',rm.catalog_code,'matchType',rm.match_type,'confidence',rm.confidence,'confirmed',rm.confirmed,'royaltyPercentage',rm.royalty_percentage,'source',rm.source,'sourceReference',rm.source_reference) order by rm.created_at) filter(where rm.id is not null),'[]'::json) matches from rights_scans rs left join rights_matches rm on rm.scan_id=rs.id where rs.track_id=$1 group by rs.id order by rs.scanned_at desc limit 1`, [req.params.trackId])).rows[0];
    res.json({ scan: scan || null });
});
app.post('/api/rights/matches/:matchId/confirm', auth, artistOnly, async (req, res) => {
    const match = (await pool.query(`select rm.*,rs.track_id,t.primary_release_id from rights_matches rm join rights_scans rs on rs.id=rm.scan_id join tracks t on t.id=rs.track_id join releases r on r.id=t.primary_release_id join artists a on a.id=r.primary_artist_id where rm.id=$1 and a.user_id=$2`, [req.params.matchId, req.user.id])).rows[0];
    if (!match)
        return res.status(404).json({ error: 'Correspondência não encontrada.' });
    const pct = Number(req.body?.royaltyPercentage ?? match.royalty_percentage);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100)
        return res.status(400).json({ error: 'Indica uma percentagem válida entre 0,01% e 100%. A confirmação deve ter base documental.' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        await client.query(`update rights_matches set confirmed=true,royalty_percentage=$1 where id=$2`, [pct, match.id]);
        let holderId = match.rights_holder_id || null;
        if (!holderId) {
            holderId = (await client.query(`insert into rights_holders(user_id,display_name,email) values(null,$1,$2) returning id`, [match.holder_name || 'Titular identificado', match.holder_email || null])).rows[0].id;
        }
        const code = `BRR-${new Date().getUTCFullYear()}-${randomToken(5).toUpperCase()}`;
        const reservation = (await client.query(`insert into royalty_reservations(track_id,rights_match_id,holder_id,holder_name,holder_email,right_category,percentage,payout_code,monthly_period) values($1,$2,$3,$4,$5,$6,$7,$8,to_char(current_date,'YYYY-MM')) returning *`, [match.track_id, match.id, holderId, match.holder_name || 'Titular identificado', match.holder_email || null, match.right_category || 'OTHER', pct, code])).rows[0];
        await client.query('commit');
        await audit(req.user.id, 'RIGHTS_MATCH_CONFIRMED', 'TRACK', match.track_id, { matchId: match.id, percentage: pct, payoutCode: code });
        res.json({ ok: true, reservation, warning: 'A reserva só deve ser paga após validação documental/contratual e regras de pagamento aplicáveis.' });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível criar a reserva de royalties.' });
    }
    finally {
        client.release();
    }
});
// ===== Direitos V10.4.8: splits, convites e perfis de recebimento =====
app.get('/api/releases/:id/rights-v2', auth, artistOnly, async (req, res) => {
    const release = (await pool.query(`select r.id from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    const q = await pool.query(`select tr.*,json_agg(json_build_object('id',rs.id,'name',rs.participant_name,'email',rs.participant_email,'role',rs.participant_role,'percentage',rs.percentage,'status',rs.status,'acceptedAt',rs.accepted_at) order by rs.created_at) filter (where rs.id is not null) splits from track_rights tr left join rights_splits rs on rs.track_right_id=tr.id join tracks t on t.id=tr.track_id where t.primary_release_id=$1 group by tr.id order by t.track_number,tr.right_category`, [release.id]);
    res.json({ rights: q.rows });
});
app.post('/api/releases/:id/tracks/:trackId/rights-v2', auth, artistOnly, async (req, res) => {
    const { mode = 'SOLE', legitimacyConfirmed = false, categories = [] } = req.body || {};
    const release = (await pool.query(`select r.id,a.id artist_id from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0];
    const track = (await pool.query(`select id from tracks where id=$1 and primary_release_id=$2`, [req.params.trackId, release?.id])).rows[0];
    if (!release || !track)
        return res.status(404).json({ error: 'Faixa ou lançamento não encontrado' });
    if (!['SOLE', 'SHARED'].includes(String(mode)))
        return res.status(400).json({ error: 'Modo de direitos inválido' });
    if (!legitimacyConfirmed)
        return res.status(400).json({ error: 'Confirma que tens legitimidade para declarar estes direitos.' });
    if (!Array.isArray(categories) || !categories.length)
        return res.status(400).json({ error: 'Selecione pelo menos um tipo de direito.' });
    const uniqueCats = [...new Set(categories.map((c) => String(c.category || '').toUpperCase()))];
    if (uniqueCats.some(c => !RIGHTS_CATEGORIES.includes(c)))
        return res.status(400).json({ error: 'Tipo de direito inválido.' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        await client.query(`delete from track_rights where track_id=$1`, [track.id]);
        await client.query(`delete from rights_declarations where track_id=$1`, [track.id]);
        for (const category of uniqueCats) {
            const input = categories.find((c) => String(c.category || '').toUpperCase() === category);
            const splits = Array.isArray(input?.splits) ? input.splits : [];
            if (!splits.length)
                throw new Error(`O tipo ${category} precisa de pelo menos um titular.`);
            let total = 0;
            for (const sp of splits) {
                const pct = Number(sp.percentage);
                if (!Number.isFinite(pct) || pct < 0 || pct > 100)
                    throw new Error('Cada split deve estar entre 0 e 100%.');
                if (!String(sp.name || '').trim())
                    throw new Error('O nome de cada participante é obrigatório.');
                if (String(mode) === 'SHARED' && !String(sp.email || '').trim())
                    throw new Error('No modo compartilhado, o email de cada participante é obrigatório para confirmação.');
                total += pct;
            }
            if (Math.round(total * 100) / 100 !== 100)
                throw new Error(`Os direitos de ${category} devem totalizar 100%. Atualmente: ${total}%.`);
            const tr = (await client.query(`insert into track_rights(track_id,right_category,ownership_mode,legitimacy_confirmed,status,created_by) values($1,$2,$3,true,$4,$5) returning *`, [track.id, category, mode, mode === 'SOLE' ? 'LOCKED' : 'PENDING_ACCEPTANCE', req.user.id])).rows[0];
            const agreementText = `BaBuLo Play — Declaração de direitos V10.4.8\nFaixa: ${track.id}\nCategoria: ${category}\nModo: ${mode}\nDeclarante: ${req.user.id}\nOs participantes e percentagens abaixo representam a declaração de direitos fornecida pelo titular/declarante. A utilização e remuneração ficam sujeitas aos direitos e autorizações legalmente aplicáveis. Versão: 1.`;
            const contentHash = node_crypto_1.default.createHash('sha256').update(agreementText).digest('hex');
            await client.query(`insert into rights_agreements(track_right_id,version,agreement_text,content_hash,created_by) values($1,1,$2,$3,$4)`, [tr.id, agreementText, contentHash, req.user.id]);
            for (const sp of splits) {
                const email = String(sp.email || '').trim().toLowerCase() || null;
                const matched = email ? (await client.query(`select id from users where lower(email)=lower($1) limit 1`, [email])).rows[0] : null;
                const isSelf = matched?.id === req.user.id;
                const status = mode === 'SOLE' || isSelf ? 'LOCKED' : matched ? 'INVITED' : 'PENDING';
                const rs = (await client.query(`insert into rights_splits(track_right_id,participant_user_id,participant_name,participant_email,participant_role,percentage,status,accepted_at,accepted_ip,accepted_user_agent,agreement_version,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1,$11) returning *`, [tr.id, matched?.id || null, String(sp.name).trim(), email, String(sp.role || 'RIGHTS_HOLDER'), Number(sp.percentage), status, isSelf ? new Date() : null, isSelf ? String(req.ip || '') : null, isSelf ? String(req.headers['user-agent'] || '') : null, req.user.id])).rows[0];
                await client.query(`insert into rights_declarations(release_id,track_id,party_name,party_role,right_type,percentage,territory,status,created_by) values($1,$2,$3,$4,$5,$6,'WORLDWIDE',$7,$8)`, [release.id, track.id, String(sp.name).trim(), String(sp.role || 'RIGHTS_HOLDER'), category, Number(sp.percentage), status === 'LOCKED' ? 'PENDING' : 'PENDING', req.user.id]);
                if (mode === 'SHARED' && !isSelf && email) {
                    const raw = randomToken();
                    await client.query(`insert into rights_invitations(rights_split_id,invite_email,token_hash,status,sent_at,expires_at,created_by) values($1,$2,$3,'PENDING',now(),now()+interval '30 days',$4)`, [rs.id, email, hashToken(raw), req.user.id]);
                    // O convite é enviado quando o provedor de email está configurado; o link também fica disponível na resposta para ambientes sem email.
                    try {
                        await sendEmail(email, 'Convite de participação — BaBuLo Play', `Foste indicado como ${String(sp.role || 'titular')} na faixa ${track.id}, com ${Number(sp.percentage)}%. Confirma ou recusa a participação na tua conta BaBuLo Play. Link: ${publicWebUrl('/', raw).replace('?token=', '?rightsInvite=')}`);
                    }
                    catch { }
                }
            }
        }
        await client.query('commit');
        await audit(req.user.id, 'RIGHTS_SPLITS_SAVED', 'RIGHTS', track.id, { releaseId: release.id, mode, categories: uniqueCats });
        res.status(201).json({ ok: true, message: 'Declaração de direitos guardada.', mode, categories: uniqueCats });
    }
    catch (e) {
        await client.query('rollback');
        res.status(400).json({ error: e?.message || 'Não foi possível guardar os direitos.' });
    }
    finally {
        client.release();
    }
});
app.get('/api/rights/invitations', auth, async (req, res) => {
    const email = (await pool.query(`select email from users where id=$1`, [req.user.id])).rows[0]?.email;
    if (!email)
        return res.json({ invitations: [] });
    const q = await pool.query(`select ri.id,ri.status,ri.expires_at,rs.id split_id,rs.participant_name,rs.participant_role,rs.percentage,tr.right_category,t.id track_id,t.title track_title,r.id release_id,r.title release_title from rights_invitations ri join rights_splits rs on rs.id=ri.rights_split_id join track_rights tr on tr.id=rs.track_right_id join tracks t on t.id=tr.track_id join releases r on r.id=t.primary_release_id where lower(ri.invite_email)=lower($1) and ri.status='PENDING' and (ri.expires_at is null or ri.expires_at>now()) order by ri.created_at desc`, [email]);
    res.json({ invitations: q.rows });
});
app.post('/api/rights/invitations/:id/respond', auth, async (req, res) => {
    const { decision } = req.body || {};
    if (!['ACCEPTED', 'REJECTED'].includes(String(decision)))
        return res.status(400).json({ error: 'Resposta inválida.' });
    const u = (await pool.query(`select email from users where id=$1`, [req.user.id])).rows[0];
    const q = await pool.query(`select ri.*,rs.id split_id,rs.participant_user_id,rs.track_right_id from rights_invitations ri join rights_splits rs on rs.id=ri.rights_split_id where ri.id=$1 and lower(ri.invite_email)=lower($2) and ri.status='PENDING' and (ri.expires_at is null or ri.expires_at>now())`, [req.params.id, u?.email || '']);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Convite não encontrado ou expirado.' });
    const inv = q.rows[0];
    const client = await pool.connect();
    try {
        await client.query('begin');
        await client.query(`update rights_invitations set status=$1,accepted_at=case when $1='ACCEPTED' then now() else null end where id=$2`, [decision, inv.id]);
        await client.query(`update rights_splits set participant_user_id=$1,status=$2,accepted_at=case when $2='ACCEPTED' then now() else null end,accepted_ip=$3,accepted_user_agent=$4,updated_at=now() where id=$5`, [req.user.id, decision, String(req.ip || ''), String(req.headers['user-agent'] || ''), inv.split_id]);
        await client.query(`update track_rights set status=case when $1='ACCEPTED' and not exists(select 1 from rights_splits where track_right_id=$2 and status not in ('ACCEPTED','LOCKED')) then 'ACCEPTED' when $1='REJECTED' then 'REJECTED' else 'PENDING_ACCEPTANCE' end,updated_at=now() where id=$2`, [decision, inv.track_right_id]);
        await client.query('commit');
        await audit(req.user.id, decision === 'ACCEPTED' ? 'RIGHT_INVITE_ACCEPTED' : 'RIGHT_INVITE_REJECTED', 'RIGHTS', inv.split_id, { invitationId: inv.id });
        res.json({ ok: true, status: decision });
    }
    catch (e) {
        await client.query('rollback');
        res.status(500).json({ error: 'Não foi possível registar a resposta.' });
    }
    finally {
        client.release();
    }
});
app.post('/api/rights/splits/:id/change-request', auth, async (req, res) => {
    const { newPercentage, reason } = req.body || {};
    const pct = Number(newPercentage);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100)
        return res.status(400).json({ error: 'Percentagem inválida.' });
    const q = await pool.query(`select rs.*,tr.created_by as owner_id from rights_splits rs join track_rights tr on tr.id=rs.track_right_id where rs.id=$1 and (rs.participant_user_id=$2 or tr.created_by=$2)`, [req.params.id, req.user.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Split não encontrado.' });
    const row = q.rows[0];
    if (row.status !== 'ACCEPTED' && row.status !== 'LOCKED')
        return res.status(409).json({ error: 'Este split ainda não está confirmado.' });
    await pool.query(`insert into rights_change_requests(rights_split_id,old_percentage,new_percentage,reason,requested_by,request_ip) values($1,$2,$3,$4,$5,$6)`, [row.id, Number(row.percentage), pct, String(reason || '').slice(0, 1000), req.user.id, String(req.ip || '')]);
    await pool.query(`update rights_splits set status='CHANGE_PENDING',updated_at=now() where id=$1`, [row.id]);
    await audit(req.user.id, 'RIGHT_CHANGE_REQUESTED', 'RIGHTS', row.id, { oldPercentage: Number(row.percentage), newPercentage: pct });
    res.json({ ok: true, status: 'CHANGE_PENDING' });
});
app.get('/api/artists/me/payout-account', auth, artistOnly, async (req, res) => {
    const q = await pool.query(`select id,payout_method,bank_name,account_holder,currency,verified,updated_at,case when iban_enc is not null then true else false end has_iban,case when account_number_enc is not null then true else false end has_account_number,case when multicaixa_phone_enc is not null then true else false end has_multicaixa from royalty_payout_accounts where user_id=$1`, [req.user.id]);
    res.json({ account: q.rows[0] || null });
});
app.put('/api/artists/me/payout-account', auth, artistOnly, async (req, res) => {
    const { payoutMethod, bankName, iban, accountNumber, accountHolder, multicaixaPhone } = req.body || {};
    if (!['BANK', 'MULTICAIXA_EXPRESS'].includes(String(payoutMethod)))
        return res.status(400).json({ error: 'Método de pagamento inválido.' });
    if (!String(accountHolder || '').trim())
        return res.status(400).json({ error: 'O titular da conta é obrigatório.' });
    if (payoutMethod === 'BANK' && !String(bankName || '').trim())
        return res.status(400).json({ error: 'Informe o banco.' });
    if (payoutMethod === 'BANK' && !String(iban || accountNumber || '').trim())
        return res.status(400).json({ error: 'Informe IBAN ou número da conta.' });
    if (payoutMethod === 'MULTICAIXA_EXPRESS' && !String(multicaixaPhone || '').trim())
        return res.status(400).json({ error: 'Informe o número do Multicaixa Express.' });
    const encIban = iban ? encryptSecret(String(iban).trim()) : null, encAcc = accountNumber ? encryptSecret(String(accountNumber).trim()) : null, encMx = multicaixaPhone ? encryptSecret(String(multicaixaPhone).trim()) : null;
    const q = await pool.query(`insert into royalty_payout_accounts(user_id,payout_method,multicaixa_phone_enc,bank_name,iban_enc,account_number_enc,account_holder,verified) values($1,$2,$3,$4,$5,$6,$7,false) on conflict(user_id) do update set payout_method=excluded.payout_method,multicaixa_phone_enc=coalesce(excluded.multicaixa_phone_enc,royalty_payout_accounts.multicaixa_phone_enc),bank_name=excluded.bank_name,iban_enc=coalesce(excluded.iban_enc,royalty_payout_accounts.iban_enc),account_number_enc=coalesce(excluded.account_number_enc,royalty_payout_accounts.account_number_enc),account_holder=excluded.account_holder,verified=false,updated_at=now() returning id,payout_method,bank_name,account_holder,currency,verified`, [req.user.id, payoutMethod, encMx, bankName || null, encIban, encAcc, String(accountHolder).trim()]);
    await audit(req.user.id, 'PAYOUT_ACCOUNT_UPDATED', 'PAYOUT_ACCOUNT', q.rows[0].id, { method: payoutMethod });
    res.json({ account: q.rows[0], message: 'Perfil de recebimento guardado. A verificação financeira será feita antes de pagamentos.' });
});
// ===== Direitos e aprovação =====
app.get('/api/releases/:id/rights', auth, async (req, res) => {
    const q = await pool.query(`select rd.*,u.email as created_by_email from rights_declarations rd left join users u on u.id=rd.created_by join releases r on r.id=rd.release_id join artists a on a.id=r.primary_artist_id where rd.release_id=$1 and (a.user_id=$2 or $3 in ('ADMIN','OWNER')) order by rd.created_at`, [req.params.id, req.user.id, req.user.role]);
    res.json({ rights: q.rows });
});
app.post('/api/releases/:id/rights', auth, artistOnly, async (req, res) => {
    const { trackId, partyName, partyRole = 'RIGHTS_HOLDER', rightType = 'STREAMING', percentage, territory = 'WORLDWIDE', validFrom, validTo, documentUrl } = req.body || {};
    const release = (await pool.query(`select r.id from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    if (!partyName || percentage === undefined)
        return res.status(400).json({ error: 'Nome do titular e percentagem são obrigatórios' });
    if (!RIGHTS_ROLES.includes(String(partyRole)))
        return res.status(400).json({ error: 'Papel de direitos inválido' });
    if (!RIGHT_TYPES.includes(String(rightType)))
        return res.status(400).json({ error: 'Tipo de direito inválido' });
    const pct = Number(percentage);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100)
        return res.status(400).json({ error: 'A percentagem deve estar entre 0 e 100' });
    if (trackId) {
        const t = (await pool.query('select id from tracks where id=$1 and primary_release_id=$2', [trackId, release.id])).rows[0];
        if (!t)
            return res.status(400).json({ error: 'Faixa não pertence a este lançamento' });
    }
    const q = await pool.query(`insert into rights_declarations(release_id,track_id,party_name,party_role,right_type,percentage,territory,valid_from,valid_to,document_url,created_by) values($1::uuid,$2::uuid,$3::text,$4::text,$5::text,$6::numeric,$7::text,$8::date,$9::date,$10::text,$11::uuid) returning *`, [release.id, trackId || null, partyName, partyRole, rightType, pct, territory, validFrom || null, validTo || null, documentUrl || null, req.user.id]);
    await audit(req.user.id, 'RIGHT_CREATED', 'RIGHTS', q.rows[0].id, { releaseId: release.id });
    res.status(201).json({ right: q.rows[0] });
});
app.put('/api/releases/:id/rights/:rightId', auth, artistOnly, async (req, res) => {
    const { partyName, partyRole = 'RIGHTS_HOLDER', rightType = 'STREAMING', percentage, territory = 'WORLDWIDE' } = req.body || {};
    const release = (await pool.query(`select r.id from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    if (!partyName || percentage === undefined)
        return res.status(400).json({ error: 'Nome do titular e percentagem são obrigatórios' });
    const pct = Number(percentage);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100)
        return res.status(400).json({ error: 'A percentagem deve estar entre 0 e 100' });
    const q = await pool.query(`update rights_declarations set party_name=$1,party_role=$2,right_type=$3,percentage=$4,territory=$5 where id=$6 and release_id=$7 returning *`, [String(partyName).trim(), partyRole, rightType, pct, territory, req.params.rightId, release.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Declaração de direitos não encontrada' });
    await audit(req.user.id, 'RIGHT_UPDATED', 'RIGHTS', q.rows[0].id, { releaseId: release.id });
    res.json({ right: q.rows[0] });
});
app.delete('/api/releases/:id/rights/:rightId', auth, artistOnly, async (req, res) => {
    const q = await pool.query(`delete from rights_declarations rd using releases r,artists a where rd.id=$1 and rd.release_id=r.id and r.primary_artist_id=a.id and r.id=$2 and a.user_id=$3 returning rd.id`, [req.params.rightId, req.params.id, req.user.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Declaração de direitos não encontrada' });
    await audit(req.user.id, 'RIGHT_DELETED', 'RIGHTS', req.params.rightId, { releaseId: req.params.id });
    res.json({ ok: true });
});
app.post('/api/releases/:id/submit-approval', auth, artistOnly, async (req, res) => {
    const release = (await pool.query(`select r.*,a.id artist_id from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    if (release.preflight_status !== 'PASSED')
        return res.status(400).json({ error: 'O lançamento precisa passar no preflight técnico antes da aprovação.' });
    const paid = (await pool.query(`select id from payment_transactions where release_id=$1 and service_type='DISTRIBUTION' and status='PAID' order by paid_at desc limit 1`, [release.id])).rows[0];
    if (!paid)
        return res.status(402).json({ error: 'O pagamento deste lançamento ainda não foi confirmado. O lançamento permanece em rascunho até o pagamento ser confirmado.' });
    const v2 = (await pool.query(`select tr.id,tr.right_category,tr.status,sum(rs.percentage) total,count(*) split_count from track_rights tr join tracks t on t.id=tr.track_id left join rights_splits rs on rs.track_right_id=tr.id where t.primary_release_id=$1 group by tr.id,tr.right_category,tr.status`, [release.id])).rows;
    if (v2.length) {
        const invalid = v2.find((r) => Number(r.total) !== 100 || !['ACCEPTED', 'LOCKED'].includes(String(r.status)));
        if (invalid)
            return res.status(400).json({ error: `Os direitos de ${invalid.right_category} precisam totalizar 100% e estar confirmados. Total: ${Number(invalid.total)}%, estado: ${invalid.status}.` });
    }
    else {
        const rights = (await pool.query(`select right_type,territory,coalesce(track_id,'00000000-0000-0000-0000-000000000000') track_key,sum(percentage) total from rights_declarations where release_id=$1 and status='PENDING' group by right_type,territory,track_id`, [release.id])).rows;
        if (!rights.length)
            return res.status(400).json({ error: 'Declare pelo menos um titular de direitos antes de submeter.' });
        const invalid = rights.find((r) => Number(r.total) !== 100);
        if (invalid)
            return res.status(400).json({ error: `Os direitos de ${invalid.right_type} (${invalid.territory}) devem totalizar 100%. Atualmente: ${Number(invalid.total)}%.` });
    }
    await pool.query(`update releases set status='PENDING_APPROVAL',review_reason=null where id=$1`, [release.id]);
    await audit(req.user.id, 'RELEASE_SUBMITTED', 'RELEASE', release.id, { status: 'PENDING_APPROVAL' });
    res.json({ ok: true, status: 'PENDING_APPROVAL' });
});
app.get('/api/admin/releases/pending', auth, requireAdminPermission('RELEASES'), async (req, res) => {
    const q = await pool.query(`select r.id,r.title,r.type,r.status,r.preflight_status,r.submitted_at,r.cover_url,a.stage_name from releases r join artists a on a.id=r.primary_artist_id where r.status='PENDING_APPROVAL' order by r.submitted_at asc nulls last`);
    res.json({ releases: q.rows });
});
app.get('/api/admin/releases/:id', auth, requireAdminPermission('RELEASES'), async (req, res) => {
    const release = (await pool.query(`select r.*,a.stage_name from releases r join artists a on a.id=r.primary_artist_id where r.id=$1`, [req.params.id])).rows[0];
    if (!release)
        return res.status(404).json({ error: 'Lançamento não encontrado' });
    const tracks = (await pool.query(`select t.*,tf.storage_key from tracks t left join track_files tf on tf.track_id=t.id and tf.file_type='AUDIO' where t.primary_release_id=$1`, [release.id])).rows;
    const rights = (await pool.query(`select * from rights_declarations where release_id=$1 order by created_at`, [release.id])).rows;
    res.json({ release, tracks, rights });
});
app.post('/api/admin/releases/:id/decision', auth, requireAdminPermission('RELEASES'), async (req, res) => {
    const { decision, reason } = req.body || {};
    if (!['APPROVED', 'REJECTED'].includes(decision))
        return res.status(400).json({ error: 'Decisão inválida' });
    if (decision === 'REJECTED' && !String(reason || '').trim())
        return res.status(400).json({ error: 'Informe o motivo da rejeição' });
    const status = decision === 'APPROVED' ? 'APPROVED' : 'REJECTED';
    const client = await pool.connect();
    try {
        await client.query('begin');
        const r = (await client.query(`update releases set status=$1,review_reason=$2,reviewed_at=now(),reviewed_by=$3 where id=$4 and status='PENDING_APPROVAL' returning id`, [status, reason || null, req.user.id, req.params.id])).rows[0];
        if (!r) {
            await client.query('rollback');
            return res.status(404).json({ error: 'Lançamento não está pendente de aprovação' });
        }
        await client.query(`update rights_declarations set status=$1,updated_at=now() where release_id=$2 and status='PENDING'`, [decision === 'APPROVED' ? 'APPROVED' : 'REJECTED', r.id]);
        await client.query('commit');
        if (decision === 'APPROVED') {
            try {
                const paid = (await pool.query(`select metadata from payment_transactions where release_id=$1 and service_type='DISTRIBUTION' and status='PAID' order by paid_at desc limit 1`, [r.id])).rows[0];
                const selected = [...new Set(((paid?.metadata?.platformCodes || []).map((x) => String(x).toUpperCase())).filter(Boolean))];
                if (selected.length) {
                    const exists = (await pool.query(`select id from distribution_orders where release_id=$1 order by created_at desc limit 1`, [r.id])).rows[0];
                    if (!exists) {
                        const rel = (await pool.query(`select r.id,r.type,a.id artist_id from releases r join artists a on a.id=r.primary_artist_id where r.id=$1`, [r.id])).rows[0];
                        const prodCode = RELEASE_PAYMENT_PRODUCT[String(rel.type)];
                        const prod = (await pool.query(`select code,amount,currency from payment_products where code=$1 and service_type='DISTRIBUTION' and active=true`, [prodCode])).rows[0];
                        const plats = (await pool.query(`select id,code,name,requires_isrc from distribution_platforms where code=any($1::text[]) and active=true`, [selected])).rows;
                        if (rel && prod && plats.length === selected.length) {
                            const od = (await pool.query(`insert into distribution_orders(release_id,artist_id,product_code,amount,currency,status) values($1,$2,$3,$4,$5,'READY') returning id`, [r.id, rel.artist_id, prod.code, prod.amount, prod.currency])).rows[0];
                            let mappingRequired = false;
                            for (const p of plats) {
                                let dStatus = 'READY';
                                if (p.code === 'BABULO_PLAY') {
                                    dStatus = 'PUBLISHED';
                                }
                                else {
                                    const profile = (await pool.query(`select profile_mode,mapping_status from artist_platform_profiles where artist_id=$1 and platform_id=$2 limit 1`, [rel.artist_id, p.id])).rows[0];
                                    const mapping = profile?.profile_mode === 'EXISTING' ? (profile.mapping_status || 'PENDING') : 'NOT_REQUIRED';
                                    if (profile?.profile_mode === 'EXISTING' && mapping !== 'VERIFIED') {
                                        dStatus = 'MAPPING_REQUIRED';
                                        mappingRequired = true;
                                    }
                                }
                                const d = (await pool.query(`insert into distribution_deliveries(order_id,platform_id,status,delivered_at,published_at) values($1,$2,$3,case when $3='PUBLISHED' then now() else null end,case when $3='PUBLISHED' then now() else null end) returning id`, [od.id, p.id, dStatus])).rows[0];
                                await pool.query(`insert into distribution_history(order_id,delivery_id,old_status,new_status,message,actor_user_id) values($1,$2,$3,$4,$5,$6)`, [od.id, d.id, 'READY', dStatus, p.code === 'BABULO_PLAY' ? 'Lançamento publicado na BaBuLo Play' : 'Destino preparado para distribuição', req.user.id]);
                            }
                            await pool.query(`update distribution_orders set status=$1,updated_at=now() where id=$2`, [mappingRequired ? 'MAPPING_REQUIRED' : 'READY', od.id]);
                            if (selected.includes('BABULO_PLAY')) {
                                await pool.query(`update tracks set status='PUBLISHED',updated_at=now() where primary_release_id=$1`, [r.id]);
                                await pool.query(`update releases set status='PUBLISHED',updated_at=now() where id=$1`, [r.id]);
                            }
                        }
                    }
                }
            }
            catch (distErr) {
                console.error('distribution order creation after approval failed', distErr);
            }
        }
        await audit(req.user.id, decision === 'APPROVED' ? 'RELEASE_APPROVED' : 'RELEASE_REJECTED', 'RELEASE', r.id, { reason: reason || null });
        res.json({ ok: true, status });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível guardar a decisão' });
    }
    finally {
        client.release();
    }
});
// ===== Reclamações de copyright =====
app.post('/api/copyright-complaints', async (req, res) => {
    const { releaseId, trackId, complainantName, complainantEmail, claimType = 'COPYRIGHT', description, evidenceUrl } = req.body || {};
    if (!complainantName || !complainantEmail || !description)
        return res.status(400).json({ error: 'Nome, email e descrição são obrigatórios' });
    const q = await pool.query(`insert into copyright_complaints(release_id,track_id,complainant_name,complainant_email,claim_type,description,evidence_url) values($1,$2,$3,$4,$5,$6,$7) returning id,status,created_at`, [releaseId || null, trackId || null, complainantName, complainantEmail, claimType, description, evidenceUrl || null]);
    await audit(undefined, 'COPYRIGHT_COMPLAINT_CREATED', 'COPYRIGHT_COMPLAINT', q.rows[0].id, { releaseId: releaseId || null, trackId: trackId || null });
    res.status(201).json({ complaint: q.rows[0] });
});
app.get('/api/admin/copyright-complaints', auth, requireAdminPermission('MODERATION'), async (_req, res) => {
    const q = await pool.query(`select c.*,r.title release_title,t.title track_title from copyright_complaints c left join releases r on r.id=c.release_id left join tracks t on t.id=c.track_id order by c.created_at desc`);
    res.json({ complaints: q.rows });
});
app.post('/api/admin/copyright-complaints/:id/decision', auth, requireAdminPermission('MODERATION'), async (req, res) => {
    const { decision, reason } = req.body || {};
    if (!['SUSPEND', 'REJECT', 'RESOLVE', 'REACTIVATE', 'REMOVE'].includes(decision))
        return res.status(400).json({ error: 'Decisão de reclamação inválida' });
    if (!String(reason || '').trim())
        return res.status(400).json({ error: 'Informe o motivo da decisão' });
    const status = ['SUSPEND', 'REMOVE'].includes(decision) ? 'ACTION_TAKEN' : 'RESOLVED';
    const client = await pool.connect();
    try {
        await client.query('begin');
        const c = (await client.query(`update copyright_complaints set status=$1,decision_reason=$2,reviewed_by=$3,reviewed_at=now(),updated_at=now() where id=$4 returning *`, [status, reason, req.user.id, req.params.id])).rows[0];
        if (!c) {
            await client.query('rollback');
            return res.status(404).json({ error: 'Reclamação não encontrada' });
        }
        if (c.release_id && ['SUSPEND', 'REMOVE', 'REACTIVATE'].includes(decision)) {
            const newReleaseStatus = decision === 'REACTIVATE' ? 'APPROVED' : decision === 'SUSPEND' ? 'SUSPENDED' : 'REMOVED';
            await client.query(`update releases set status=$1 where id=$2`, [newReleaseStatus, c.release_id]);
        }
        await client.query('commit');
        await audit(req.user.id, 'COPYRIGHT_DECISION', 'COPYRIGHT_COMPLAINT', c.id, { decision, reason });
        res.json({ ok: true, status });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível guardar a decisão' });
    }
    finally {
        client.release();
    }
});
// ===== V10.4.2: Gestão de utilizadores, artistas e equipa =====
const ACCOUNT_STATUSES = ['ACTIVE', 'SUSPENDED', 'BLOCKED'];
const VERIFICATION_STATUSES = ['UNVERIFIED', 'PENDING', 'VERIFIED', 'REJECTED'];
app.get('/api/admin/users', auth, requireAnyAdminPermission(['USERS', 'ARTISTS', 'TEAM']), async (req, res) => {
    const qtext = String(req.query.q || '').trim();
    const role = String(req.query.role || '').trim().toUpperCase();
    const status = String(req.query.status || '').trim().toUpperCase();
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 200);
    const params = [];
    const where = [];
    if (qtext) {
        params.push(`%${qtext}%`);
        where.push(`(coalesce(u.email,'') ilike $${params.length} or coalesce(u.phone,'') ilike $${params.length} or coalesce(a.stage_name,'') ilike $${params.length})`);
    }
    if (['LISTENER', 'ARTIST', 'ADMIN', 'OWNER'].includes(role)) {
        params.push(role);
        where.push(`u.role=$${params.length}`);
    }
    if (ACCOUNT_STATUSES.includes(status)) {
        params.push(status);
        where.push(`u.status=$${params.length}`);
    }
    params.push(limit);
    const sql = `select u.id,u.phone,u.role,u.status,u.email_verified,u.phone_verified,u.admin_title,u.admin_permissions,u.full_name,u.birth_date,u.gender,u.height_cm,u.education,u.address,u.marital_status,u.profile_photo_url,u.created_at,u.updated_at,
    a.id artist_id,a.stage_name,a.country,a.city,a.photo_url,a.verification_status,a.status artist_status,
    (select count(*)::int from releases r where r.primary_artist_id=a.id) release_count,
    (select count(*)::int from stream_events se join tracks t on t.id=se.track_id where t.primary_release_id in (select r2.id from releases r2 where r2.primary_artist_id=a.id) and se.is_valid=true) valid_streams
    from users u left join artists a on a.user_id=u.id ${where.length ? 'where ' + where.join(' and ') : ''}
    order by case when u.role='OWNER' then 0 when u.role='ADMIN' then 1 when u.role='ARTIST' then 2 else 3 end,u.created_at desc limit $${params.length}`;
    const rows = (await pool.query(sql, params)).rows;
    res.json({ users: rows });
});
app.get('/api/admin/users/:id', auth, requireAnyAdminPermission(['USERS', 'ARTISTS', 'TEAM']), async (req, res) => {
    const user = (await pool.query(`select id,phone,role,status,email_verified,phone_verified,mfa_enabled,full_name,birth_date,gender,height_cm,education,address,marital_status,profile_photo_url,admin_title,admin_permissions,created_at,updated_at from users where id=$1`, [req.params.id])).rows[0];
    if (!user)
        return res.status(404).json({ error: 'Utilizador não encontrado' });
    const artist = (await pool.query(`select id,stage_name,legal_name,bio,country,city,photo_url,verification_status,status,created_at from artists where user_id=$1`, [req.params.id])).rows[0] || null;
    const releases = artist ? (await pool.query(`select id,title,type,status,preflight_status,submitted_at,reviewed_at,review_reason,created_at from releases where primary_artist_id=$1 order by created_at desc limit 100`, [artist.id])).rows : [];
    const withdrawals = artist ? (await pool.query(`select id,amount,currency,method,status,rejection_reason,created_at,reviewed_at from withdrawals where artist_id=$1 order by created_at desc limit 50`, [artist.id])).rows : [];
    const streamStats = artist ? (await pool.query(`select count(*) filter(where se.is_valid=true)::int valid_streams,count(distinct se.listener_key) filter(where se.is_valid=true)::int unique_listeners from stream_events se join tracks t on t.id=se.track_id join releases r on r.id=t.primary_release_id where r.primary_artist_id=$1`, [artist.id])).rows[0] : null;
    const listenerStats = !artist ? (await pool.query(`select count(*) filter(where se.is_valid=true)::int valid_streams,count(distinct se.listener_key) filter(where se.is_valid=true)::int unique_listeners from stream_events se where se.user_id=$1`, [req.params.id])).rows[0] : null;
    const sessions = (await pool.query(`select id,created_at,last_activity_at,revoked_at from auth_sessions where user_id=$1 order by created_at desc limit 20`, [req.params.id])).rows;
    const logs = (await pool.query(`select al.id,al.action,al.entity_type,al.entity_id,al.details,al.created_at,u.role actor_role,u.full_name actor_name from audit_logs al left join users u on u.id=al.actor_user_id where al.entity_id=$1 or al.actor_user_id=$1 order by al.created_at desc limit 50`, [req.params.id])).rows;
    res.json({ user, artist, releases, withdrawals, streamStats: streamStats || listenerStats || { valid_streams: 0, unique_listeners: 0 }, sessions, logs });
});
app.post('/api/admin/users/:id/status', auth, requireAnyAdminPermission(['USERS', 'ARTISTS', 'TEAM']), async (req, res) => {
    const status = String(req.body?.status || '').toUpperCase();
    if (!ACCOUNT_STATUSES.includes(status))
        return res.status(400).json({ error: 'Estado de conta inválido' });
    if (req.params.id === req.user.id)
        return res.status(400).json({ error: 'Não podes alterar o estado da tua própria conta.' });
    const target = (await pool.query(`select id,role,status,full_name,email from users where id=$1`, [req.params.id])).rows[0];
    if (!target)
        return res.status(404).json({ error: 'Utilizador não encontrado' });
    if (target.role === 'OWNER')
        return res.status(403).json({ error: 'A conta OWNER é protegida.' });
    if (req.user.role === 'OWNER') {
        const q = await pool.query(`update users set status=$1,updated_at=now() where id=$2 returning id,email,phone,role,status`, [status, target.id]);
        await audit(req.user.id, `USER_STATUS_${status}`, 'USER', target.id, { from: target.status, to: status });
        res.json({ ok: true, user: q.rows[0], mode: 'EXECUTED' });
        return;
    }
    if (target.role === 'ADMIN')
        return res.status(403).json({ error: 'O Gestor de Contas não pode gerir contas ADMIN.' });
    const perm = target.role === 'ARTIST' ? 'ARTISTS' : 'USERS';
    const rowPerm = (await pool.query(`select admin_permissions from users where id=$1 and role='ADMIN'`, [req.user.id])).rows[0];
    if (!Array.isArray(rowPerm?.admin_permissions) || !rowPerm.admin_permissions.includes(perm))
        return res.status(403).json({ error: 'Não tens permissão para gerir este tipo de conta.' });
    const pending = (await pool.query(`select id from account_action_requests where target_user_id=$1 and action_type='STATUS_CHANGE' and requested_status=$2 and status='PENDING' limit 1`, [target.id, status])).rows[0];
    if (pending)
        return res.status(409).json({ error: 'Já existe um pedido pendente para esta alteração.' });
    const q = await pool.query(`insert into account_action_requests(target_user_id,requested_by,action_type,requested_status,reason,status) values($1,$2,'STATUS_CHANGE',$3,$4,'PENDING') returning *`, [target.id, req.user.id, status, String(req.body?.reason || '').trim().slice(0, 1000) || null]);
    await pool.query(`insert into admin_notifications(admin_user_id,type,title,message,reference_id) values($1,'ACCOUNT_ACTION_REQUESTED','Pedido de conta enviado', $2,$3)`, [req.user.id, `O pedido para alterar ${target.full_name || target.email || 'a conta'} para ${status} foi enviado ao Owner.`, q.rows[0].id]);
    await audit(req.user.id, 'ACCOUNT_STATUS_CHANGE_REQUESTED', 'USER', target.id, { to: status, permission: perm, requestId: q.rows[0].id });
    res.status(202).json({ ok: true, pending: true, request: q.rows[0], message: 'Pedido enviado ao Owner para aprovação.' });
});
app.post('/api/admin/artists/:id/verification', auth, requireAdminPermission('ARTISTS'), async (req, res) => {
    const verificationStatus = String(req.body?.verificationStatus || '').toUpperCase();
    if (!VERIFICATION_STATUSES.includes(verificationStatus))
        return res.status(400).json({ error: 'Estado de verificação inválido' });
    const artist = (await pool.query(`select id,user_id,stage_name,verification_status from artists where id=$1`, [req.params.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Artista não encontrado' });
    if (req.user.role === 'OWNER') {
        const q = await pool.query(`update artists set verification_status=$1 where id=$2 returning id,stage_name,verification_status`, [verificationStatus, artist.id]);
        await audit(req.user.id, 'ARTIST_VERIFICATION_UPDATED', 'ARTIST', artist.id, { from: artist.verification_status, to: verificationStatus });
        res.json({ ok: true, artist: q.rows[0], mode: 'EXECUTED' });
        return;
    }
    const pending = (await pool.query(`select id from account_action_requests where target_artist_id=$1 and action_type='ARTIST_VERIFICATION' and requested_status=$2 and status='PENDING' limit 1`, [artist.id, verificationStatus])).rows[0];
    if (pending)
        return res.status(409).json({ error: 'Já existe um pedido pendente para esta verificação.' });
    const q = await pool.query(`insert into account_action_requests(target_artist_id,target_user_id,requested_by,action_type,requested_status,reason,status) values($1,$2,$3,'ARTIST_VERIFICATION',$4,$5,'PENDING') returning *`, [artist.id, artist.user_id, req.user.id, verificationStatus, String(req.body?.reason || '').trim().slice(0, 1000) || null]);
    await pool.query(`insert into admin_notifications(admin_user_id,type,title,message,reference_id) values($1,'ACCOUNT_ACTION_REQUESTED','Verificação de artista enviada',$2,$3)`, [req.user.id, `O pedido de verificação de ${artist.stage_name || 'artista'} foi enviado ao Owner.`, q.rows[0].id]);
    await audit(req.user.id, 'ARTIST_VERIFICATION_REQUESTED', 'ARTIST', artist.id, { to: verificationStatus, requestId: q.rows[0].id });
    res.status(202).json({ ok: true, pending: true, request: q.rows[0], message: 'Pedido de verificação enviado ao Owner.' });
});
app.get('/api/owner/account-action-requests', auth, ownerOnly, async (_req, res) => {
    const q = await pool.query(`select r.*,tu.full_name target_name,tu.email target_email,a.stage_name target_stage_name,ru.full_name requester_name,ru.admin_title requester_title from account_action_requests r left join users tu on tu.id=r.target_user_id left join artists a on a.id=r.target_artist_id left join users ru on ru.id=r.requested_by where r.status='PENDING' order by r.created_at asc`);
    res.json({ requests: q.rows });
});
app.post('/api/owner/account-action-requests/:id/decision', auth, ownerOnly, async (req, res) => {
    const decision = String(req.body?.decision || '').toUpperCase(), reason = String(req.body?.reason || '').trim().slice(0, 1000) || null;
    if (!['APPROVED', 'REJECTED'].includes(decision))
        return res.status(400).json({ error: 'Decisão inválida.' });
    if (decision === 'REJECTED' && !reason)
        return res.status(400).json({ error: 'Informe o motivo da rejeição.' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        const r = (await client.query(`select * from account_action_requests where id=$1 and status='PENDING' for update`, [req.params.id])).rows[0];
        if (!r) {
            await client.query('rollback');
            return res.status(404).json({ error: 'Pedido pendente não encontrado.' });
        }
        if (decision === 'APPROVED') {
            if (r.action_type === 'STATUS_CHANGE')
                await client.query(`update users set status=$1,updated_at=now() where id=$2 and role<>'OWNER'`, [r.requested_status, r.target_user_id]);
            if (r.action_type === 'ARTIST_VERIFICATION')
                await client.query(`update artists set verification_status=$1 where id=$2`, [r.requested_status, r.target_artist_id]);
        }
        const u = (await client.query(`update account_action_requests set status=$1,reviewed_by=$2,reviewed_at=now(),review_reason=$3,updated_at=now() where id=$4 returning *`, [decision, req.user.id, reason, r.id])).rows[0];
        await client.query(`insert into admin_notifications(admin_user_id,type,title,message,reference_id) values($1,$2,$3,$4,$5)`, [r.requested_by, decision === 'APPROVED' ? 'ACCOUNT_ACTION_APPROVED' : 'ACCOUNT_ACTION_REJECTED', decision === 'APPROVED' ? 'Pedido de conta aprovado' : 'Pedido de conta rejeitado', decision === 'APPROVED' ? 'O Owner aprovou o pedido de gestão de conta.' : `O Owner rejeitou o pedido de gestão de conta.${reason ? ' Motivo: ' + reason : ''}`, r.id]);
        await client.query('commit');
        await audit(req.user.id, `ACCOUNT_ACTION_${decision}`, 'ACCOUNT_ACTION_REQUEST', r.id, { actionType: r.action_type, targetUserId: r.target_user_id, targetArtistId: r.target_artist_id, reason });
        res.json({ ok: true, request: u });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível guardar a decisão.' });
    }
    finally {
        client.release();
    }
});
app.delete('/api/owner/admins/:id', auth, async (req, res) => {
    if (req.user?.role !== 'OWNER')
        return res.status(403).json({ error: 'Apenas o OWNER pode apagar contas ADMIN.' });
    const target = (await pool.query(`select id,email,role,status,admin_title from users where id=$1`, [req.params.id])).rows[0];
    if (!target)
        return res.status(404).json({ error: 'ADMIN não encontrado' });
    if (target.role !== 'ADMIN')
        return res.status(400).json({ error: 'Só é possível apagar contas ADMIN por esta operação.' });
    if (target.id === req.user.id)
        return res.status(400).json({ error: 'Não podes apagar a tua própria conta.' });
    await audit(req.user.id, 'ADMIN_DELETED', 'USER', target.id, { email: target.email, adminTitle: target.admin_title, status: target.status });
    await pool.query("delete from users where id=$1 and role='ADMIN'", [target.id]);
    res.json({ ok: true, message: 'Conta ADMIN apagada com sucesso.' });
});
app.patch('/api/owner/admins/:id', auth, async (req, res) => {
    if (req.user?.role !== 'OWNER')
        return res.status(403).json({ error: 'Apenas o OWNER pode alterar permissões de ADMIN.' });
    const target = (await pool.query(`select id,role,admin_title,admin_permissions from users where id=$1`, [req.params.id])).rows[0];
    if (!target)
        return res.status(404).json({ error: 'ADMIN não encontrado' });
    if (target.role !== 'ADMIN')
        return res.status(400).json({ error: 'Só é possível alterar permissões de contas ADMIN.' });
    const permissions = Array.isArray(req.body?.permissions) ? req.body.permissions.filter((p) => ADMIN_PERMISSIONS.includes(String(p))) : [];
    if (!permissions.length)
        return res.status(400).json({ error: 'Selecione pelo menos uma permissão.' });
    const q = await pool.query(`update users set admin_permissions=$1::jsonb,updated_at=now() where id=$2 and role='ADMIN' returning id,phone,role,status,email_verified,phone_verified,mfa_enabled,full_name,birth_date,gender,height_cm,education,address,marital_status,profile_photo_url,admin_title,admin_permissions,created_at,updated_at`, [JSON.stringify(permissions), target.id]);
    await pool.query(`update auth_sessions set revoked_at=now() where user_id=$1 and revoked_at is null`, [target.id]);
    await audit(req.user.id, 'ADMIN_PERMISSIONS_UPDATED', 'USER', target.id, { fromPermissions: target.admin_permissions, toPermissions: permissions });
    res.json({ ok: true, user: q.rows[0], message: 'Permissões atualizadas. O ADMIN deverá iniciar uma nova sessão.' });
});
app.patch('/api/admin/me/profile', auth, async (req, res) => {
    if (req.user?.role !== 'ADMIN')
        return res.status(403).json({ error: 'Apenas ADMIN pode atualizar o próprio perfil por esta rota.' });
    const fullName = String(req.body?.fullName || '').trim().slice(0, 160) || null;
    const phone = String(req.body?.phone || '').trim().slice(0, 40) || null;
    const birthDate = String(req.body?.birthDate || '').trim() || null;
    const gender = String(req.body?.gender || '').trim().slice(0, 40) || null;
    const heightCm = req.body?.heightCm === '' || req.body?.heightCm == null ? null : Number(req.body.heightCm);
    const education = String(req.body?.education || '').trim().slice(0, 240) || null;
    const address = String(req.body?.address || '').trim().slice(0, 500) || null;
    const maritalStatus = String(req.body?.maritalStatus || '').trim().slice(0, 60) || null;
    const profilePhotoUrl = String(req.body?.profilePhotoUrl || '').trim().slice(0, 1000) || null;
    if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate))
        return res.status(400).json({ error: 'Data de nascimento inválida.' });
    if (heightCm !== null && (!Number.isFinite(heightCm) || heightCm < 110 || heightCm > 220))
        return res.status(400).json({ error: 'Altura inválida. Deve estar entre 1,10 m e 2,20 m.' });
    try {
        const q = await pool.query(`update users set full_name=$1,phone=$2,birth_date=$3,gender=$4,height_cm=$5,education=$6,address=$7,marital_status=$8,profile_photo_url=$9,updated_at=now() where id=$10 and role='ADMIN' returning id,phone,role,status,email_verified,phone_verified,mfa_enabled,full_name,birth_date,gender,height_cm,education,address,marital_status,profile_photo_url,admin_title,admin_permissions,created_at,updated_at`, [fullName, phone, birthDate, gender, heightCm, education, address, maritalStatus, profilePhotoUrl, req.user.id]);
        if (!q.rows[0])
            return res.status(404).json({ error: 'ADMIN não encontrado' });
        await audit(req.user.id, 'ADMIN_PROFILE_UPDATED', 'USER', req.user.id, { phoneChanged: Boolean(phone), profileFields: ['full_name', 'phone', 'birth_date', 'gender', 'height_cm', 'education', 'address', 'marital_status', 'profile_photo_url'] });
        res.json({ ok: true, user: q.rows[0] });
    }
    catch (e) {
        res.status(e.code === '23505' ? 409 : 500).json({ error: e.code === '23505' ? 'Este telefone já está registado.' : 'Não foi possível atualizar o perfil.' });
    }
});
app.post('/api/owner/admins', auth, async (req, res) => {
    if (req.user?.role !== 'OWNER')
        return res.status(403).json({ error: 'Apenas o OWNER pode criar contas ADMIN.' });
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const adminTitle = String(req.body?.adminTitle || 'Administrador').trim().slice(0, 100) || 'Administrador';
    const fullName = String(req.body?.fullName || '').trim().slice(0, 160) || null;
    const phone = String(req.body?.phone || '').trim().slice(0, 40) || null;
    const birthDate = String(req.body?.birthDate || '').trim() || null;
    if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate))
        return res.status(400).json({ error: 'Data de nascimento inválida.' });
    const permissions = Array.isArray(req.body?.permissions) ? req.body.permissions.filter((p) => ADMIN_PERMISSIONS.includes(String(p))) : [];
    if (!/^\S+@\S+\.\S+$/.test(email))
        return res.status(400).json({ error: 'Informe um email válido.' });
    if (password.length < 12)
        return res.status(400).json({ error: 'A palavra-passe do ADMIN deve ter pelo menos 12 caracteres.' });
    if (!permissions.length)
        return res.status(400).json({ error: 'Selecione pelo menos uma função para o ADMIN.' });
    const duplicate = (await pool.query(`select id from users where lower(email)=lower($1) limit 1`, [email])).rows[0];
    if (duplicate)
        return res.status(409).json({ error: 'Este email já está registado.' });
    const q = await pool.query(`insert into users(email,phone,password_hash,role,status,email_verified,full_name,birth_date,admin_title,admin_permissions) values($1,$2,$3,'ADMIN','ACTIVE',true,$4,$5,$6,$7::jsonb) returning id,email,phone,role,status,full_name,birth_date,admin_title,admin_permissions,created_at`, [email, phone, hashPassword(password), fullName, birthDate, adminTitle, JSON.stringify(permissions)]);
    const raw = randomToken();
    await pool.query(`insert into auth_email_tokens(id,user_id,token_hash,type,expires_at) values($1,$2,$3,'VERIFY_EMAIL',now()+interval '24 hours')`, [node_crypto_1.default.randomUUID(), q.rows[0].id, hashToken(raw)]);
    await sendEmail(email, 'Ativação da conta ADMIN — BaBuLo Play', `A tua conta de administrador foi criada. Confirma o teu email neste link (válido por 24 horas): ${publicWebUrl('/', raw).replace('?token=', '?verify=')}`);
    await audit(req.user.id, 'ADMIN_CREATED', 'USER', q.rows[0].id, { email, adminTitle, permissions });
    res.status(201).json({ ok: true, user: q.rows[0], requiresEmailVerification: true });
});
app.get('/api/admin/audit-logs', auth, requireAdminPermission('SECURITY'), async (_req, res) => {
    const q = await pool.query(`select al.*,u.role actor_role,u.full_name actor_name from audit_logs al left join users u on u.id=al.actor_user_id order by al.created_at desc limit 200`);
    res.json({ logs: q.rows });
});
// ===== Streaming events + Royalty Engine =====
function firstHeader(req, names) {
    for (const name of names) {
        const value = req.headers[name.toLowerCase()];
        if (typeof value === 'string' && value.trim())
            return value.split(',')[0].trim();
    }
    return null;
}
function safeGeo(value) {
    if (!value)
        return null;
    try {
        value = decodeURIComponent(value);
    }
    catch { }
    return value.replace(/[\x00-\x1f<>]/g, '').trim().slice(0, 120) || null;
}
function listenerKey(userId, sessionId) {
    const raw = userId ? `user:${userId}` : (sessionId ? `session:${sessionId}` : `anon:${node_crypto_1.default.randomUUID()}`);
    return node_crypto_1.default.createHash('sha256').update(raw + '|' + JWT_SECRET).digest('hex');
}
app.post('/api/streams/events', async (req, res) => {
    const { trackId, eventType = 'PLAY_30S', playedSeconds = 0, sessionId } = req.body || {};
    if (!trackId)
        return res.status(400).json({ error: 'trackId é obrigatório' });
    const track = (await pool.query('select id from tracks where id=$1 and status=\'PUBLISHED\'', [trackId])).rows[0];
    if (!track)
        return res.status(404).json({ error: 'Faixa publicada não encontrada' });
    const validEvents = ['PLAY_30S', 'COMPLETED'];
    const isValid = validEvents.includes(String(eventType)) && Number(playedSeconds) >= 30;
    const userIdHeader = req.headers['x-user-id'] || null;
    const country = safeGeo(firstHeader(req, ['cf-ipcountry', 'x-country', 'x-geo-country']));
    const city = safeGeo(firstHeader(req, ['cf-ipcity', 'x-city', 'x-geo-city']));
    const key = listenerKey(userIdHeader, sessionId || null);
    const q = await pool.query(`insert into stream_events(user_id,track_id,event_type,played_seconds,session_id,is_valid,listener_country,listener_city,listener_key) values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id,event_type,is_valid,occurred_at,listener_country,listener_city`, [userIdHeader, trackId, String(eventType), Number(playedSeconds) || 0, sessionId || null, isValid, country, city, key]);
    res.status(201).json({ event: q.rows[0] });
});
function dateRange(req) {
    const now = new Date();
    const toRaw = typeof req.query.to === 'string' ? req.query.to : '';
    const fromRaw = typeof req.query.from === 'string' ? req.query.from : '';
    const to = toRaw ? new Date(`${toRaw}T23:59:59.999Z`) : now;
    const from = fromRaw ? new Date(`${fromRaw}T00:00:00Z`) : new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to)
        return null;
    return { from, to };
}
async function streamAnalytics(artistId, from, to) {
    const where = artistId ? `and r.primary_artist_id=$3` : '';
    const params = [from, to];
    if (artistId)
        params.push(artistId);
    const totals = (await pool.query(`select count(*) filter(where se.is_valid) valid_streams,count(distinct se.listener_key) filter(where se.is_valid) unique_listeners,count(distinct se.listener_key) filter(where se.is_valid and se.occurred_at >= $1) listeners_in_period from stream_events se join tracks t on t.id=se.track_id join releases r on r.id=t.primary_release_id where se.occurred_at between $1 and $2 ${where}`, params)).rows[0] || {};
    const countries = (await pool.query(`select coalesce(nullif(se.listener_country,''),'Desconhecido') country,count(*)::int streams,count(distinct se.listener_key)::int unique_listeners from stream_events se join tracks t on t.id=se.track_id join releases r on r.id=t.primary_release_id where se.is_valid=true and se.occurred_at between $1 and $2 ${where} group by 1 order by streams desc limit 20`, params)).rows;
    const cities = (await pool.query(`select coalesce(nullif(se.listener_city,''),'Desconhecida') city,coalesce(nullif(se.listener_country,''),'--') country,count(*)::int streams,count(distinct se.listener_key)::int unique_listeners from stream_events se join tracks t on t.id=se.track_id join releases r on r.id=t.primary_release_id where se.is_valid=true and se.occurred_at between $1 and $2 ${where} group by 1,2 order by streams desc limit 30`, params)).rows;
    const tracks = (await pool.query(`select t.id,t.title,count(*)::int streams,count(distinct se.listener_key)::int unique_listeners from stream_events se join tracks t on t.id=se.track_id join releases r on r.id=t.primary_release_id where se.is_valid=true and se.occurred_at between $1 and $2 ${where} group by t.id,t.title order by streams desc limit 20`, params)).rows;
    const daily = (await pool.query(`select to_char(se.occurred_at,'YYYY-MM-DD') as day_label,count(*) filter(where se.is_valid)::int streams,count(distinct se.listener_key) filter(where se.is_valid)::int unique_listeners from stream_events se join tracks t on t.id=se.track_id join releases r on r.id=t.primary_release_id where se.occurred_at between $1 and $2 ${where} group by 1 order by 1`, params)).rows;
    const hours = (await pool.query(`select extract(hour from se.occurred_at)::int as hour_value,count(*)::int streams from stream_events se join tracks t on t.id=se.track_id join releases r on r.id=t.primary_release_id where se.is_valid=true and se.occurred_at between $1 and $2 ${where} group by 1 order by streams desc`, params)).rows;
    return { from, to, totals: { validStreams: Number(totals.valid_streams || 0), uniqueListeners: Number(totals.unique_listeners || 0) }, countries, cities, tracks, daily, peakHours: hours };
}
app.get('/api/artists/me/analytics', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id,stage_name from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    const range = dateRange(req);
    if (!range)
        return res.status(400).json({ error: 'Período inválido' });
    res.json({ artist, analytics: await streamAnalytics(artist.id, range.from, range.to) });
});
app.get('/api/owner/dashboard', auth, adminOnly, async (req, res) => {
    if (req.user?.role !== 'OWNER')
        return res.status(403).json({ error: 'Apenas o OWNER pode consultar o painel principal.' });
    try {
        const counts = (await pool.query(`select
      count(*)::int as total_users,
      count(*) filter(where role='ARTIST')::int as total_artists,
      count(*) filter(where role='LISTENER')::int as total_listeners,
      count(*) filter(where role='ADMIN')::int as total_admins
      from users`)).rows[0] || {};
        const recent = (await pool.query(`select r.id,r.title,r.type,r.status,r.cover_url,r.release_date,r.created_at,a.stage_name
      from releases r join artists a on a.id=r.primary_artist_id
      order by r.created_at desc limit 6`)).rows;
        const topArtists = (await pool.query(`select a.id,a.stage_name,count(se.id)::int streams
      from artists a
      left join releases r on r.primary_artist_id=a.id
      left join tracks t on t.primary_release_id=r.id
      left join stream_events se on se.track_id=t.id and se.is_valid=true
      group by a.id,a.stage_name order by streams desc,a.stage_name asc limit 5`)).rows;
        const pending = (await pool.query(`select count(*)::int as count from releases where status='PENDING_APPROVAL'`)).rows[0] || {};
        res.json({ counts: { totalUsers: Number(counts.total_users || 0), totalArtists: Number(counts.total_artists || 0), totalListeners: Number(counts.total_listeners || 0), totalAdmins: Number(counts.total_admins || 0) }, recent, recentPending: Number(pending.count || 0), topArtists });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível carregar o painel do OWNER' });
    }
});
app.get('/api/admin/analytics/streams', auth, requireAdminPermission('ANALYTICS'), async (req, res) => {
    const range = dateRange(req);
    if (!range)
        return res.status(400).json({ error: 'Período inválido' });
    res.json({ analytics: await streamAnalytics(null, range.from, range.to) });
});
app.get('/api/artists/me/royalties', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id,stage_name from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    const entries = (await pool.query(`select re.id,re.valid_streams,re.stream_share,re.eligible_revenue,re.artist_share_percent,re.artist_amount,re.status,re.created_at,rp.period_start,rp.period_end,rp.currency,t.title track_title from royalty_entries re join royalty_periods rp on rp.id=re.period_id join tracks t on t.id=re.track_id where re.artist_id=$1 order by rp.period_start desc,re.created_at desc`, [artist.id])).rows;
    const balance = (await pool.query(`select coalesce(sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount else 0 end),0) balance from financial_ledger where artist_id=$1`, [artist.id])).rows[0];
    const withdrawals = (await pool.query(`select id,amount,currency,method,status,fee,net_amount,created_at from withdrawals where artist_id=$1 order by created_at desc`, [artist.id])).rows;
    res.json({ artist, balance: Number(balance.balance || 0), minimumWithdrawal: 10000, entries, withdrawals });
});
app.get('/api/artists/me/ledger', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    const q = await pool.query(`select id,entry_type,reference_type,reference_id,amount,currency,balance_after,description,created_at from financial_ledger where artist_id=$1 order by created_at desc limit 200`, [artist.id]);
    res.json({ ledger: q.rows });
});
app.post('/api/artists/me/withdrawals', auth, artistOnly, async (req, res) => {
    const { amount, method = 'BANK', destination } = req.body || {};
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 10000)
        return res.status(400).json({ error: 'O levantamento mínimo é de 10.000 Kz' });
    if (!destination)
        return res.status(400).json({ error: 'Informe o destino do levantamento' });
    if (!['BANK', 'MULTICAIXA_EXPRESS'].includes(method))
        return res.status(400).json({ error: 'Método de levantamento inválido' });
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        const bal = Number((await client.query(`select coalesce(sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount else 0 end),0) balance from financial_ledger where artist_id=$1`, [artist.id])).rows[0].balance || 0);
        if (value > bal) {
            await client.query('rollback');
            return res.status(400).json({ error: `Saldo insuficiente. Saldo disponível: ${bal.toFixed(2)} Kz.` });
        }
        const w = (await client.query(`insert into withdrawals(artist_id,amount,method,destination,net_amount) values($1,$2,$3,$4,$5) returning id,amount,currency,method,status,net_amount,created_at`, [artist.id, value, method, String(destination), value])).rows[0];
        const after = bal - value;
        await client.query(`insert into financial_ledger(artist_id,entry_type,reference_type,reference_id,amount,currency,balance_after,description) values($1,'DEBIT','WITHDRAWAL',$2,$3,'AOA',$4,'Levantamento solicitado pelo artista')`, [artist.id, w.id, value, after]);
        await client.query('commit');
        await audit(req.user.id, 'WITHDRAWAL_CREATED', 'WITHDRAWAL', w.id, { amount: value, method });
        res.status(201).json({ withdrawal: w, balance: after });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível solicitar o levantamento' });
    }
    finally {
        client.release();
    }
});
app.get('/api/admin/finance/summary', auth, requireAdminPermission('FINANCE'), async (_req, res) => {
    const q = await pool.query(`select
    (select count(*) from stream_events where is_valid=true)::int as valid_streams,
    coalesce((select sum(amount) from payment_transactions where status='PAID' and payment_method<>'WALLET'),0) as external_paid,
    coalesce((select sum(net_amount) from payment_transactions where status='PAID' and payment_method<>'WALLET'),0) as external_net,
    coalesce((select sum(amount) from payment_transactions where status='PENDING'),0) as pending_payments,
    coalesce((select sum(amount) from payment_transactions where status='REFUNDED'),0) as refunds,
    coalesce((select sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount else 0 end) from financial_ledger),0) as artist_royalty_balance,
    coalesce((select sum(w.amount) from withdrawals w where w.status='PAID'),0) as artist_payments_paid,
    coalesce((select sum(w.amount) from withdrawals w where w.status='PENDING'),0) as artist_payments_pending,
    coalesce((select sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount end) from owner_finance_ledger where account_code='ADVERTISING'),0) as advertising_balance,
    coalesce((select sum(amount) from owner_finance_transactions where transaction_type='AD_REVENUE' and status='PAID'),0) as advertising_revenue,
    coalesce((select sum(amount) from owner_finance_transactions where transaction_type='ARTIST_PAYOUT' and status in ('APPROVED','SENT_TO_BANK','PAID')),0) as owner_artist_payouts,
    coalesce((select sum(amount) from owner_finance_transactions where status='PENDING_APPROVAL'),0) as owner_pending_approvals`);
    const row = q.rows[0];
    const externalNet = Number(row.external_net || 0), royalty = Number(row.artist_royalty_balance || 0), advertising = Number(row.advertising_balance || 0);
    res.json({ currency: 'AOA', balances: {
            streamBalance: { validStreams: Number(row.valid_streams || 0) },
            artistPayments: { paid: Number(row.artist_payments_paid || 0), pending: Number(row.artist_payments_pending || 0) },
            artistRoyalties: royalty, pendingPayments: Number(row.pending_payments || 0), refunds: Number(row.refunds || 0), babuloRevenue: externalNet,
            advertisingRevenue: Number(row.advertising_revenue || 0), advertisingBalance: advertising, ownerArtistPayouts: Number(row.owner_artist_payouts || 0), ownerPendingApprovals: Number(row.owner_pending_approvals || 0),
            netAfterArtistPayments: externalNet - Number(row.artist_payments_paid || 0)
        }, updatedAt: new Date().toISOString() });
});
// ===== V10.4.13 ADMIN FINANCE — PAGAMENTOS A ARTISTAS =====
// O Gestor Financeiro cria e executa a ordem. O dinheiro só fica liberado
// depois de o Owner aprovar a ordem em /api/owner/finance/:id/decision.
app.get('/api/admin/finance/artist-payouts', auth, requireAdminPermission('FINANCE'), async (_req, res) => {
    try {
        const q = await pool.query(`select t.id,t.amount,t.currency,t.payment_method,t.status,t.destination,t.reference,t.description,t.created_at,t.approved_at,t.executed_at,t.rejection_reason,
      coalesce(a.stage_name,u.full_name,'Artista') recipient_name
      from owner_finance_transactions t
      left join artists a on a.id=t.recipient_artist_id
      left join users u on u.id=t.recipient_user_id
      where t.transaction_type='ARTIST_PAYOUT'
      order by t.created_at desc limit 200`);
        res.json({ payouts: q.rows });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível carregar os pagamentos a artistas' });
    }
});
app.post('/api/admin/finance/artist-payout', auth, requireAdminPermission('FINANCE'), async (req, res) => {
    const { artistId, amount, paymentMethod = 'BANK', destination, description = 'Pagamento de royalties ao artista' } = req.body || {};
    const value = Number(amount);
    if (!artistId || !Number.isFinite(value) || value <= 0)
        return res.status(400).json({ error: 'Informe artista e valor válidos' });
    if (!destination)
        return res.status(400).json({ error: 'Informe o destino bancário ou método de pagamento' });
    if (!['BANK', 'MULTICAIXA_EXPRESS'].includes(String(paymentMethod)))
        return res.status(400).json({ error: 'Método de pagamento inválido' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        const artist = (await client.query(`select a.id,a.stage_name,a.user_id,
      coalesce((select sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount end) from financial_ledger where artist_id=a.id),0) balance
      from artists a where a.id=$1 for update`, [artistId])).rows[0];
        if (!artist) {
            await client.query('rollback');
            return res.status(404).json({ error: 'Artista não encontrado' });
        }
        const bal = Number(artist.balance || 0);
        if (value > bal) {
            await client.query('rollback');
            return res.status(400).json({ error: `Saldo insuficiente do artista. Disponível: ${bal.toFixed(2)} Kz.` });
        }
        const reference = 'BP-ART-' + node_crypto_1.default.randomBytes(6).toString('hex').toUpperCase();
        const tx = (await client.query(`insert into owner_finance_transactions(transaction_type,status,amount,payment_method,recipient_user_id,recipient_artist_id,destination,reference,description,created_by)
      values('ARTIST_PAYOUT','PENDING_APPROVAL',$1,$2,$3,$4,$5,$6,$7,$8) returning *`, [value, String(paymentMethod), artist.user_id, artist.id, String(destination), reference, String(description), req.user.id])).rows[0];
        const after = bal - value;
        await client.query(`insert into financial_ledger(artist_id,entry_type,reference_type,reference_id,amount,currency,balance_after,description)
      values($1,'DEBIT','OWNER_PAYOUT',$2,$3,'AOA',$4,'Reserva para pagamento de royalties criada pelo Gestor Financeiro')`, [artist.id, tx.id, value, after]);
        await client.query('commit');
        await audit(req.user.id, 'ADMIN_ARTIST_PAYOUT_CREATED', 'OWNER_FINANCE', tx.id, { artistId, amount: value, reference });
        res.status(201).json({ transaction: tx, artistBalance: after, message: 'Ordem criada e enviada ao Owner para aprovação.' });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível criar o pagamento do artista' });
    }
    finally {
        client.release();
    }
});
app.post('/api/admin/finance/artist-payout/:id/execute', auth, requireAdminPermission('FINANCE'), async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('begin');
        const tx = (await client.query(`update owner_finance_transactions set status='SENT_TO_BANK',executed_at=now(),updated_at=now()
      where id=$1 and transaction_type='ARTIST_PAYOUT' and status='APPROVED' returning *`, [req.params.id])).rows[0];
        if (!tx) {
            await client.query('rollback');
            return res.status(404).json({ error: 'Pagamento não encontrado ou ainda não aprovado pelo Owner' });
        }
        await client.query(`insert into owner_finance_ledger(account_code,entry_type,amount,reference_type,reference_id,description,created_by)
      values('BANK','DEBIT',$1,'OWNER_FINANCE',$2,$3,$4)`, [tx.amount, tx.id, `Ordem bancária ${tx.reference} executada pelo Gestor Financeiro`, req.user.id]);
        await client.query('commit');
        await audit(req.user.id, 'ADMIN_ARTIST_PAYOUT_SENT_TO_BANK', 'OWNER_FINANCE', tx.id, { reference: tx.reference });
        res.json({ ok: true, transaction: tx, message: 'Pagamento liberado pelo Owner e registado para execução bancária. A transferência real depende da integração com o banco/gateway.' });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível executar o pagamento do artista' });
    }
    finally {
        client.release();
    }
});
app.post('/api/admin/finance/artist-payout/:id/mark-paid', auth, requireAdminPermission('FINANCE'), async (req, res) => {
    const q = await pool.query(`update owner_finance_transactions set status='PAID',updated_at=now()
    where id=$1 and transaction_type='ARTIST_PAYOUT' and status='SENT_TO_BANK' returning *`, [req.params.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Pagamento enviado ao banco não encontrado' });
    await audit(req.user.id, 'ADMIN_ARTIST_PAYOUT_MARKED_PAID', 'OWNER_FINANCE', req.params.id, { reference: q.rows[0].reference });
    res.json({ ok: true, transaction: q.rows[0] });
});
// ===== V10.4.7 ADMIN — CENTRO FINANCEIRO OPERACIONAL =====
app.get('/api/admin/finance/overview', auth, requireAdminPermission('FINANCE'), async (_req, res) => {
    try {
        const [artists, pendingPayments, pendingWithdrawals] = await Promise.all([
            pool.query(`select a.id,a.stage_name,u.full_name,u.phone,
        coalesce((select sum(case when fl.entry_type='CREDIT' then fl.amount when fl.entry_type='DEBIT' then -fl.amount end) from financial_ledger fl where fl.artist_id=a.id),0) balance,
        coalesce((select count(*) from stream_events se join tracks t on t.id=se.track_id join releases r on r.id=t.primary_release_id where r.primary_artist_id=a.id and se.is_valid=true),0) valid_streams
        from artists a left join users u on u.id=a.user_id order by balance desc,a.stage_name asc`),
            pool.query(`select p.id,p.reference,p.amount,p.currency,p.payment_method,p.status,p.created_at,p.release_id,r.title release_title,a.stage_name from payment_transactions p left join releases r on r.id=p.release_id left join artists a on a.id=r.primary_artist_id where p.service_type='DISTRIBUTION' and p.status='PENDING' order by p.created_at asc`),
            pool.query(`select w.id,w.amount,w.currency,w.method,w.status,w.created_at,a.stage_name,u.full_name from withdrawals w join artists a on a.id=w.artist_id left join users u on u.id=a.user_id where w.status='PENDING' order by w.created_at asc`)
        ]);
        res.json({ artists: artists.rows, pendingPayments: pendingPayments.rows, pendingWithdrawals: pendingWithdrawals.rows });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível carregar o centro financeiro administrativo' });
    }
});
// ===== V10.4.14 ADMIN — PUBLICIDADE OPERACIONAL =====
app.get('/api/admin/ads/overview', auth, requireAdminPermission('ADS'), async (_req, res) => {
    try {
        const [campaigns, placements, pricing] = await Promise.all([
            pool.query(`select c.id,c.name,c.advertiser_name,c.contact_email,c.format,c.pricing_model,c.budget,c.spend,c.currency,c.status,c.payment_status,c.payment_reference,c.paid_at,c.start_at,c.end_at,c.target_country,c.target_city,c.target_audience,c.destination_url,c.impressions,c.clicks,c.video_views,c.rejection_reason,
        coalesce((select json_agg(json_build_object('id',p.id,'code',p.code,'name',p.name,'active',p.active) order by p.sort_order) from ad_campaign_placements cp join ad_placements p on p.id=cp.placement_id where cp.campaign_id=c.id),'[]'::json) placements,
        coalesce((select row_to_json(cr) from (select id,name,format,asset_url,headline,body_text,cta,destination_url from ad_creatives where campaign_id=c.id order by created_at desc limit 1) cr),null) creative
        from ad_campaigns c order by c.created_at desc`),
            pool.query(`select id,code,name,description,active,sort_order from ad_placements order by sort_order asc`),
            pool.query(`select id,name,format,pricing_model,price,currency,unit,active,sort_order from ad_pricing order by active desc,sort_order,name`)
        ]);
        res.json({ campaigns: campaigns.rows, placements: placements.rows, pricing: pricing.rows });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível carregar a publicidade' });
    }
});
app.get('/api/admin/ads/reports', auth, requireAdminPermission('ADS'), async (_req, res) => {
    try {
        const q = await pool.query(`select c.id,c.name,c.advertiser_name,c.format,c.status,c.payment_status,c.impressions,c.clicks,c.video_views,c.spend,c.budget,
      case when c.impressions>0 then round((c.clicks::numeric/c.impressions::numeric)*100,2) else 0 end ctr
      from ad_campaigns c order by c.created_at desc`);
        res.json({ reports: q.rows });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível carregar os relatórios de publicidade' });
    }
});
app.post('/api/admin/ads/campaigns', auth, requireAdminOnlyPermission('ADS'), async (req, res) => {
    const { id, name, advertiserName, contactEmail, format, pricingModel = 'FIXED', budget, currency = 'AOA', startAt, endAt, targetCountry = '', targetCity = '', targetAudience = 'FREE_USERS', destinationUrl = '', creativeUrl = '', creativeName = '', headline = '', bodyText = '', cta = 'Saiba mais', paymentReference = '', placementIds = [] } = req.body || {};
    if (!name || !advertiserName || !format || Number(budget) <= 0 || !startAt || !endAt)
        return res.status(400).json({ error: 'Nome, anunciante, formato, orçamento e período são obrigatórios.' });
    if (new Date(endAt) <= new Date(startAt))
        return res.status(400).json({ error: 'A data final deve ser posterior à inicial.' });
    const placements = Array.isArray(placementIds) ? [...new Set(placementIds.map(String).filter(Boolean))] : [];
    if (!placements.length)
        return res.status(400).json({ error: 'Escolha pelo menos um espaço onde a publicidade será exibida.' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        let campaign;
        if (id) {
            campaign = (await client.query(`update ad_campaigns set name=$1,advertiser_name=$2,contact_email=$3,format=$4,pricing_model=$5,budget=$6,currency=$7,start_at=$8,end_at=$9,target_country=$10,target_city=$11,target_audience=$12,destination_url=$13,payment_reference=$14,status='DRAFT',rejection_reason=null,updated_at=now() where id=$15 returning *`, [String(name).trim(), String(advertiserName).trim(), contactEmail || null, format, pricingModel, Number(budget), currency, startAt, endAt, targetCountry || null, targetCity || null, targetAudience, destinationUrl || null, paymentReference || null, id])).rows[0];
            if (!campaign)
                throw Error('Campanha não encontrada');
            await client.query('delete from ad_campaign_placements where campaign_id=$1', [id]);
        }
        else
            campaign = (await client.query(`insert into ad_campaigns(name,advertiser_name,contact_email,format,pricing_model,budget,currency,start_at,end_at,target_country,target_city,target_audience,destination_url,payment_reference,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning *`, [String(name).trim(), String(advertiserName).trim(), contactEmail || null, format, pricingModel, Number(budget), currency, startAt, endAt, targetCountry || null, targetCity || null, targetAudience, destinationUrl || null, paymentReference || null, req.user.id])).rows[0];
        for (const pid of placements) {
            const ok = (await client.query('select id from ad_placements where id=$1', [pid])).rows[0];
            if (!ok)
                throw Error('Espaço publicitário inválido.');
            await client.query('insert into ad_campaign_placements(campaign_id,placement_id) values($1,$2) on conflict do nothing', [campaign.id, pid]);
        }
        if (creativeUrl) {
            await client.query(`insert into ad_creatives(campaign_id,name,format,asset_url,headline,body_text,cta,destination_url) values($1,$2,$3,$4,$5,$6,$7,$8)`, [campaign.id, creativeName || `${name} — criativo`, format, creativeUrl, headline || null, bodyText || null, cta || null, destinationUrl || null]);
        }
        await client.query('commit');
        await audit(req.user.id, id ? 'ADMIN_AD_CAMPAIGN_UPDATED' : 'ADMIN_AD_CAMPAIGN_CREATED', 'AD_CAMPAIGN', campaign.id, { advertiserName, format, budget, placementIds: placements });
        res.status(201).json({ campaign });
    }
    catch (e) {
        await client.query('rollback');
        res.status(400).json({ error: e.message || 'Não foi possível guardar a campanha' });
    }
    finally {
        client.release();
    }
});
app.post('/api/admin/ads/campaigns/:id/payment', auth, requireAdminOnlyPermission('ADS'), async (req, res) => {
    const { reference = '' } = req.body || {};
    const q = await pool.query(`update ad_campaigns set payment_status='PAID',payment_reference=coalesce(nullif($1,''),payment_reference),paid_at=coalesce(paid_at,now()),status='PENDING_APPROVAL',updated_at=now() where id=$2 and status in ('DRAFT','PENDING_PAYMENT','REJECTED') returning *`, [reference, req.params.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Campanha não encontrada ou não está pronta para pagamento.' });
    await audit(req.user.id, 'ADMIN_AD_PAYMENT_RECORDED', 'AD_CAMPAIGN', req.params.id, { reference });
    res.json({ campaign: q.rows[0], message: 'Pagamento registado. A campanha foi enviada ao Owner para aprovação.' });
});
app.post('/api/admin/ads/campaigns/:id/submit', auth, requireAdminOnlyPermission('ADS'), async (req, res) => {
    const q = await pool.query(`update ad_campaigns set status=case when payment_status='PAID' then 'PENDING_APPROVAL' else 'PENDING_PAYMENT' end,updated_at=now() where id=$1 returning *`, [req.params.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Campanha não encontrada' });
    await audit(req.user.id, 'ADMIN_AD_CAMPAIGN_SUBMITTED', 'AD_CAMPAIGN', req.params.id, {});
    res.json({ campaign: q.rows[0] });
});
app.post('/api/admin/ads/pricing', auth, requireAdminOnlyPermission('ADS'), async (req, res) => {
    const { id, name, format, pricingModel, price, currency = 'AOA', unit = 'CAMPAIGN', active = true } = req.body || {};
    if (!name || !format || !['FIXED', 'CPM', 'CPC', 'CPV'].includes(pricingModel) || Number(price) <= 0)
        return res.status(400).json({ error: 'Preencha nome, formato, modelo e preço válido.' });
    const q = id ? await pool.query(`update ad_pricing set name=$1,format=$2,pricing_model=$3,price=$4,currency=$5,unit=$6,active=$7,updated_at=now() where id=$8 returning *`, [String(name).trim(), format, pricingModel, Number(price), currency, unit, Boolean(active), id]) : await pool.query(`insert into ad_pricing(name,format,pricing_model,price,currency,unit,active) values($1,$2,$3,$4,$5,$6,$7) returning *`, [String(name).trim(), format, pricingModel, Number(price), currency, unit, Boolean(active)]);
    await audit(req.user.id, id ? 'ADMIN_AD_PRICING_UPDATED' : 'ADMIN_AD_PRICING_CREATED', 'AD_PRICING', q.rows[0].id, { name, format, pricingModel, price });
    res.status(201).json({ pricing: q.rows[0] });
});
app.post('/api/admin/ads/campaigns/:id/status', auth, requireAdminOnlyPermission('ADS'), async (req, res) => {
    const { status, reason = '' } = req.body || {};
    if (!['DRAFT', 'PENDING_PAYMENT'].includes(status))
        return res.status(400).json({ error: 'O ADMIN só pode editar a campanha. A aprovação/ativação é do Owner.' });
    const q = await pool.query(`update ad_campaigns set status=$1,rejection_reason=$2,updated_at=now() where id=$3 returning *`, [status, reason || null, req.params.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Campanha não encontrada' });
    await audit(req.user.id, 'ADMIN_AD_CAMPAIGN_STATUS', 'AD_CAMPAIGN', req.params.id, { status, reason });
    res.json({ campaign: q.rows[0] });
});
// ===== V10.4.7 OWNER — CONTROLO FINANCEIRO CENTRAL =====
app.get('/api/owner/admins/:id/payroll', auth, ownerOnly, async (req, res) => {
    try {
        const admin = (await pool.query(`select id,full_name,admin_title,status from users where id=$1 and role='ADMIN'`, [req.params.id])).rows[0];
        if (!admin)
            return res.status(404).json({ error: 'ADMIN não encontrado' });
        const settings = (await pool.query(`select * from admin_payroll_settings where admin_user_id=$1`, [admin.id])).rows[0] || { admin_user_id: admin.id, daily_rate: 0, monthly_salary: 0, currency: 'AOA', effective_from: new Date().toISOString().slice(0, 10) };
        const attendance = (await pool.query(`select id,attendance_date,status,note,justification_document_name,justification_mime_type,justification_status,review_reason,submitted_at,reviewed_at,marked_by,marked_at,created_at from admin_attendance where admin_user_id=$1 order by attendance_date desc limit 120`, [admin.id])).rows;
        const adjustments = (await pool.query(`select id,adjustment_type,amount,reference_month,description,created_at from admin_payroll_adjustments where admin_user_id=$1 order by reference_month desc,created_at desc limit 120`, [admin.id])).rows;
        const month = String(req.query.month || new Date().toISOString().slice(0, 7)).slice(0, 7);
        const monthStart = month + '-01';
        const monthEnd = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).toISOString().slice(0, 10);
        const summary = (await pool.query(`select count(*) filter(where status='PRESENT')::int present_days,count(*) filter(where status='ABSENT')::int absent_days,count(*) filter(where status='EXCUSED')::int excused_days from admin_attendance where admin_user_id=$1 and attendance_date between $2 and $3`, [admin.id, monthStart, monthEnd])).rows[0];
        const adj = (await pool.query(`select coalesce(sum(amount) filter(where adjustment_type='DISCOUNT'),0) discounts,coalesce(sum(amount) filter(where adjustment_type='BONUS'),0) bonuses from admin_payroll_adjustments where admin_user_id=$1 and reference_month=$2`, [admin.id, month])).rows[0];
        res.json({ admin, settings, attendance, adjustments, month, summary: { ...summary, discounts: Number(adj.discounts || 0), bonuses: Number(adj.bonuses || 0) } });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível carregar a folha do ADMIN' });
    }
});
app.put('/api/owner/admins/:id/payroll', auth, ownerOnly, async (req, res) => {
    const dailyRate = Number(req.body?.dailyRate), monthlySalary = Number(req.body?.monthlySalary);
    const effectiveFrom = String(req.body?.effectiveFrom || new Date().toISOString().slice(0, 10));
    if (!Number.isFinite(dailyRate) || dailyRate < 0 || !Number.isFinite(monthlySalary) || monthlySalary < 0)
        return res.status(400).json({ error: 'Valores de remuneração inválidos.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom))
        return res.status(400).json({ error: 'Data de início inválida.' });
    const admin = (await pool.query(`select id,role from users where id=$1`, [req.params.id])).rows[0];
    if (!admin || admin.role !== 'ADMIN')
        return res.status(404).json({ error: 'ADMIN não encontrado' });
    const q = await pool.query(`insert into admin_payroll_settings(admin_user_id,daily_rate,monthly_salary,effective_from,updated_by) values($1,$2,$3,$4,$5) on conflict(admin_user_id) do update set daily_rate=excluded.daily_rate,monthly_salary=excluded.monthly_salary,effective_from=excluded.effective_from,updated_by=excluded.updated_by,updated_at=now() returning *`, [admin.id, dailyRate, monthlySalary, effectiveFrom, req.user.id]);
    await audit(req.user.id, 'OWNER_ADMIN_PAYROLL_UPDATED', 'ADMIN_PAYROLL', admin.id, { dailyRate, monthlySalary, effectiveFrom });
    res.json({ settings: q.rows[0] });
});
app.get('/api/admin/me/attendance', auth, async (req, res) => {
    if (req.user?.role !== 'ADMIN')
        return res.status(403).json({ error: 'Apenas ADMIN pode consultar a própria assiduidade.' });
    const rows = (await pool.query(`select id,attendance_date,status,note,justification_document_name,justification_mime_type,justification_status,review_reason,submitted_at,reviewed_at,marked_by,marked_at,created_at from admin_attendance where admin_user_id=$1 order by attendance_date desc limit 120`, [req.user.id])).rows;
    res.json({ attendance: rows });
});
app.get('/api/admin/me/notifications', auth, async (req, res) => {
    if (req.user?.role !== 'ADMIN')
        return res.status(403).json({ error: 'Apenas ADMIN pode consultar notificações.' });
    const rows = (await pool.query(`select id,type,title,message,reference_id,read_at,created_at from admin_notifications where admin_user_id=$1 order by created_at desc limit 50`, [req.user.id])).rows;
    res.json({ notifications: rows });
});
app.post('/api/admin/me/notifications/:id/read', auth, async (req, res) => {
    if (req.user?.role !== 'ADMIN')
        return res.status(403).json({ error: 'Apenas ADMIN pode atualizar notificações.' });
    await pool.query(`update admin_notifications set read_at=coalesce(read_at,now()) where id=$1 and admin_user_id=$2`, [req.params.id, req.user.id]);
    res.json({ ok: true });
});
app.post('/api/owner/admins/:id/payroll/attendance/mark', auth, ownerOnly, async (req, res) => {
    const attendanceDate = String(req.body?.attendanceDate || '').trim();
    const note = String(req.body?.note || '').trim().slice(0, 1000) || null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate))
        return res.status(400).json({ error: 'Data da falta inválida.' });
    if (attendanceDate > new Date().toISOString().slice(0, 10))
        return res.status(400).json({ error: 'Não é possível marcar uma falta futura.' });
    const admin = (await pool.query(`select id,role,full_name from users where id=$1`, [req.params.id])).rows[0];
    if (!admin || admin.role !== 'ADMIN')
        return res.status(404).json({ error: 'ADMIN não encontrado' });
    const existing = (await pool.query(`select id,status,justification_status from admin_attendance where admin_user_id=$1 and attendance_date=$2`, [admin.id, attendanceDate])).rows[0];
    if (existing?.justification_status === 'APPROVED')
        return res.status(409).json({ error: 'Esta falta já foi justificada e confirmada pelo Owner.' });
    const q = await pool.query(`insert into admin_attendance(admin_user_id,attendance_date,status,note,justification_status,marked_by,marked_at,created_at,updated_at) values($1,$2,'ABSENT',$3,'NONE',$4,now(),now(),now()) on conflict(admin_user_id,attendance_date) do update set status='ABSENT',note=coalesce(excluded.note,admin_attendance.note),justification_status=case when admin_attendance.justification_status='PENDING' then 'PENDING' else 'NONE' end,marked_by=excluded.marked_by,marked_at=now(),updated_at=now() returning id,attendance_date,status,note,justification_status,marked_by,marked_at`, [admin.id, attendanceDate, note, req.user.id]);
    const row = q.rows[0];
    await pool.query(`insert into admin_notifications(admin_user_id,type,title,message,reference_id) values($1,'ATTENDANCE_MARKED','Falta registada pelo Owner',$2,$3)`, [admin.id, `Foi registada uma falta no dia ${attendanceDate}. Abra o dia para enviar a sua justificação.`, row.id]);
    await audit(req.user.id, 'OWNER_ADMIN_ATTENDANCE_MARKED', 'ADMIN_PAYROLL', admin.id, { attendanceId: row.id, attendanceDate, note });
    res.status(201).json({ attendance: row, message: 'Falta marcada e ADMIN notificado.' });
});
app.post('/api/admin/me/attendance/justification/upload', auth, upload.single('file'), async (req, res) => {
    if (req.user?.role !== 'ADMIN')
        return res.status(403).json({ error: 'Apenas ADMIN pode carregar documentos de justificação.' });
    if (!req.file)
        return res.status(400).json({ error: 'Nenhum documento enviado.' });
    const ext = node_path_1.default.extname(req.file.originalname).toLowerCase();
    const allowed = ['.pdf', '.jpg', '.jpeg', '.png', '.doc', '.docx'];
    if (!allowed.includes(ext)) {
        try {
            node_fs_1.default.unlinkSync(req.file.path);
        }
        catch { }
        ;
        return res.status(400).json({ error: 'Documento inválido. Use PDF, JPG, PNG, DOC ou DOCX.' });
    }
    const finalName = `${req.user.id}-${Date.now()}-${node_crypto_1.default.randomUUID()}${ext}`;
    if (r2)
        await putR2File(finalName, req.file.path, req.file.mimetype);
    else
        await node_fs_1.default.promises.rename(req.file.path, node_path_1.default.join(uploadDir, finalName));
    await node_fs_1.default.promises.unlink(req.file.path).catch(() => { });
    res.status(201).json({ file: { storageKey: finalName, name: req.file.originalname, mimeType: req.file.mimetype, size: req.file.size, url: `/media/${finalName}` } });
});
app.post('/api/admin/me/attendance/justification', auth, async (req, res) => {
    if (req.user?.role !== 'ADMIN')
        return res.status(403).json({ error: 'Apenas ADMIN pode enviar uma justificação.' });
    const attendanceId = String(req.body?.attendanceId || '').trim();
    const note = String(req.body?.note || '').trim().slice(0, 1000) || null, documentKey = String(req.body?.documentKey || '').trim().slice(0, 500) || null, documentName = String(req.body?.documentName || '').trim().slice(0, 255) || null, documentMime = String(req.body?.documentMime || '').trim().slice(0, 100) || null;
    if (!attendanceId)
        return res.status(400).json({ error: 'Selecione a falta marcada pelo Owner.' });
    if (!note && !documentKey)
        return res.status(400).json({ error: 'Indica o motivo ou carrega um documento de justificação.' });
    if (documentKey && !documentKey.startsWith(String(req.user.id) + '-'))
        return res.status(403).json({ error: 'Documento não pertence à tua conta.' });
    const existing = (await pool.query(`select id,attendance_date,status,marked_by,justification_status from admin_attendance where id=$1 and admin_user_id=$2`, [attendanceId, req.user.id])).rows[0];
    if (!existing)
        return res.status(404).json({ error: 'Falta marcada pelo Owner não encontrada.' });
    if (!existing.marked_by || existing.status !== 'ABSENT')
        return res.status(400).json({ error: 'Só podes justificar uma falta marcada pelo Owner.' });
    if (existing.justification_status === 'PENDING')
        return res.status(409).json({ error: 'Já existe uma justificação pendente para esta falta.' });
    const q = await pool.query(`update admin_attendance set note=$1,justification_document_key=coalesce($2,justification_document_key),justification_document_name=coalesce($3,justification_document_name),justification_mime_type=coalesce($4,justification_mime_type),justification_status='PENDING',submitted_by=$5,submitted_at=now(),reviewed_by=null,reviewed_at=null,review_reason=null,updated_at=now() where id=$6 and admin_user_id=$5 returning id,attendance_date,status,note,justification_document_name,justification_mime_type,justification_status,submitted_at`, [note, documentKey, documentName, documentMime, req.user.id, attendanceId]);
    await pool.query(`insert into admin_notifications(admin_user_id,type,title,message,reference_id) values($1,'ATTENDANCE_SUBMITTED','Justificação enviada','A tua justificação foi enviada ao Owner para análise.', $2)`, [req.user.id, attendanceId]);
    await audit(req.user.id, 'ADMIN_ATTENDANCE_JUSTIFICATION_SUBMITTED', 'ADMIN_PAYROLL', req.user.id, { attendanceId, attendanceDate: existing.attendance_date });
    res.status(201).json({ attendance: q.rows[0], message: 'Justificação enviada ao Owner para confirmação.' });
});
app.post('/api/owner/admins/:id/payroll/attendance/:attendanceId/decision', auth, ownerOnly, async (req, res) => {
    const decision = String(req.body?.decision || '').toUpperCase(), reason = String(req.body?.reason || '').trim().slice(0, 1000) || null;
    if (!['APPROVE', 'REJECT'].includes(decision))
        return res.status(400).json({ error: 'Decisão inválida.' });
    if (decision === 'REJECT' && !reason)
        return res.status(400).json({ error: 'Informe o motivo da rejeição.' });
    const admin = (await pool.query(`select id,role from users where id=$1`, [req.params.id])).rows[0];
    if (!admin || admin.role !== 'ADMIN')
        return res.status(404).json({ error: 'ADMIN não encontrado' });
    const q = await pool.query(`update admin_attendance set status=$1,justification_status=$2,reviewed_by=$3,reviewed_at=now(),review_reason=$4,updated_at=now() where id=$5 and admin_user_id=$6 and marked_by is not null and justification_status='PENDING' returning id,attendance_date,status,note,justification_document_name,justification_mime_type,justification_status,review_reason,reviewed_at`, [decision === 'APPROVE' ? 'EXCUSED' : 'ABSENT', decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', req.user.id, reason, req.params.attendanceId, admin.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Justificação pendente não encontrada.' });
    const title = decision === 'APPROVE' ? 'Falta justificada' : 'Justificação rejeitada';
    const message = decision === 'APPROVE' ? `A tua falta do dia ${q.rows[0].attendance_date} foi justificada pelo Owner.` : `A tua justificação da falta do dia ${q.rows[0].attendance_date} foi rejeitada.${reason ? ` Motivo: ${reason}` : ''}`;
    await pool.query(`insert into admin_notifications(admin_user_id,type,title,message,reference_id) values($1,$2,$3,$4,$5)`, [admin.id, decision === 'APPROVE' ? 'ATTENDANCE_APPROVED' : 'ATTENDANCE_REJECTED', title, message, q.rows[0].id]);
    await audit(req.user.id, decision === 'APPROVE' ? 'OWNER_ADMIN_ATTENDANCE_APPROVED' : 'OWNER_ADMIN_ATTENDANCE_REJECTED', 'ADMIN_PAYROLL', admin.id, { attendanceId: req.params.attendanceId, reason });
    res.json({ ok: true, attendance: q.rows[0] });
});
app.post('/api/owner/admins/:id/payroll/discount', auth, ownerOnly, async (req, res) => {
    const amount = Number(req.body?.amount), referenceMonth = String(req.body?.referenceMonth || '').trim(), description = String(req.body?.description || '').trim().slice(0, 500);
    if (!Number.isFinite(amount) || amount <= 0 || !/^\d{4}-\d{2}$/.test(referenceMonth) || !description)
        return res.status(400).json({ error: 'Informe valor, mês e motivo do desconto.' });
    const admin = (await pool.query(`select id,role from users where id=$1`, [req.params.id])).rows[0];
    if (!admin || admin.role !== 'ADMIN')
        return res.status(404).json({ error: 'ADMIN não encontrado' });
    const q = await pool.query(`insert into admin_payroll_adjustments(admin_user_id,adjustment_type,amount,reference_month,description,created_by) values($1,'DISCOUNT',$2,$3,$4,$5) returning *`, [admin.id, amount, referenceMonth, description, req.user.id]);
    await audit(req.user.id, 'OWNER_ADMIN_PAYROLL_DISCOUNT_CREATED', 'ADMIN_PAYROLL', admin.id, { amount, referenceMonth, description });
    res.status(201).json({ adjustment: q.rows[0] });
});
app.delete('/api/owner/admins/:id/payroll/discount/:adjustmentId', auth, ownerOnly, async (req, res) => {
    const q = await pool.query(`delete from admin_payroll_adjustments where id=$1 and admin_user_id=$2 and adjustment_type='DISCOUNT' returning id,amount,reference_month`, [req.params.adjustmentId, req.params.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Desconto não encontrado' });
    await audit(req.user.id, 'OWNER_ADMIN_PAYROLL_DISCOUNT_DELETED', 'ADMIN_PAYROLL', req.params.id, { adjustmentId: req.params.adjustmentId });
    res.json({ ok: true });
});
app.post('/api/owner/admins/:id/payroll/justification', auth, ownerOnly, upload.single('file'), async (req, res) => {
    if (!req.file)
        return res.status(400).json({ error: 'Nenhum documento enviado.' });
    const ext = node_path_1.default.extname(req.file.originalname).toLowerCase();
    const allowed = ['.pdf', '.jpg', '.jpeg', '.png', '.doc', '.docx'];
    if (!allowed.includes(ext)) {
        try {
            node_fs_1.default.unlinkSync(req.file.path);
        }
        catch { }
        ;
        return res.status(400).json({ error: 'Documento inválido. Use PDF, JPG, PNG, DOC ou DOCX.' });
    }
    const admin = (await pool.query(`select id,role from users where id=$1`, [req.params.id])).rows[0];
    if (!admin || admin.role !== 'ADMIN') {
        try {
            node_fs_1.default.unlinkSync(req.file.path);
        }
        catch { }
        ;
        return res.status(404).json({ error: 'ADMIN não encontrado' });
    }
    const finalName = `owner-${req.user.id}-payroll-${node_crypto_1.default.randomUUID()}${ext}`;
    if (r2)
        await putR2File(finalName, req.file.path, req.file.mimetype);
    else
        await node_fs_1.default.promises.rename(req.file.path, node_path_1.default.join(uploadDir, finalName));
    await node_fs_1.default.promises.unlink(req.file.path).catch(() => { });
    res.status(201).json({ file: { storageKey: finalName, name: req.file.originalname, mimeType: req.file.mimetype, size: req.file.size, url: `/media/${finalName}` } });
});
app.post('/api/admin/me/attendance/justification/upload', auth, upload.single('file'), async (req, res) => {
    if (req.user?.role !== 'ADMIN')
        return res.status(403).json({ error: 'Apenas ADMIN pode carregar documentos de justificação.' });
    if (!req.file)
        return res.status(400).json({ error: 'Nenhum documento enviado.' });
    const ext = node_path_1.default.extname(req.file.originalname).toLowerCase();
    const allowed = ['.pdf', '.jpg', '.jpeg', '.png', '.doc', '.docx'];
    if (!allowed.includes(ext)) {
        try {
            node_fs_1.default.unlinkSync(req.file.path);
        }
        catch { }
        ;
        return res.status(400).json({ error: 'Documento inválido. Use PDF, JPG, PNG, DOC ou DOCX.' });
    }
    const finalName = `${req.user.id}-${Date.now()}-${node_crypto_1.default.randomUUID()}${ext}`;
    if (r2)
        await putR2File(finalName, req.file.path, req.file.mimetype);
    else
        await node_fs_1.default.promises.rename(req.file.path, node_path_1.default.join(uploadDir, finalName));
    await node_fs_1.default.promises.unlink(req.file.path).catch(() => { });
    res.status(201).json({ file: { storageKey: finalName, name: req.file.originalname, mimeType: req.file.mimetype, size: req.file.size, url: `/media/${finalName}` } });
});
app.get('/api/owner/admins/:id/payroll/justification/:attendanceId', auth, ownerOnly, async (req, res) => {
    const row = (await pool.query(`select a.justification_document_key,a.justification_document_name,a.justification_mime_type from admin_attendance a where a.id=$1 and a.admin_user_id=$2`, [req.params.attendanceId, req.params.id])).rows[0];
    if (!row?.justification_document_key)
        return res.status(404).json({ error: 'Documento não encontrado' });
    const key = storageKeyFromValue(String(row.justification_document_key || ''));
    if (!await storageObjectExists(key))
        return res.status(404).json({ error: 'Ficheiro não encontrado no armazenamento' });
    res.setHeader('Content-Type', row.justification_mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${String(row.justification_document_name || 'documento').replace(/"/g, '')}"`);
    if (r2) {
        const out = await r2.send(new client_s3_1.GetObjectCommand({ Bucket: R2_BUCKET, Key: key }));
        if (out.Body)
            out.Body.pipe(res);
        else
            res.status(404).end();
    }
    else
        node_fs_1.default.createReadStream(node_path_1.default.join(uploadDir, node_path_1.default.basename(key))).pipe(res);
});
app.get('/api/owner/finance/overview', auth, ownerOnly, async (_req, res) => {
    try {
        const [artists, admins, pending, ledger] = await Promise.all([
            pool.query(`select a.id,a.stage_name,a.country,a.city,u.id user_id,u.full_name,u.phone,
        coalesce((select sum(case when fl.entry_type='CREDIT' then fl.amount when fl.entry_type='DEBIT' then -fl.amount end) from financial_ledger fl where fl.artist_id=a.id),0) balance,
        coalesce((select sum(w.amount) from withdrawals w where w.artist_id=a.id and w.status in ('PAID','APPROVED')),0) paid_withdrawals,
        coalesce((select count(*) from stream_events se join tracks t on t.id=se.track_id join releases r on r.id=t.primary_release_id where r.primary_artist_id=a.id and se.is_valid=true),0) valid_streams
        from artists a left join users u on u.id=a.user_id order by balance desc,a.stage_name asc`),
            pool.query(`select id,full_name,phone,role,status,admin_title,salary_amount,salary_currency from users where role='ADMIN' and status='ACTIVE' order by full_name nulls last,created_at desc`),
            pool.query(`select count(*)::int count,coalesce(sum(amount),0) amount from owner_finance_transactions where status='PENDING_APPROVAL'`),
            pool.query(`select account_code,coalesce(sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount end),0) balance from owner_finance_ledger group by account_code order by account_code`)
        ]);
        res.json({ artists: artists.rows, admins: admins.rows, pending: pending.rows[0] || { count: 0, amount: 0 }, accounts: ledger.rows });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível carregar o centro financeiro do OWNER' });
    }
});
app.get('/api/owner/finance/transactions', auth, ownerOnly, async (_req, res) => {
    try {
        const q = await pool.query(`select t.*,coalesce(a.stage_name,u.full_name,u2.full_name,'—') recipient_name from owner_finance_transactions t left join artists a on a.id=t.recipient_artist_id left join users u on u.id=a.user_id left join users u2 on u2.id=t.recipient_user_id order by t.created_at desc limit 200`);
        res.json({ transactions: q.rows });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível carregar o histórico financeiro' });
    }
});
app.post('/api/owner/finance/artist-payout', auth, ownerOnly, async (req, res) => {
    const { artistId, amount, paymentMethod = 'BANK', destination, description = 'Pagamento de saldo ao artista' } = req.body || {};
    const value = Number(amount);
    if (!artistId || !Number.isFinite(value) || value <= 0)
        return res.status(400).json({ error: 'Informe artista e valor válidos' });
    if (!destination)
        return res.status(400).json({ error: 'Informe o destino bancário ou método de pagamento' });
    if (!['BANK', 'MULTICAIXA_EXPRESS'].includes(String(paymentMethod)))
        return res.status(400).json({ error: 'Método de pagamento inválido' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        const artist = (await client.query(`select a.id,a.stage_name,a.user_id,coalesce((select sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount end) from financial_ledger where artist_id=a.id),0) balance from artists a where a.id=$1 for update`, [artistId])).rows[0];
        if (!artist) {
            await client.query('rollback');
            return res.status(404).json({ error: 'Artista não encontrado' });
        }
        const bal = Number(artist.balance || 0);
        if (value > bal) {
            await client.query('rollback');
            return res.status(400).json({ error: `Saldo insuficiente do artista. Disponível: ${bal.toFixed(2)} Kz.` });
        }
        const reference = 'BP-ART-' + node_crypto_1.default.randomBytes(6).toString('hex').toUpperCase();
        const tx = (await client.query(`insert into owner_finance_transactions(transaction_type,status,amount,payment_method,recipient_user_id,recipient_artist_id,destination,reference,description,created_by) values('ARTIST_PAYOUT','PENDING_APPROVAL',$1,$2,$3,$4,$5,$6,$7,$8) returning *`, [value, paymentMethod, artist.user_id, artist.id, String(destination), reference, String(description), req.user.id])).rows[0];
        const after = bal - value;
        await client.query(`insert into financial_ledger(artist_id,entry_type,reference_type,reference_id,amount,currency,balance_after,description) values($1,'DEBIT','OWNER_PAYOUT',$2,$3,'AOA',$4,'Reserva para pagamento feito pelo OWNER')`, [artist.id, tx.id, value, after]);
        await client.query('commit');
        await audit(req.user.id, 'OWNER_ARTIST_PAYOUT_CREATED', 'OWNER_FINANCE', tx.id, { artistId, amount: value, reference });
        res.status(201).json({ transaction: tx, artistBalance: after });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível criar o pagamento do artista' });
    }
    finally {
        client.release();
    }
});
app.post('/api/owner/finance/admin-salary', auth, ownerOnly, async (req, res) => {
    const { adminUserId, amount, paymentMethod = 'BANK', destination, description = 'Salário / remuneração do funcionário' } = req.body || {};
    const value = Number(amount);
    if (!adminUserId || !Number.isFinite(value) || value <= 0)
        return res.status(400).json({ error: 'Informe funcionário e valor válidos' });
    if (!destination)
        return res.status(400).json({ error: 'Informe o destino bancário ou método de pagamento' });
    const admin = (await pool.query(`select id,full_name,role,status from users where id=$1 and role='ADMIN'`, [adminUserId])).rows[0];
    if (!admin)
        return res.status(404).json({ error: 'Administrador/funcionário não encontrado' });
    try {
        const reference = 'BP-SAL-' + node_crypto_1.default.randomBytes(6).toString('hex').toUpperCase();
        const q = await pool.query(`insert into owner_finance_transactions(transaction_type,status,amount,payment_method,recipient_user_id,destination,reference,description,created_by) values('ADMIN_SALARY','PENDING_APPROVAL',$1,$2,$3,$4,$5,$6,$7) returning *`, [value, paymentMethod, admin.id, String(destination), reference, String(description), req.user.id]);
        await audit(req.user.id, 'OWNER_ADMIN_SALARY_CREATED', 'OWNER_FINANCE', q.rows[0].id, { adminUserId, amount: value, reference });
        res.status(201).json({ transaction: q.rows[0] });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível criar o pagamento do funcionário' });
    }
});
app.post('/api/owner/finance/advertising-revenue', auth, ownerOnly, async (req, res) => {
    const { amount, description = 'Receita de publicidade', reference } = req.body || {};
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0)
        return res.status(400).json({ error: 'Informe um valor válido' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        const ref = String(reference || ('BP-ADS-' + node_crypto_1.default.randomBytes(6).toString('hex').toUpperCase()));
        const tx = (await client.query(`insert into owner_finance_transactions(transaction_type,status,amount,payment_method,reference,description,created_by,approved_by,approved_at,executed_at) values('AD_REVENUE','PAID',$1,'BANK',$2,$3,$4,$4,now(),now()) returning *`, [value, ref, String(description), req.user.id])).rows[0];
        await client.query(`insert into owner_finance_ledger(account_code,entry_type,amount,reference_type,reference_id,description,created_by) values('ADVERTISING','CREDIT',$1,'AD_REVENUE',$2,$3,$4)`, [value, tx.id, String(description), req.user.id]);
        await client.query('commit');
        await audit(req.user.id, 'OWNER_AD_REVENUE_RECORDED', 'OWNER_FINANCE', tx.id, { amount: value, reference: ref });
        res.status(201).json({ transaction: tx });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível registar a receita de publicidade' });
    }
    finally {
        client.release();
    }
});
app.post('/api/owner/finance/:id/decision', auth, ownerOnly, async (req, res) => {
    const { decision, reason } = req.body || {};
    if (!['APPROVED', 'REJECTED'].includes(decision))
        return res.status(400).json({ error: 'Decisão inválida' });
    if (decision === 'REJECTED' && !String(reason || '').trim())
        return res.status(400).json({ error: 'Informe o motivo da rejeição' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        const tx = (await client.query(`update owner_finance_transactions set status=$1,approved_by=$2,approved_at=case when $1='APPROVED' then now() else null end,rejection_reason=$3,updated_at=now() where id=$4 and status='PENDING_APPROVAL' returning *`, [decision === 'APPROVED' ? 'APPROVED' : 'REJECTED', req.user.id, reason || null, req.params.id])).rows[0];
        if (!tx) {
            await client.query('rollback');
            return res.status(404).json({ error: 'Operação pendente não encontrada' });
        }
        if (decision === 'REJECTED' && tx.transaction_type === 'ARTIST_PAYOUT' && tx.recipient_artist_id) {
            const bal = Number((await client.query(`select coalesce(sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount end),0) balance from financial_ledger where artist_id=$1`, [tx.recipient_artist_id])).rows[0].balance || 0);
            await client.query(`insert into financial_ledger(artist_id,entry_type,reference_type,reference_id,amount,currency,balance_after,description) values($1,'CREDIT','OWNER_PAYOUT',$2,$3,'AOA',$4,'Devolução da reserva de pagamento rejeitada pelo OWNER')`, [tx.recipient_artist_id, tx.id, tx.amount, bal + Number(tx.amount)]);
        }
        await client.query('commit');
        await audit(req.user.id, decision === 'APPROVED' ? 'OWNER_FINANCE_APPROVED' : 'OWNER_FINANCE_REJECTED', 'OWNER_FINANCE', tx.id, { reason: reason || null, type: tx.transaction_type });
        res.json({ ok: true, transaction: tx });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível guardar a decisão financeira' });
    }
    finally {
        client.release();
    }
});
app.post('/api/owner/finance/:id/execute', auth, ownerOnly, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('begin');
        const tx = (await client.query(`update owner_finance_transactions set status='SENT_TO_BANK',executed_at=now(),updated_at=now() where id=$1 and status='APPROVED' returning *`, [req.params.id])).rows[0];
        if (!tx) {
            await client.query('rollback');
            return res.status(404).json({ error: 'Operação aprovada não encontrada' });
        }
        if (tx.transaction_type === 'AD_REVENUE') {
            await client.query('commit');
            return res.json({ ok: true, transaction: tx });
        }
        if (tx.transaction_type === 'ADMIN_SALARY' || tx.transaction_type === 'ARTIST_PAYOUT') {
            await client.query(`insert into owner_finance_ledger(account_code,entry_type,amount,reference_type,reference_id,description,created_by) values('BANK','DEBIT',$1,'OWNER_FINANCE',$2,$3,$4)`, [tx.amount, tx.id, `Ordem bancária ${tx.reference}`, req.user.id]);
        }
        await client.query('commit');
        await audit(req.user.id, 'OWNER_FINANCE_SENT_TO_BANK', 'OWNER_FINANCE', tx.id, { reference: tx.reference });
        res.json({ ok: true, transaction: tx, message: 'Ordem registada como enviada ao banco. A execução bancária real depende da integração com o banco/gateway.' });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível registar o envio ao banco' });
    }
    finally {
        client.release();
    }
});
app.post('/api/owner/finance/:id/mark-paid', auth, ownerOnly, async (req, res) => {
    const q = await pool.query(`update owner_finance_transactions set status='PAID',updated_at=now() where id=$1 and status in ('APPROVED','SENT_TO_BANK') returning *`, [req.params.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Operação aprovada/enviada não encontrada' });
    await audit(req.user.id, 'OWNER_FINANCE_MARKED_PAID', 'OWNER_FINANCE', req.params.id, {});
    res.json({ ok: true, transaction: q.rows[0] });
});
app.get('/api/admin/royalty-periods', auth, requireAdminPermission('FINANCE'), async (_req, res) => {
    const q = await pool.query(`select rp.*,u.email calculated_by_email from royalty_periods rp left join users u on u.id=rp.calculated_by order by period_start desc`);
    res.json({ periods: q.rows });
});
app.post('/api/admin/royalty-periods/calculate', auth, requireAdminPermission('FINANCE'), async (req, res) => {
    const { periodStart, periodEnd, grossRevenue = 0, paymentFees = 0, taxes = 0, adjustments = 0, artistSharePercent = 70 } = req.body || {};
    if (!periodStart || !periodEnd)
        return res.status(400).json({ error: 'periodStart e periodEnd são obrigatórios' });
    const start = new Date(`${periodStart}T00:00:00Z`), end = new Date(`${periodEnd}T23:59:59Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end)
        return res.status(400).json({ error: 'Período inválido' });
    const gross = Number(grossRevenue) || 0, fees = Number(paymentFees) || 0, tax = Number(taxes) || 0, adj = Number(adjustments) || 0, share = Number(artistSharePercent);
    if (share < 0 || share > 100)
        return res.status(400).json({ error: 'A percentagem do artista deve estar entre 0 e 100' });
    const eligible = Math.max(0, gross - fees - tax + adj);
    const streams = (await pool.query(`select t.id,t.primary_release_id,r.primary_artist_id,count(*)::int valid_streams from stream_events se join tracks t on t.id=se.track_id join releases r on r.id=t.primary_release_id where se.is_valid=true and se.occurred_at between $1 and $2 group by t.id,t.primary_release_id,r.primary_artist_id having count(*)>0`, [start, end])).rows;
    const total = streams.reduce((n, x) => n + Number(x.valid_streams), 0);
    const client = await pool.connect();
    try {
        await client.query('begin');
        const exists = (await client.query('select id from royalty_periods where period_start=$1 and period_end=$2', [periodStart, periodEnd])).rows[0];
        if (exists) {
            await client.query('rollback');
            return res.status(409).json({ error: 'Este período já foi calculado', periodId: exists.id });
        }
        const period = (await client.query(`insert into royalty_periods(period_start,period_end,gross_revenue,payment_fees,taxes,adjustments,eligible_revenue,artist_share_percent,babulo_share_percent,status,calculated_at,calculated_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,'CALCULATED',now(),$10) returning *`, [periodStart, periodEnd, gross, fees, tax, adj, eligible, share, 100 - share, req.user.id])).rows[0];
        for (const row of streams) {
            const streamShare = total ? Number(row.valid_streams) / total : 0;
            const allocated = eligible * streamShare;
            const artistAmount = Math.round(allocated * (share / 100) * 100) / 100;
            const entry = (await client.query(`insert into royalty_entries(period_id,artist_id,track_id,valid_streams,stream_share,eligible_revenue,artist_share_percent,artist_amount) values($1,$2,$3,$4,$5,$6,$7,$8) returning id`, [period.id, row.primary_artist_id, row.id, row.valid_streams, streamShare, allocated, share, artistAmount])).rows[0];
            const bal = Number((await client.query(`select coalesce(sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount else 0 end),0) balance from financial_ledger where artist_id=$1`, [row.primary_artist_id])).rows[0].balance || 0);
            const after = bal + artistAmount;
            await client.query(`insert into financial_ledger(artist_id,entry_type,reference_type,reference_id,amount,currency,balance_after,description) values($1,'CREDIT','ROYALTY_ENTRY',$2,$3,'AOA',$4,'Royalties do período calculado')`, [row.primary_artist_id, entry.id, artistAmount, after]);
        }
        await client.query('commit');
        await audit(req.user.id, 'ROYALTY_PERIOD_CALCULATED', 'ROYALTY_PERIOD', period.id, { periodStart, periodEnd, eligibleRevenue: eligible, validStreams: total, artistSharePercent: share });
        res.status(201).json({ period, validStreams: total, artistEntries: streams.length });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível calcular os royalties' });
    }
    finally {
        client.release();
    }
});
app.get('/api/owner/finance/approvals', auth, ownerOnly, async (_req, res) => {
    try {
        const [payments, withdrawals, summary] = await Promise.all([
            pool.query(`select p.id,p.reference,p.amount,p.currency,p.payment_method,p.gateway,p.status,p.created_at,p.release_id,r.title release_title,a.stage_name,u.full_name from payment_transactions p left join releases r on r.id=p.release_id left join artists a on a.id=r.primary_artist_id left join users u on u.id=a.user_id where p.status='PENDING' order by p.created_at asc`),
            pool.query(`select w.id,w.amount,w.currency,w.method,w.destination,w.status,w.fee,w.net_amount,w.created_at,a.stage_name,u.full_name from withdrawals w join artists a on a.id=w.artist_id left join users u on u.id=a.user_id where w.status='PENDING' order by w.created_at asc`),
            pool.query(`select (select count(*) from payment_transactions where status='PENDING')::int pending_payment_count, coalesce((select sum(amount) from payment_transactions where status='PENDING'),0) pending_payment_amount, (select count(*) from withdrawals where status='PENDING')::int pending_withdrawal_count, coalesce((select sum(amount) from withdrawals where status='PENDING'),0) pending_withdrawal_amount`)
        ]);
        res.json({ payments: payments.rows, withdrawals: withdrawals.rows, summary: summary.rows[0] || {} });
    }
    catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Não foi possível carregar as aprovações financeiras' });
    }
});
app.get('/api/admin/withdrawals', auth, requireAdminPermission('WITHDRAWALS'), async (_req, res) => {
    const q = await pool.query(`select w.*,a.stage_name,u.email from withdrawals w join artists a on a.id=w.artist_id left join users u on u.id=a.user_id order by w.created_at desc`);
    res.json({ withdrawals: q.rows });
});
app.post('/api/admin/withdrawals/:id/decision', auth, ownerOnly, async (req, res) => {
    const { decision, reason } = req.body || {};
    if (!['APPROVED', 'REJECTED'].includes(decision))
        return res.status(400).json({ error: 'Decisão inválida' });
    if (decision === 'REJECTED' && !String(reason || '').trim())
        return res.status(400).json({ error: 'Informe o motivo da rejeição' });
    const client = await pool.connect();
    try {
        await client.query('begin');
        const w = (await client.query(`update withdrawals set status=$1,rejection_reason=$2,reviewed_by=$3,reviewed_at=now() where id=$4 and status='PENDING' returning *`, [decision, reason || null, req.user.id, req.params.id])).rows[0];
        if (!w) {
            await client.query('rollback');
            return res.status(404).json({ error: 'Levantamento pendente não encontrado' });
        }
        if (decision === 'REJECTED') {
            const bal = Number((await client.query(`select coalesce(sum(case when entry_type='CREDIT' then amount when entry_type='DEBIT' then -amount else 0 end),0) balance from financial_ledger where artist_id=$1`, [w.artist_id])).rows[0].balance || 0);
            await client.query(`insert into financial_ledger(artist_id,entry_type,reference_type,reference_id,amount,currency,balance_after,description) values($1,'CREDIT','WITHDRAWAL',$2,$3,'AOA',$4,'Estorno de levantamento rejeitado')`, [w.artist_id, w.id, w.amount, bal + Number(w.amount)]);
        }
        await client.query('commit');
        await audit(req.user.id, 'WITHDRAWAL_DECISION', 'WITHDRAWAL', w.id, { decision, reason: reason || null });
        res.json({ ok: true, status: decision });
    }
    catch (e) {
        await client.query('rollback');
        console.error(e);
        res.status(500).json({ error: 'Não foi possível guardar a decisão' });
    }
    finally {
        client.release();
    }
});
// ===== V10 Distribution Engine =====
const DIST_PRODUCTS = ['DIST_SINGLE', 'DIST_EP', 'DIST_ALBUM', 'DIST_ALBUM_PRO'];
const DIST_STATUSES = ['READY', 'SUBMITTED', 'PROCESSING', 'DELIVERED', 'PUBLISHED', 'FAILED', 'CANCELLED'];
function connectorEnv(code, name) { return process.env[`DIST_CONNECTOR_${code}_${name}`] || ''; }
async function resolveDistributionConnector(platformId, platformCode) {
    const q = await pool.query(`select pc.endpoint_url,pc.protocol,pc.auth_env_key,pc.callback_url,pc.active,pc.partner_name from distribution_platform_connectors pc where pc.platform_id=$1 and pc.active=true limit 1`, [platformId]);
    if (q.rows[0]) {
        const x = q.rows[0];
        return { url: String(x.endpoint_url || ''), protocol: String(x.protocol || 'DDEX').toUpperCase(), token: x.auth_env_key ? String(process.env[x.auth_env_key] || '') : '', callbackUrl: String(x.callback_url || ''), partnerName: String(x.partner_name || '') };
    }
    return { url: connectorEnv(platformCode, 'URL'), protocol: String(connectorEnv(platformCode, 'PROTOCOL') || 'JSON').toUpperCase(), token: connectorEnv(platformCode, 'TOKEN'), callbackUrl: '', partnerName: '' };
}
async function createDistributionJob(deliveryId, jobType = 'DELIVER_RELEASE') {
    const d = (await pool.query(`select d.*,o.release_id,o.artist_id,p.code,p.name from distribution_deliveries d join distribution_orders o on o.id=d.order_id join distribution_platforms p on p.id=d.platform_id where d.id=$1`, [deliveryId])).rows[0];
    if (!d)
        throw new Error('Entrega não encontrada');
    const key = `${d.id}:${d.order_id}:${d.platform_id}:${jobType}`;
    const q = await pool.query(`insert into distribution_jobs(delivery_id,order_id,platform_id,job_type,idempotency_key,status,next_attempt_at) values($1,$2,$3,$4,$5,'QUEUED',now()) on conflict(idempotency_key) do update set updated_at=now() returning *`, [d.id, d.order_id, d.platform_id, jobType, key]);
    return q.rows[0];
}
async function dispatchDistributionJob(jobId, actorUserId) {
    const c = await pool.connect();
    try {
        await c.query('begin');
        const job = (await c.query(`select j.*,d.external_artist_id,d.artist_profile_url,d.mapping_status,d.status delivery_status,p.code platform_code,p.name platform_name,o.release_id,o.artist_id,r.title,r.release_date,r.upc,r.ean,a.stage_name from distribution_jobs j join distribution_deliveries d on d.id=j.delivery_id join distribution_platforms p on p.id=j.platform_id join distribution_orders o on o.id=j.order_id join releases r on r.id=o.release_id join artists a on a.id=o.artist_id where j.id=$1 for update`, [jobId])).rows[0];
        if (!job)
            throw new Error('Job não encontrado');
        if (job.status === 'SUCCEEDED')
            return { ok: true, status: 'SUCCEEDED', message: 'Job já concluído.' };
        if (job.delivery_status === 'MAPPING_REQUIRED')
            throw new Error('Artist Mapping ainda não confirmado.');
        const connector = await resolveDistributionConnector(job.platform_id, job.platform_code);
        const url = connector.url;
        const token = connector.token;
        if (!url) {
            await c.query(`update distribution_jobs set status='QUEUED',last_error=$1,updated_at=now() where id=$2`, ['Conector/parceiro de distribuição não configurado para ' + job.platform_code, job.id]);
            await c.query('commit');
            return { ok: false, status: 'QUEUED', message: 'Conector/parceiro não configurado.' };
        }
        const attempt = Number(job.attempt_count || 0) + 1;
        const requestId = node_crypto_1.default.randomUUID();
        await c.query(`update distribution_jobs set status='RUNNING',attempt_count=$1,request_id=$2,started_at=now(),updated_at=now() where id=$3`, [attempt, requestId, job.id]);
        await c.query(`update distribution_deliveries set status='PROCESSING',updated_at=now() where id=$1`, [job.delivery_id]);
        await c.query('commit');
        const protocol = connector.protocol;
        let requestBody;
        let contentType = 'application/json';
        let ddex = null;
        if (protocol === 'DDEX') {
            ddex = await createDDEXPackage(job.release_id, job.delivery_id);
            requestBody = ddex.xml;
            contentType = 'application/xml';
            await c.query(`update distribution_jobs set request_id=$1,updated_at=now() where id=$2`, [requestId, job.id]);
        }
        else {
            const payload = { schemaVersion: '1.0', requestId, idempotencyKey: job.idempotency_key, jobId: job.id, deliveryId: job.delivery_id, orderId: job.order_id, platform: { code: job.platform_code, name: job.platform_name }, release: { id: job.release_id, title: job.title, releaseDate: job.release_date, upc: job.upc, ean: job.ean, artist: job.stage_name }, artistMapping: { externalArtistId: job.external_artist_id || null, profileUrl: job.artist_profile_url || null, mappingStatus: job.mapping_status || null }, callbackUrl: `${connector.callbackUrl || `${process.env.PUBLIC_API_URL || ''}/api/connectors/distribution/callback`}`, callbackAuth: { type: 'Bearer', tokenRequired: Boolean(process.env.DIST_CONNECTOR_CALLBACK_TOKEN) } };
            requestBody = JSON.stringify(payload);
        }
        let response;
        let body = '';
        let httpStatus = 0;
        try {
            response = await fetch(url, { method: 'POST', headers: { 'Content-Type': contentType, 'X-BaBuLo-Request-Id': requestId, 'X-BaBuLo-Idempotency-Key': job.idempotency_key, ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: requestBody });
            httpStatus = response.status;
            body = (await response.text()).slice(0, 12000);
        }
        catch (e) {
            throw Object.assign(new Error(e?.message || 'Falha de rede no conector'), { httpStatus: 0, responseBody: '' });
        }
        const ok = response.ok;
        if (ok) {
            await pool.query(`update distribution_jobs set status='SUCCEEDED',last_http_status=$1,last_error=null,finished_at=now(),updated_at=now() where id=$2`, [httpStatus, job.id]);
            await pool.query(`update distribution_deliveries set status='DELIVERED',delivered_at=now(),error_code=null,error_message=null,updated_at=now() where id=$1`, [job.delivery_id]);
            await pool.query(`insert into distribution_connector_logs(job_id,platform_id,direction,http_status,response_body) values($1,$2,'OUTBOUND',$3,$4)`, [job.id, job.platform_id, httpStatus, body]);
            await distHistory(job.order_id, job.delivery_id, 'PROCESSING', 'DELIVERED', `Conector ${job.platform_code} aceitou a entrega`, actorUserId);
            await audit(actorUserId || null, 'DISTRIBUTION_CONNECTOR_DELIVERED', 'DISTRIBUTION_DELIVERY', job.delivery_id, { platform: job.platform_code, httpStatus });
            return { ok: true, status: 'DELIVERED', httpStatus };
        }
        await pool.query(`update distribution_jobs set status='FAILED',last_http_status=$1,last_error=$2,finished_at=now(),updated_at=now() where id=$3`, [httpStatus, body || `HTTP ${httpStatus}`, job.id]);
        await pool.query(`update distribution_deliveries set status='FAILED',error_code='CONNECTOR_HTTP_ERROR',error_message=$1,updated_at=now() where id=$2`, [body || `Conector respondeu HTTP ${httpStatus}`, job.delivery_id]);
        await pool.query(`insert into distribution_connector_logs(job_id,platform_id,direction,http_status,response_body,error_message) values($1,$2,'OUTBOUND',$3,$4,$5)`, [job.id, job.platform_id, httpStatus, body, body || `HTTP ${httpStatus}`]);
        await distHistory(job.order_id, job.delivery_id, 'PROCESSING', 'FAILED', `Falha no conector ${job.platform_code}: HTTP ${httpStatus}`, actorUserId);
        return { ok: false, status: 'FAILED', httpStatus, message: body || `HTTP ${httpStatus}` };
    }
    catch (e) {
        await c.query('rollback').catch(() => { });
        const msg = e?.message || 'Falha no job';
        await pool.query(`update distribution_jobs set status='FAILED',last_error=$1,finished_at=now(),updated_at=now() where id=$2`, [msg, jobId]).catch(() => { });
        await pool.query(`update distribution_deliveries set status='FAILED',error_code='CONNECTOR_ERROR',error_message=$1,updated_at=now() where id=(select delivery_id from distribution_jobs where id=$2)`, [msg, jobId]).catch(() => { });
        return { ok: false, status: 'FAILED', message: msg };
    }
    finally {
        c.release();
    }
}
function xmlEsc(v) { return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }
async function buildDDEXMessage(releaseId, deliveryId) {
    const r = (await pool.query(`select r.*,a.stage_name artist_name,g.name genre_name from releases r join artists a on a.id=r.primary_artist_id left join genres g on g.id=r.genre_id where r.id=$1`, [releaseId])).rows[0];
    if (!r)
        throw new Error('Lançamento não encontrado para DDEX.');
    const tracks = (await pool.query(`select t.*,g.name genre_name,(select tf.storage_key from track_files tf where tf.track_id=t.id and tf.status='UPLOADED' order by tf.created_at desc limit 1) storage_key,(select tf.checksum from track_files tf where tf.track_id=t.id and tf.status='UPLOADED' order by tf.created_at desc limit 1) checksum from tracks t left join genres g on g.id=t.genre_id where t.primary_release_id=$1 order by t.track_number,t.created_at`, [releaseId])).rows;
    if (!tracks.length)
        throw new Error('O lançamento não possui faixas.');
    const now = new Date().toISOString();
    const messageId = `BABULO-${releaseId}-${Date.now()}`;
    const resourceList = tracks.map((t, i) => `\n      <SoundRecording>
        <ResourceReference>SR${i + 1}</ResourceReference>
        <ReferenceTitle><TitleText>${xmlEsc(t.title)}</TitleText></ReferenceTitle>
        <DisplayArtist><PartyName><FullName>${xmlEsc(t.performer || r.artist_name)}</FullName></PartyName></DisplayArtist>
        <ResourceContentType>Audio</ResourceContentType>
        <File><FileName>${xmlEsc(node_path_1.default.basename(t.storage_key || `track-${i + 1}.audio`))}</FileName>${t.checksum ? `<HashSum>${xmlEsc(t.checksum)}</HashSum>` : ''}</File>
        ${t.isrc ? `<SoundRecordingId><ISRC>${xmlEsc(t.isrc)}</ISRC></SoundRecordingId>` : ''}
        ${t.duration_ms ? `<Duration>PT${(Number(t.duration_ms) / 1000).toFixed(3)}S</Duration>` : ''}
      </SoundRecording>`).join('');
    const releaseIdXml = r.upc || r.ean || releaseId;
    const dealDate = r.release_date || new Date().toISOString().slice(0, 10);
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<NewReleaseMessage xmlns="http://ddex.net/xml/ern/43" MessageSchemaVersionId="ern/43" LanguageAndScriptCode="${xmlEsc(r.language || 'pt')}-Latn">
  <MessageHeader>
    <MessageThreadId>${xmlEsc(messageId)}</MessageThreadId>
    <MessageId>${xmlEsc(messageId)}</MessageId>
    <MessageSender><PartyId>PAD-BA-BULO</PartyId><PartyName><FullName>BaBuLo Play</FullName></PartyName></MessageSender>
    <MessageRecipient><PartyId>${xmlEsc(process.env.DDEX_RECIPIENT_PARTY_ID || 'RECIPIENT')}</PartyId></MessageRecipient>
    <MessageCreatedDateTime>${now}</MessageCreatedDateTime>
  </MessageHeader>
  <ResourceList>${resourceList}
  </ResourceList>
  <ReleaseList>
    <Release>
      <ReleaseReference>R1</ReleaseReference>
      <ReferenceTitle><TitleText>${xmlEsc(r.title)}</TitleText></ReferenceTitle>
      <ReleaseType>${r.type === 'SINGLE' ? 'Single' : r.type === 'EP' ? 'EP' : 'Album'}</ReleaseType>
      <DisplayArtist><PartyName><FullName>${xmlEsc(r.artist_name)}</FullName></PartyName></DisplayArtist>
      ${r.label_name ? `<LabelName>${xmlEsc(r.label_name)}</LabelName>` : ''}
      ${r.upc ? `<ReleaseId><GRid>${xmlEsc(r.upc)}</GRid></ReleaseId>` : ''}
      <ReleaseDate>${xmlEsc(dealDate)}</ReleaseDate>
      <ReleaseResourceReferenceList>${tracks.map((_, i) => `<ReleaseResourceReference ReleaseResourceType="PrimaryResource">SR${i + 1}</ReleaseResourceReference>`).join('')}</ReleaseResourceReferenceList>
      ${r.cover_url ? `<ReleaseArtwork><ResourceReference>Artwork1</ResourceReference></ReleaseArtwork>` : ''}
    </Release>
  </ReleaseList>
  <DealList><ReleaseDeal><DealReleaseReference>R1</DealReleaseReference><Deal><CommercialModelType>SubscriptionModel</CommercialModelType><UseType>OnDemandStream</UseType><ValidityPeriod><StartDate>${xmlEsc(dealDate)}</StartDate></ValidityPeriod></Deal></ReleaseDeal></DealList>
</NewReleaseMessage>`;
    return { xml, messageId, trackCount: tracks.length, release: r, tracks, deliveryId };
}
async function createDDEXPackage(releaseId, deliveryId) {
    const built = await buildDDEXMessage(releaseId, deliveryId);
    const dir = node_path_1.default.join(uploadDir, 'ddex', releaseId);
    node_fs_1.default.mkdirSync(dir, { recursive: true });
    const fileName = `${built.messageId}.xml`;
    const filePath = node_path_1.default.join(dir, fileName);
    node_fs_1.default.writeFileSync(filePath, built.xml, 'utf8');
    if (r2) {
        await putR2Text(`ddex/${releaseId}/${fileName}`, built.xml, 'application/xml');
    }
    const sha = node_crypto_1.default.createHash('sha256').update(built.xml).digest('hex');
    await pool.query(`insert into ddex_packages(delivery_id,release_id,message_id,file_path,sha256,status,created_at,updated_at) values($1,$2,$3,$4,$5,'GENERATED',now(),now()) on conflict(delivery_id) do update set message_id=excluded.message_id,file_path=excluded.file_path,sha256=excluded.sha256,status='GENERATED',updated_at=now()`, [deliveryId, releaseId, built.messageId, filePath, sha]);
    return { ...built, filePath, sha256: sha };
}
const distHistory = async (o, d, old, nw, msg, u) => pool.query(`insert into distribution_history(order_id,delivery_id,old_status,new_status,message,actor_user_id) values($1,$2,$3,$4,$5,$6)`, [o, d, old, nw, msg, u || null]);
// ===== V10.4.19 Spotify Artist Mapping =====
let spotifyAccessToken = null;
let spotifyAccessTokenExpiresAt = 0;
async function spotifyToken() {
    const id = String(process.env.SPOTIFY_CLIENT_ID || '');
    const secret = String(process.env.SPOTIFY_CLIENT_SECRET || '');
    if (!id || !secret)
        return null;
    if (spotifyAccessToken && Date.now() < spotifyAccessTokenExpiresAt - 30000)
        return spotifyAccessToken;
    const basic = Buffer.from(`${id}:${secret}`).toString('base64');
    const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
    if (!r.ok)
        throw new Error(`Spotify token HTTP ${r.status}`);
    const d = await r.json();
    spotifyAccessToken = String(d.access_token || '');
    spotifyAccessTokenExpiresAt = Date.now() + Number(d.expires_in || 3600) * 1000;
    return spotifyAccessToken;
}
app.get('/api/artists/me/spotify/search', auth, artistOnly, async (req, res) => {
    try {
        const q = String(req.query.q || '').trim();
        if (q.length < 2)
            return res.status(400).json({ error: 'Informe pelo menos 2 caracteres para pesquisar no Spotify.' });
        const token = await spotifyToken();
        if (!token)
            return res.status(503).json({ error: 'Spotify Artist Mapping ainda não está configurado no servidor. Adicione SPOTIFY_CLIENT_ID e SPOTIFY_CLIENT_SECRET no Render.' });
        const url = `https://api.spotify.com/v1/search?type=artist&limit=10&q=${encodeURIComponent(q)}`;
        const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        if (!r.ok) {
            spotifyAccessToken = null;
            return res.status(502).json({ error: `Spotify respondeu HTTP ${r.status}.` });
        }
        const d = await r.json();
        res.json({ artists: (d.artists?.items || []).map((a) => ({ id: a.id, name: a.name, url: a.external_urls?.spotify || '', image: a.images?.[0]?.url || '', followers: a.followers?.total || 0, genres: a.genres || [] })) });
    }
    catch (e) {
        console.error('Spotify search:', e);
        res.status(502).json({ error: e?.message || 'Não foi possível pesquisar no Spotify.' });
    }
});
app.get('/api/artists/me/spotify/artist/:artistId', auth, artistOnly, async (req, res) => {
    try {
        const id = String(req.params.artistId || '').trim();
        if (!/^[A-Za-z0-9]{10,}$/.test(id))
            return res.status(400).json({ error: 'Spotify Artist ID inválido.' });
        const token = await spotifyToken();
        if (!token)
            return res.status(503).json({ error: 'Spotify Artist Mapping não configurado.' });
        const r = await fetch(`https://api.spotify.com/v1/artists/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` } });
        if (!r.ok)
            return res.status(r.status === 404 ? 404 : 502).json({ error: `Não foi possível validar o artista no Spotify (HTTP ${r.status}).` });
        const a = await r.json();
        res.json({ artist: { id: a.id, name: a.name, url: a.external_urls?.spotify || '', image: a.images?.[0]?.url || '', followers: a.followers?.total || 0, genres: a.genres || [] } });
    }
    catch (e) {
        console.error('Spotify artist:', e);
        res.status(502).json({ error: e?.message || 'Não foi possível validar o artista no Spotify.' });
    }
});
// ===== V10.4.23 Artist Profile Hub + automatic profile sync =====
async function queueArtistProfileSync(artistId, actorUserId) {
    const artist = (await pool.query(`select id,stage_name,legal_name,bio,country,city,photo_url,verification_status from artists where id=$1`, [artistId])).rows[0];
    if (!artist)
        return { queued: 0 };
    const profiles = (await pool.query(`select app.id,app.platform_id,app.profile_mode,app.mapping_status,app.external_artist_id,app.profile_url,p.code platform_code,p.name platform_name from artist_platform_profiles app join distribution_platforms p on p.id=app.platform_id where app.artist_id=$1`, [artistId])).rows;
    let queued = 0;
    const payload = { operation: 'UPDATE_ARTIST_PROFILE', artist: { id: artist.id, stageName: artist.stage_name, legalName: artist.legal_name, bio: artist.bio, country: artist.country, city: artist.city, photoUrl: artist.photo_url, verificationStatus: artist.verification_status }, updatedAt: new Date().toISOString() };
    for (const profile of profiles) {
        if (profile.profile_mode !== 'EXISTING' && profile.mapping_status !== 'VERIFIED')
            continue;
        const key = `${profile.id}:${new Date().toISOString().slice(0, 10)}:${node_crypto_1.default.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24)}`;
        await pool.query(`insert into artist_profile_sync_jobs(artist_id,artist_platform_profile_id,platform_id,status,idempotency_key,payload,last_error,created_at,updated_at) values($1,$2,$3,'QUEUED',$4,$5::jsonb,null,now(),now()) on conflict(idempotency_key) do update set payload=excluded.payload,status='QUEUED',last_error=null,updated_at=now()`, [artistId, profile.id, profile.platform_id, key, JSON.stringify(payload)]);
        queued++;
        if (actorUserId)
            await audit(actorUserId, 'ARTIST_PROFILE_SYNC_QUEUED', 'ARTIST_PLATFORM_PROFILE', profile.id, { platform: profile.platform_code });
        // If the partner exposes a JSON connector, attempt the update immediately. DDEX partners remain queued until their profile-update contract is configured.
        try {
            const connector = await resolveDistributionConnector(profile.platform_id, profile.platform_code);
            if (connector.url && connector.protocol === 'JSON') {
                const jr = (await pool.query(`select id from artist_profile_sync_jobs where artist_platform_profile_id=$1 and status='QUEUED' order by created_at desc limit 1`, [profile.id])).rows[0];
                if (jr)
                    await dispatchArtistProfileSyncJob(String(jr.id), actorUserId);
            }
        }
        catch (e) {
            console.error('Artist profile sync:', e);
        }
    }
    return { queued };
}
async function dispatchArtistProfileSyncJob(jobId, actorUserId) {
    const job = (await pool.query(`select j.*,p.code platform_code,p.name platform_name,pc.endpoint_url,pc.protocol,pc.auth_env_key,pc.active from artist_profile_sync_jobs j join distribution_platforms p on p.id=j.platform_id left join distribution_platform_connectors pc on pc.platform_id=j.platform_id and pc.active=true where j.id=$1`, [jobId])).rows[0];
    if (!job)
        throw new Error('Job de sincronização não encontrado.');
    if (job.status === 'SYNCED')
        return { ok: true, status: 'SYNCED' };
    const protocol = String(job.protocol || '').toUpperCase();
    const url = String(job.endpoint_url || '');
    const token = job.auth_env_key ? String(process.env[job.auth_env_key] || '') : '';
    if (!url || protocol !== 'JSON') {
        await pool.query(`update artist_profile_sync_jobs set status='QUEUED',last_error=$1,updated_at=now() where id=$2`, ['Aguardando conector JSON de atualização de perfil.', jobId]);
        return { ok: false, status: 'QUEUED' };
    }
    const requestId = node_crypto_1.default.randomUUID();
    await pool.query(`update artist_profile_sync_jobs set status='SYNCING',attempt_count=coalesce(attempt_count,0)+1,request_id=$1,started_at=now(),updated_at=now() where id=$2`, [requestId, jobId]);
    try {
        const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-BaBuLo-Request-Id': requestId, 'X-BaBuLo-Operation': 'UPDATE_ARTIST_PROFILE', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(job.payload) });
        const body = (await response.text()).slice(0, 12000);
        if (!response.ok)
            throw new Error(body || `HTTP ${response.status}`);
        await pool.query(`update artist_profile_sync_jobs set status='SYNCED',last_http_status=$1,last_error=null,finished_at=now(),updated_at=now() where id=$2`, [response.status, jobId]);
        if (actorUserId)
            await audit(actorUserId, 'ARTIST_PROFILE_SYNCED', 'ARTIST_PLATFORM_PROFILE', job.artist_platform_profile_id, { platform: job.platform_code, httpStatus: response.status });
        return { ok: true, status: 'SYNCED' };
    }
    catch (e) {
        await pool.query(`update artist_profile_sync_jobs set status='FAILED',last_error=$1,finished_at=now(),updated_at=now() where id=$2`, [e?.message || 'Falha de sincronização', jobId]);
        return { ok: false, status: 'FAILED', message: e?.message || 'Falha de sincronização' };
    }
}
// ===== V10.4.24 — Social destinations do not create artist profiles =====
const SOCIAL_CONTENT_DESTINATION_CODES = new Set(['TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE_SHORTS', 'YOUTUBE']);
// ===== V10.4.17 Artist Mapping =====
app.get('/api/artists/me/platform-profiles', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id,stage_name from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    const platforms = (await pool.query(`select id,code,name,active from distribution_platforms where active=true order by name`)).rows.filter((p) => !SOCIAL_CONTENT_DESTINATION_CODES.has(String(p.code || '').toUpperCase()));
    let profiles = (await pool.query(`select app.*,p.code,p.name from artist_platform_profiles app join distribution_platforms p on p.id=app.platform_id where app.artist_id=$1 order by p.name`, [artist.id])).rows;
    for (const profile of profiles) {
        if (String(profile.code).toUpperCase() === 'SPOTIFY' && profile.external_artist_id && !profile.profile_image_url) {
            await enrichSpotifyProfileIdentity(profile);
        }
    }
    profiles = (await pool.query(`select app.*,p.code,p.name from artist_platform_profiles app join distribution_platforms p on p.id=app.platform_id where app.artist_id=$1 order by p.name`, [artist.id])).rows;
    res.json({ artist, platforms, profiles });
});
async function enrichSpotifyProfileIdentity(profile) {
    if (String(profile?.platform_code || profile?.code || '').toUpperCase() !== 'SPOTIFY')
        return profile;
    const artistId = String(profile?.external_artist_id || '').trim();
    if (!artistId)
        return profile;
    try {
        const token = await spotifyToken();
        if (!token)
            return profile;
        const r = await fetch(`https://api.spotify.com/v1/artists/${encodeURIComponent(artistId)}`, { headers: { Authorization: `Bearer ${token}` } });
        if (!r.ok)
            return profile;
        const a = await r.json();
        const image = a.images?.[0]?.url || null;
        const url = a.external_urls?.spotify || profile.profile_url || null;
        await pool.query(`update artist_platform_profiles set profile_image_url=$1,external_artist_name=$2,profile_url=coalesce($3,profile_url),updated_at=now() where id=$4`, [image, a.name || null, url, profile.id]);
        return { ...profile, profile_image_url: image, external_artist_name: a.name || profile.external_artist_name, profile_url: url };
    }
    catch {
        return profile;
    }
}
app.post('/api/artists/me/platform-profiles/auto-discover', auth, artistOnly, async (req, res) => {
    try {
        const artist = (await pool.query('select id,stage_name from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
        if (!artist)
            return res.status(404).json({ error: 'Perfil de artista não encontrado' });
        const platforms = (await pool.query(`select id,code,name,active from distribution_platforms where active=true order by name`)).rows.filter((p) => !SOCIAL_CONTENT_DESTINATION_CODES.has(String(p.code || '').toUpperCase()));
        let discovered = 0, review = 0;
        const existingProfiles = (await pool.query(`select app.id,app.platform_id,app.profile_mode,app.mapping_status,app.external_artist_id,app.profile_url,app.profile_image_url,app.external_artist_name,p.code platform_code,p.name platform_name from artist_platform_profiles app join distribution_platforms p on p.id=app.platform_id where app.artist_id=$1 order by p.name`, [artist.id])).rows;
        const confirmedProfiles = existingProfiles.filter((x) => String(x.mapping_status).toUpperCase() === 'VERIFIED');
        const discoverySeeds = existingProfiles.filter((x) => String(x.profile_mode).toUpperCase() === 'EXISTING' && (String(x.profile_url || '').trim() || String(x.external_artist_id || '').trim())).map((x) => ({ platformCode: x.platform_code, platformName: x.platform_name, externalArtistId: x.external_artist_id || null, profileUrl: x.profile_url || null, profileImageUrl: x.profile_image_url || null, externalArtistName: x.external_artist_name || null, mappingStatus: x.mapping_status }));
        const discoveryUrl = String(process.env.ARTIST_DISCOVERY_URL || '').trim();
        if (discoveryUrl) {
            const token = String(process.env.ARTIST_DISCOVERY_TOKEN || '');
            const rr = await fetch(discoveryUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ artist: { id: artist.id, stageName: artist.stage_name, legalName: (await pool.query('select legal_name from artists where id=$1', [artist.id])).rows[0]?.legal_name || null, country: (await pool.query('select country from artists where id=$1', [artist.id])).rows[0]?.country || null, city: (await pool.query('select city from artists where id=$1', [artist.id])).rows[0]?.city || null }, seedProfiles: discoverySeeds, confirmedProfiles: confirmedProfiles.map((x) => ({ platformCode: x.platform_code, externalArtistId: x.external_artist_id || null, profileUrl: x.profile_url || null, profileImageUrl: x.profile_image_url || null, externalArtistName: x.external_artist_name || null })), platforms: platforms.map((p) => ({ code: p.code, name: p.name })) }) });
            if (rr.ok) {
                const d = await rr.json();
                for (const x of Array.isArray(d.profiles) ? d.profiles : []) {
                    const p = platforms.find((v) => String(v.code).toUpperCase() === String(x.platformCode || x.code || '').toUpperCase());
                    if (!p)
                        continue;
                    const externalArtistId = String(x.externalArtistId || x.id || '').trim();
                    const profileUrl = String(x.profileUrl || x.url || '').trim();
                    const profileImageUrl = String(x.profileImageUrl || x.image || x.imageUrl || '').trim();
                    const externalArtistName = String(x.externalArtistName || x.name || '').trim();
                    if (!externalArtistId && !profileUrl)
                        continue;
                    await pool.query(`insert into artist_platform_profiles(artist_id,platform_id,profile_mode,profile_url,external_artist_id,profile_image_url,external_artist_name,mapping_status,notes) values($1,$2,'EXISTING',$3,$4,$5,$6,'PENDING',$7) on conflict(artist_id,platform_id) do update set profile_mode='EXISTING',profile_url=excluded.profile_url,external_artist_id=excluded.external_artist_id,profile_image_url=excluded.profile_image_url,external_artist_name=excluded.external_artist_name,mapping_status=case when artist_platform_profiles.mapping_status='VERIFIED' and (coalesce(artist_platform_profiles.external_artist_id,'')=coalesce(excluded.external_artist_id,'') or coalesce(artist_platform_profiles.profile_url,'')=coalesce(excluded.profile_url,'')) then 'VERIFIED' else 'PENDING' end,verified_by=case when artist_platform_profiles.mapping_status='VERIFIED' and (coalesce(artist_platform_profiles.external_artist_id,'')=coalesce(excluded.external_artist_id,'') or coalesce(artist_platform_profiles.profile_url,'')=coalesce(excluded.profile_url,'')) then artist_platform_profiles.verified_by else null end,verified_at=case when artist_platform_profiles.mapping_status='VERIFIED' and (coalesce(artist_platform_profiles.external_artist_id,'')=coalesce(excluded.external_artist_id,'') or coalesce(artist_platform_profiles.profile_url,'')=coalesce(excluded.profile_url,'')) then artist_platform_profiles.verified_at else null end,updated_at=now()`, [artist.id, p.id, profileUrl || null, externalArtistId || null, profileImageUrl || null, externalArtistName || null, 'Identificado automaticamente; usa o perfil central e os perfis já encontrados como referência; aguarda confirmação.']);
                    discovered++;
                }
            }
            else
                review++;
        }
        const spotify = platforms.find((p) => String(p.code).toUpperCase() === 'SPOTIFY');
        const st = await spotifyToken();
        if (spotify && st) {
            const q = String(artist.stage_name || '').trim();
            if (q.length >= 2) {
                const rr = await fetch(`https://api.spotify.com/v1/search?type=artist&limit=10&q=${encodeURIComponent(q)}`, { headers: { Authorization: `Bearer ${st}` } });
                if (rr.ok) {
                    const d = await rr.json();
                    const items = d.artists?.items || [];
                    const norm = (v) => v.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
                    const exact = items.filter((a) => norm(String(a.name || '')) === norm(q));
                    if (exact.length === 1) {
                        const a = exact[0];
                        await pool.query(`insert into artist_platform_profiles(artist_id,platform_id,profile_mode,profile_url,external_artist_id,profile_image_url,external_artist_name,mapping_status,notes) values($1,$2,'EXISTING',$3,$4,$5,$6,'PENDING',$7) on conflict(artist_id,platform_id) do update set profile_mode='EXISTING',profile_url=excluded.profile_url,external_artist_id=excluded.external_artist_id,profile_image_url=excluded.profile_image_url,external_artist_name=excluded.external_artist_name,mapping_status=case when artist_platform_profiles.mapping_status='VERIFIED' and (coalesce(artist_platform_profiles.external_artist_id,'')=coalesce(excluded.external_artist_id,'') or coalesce(artist_platform_profiles.profile_url,'')=coalesce(excluded.profile_url,'')) then 'VERIFIED' else 'PENDING' end,verified_by=case when artist_platform_profiles.mapping_status='VERIFIED' and (coalesce(artist_platform_profiles.external_artist_id,'')=coalesce(excluded.external_artist_id,'') or coalesce(artist_platform_profiles.profile_url,'')=coalesce(excluded.profile_url,'')) then artist_platform_profiles.verified_by else null end,verified_at=case when artist_platform_profiles.mapping_status='VERIFIED' and (coalesce(artist_platform_profiles.external_artist_id,'')=coalesce(excluded.external_artist_id,'') or coalesce(artist_platform_profiles.profile_url,'')=coalesce(excluded.profile_url,'')) then artist_platform_profiles.verified_at else null end,updated_at=now()`, [artist.id, spotify.id, a.external_urls?.spotify || null, a.id, a.images?.[0]?.url || null, a.name || null, 'Identificado automaticamente no Spotify; usa nome, ID e imagem como referência para a varredura das restantes plataformas.']);
                        discovered++;
                    }
                    else if (items.length)
                        review++;
                }
            }
        }
        await audit(req.user.id, 'ARTIST_PLATFORM_PROFILES_AUTO_DISCOVERED', 'ARTIST', artist.id, { discovered, review });
        res.json({ ok: true, discovered, review, message: discovered ? `${discovered} perfil(is) identificado(s) automaticamente. Os restantes ficam a verificar.` : 'Nenhum perfil pôde ser confirmado automaticamente com as integrações disponíveis. A BaBuLo não pede links individuais.' });
    }
    catch (e) {
        console.error('Auto discover artist profiles:', e);
        res.status(502).json({ error: e?.message || 'Não foi possível identificar os perfis automaticamente.' });
    }
});
function extractSpotifyArtistId(value) {
    const v = String(value || '').trim();
    const m = v.match(/spotify\.com\/(?:intl-[^/]+\/)?artist\/([A-Za-z0-9]+)/i);
    return m?.[1] || '';
}
app.put('/api/artists/me/platform-profiles/:platformId', auth, artistOnly, async (req, res) => {
    const { profileMode = 'NEW', profileUrl = '', externalArtistId = '', notes = '' } = req.body || {};
    if (!['NEW', 'EXISTING'].includes(String(profileMode)))
        return res.status(400).json({ error: 'Modo de perfil inválido' });
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    const platform = (await pool.query('select id,code,name from distribution_platforms where id=$1 and active=true', [req.params.platformId])).rows[0];
    if (!artist || !platform)
        return res.status(404).json({ error: 'Artista ou plataforma não encontrada' });
    if (SOCIAL_CONTENT_DESTINATION_CODES.has(String(platform.code || '').toUpperCase()))
        return res.status(400).json({ error: 'Esta plataforma social não utiliza perfil de artista criado pela BaBuLo. A música será tratada como destino de conteúdo/biblioteca.' });
    if (String(profileMode) === 'EXISTING' && !String(profileUrl || '').trim() && !String(externalArtistId || '').trim())
        return res.status(400).json({ error: 'Para um perfil existente, informe o link do perfil ou o ID oficial do artista.' });
    let normalizedExternalArtistId = String(externalArtistId || '').trim();
    let externalArtistName = null;
    let profileImageUrl = null;
    let normalizedProfileUrl = String(profileUrl || '').trim() || null;
    if (String(platform.code).toUpperCase() === 'SPOTIFY' && String(profileMode) === 'EXISTING') {
        if (!normalizedExternalArtistId && normalizedProfileUrl)
            normalizedExternalArtistId = extractSpotifyArtistId(normalizedProfileUrl);
        if (normalizedExternalArtistId) {
            try {
                const tokenSpotify = await spotifyToken();
                if (tokenSpotify) {
                    const sr = await fetch(`https://api.spotify.com/v1/artists/${encodeURIComponent(normalizedExternalArtistId)}`, { headers: { Authorization: `Bearer ${tokenSpotify}` } });
                    if (sr.ok) {
                        const sa = await sr.json();
                        externalArtistName = sa.name || null;
                        profileImageUrl = sa.images?.[0]?.url || null;
                        normalizedProfileUrl = sa.external_urls?.spotify || normalizedProfileUrl;
                    }
                }
            }
            catch { }
        }
    }
    const status = String(profileMode) === 'NEW' ? 'PENDING' : 'PENDING';
    const q = await pool.query(`insert into artist_platform_profiles(artist_id,platform_id,profile_mode,profile_url,external_artist_id,profile_image_url,external_artist_name,mapping_status,notes) values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict(artist_id,platform_id) do update set profile_mode=excluded.profile_mode,profile_url=excluded.profile_url,external_artist_id=excluded.external_artist_id,profile_image_url=coalesce(excluded.profile_image_url,artist_platform_profiles.profile_image_url),external_artist_name=coalesce(excluded.external_artist_name,artist_platform_profiles.external_artist_name),mapping_status=excluded.mapping_status,verified_by=null,verified_at=null,notes=excluded.notes,updated_at=now() returning *`, [artist.id, platform.id, String(profileMode), normalizedProfileUrl, normalizedExternalArtistId || null, profileImageUrl, externalArtistName, status, String(notes || '').trim() || null]);
    await audit(req.user.id, 'ARTIST_PLATFORM_PROFILE_SAVED', 'ARTIST_PLATFORM_PROFILE', q.rows[0].id, { platform: platform.code, profileMode });
    res.json({ profile: q.rows[0], message: String(profileMode) === 'EXISTING' ? 'Perfil guardado e enviado para validação de Artist Mapping.' : 'A BaBuLo criará/mappingeará um novo perfil quando o conector oficial estiver disponível.' });
});
// V10.4.28 — confirmação do perfil externo pelo próprio artista.
// Esta confirmação é uma declaração do artista para o Artist Mapping operacional;
// não substitui a verificação oficial da plataforma externa.
app.post('/api/artists/me/platform-profiles/:platformId/confirm', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    const p = (await pool.query(`select app.*,dp.code,dp.name from artist_platform_profiles app join distribution_platforms dp on dp.id=app.platform_id where app.artist_id=$1 and app.platform_id=$2 limit 1`, [artist.id, req.params.platformId])).rows[0];
    if (!p)
        return res.status(404).json({ error: 'Perfil externo não encontrado' });
    if (String(p.profile_mode) !== 'EXISTING')
        return res.status(400).json({ error: 'A confirmação aplica-se a perfis externos existentes.' });
    if (!String(p.profile_url || '').trim() && !String(p.external_artist_id || '').trim())
        return res.status(400).json({ error: 'Este perfil ainda não tem link ou ID externo.' });
    if (String(p.code).toUpperCase() === 'SPOTIFY' && p.external_artist_id) {
        await enrichSpotifyProfileIdentity(p);
    }
    const q = await pool.query(`update artist_platform_profiles set mapping_status='VERIFIED',verified_by=$1,verified_at=now(),notes=coalesce(nullif(notes,''),'') || case when coalesce(notes,'')='' then 'Confirmado pelo próprio artista.' else ' Confirmado pelo próprio artista.' end,updated_at=now() where id=$2 returning *`, [req.user.id, p.id]);
    // Liberta entregas que estavam bloqueadas apenas por este mapping.
    await pool.query(`update distribution_deliveries set mapping_status='VERIFIED',status='READY',error_code=null,error_message=null,updated_at=now() where artist_profile_id=$1 and status='MAPPING_REQUIRED'`, [p.id]);
    // Se todas as entregas de um pedido estiverem prontas, o pedido volta a READY.
    await pool.query(`update distribution_orders o set status='READY',updated_at=now()
    where o.id in (select distinct d.order_id from distribution_deliveries d where d.artist_profile_id=$1)
      and not exists (select 1 from distribution_deliveries d2 where d2.order_id=o.id and d2.status='MAPPING_REQUIRED')`, [p.id]);
    await audit(req.user.id, 'ARTIST_PLATFORM_PROFILE_CONFIRMED', 'ARTIST_PLATFORM_PROFILE', p.id, { platform: p.code, method: 'ARTIST_SELF_CONFIRMATION' });
    res.json({ ok: true, profile: q.rows[0], message: `Perfil ${p.name} confirmado por ti. Agora este perfil pode ser usado no Artist Mapping.` });
});
app.post('/api/artists/me/platform-profiles/:platformId/reject', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    if (!artist)
        return res.status(404).json({ error: 'Perfil de artista não encontrado' });
    const p = (await pool.query(`select app.*,dp.code,dp.name from artist_platform_profiles app join distribution_platforms dp on dp.id=app.platform_id where app.artist_id=$1 and app.platform_id=$2 limit 1`, [artist.id, req.params.platformId])).rows[0];
    if (!p)
        return res.status(404).json({ error: 'Perfil externo não encontrado' });
    const reason = String(req.body?.reason || 'Perfil rejeitado pelo artista').trim() || 'Perfil rejeitado pelo artista';
    const q = await pool.query(`update artist_platform_profiles set mapping_status='REJECTED',verified_by=$1,verified_at=now(),notes=$2,updated_at=now() where id=$3 returning *`, [req.user.id, reason, p.id]);
    await pool.query(`update distribution_deliveries set mapping_status='REJECTED',status='MAPPING_REQUIRED',error_code='ARTIST_MAPPING_REJECTED',error_message=$1,updated_at=now() where artist_profile_id=$2`, [reason, p.id]);
    await pool.query(`update distribution_orders o set status='MAPPING_REQUIRED',updated_at=now() where o.id in (select distinct d.order_id from distribution_deliveries d where d.artist_profile_id=$1)`, [p.id]);
    await audit(req.user.id, 'ARTIST_PLATFORM_PROFILE_REJECTED', 'ARTIST_PLATFORM_PROFILE', p.id, { platform: p.code, reason });
    res.json({ ok: true, profile: q.rows[0], message: `Perfil ${p.name} rejeitado. Podes associar outro perfil.` });
});
app.delete('/api/artists/me/platform-profiles/:platformId', auth, artistOnly, async (req, res) => {
    const artist = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0];
    await pool.query('delete from artist_platform_profiles where artist_id=$1 and platform_id=$2', [artist?.id, req.params.platformId]);
    res.json({ ok: true });
});
// Monitorização operacional do motor de distribuição (ADMIN com RELEASES; OWNER pode consultar).
app.get('/api/admin/distribution/orders', auth, requireAdminPermission('RELEASES'), async (req, res) => {
    const status = String(req.query.status || '');
    const params = [];
    let where = '';
    if (status) {
        params.push(status);
        where = `where o.status=$${params.length}`;
    }
    const orders = (await pool.query(`select o.*,r.title release_title,a.stage_name,(select count(*) from distribution_deliveries d where d.order_id=o.id)::int platform_count,(select count(*) from distribution_deliveries d where d.order_id=o.id and d.status='PUBLISHED')::int published_count from distribution_orders o join releases r on r.id=o.release_id join artists a on a.id=o.artist_id ${where} order by o.created_at desc limit 200`, params)).rows;
    res.json({ orders });
});
app.get('/api/admin/distribution/orders/:id', auth, requireAdminPermission('RELEASES'), async (req, res) => {
    const o = (await pool.query(`select o.*,r.title release_title,r.type release_type,r.upc,r.ean,r.release_date,a.stage_name from distribution_orders o join releases r on r.id=o.release_id join artists a on a.id=o.artist_id where o.id=$1`, [req.params.id])).rows[0];
    if (!o)
        return res.status(404).json({ error: 'Pedido de distribuição não encontrado' });
    const deliveries = (await pool.query(`select d.*,p.code,p.name,app.profile_mode,app.mapping_status profile_mapping_status,app.external_artist_id profile_external_artist_id,app.profile_url profile_url from distribution_deliveries d join distribution_platforms p on p.id=d.platform_id left join artist_platform_profiles app on app.id=d.artist_profile_id where d.order_id=$1 order by p.name`, [o.id])).rows;
    res.json({ order: o, deliveries });
});
app.post('/api/admin/distribution/deliveries/:id/mapping-decision', auth, requireAdminPermission('RELEASES'), async (req, res) => {
    const { decision, reason = '' } = req.body || {};
    if (!['VERIFIED', 'REJECTED'].includes(String(decision)))
        return res.status(400).json({ error: 'Decisão de mapping inválida' });
    const d = (await pool.query(`select d.id,d.order_id,d.platform_id,d.artist_profile_id,o.artist_id,p.code,p.name from distribution_deliveries d join distribution_orders o on o.id=d.order_id join distribution_platforms p on p.id=d.platform_id where d.id=$1`, [req.params.id])).rows[0];
    if (!d)
        return res.status(404).json({ error: 'Entrega não encontrada' });
    if (!d.artist_profile_id)
        return res.status(400).json({ error: 'Esta entrega não tem um perfil externo indicado.' });
    await pool.query(`update artist_platform_profiles set mapping_status=$1,verified_by=$2,verified_at=now(),notes=$3,updated_at=now() where id=$4`, [decision, req.user.id, String(reason || '').trim() || null, d.artist_profile_id]);
    const next = decision === 'VERIFIED' ? 'READY' : 'MAPPING_REQUIRED';
    await pool.query(`update distribution_deliveries set mapping_status=$1,status=$2,error_code=case when $2='MAPPING_REQUIRED' then 'ARTIST_MAPPING_REJECTED' else null end,error_message=case when $2='MAPPING_REQUIRED' then $3 else null end,updated_at=now() where id=$4`, [decision, next, String(reason || 'Mapping rejeitado'), d.id]);
    await distHistory(d.order_id, d.id, 'MAPPING_REQUIRED', next, decision === 'VERIFIED' ? `Artist Mapping confirmado para ${d.name}` : `Artist Mapping rejeitado para ${d.name}`, req.user.id);
    await audit(req.user.id, 'ARTIST_MAPPING_DECISION', 'DISTRIBUTION_DELIVERY', d.id, { decision, reason: reason || null, platform: d.code });
    res.json({ ok: true, status: next });
});
app.get('/api/distribution/platforms', async (_q, res) => res.json({ platforms: (await pool.query(`select id,code,name,active,requires_isrc,requires_upc,status from distribution_platforms where active=true order by name`)).rows }));
app.post('/api/distribution/orders', auth, artistOnly, async (req, res) => { const { releaseId, productCode, platformIds = [] } = req.body || {}; if (!releaseId || !DIST_PRODUCTS.includes(productCode) || !Array.isArray(platformIds) || !platformIds.length)
    return res.status(400).json({ error: 'releaseId, pacote e plataformas são obrigatórios' }); const a = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0]; if (!a)
    return res.status(404).json({ error: 'Perfil de artista não encontrado' }); const r = (await pool.query(`select r.*,a.id artist_id from releases r join artists a on a.id=r.primary_artist_id where r.id=$1 and a.user_id=$2`, [releaseId, req.user.id])).rows[0]; if (!r)
    return res.status(404).json({ error: 'Lançamento não encontrado' }); if (r.status !== 'APPROVED' || r.preflight_status !== 'PASSED')
    return res.status(400).json({ error: 'O lançamento precisa estar aprovado e com preflight aprovado.' }); const prod = (await pool.query(`select code,amount,currency from payment_products where code=$1 and service_type='DISTRIBUTION' and active=true`, [productCode])).rows[0]; if (!prod)
    return res.status(400).json({ error: 'Pacote inválido' }); const ps = (await pool.query(`select * from distribution_platforms where id=any($1::uuid[]) and active=true`, [platformIds])).rows; if (ps.length !== platformIds.length)
    return res.status(400).json({ error: 'Plataforma inválida' }); const tracks = (await pool.query(`select isrc,isrc_status from tracks where primary_release_id=$1`, [r.id])).rows; if (!tracks.length)
    return res.status(400).json({ error: 'O lançamento precisa ter faixas' }); if (ps.some((x) => x.requires_isrc) && tracks.some((x) => !x.isrc && x.isrc_status !== 'ASSIGNED'))
    return res.status(400).json({ error: 'As plataformas selecionadas exigem ISRC.' }); const c = await pool.connect(); try {
    await c.query('begin');
    const o = (await c.query(`insert into distribution_orders(release_id,artist_id,product_code,amount,currency) values($1,$2,$3,$4,$5) returning *`, [r.id, a.id, prod.code, prod.amount, prod.currency])).rows[0];
    let mappingRequired = false;
    for (const x of ps) {
        const profile = (await c.query(`select * from artist_platform_profiles where artist_id=$1 and platform_id=$2 limit 1`, [a.id, x.id])).rows[0] || null;
        const mappingStatus = profile?.profile_mode === 'EXISTING' ? (profile.mapping_status || 'PENDING') : 'NOT_REQUIRED';
        const deliveryStatus = profile?.profile_mode === 'EXISTING' && mappingStatus !== 'VERIFIED' ? 'MAPPING_REQUIRED' : 'READY';
        if (deliveryStatus === 'MAPPING_REQUIRED')
            mappingRequired = true;
        const d = (await c.query(`insert into distribution_deliveries(order_id,platform_id,artist_profile_id,mapping_status,external_artist_id,artist_profile_url,status) values($1,$2,$3,$4,$5,$6,$7) returning id`, [o.id, x.id, profile?.id || null, mappingStatus, profile?.external_artist_id || null, profile?.profile_url || null, deliveryStatus])).rows[0];
        await c.query(`insert into distribution_history(order_id,delivery_id,new_status,message,actor_user_id) values($1,$2,$3,$4,$5)`, [o.id, d.id, deliveryStatus, deliveryStatus === 'MAPPING_REQUIRED' ? `Artist Mapping pendente para ${x.name}` : `Entrega criada para ${x.name}`, req.user.id]);
    }
    if (mappingRequired)
        await c.query(`update distribution_orders set status='MAPPING_REQUIRED',updated_at=now() where id=$1`, [o.id]);
    await c.query('commit');
    await audit(req.user.id, 'DISTRIBUTION_ORDER_CREATED', 'DISTRIBUTION_ORDER', o.id, { releaseId, productCode });
    res.status(201).json({ order: o, platforms: ps });
}
catch (e) {
    await c.query('rollback');
    res.status(500).json({ error: 'Não foi possível criar a distribuição' });
}
finally {
    c.release();
} });
app.get('/api/distribution/orders', auth, artistOnly, async (req, res) => { const a = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0]; if (!a)
    return res.status(404).json({ error: 'Perfil não encontrado' }); res.json({ orders: (await pool.query(`select o.*,r.title release_title,r.type release_type,(select count(*) from distribution_deliveries d where d.order_id=o.id)::int platform_count,(select count(*) from distribution_deliveries d where d.order_id=o.id and d.status='PUBLISHED')::int published_count from distribution_orders o join releases r on r.id=o.release_id where o.artist_id=$1 order by o.created_at desc`, [a.id])).rows }); });
app.get('/api/distribution/orders/:id', auth, artistOnly, async (req, res) => { const o = (await pool.query(`select o.*,r.title release_title,r.type release_type,r.upc,r.ean,r.release_date,a.stage_name from distribution_orders o join releases r on r.id=o.release_id join artists a on a.id=o.artist_id where o.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0]; if (!o)
    return res.status(404).json({ error: 'Pedido não encontrado' }); res.json({ order: o, deliveries: (await pool.query(`select d.*,p.code,p.name,p.status platform_status from distribution_deliveries d join distribution_platforms p on p.id=d.platform_id where d.order_id=$1 order by p.name`, [o.id])).rows, history: (await pool.query(`select h.*,u.email actor_email from distribution_history h left join users u on u.id=h.actor_user_id where h.order_id=$1 order by h.created_at desc`, [o.id])).rows }); });
app.post('/api/distribution/orders/:id/submit', auth, artistOnly, async (req, res) => { const o = (await pool.query(`select o.* from distribution_orders o join artists a on a.id=o.artist_id where o.id=$1 and a.user_id=$2`, [req.params.id, req.user.id])).rows[0]; if (!o)
    return res.status(404).json({ error: 'Pedido não encontrado' }); if (!['READY', 'FAILED'].includes(o.status))
    return res.status(400).json({ error: o.status === 'MAPPING_REQUIRED' ? 'Existem plataformas sem Artist Mapping confirmado.' : 'Estado atual não permite submissão' }); const ds = (await pool.query(`select d.*,p.name from distribution_deliveries d join distribution_platforms p on p.id=d.platform_id where d.order_id=$1 and d.status in ('READY','FAILED')`, [o.id])).rows; if (!ds.length)
    return res.status(400).json({ error: 'Nenhuma entrega está pronta para submissão.' }); await pool.query(`update distribution_orders set status='SUBMITTED',submitted_at=now(),error=null,updated_at=now() where id=$1`, [o.id]); for (const d of ds) {
    await pool.query(`update distribution_deliveries set status='SUBMITTED',submitted_at=now(),error_code=null,error_message=null,updated_at=now() where id=$1`, [d.id]);
    await distHistory(o.id, d.id, d.status, 'SUBMITTED', `Entrega enviada para ${d.name}`, req.user.id);
    await createDistributionJob(d.id);
} const configured = ds.filter((d) => d.status !== 'PUBLISHED' && d.name !== 'BaBuLo Play' && Boolean(connectorEnv(d.code, 'URL'))); const results = []; for (const d of configured) {
    const j = (await pool.query(`select id from distribution_jobs where delivery_id=$1 order by created_at desc limit 1`, [d.id])).rows[0];
    if (j)
        results.push(await dispatchDistributionJob(j.id, req.user.id));
} const failed = results.filter((x) => x.status === 'FAILED').length; await audit(req.user.id, 'DISTRIBUTION_ORDER_SUBMITTED', 'DISTRIBUTION_ORDER', o.id, { configuredConnectors: configured.length, failed }); res.json({ ok: true, status: failed ? 'FAILED' : configured.length ? 'PROCESSING' : 'SUBMITTED', message: configured.length ? 'Entregas enviadas aos conectores configurados.' : 'Pedidos colocados na fila. Configure os conectores oficiais para envio automático.', connectorResults: results }); });
app.post('/api/distribution/orders/:id/retry/:platformId', auth, artistOnly, async (req, res) => { const d = (await pool.query(`select d.*,o.id order_id,p.name,a.user_id from distribution_deliveries d join distribution_platforms p on p.id=d.platform_id join distribution_orders o on o.id=d.order_id join artists a on a.id=o.artist_id where d.id=$1 and p.id=$2 and a.user_id=$3`, [req.params.id, req.params.platformId, req.user.id])).rows[0]; if (!d)
    return res.status(404).json({ error: 'Entrega não encontrada' }); if (d.status !== 'FAILED')
    return res.status(400).json({ error: 'A entrega não está em falha' }); await pool.query(`update distribution_deliveries set status='READY',error_code=null,error_message=null,updated_at=now() where id=$1`, [d.id]); await distHistory(d.order_id, d.id, 'FAILED', 'READY', `Reenvio solicitado para ${d.name}`, req.user.id); res.json({ ok: true, status: 'READY' }); });
app.post('/api/distribution/catalog-migrations', auth, artistOnly, async (req, res) => { const { releaseId, previousDistributor, oldIsrc, oldUpc, originalReleaseDate, platformLinks = {}, oldStatus } = req.body || {}; if (!releaseId || !previousDistributor)
    return res.status(400).json({ error: 'releaseId e distribuidor anterior são obrigatórios' }); const a = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0]; const r = (await pool.query('select id from releases where id=$1 and primary_artist_id=$2', [releaseId, a?.id])).rows[0]; if (!r)
    return res.status(404).json({ error: 'Lançamento não encontrado' }); const q = await pool.query(`insert into catalog_migrations(release_id,artist_id,previous_distributor,old_isrc,old_upc,original_release_date,platform_links,old_status) values($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [releaseId, a.id, previousDistributor, oldIsrc || null, oldUpc || null, originalReleaseDate || null, JSON.stringify(platformLinks), oldStatus || null]); await audit(req.user.id, 'CATALOG_MIGRATION_CREATED', 'CATALOG_MIGRATION', q.rows[0].id, { preserveIdentity: true }); res.status(201).json({ migration: q.rows[0] }); });
app.get('/api/distribution/catalog-migrations', auth, artistOnly, async (req, res) => { const a = (await pool.query('select id from artists where user_id=$1 limit 1', [req.user.id])).rows[0]; res.json({ migrations: (await pool.query(`select cm.*,r.title release_title from catalog_migrations cm join releases r on r.id=cm.release_id where cm.artist_id=$1 order by cm.created_at desc`, [a?.id])).rows }); });
app.get('/api/owner/distribution/connectors', auth, ownerOnly, async (_q, res) => {
    const rows = (await pool.query(`select pc.*,p.code platform_code,p.name platform_name from distribution_platform_connectors pc join distribution_platforms p on p.id=pc.platform_id order by p.name`)).rows;
    res.json({ connectors: rows.map((x) => ({ ...x, auth_env_key: x.auth_env_key || null, configured: Boolean(x.auth_env_key && process.env[x.auth_env_key]) })) });
});
app.post('/api/owner/distribution/connectors', auth, ownerOnly, async (req, res) => {
    const { platformId, partnerName, endpointUrl, protocol = 'DDEX', authEnvKey, callbackUrl = '', active = true } = req.body || {};
    if (!platformId || !partnerName || !endpointUrl || !authEnvKey)
        return res.status(400).json({ error: 'platformId, parceiro, endpointUrl e authEnvKey são obrigatórios' });
    const p = (await pool.query('select id,code,name from distribution_platforms where id=$1', [platformId])).rows[0];
    if (!p)
        return res.status(404).json({ error: 'Plataforma não encontrada' });
    const q = await pool.query(`insert into distribution_platform_connectors(platform_id,partner_name,endpoint_url,protocol,auth_env_key,callback_url,active) values($1,$2,$3,$4,$5,$6,$7) on conflict(platform_id) do update set partner_name=excluded.partner_name,endpoint_url=excluded.endpoint_url,protocol=excluded.protocol,auth_env_key=excluded.auth_env_key,callback_url=excluded.callback_url,active=excluded.active,updated_at=now() returning *`, [platformId, partnerName, endpointUrl, String(protocol).toUpperCase(), authEnvKey, callbackUrl || null, Boolean(active)]);
    await audit(req.user.id, 'DISTRIBUTION_CONNECTOR_CONFIGURED', 'DISTRIBUTION_CONNECTOR', q.rows[0].id, { platform: p.code, partnerName, protocol: String(protocol).toUpperCase(), authEnvKey });
    res.status(201).json({ connector: q.rows[0] });
});
app.post('/api/owner/distribution/connectors/:id/status', auth, ownerOnly, async (req, res) => { const { active } = req.body || {}; const q = await pool.query('update distribution_platform_connectors set active=$1,updated_at=now() where id=$2 returning *', [Boolean(active), req.params.id]); if (!q.rows[0])
    return res.status(404).json({ error: 'Conector não encontrado' }); await audit(req.user.id, 'DISTRIBUTION_CONNECTOR_STATUS', 'DISTRIBUTION_CONNECTOR', req.params.id, { active: Boolean(active) }); res.json({ connector: q.rows[0] }); });
app.post('/api/owner/distribution/connectors/:id/test', auth, ownerOnly, async (req, res) => { try {
    const x = (await pool.query(`select pc.*,p.code platform_code,p.name platform_name from distribution_platform_connectors pc join distribution_platforms p on p.id=pc.platform_id where pc.id=$1`, [req.params.id])).rows[0];
    if (!x)
        return res.status(404).json({ error: 'Conector não encontrado' });
    const token = x.auth_env_key ? String(process.env[x.auth_env_key] || '') : '';
    if (!token)
        return res.status(400).json({ error: `A variável ${x.auth_env_key} não está configurada no servidor.` });
    const r = await fetch(x.endpoint_url, { method: 'HEAD', headers: { Authorization: `Bearer ${token}` } });
    res.json({ ok: r.ok, status: r.status, message: r.ok ? 'Endpoint respondeu corretamente.' : 'Endpoint respondeu, mas não confirmou OK.' });
}
catch (e) {
    res.status(502).json({ error: e?.message || 'Falha ao testar endpoint' });
} });
app.get('/api/admin/distribution/jobs', auth, requireAdminPermission('RELEASES'), async (_q, res) => {
    const jobs = (await pool.query(`select j.*,p.code platform_code,p.name platform_name,r.title release_title,a.stage_name,d.status delivery_status from distribution_jobs j join distribution_platforms p on p.id=j.platform_id join distribution_deliveries d on d.id=j.delivery_id join distribution_orders o on o.id=j.order_id join releases r on r.id=o.release_id join artists a on a.id=o.artist_id order by j.created_at desc limit 200`)).rows;
    res.json({ jobs, connectors: jobs.map((j) => j.platform_code).filter((v, i, a) => a.indexOf(v) === i).map((code) => ({ code, configured: Boolean(connectorEnv(code, 'URL')) })) });
});
app.post('/api/admin/distribution/deliveries/:id/dispatch', auth, requireAdminPermission('RELEASES'), async (req, res) => {
    try {
        const d = (await pool.query(`select id,status from distribution_deliveries where id=$1`, [req.params.id])).rows[0];
        if (!d)
            return res.status(404).json({ error: 'Entrega não encontrada' });
        if (!['READY', 'SUBMITTED', 'FAILED'].includes(d.status))
            return res.status(400).json({ error: 'A entrega não está pronta para envio/reenvio.' });
        const j = await createDistributionJob(d.id, d.status === 'FAILED' ? 'RETRY' : 'DELIVER_RELEASE');
        const result = await dispatchDistributionJob(j.id, req.user.id);
        res.status(result.ok ? 200 : 202).json({ job: j, ...result });
    }
    catch (e) {
        res.status(400).json({ error: e.message || 'Não foi possível enviar a entrega.' });
    }
});
app.post('/api/admin/distribution/jobs/:id/retry', auth, requireAdminPermission('RELEASES'), async (req, res) => { const j = (await pool.query(`select id,delivery_id,status from distribution_jobs where id=$1`, [req.params.id])).rows[0]; if (!j)
    return res.status(404).json({ error: 'Job não encontrado' }); if (j.status !== 'FAILED')
    return res.status(400).json({ error: 'Só é possível repetir jobs em falha.' }); const nj = await createDistributionJob(j.delivery_id, 'RETRY'); const result = await dispatchDistributionJob(nj.id, req.user.id); res.status(result.ok ? 200 : 202).json({ job: nj, ...result }); });
app.get('/api/admin/distribution/deliveries/:id/ddex', auth, requireAdminPermission('RELEASES'), async (req, res) => {
    try {
        const d = (await pool.query(`select d.id,o.release_id from distribution_deliveries d join distribution_orders o on o.id=d.order_id where d.id=$1`, [req.params.id])).rows[0];
        if (!d)
            return res.status(404).json({ error: 'Entrega não encontrada' });
        const pkg = await createDDEXPackage(d.release_id, d.id);
        res.type('application/xml').send(pkg.xml);
    }
    catch (e) {
        res.status(400).json({ error: e.message || 'Não foi possível gerar DDEX' });
    }
});
app.get('/api/admin/distribution/deliveries/:id/ddex-package', auth, requireAdminPermission('RELEASES'), async (req, res) => { const p = (await pool.query(`select dp.*,d.order_id,p.code platform_code from ddex_packages dp join distribution_deliveries d on d.id=dp.delivery_id join distribution_platforms p on p.id=d.platform_id where dp.delivery_id=$1 order by dp.created_at desc limit 1`, [req.params.id])).rows[0]; if (!p)
    return res.status(404).json({ error: 'Pacote DDEX ainda não gerado' }); res.json({ package: p, downloadUrl: `/api/admin/distribution/deliveries/${req.params.id}/ddex` }); });
app.post('/api/connectors/distribution/callback', async (req, res) => { const expected = String(process.env.DIST_CONNECTOR_CALLBACK_TOKEN || ''); if (expected) {
    const auth = String(req.headers.authorization || '');
    if (auth !== `Bearer ${expected}`)
        return res.status(401).json({ error: 'Callback não autorizado' });
} const { jobId, status, externalReleaseId, externalUrl, errorCode, errorMessage } = req.body || {}; if (!jobId || !['DELIVERED', 'PUBLISHED', 'FAILED'].includes(status))
    return res.status(400).json({ error: 'Callback inválido' }); const j = (await pool.query(`select id,delivery_id,order_id,platform_id from distribution_jobs where id=$1`, [jobId])).rows[0]; if (!j)
    return res.status(404).json({ error: 'Job não encontrado' }); await pool.query(`update distribution_jobs set status=$1,last_error=$2,finished_at=now(),updated_at=now() where id=$3`, [status === 'FAILED' ? 'FAILED' : 'SUCCEEDED', errorMessage || null, j.id]); await pool.query(`update distribution_deliveries set status=$1,external_release_id=coalesce($2,external_release_id),external_url=coalesce($3,external_url),error_code=$4,error_message=$5,delivered_at=case when $1 in ('DELIVERED','PUBLISHED') then coalesce(delivered_at,now()) else delivered_at end,published_at=case when $1='PUBLISHED' then now() else published_at end,updated_at=now() where id=$6`, [status, externalReleaseId || null, externalUrl || null, errorCode || null, errorMessage || null, j.delivery_id]); await pool.query(`insert into distribution_connector_logs(job_id,platform_id,direction,http_status,response_body,error_message) values($1,$2,'INBOUND',200,$3,$4)`, [j.id, j.platform_id, JSON.stringify(req.body).slice(0, 12000), errorMessage || null]); await distHistory(j.order_id, j.delivery_id, null, status, `Callback do conector: ${status}`, undefined); const oc = (await pool.query(`select count(*)::int total,count(*) filter(where status='PUBLISHED')::int published,count(*) filter(where status='FAILED')::int failed from distribution_deliveries where order_id=$1`, [j.order_id])).rows[0]; const orderStatus = Number(oc.published) === Number(oc.total) ? 'PUBLISHED' : Number(oc.failed) + Number(oc.published) === Number(oc.total) && Number(oc.failed) > 0 ? 'FAILED' : 'PROCESSING'; await pool.query(`update distribution_orders set status=$1,error=$2,completed_at=case when $1 in ('PUBLISHED','FAILED') then coalesce(completed_at,now()) else completed_at end,updated_at=now() where id=$3`, [orderStatus, errorMessage || null, j.order_id]); res.json({ ok: true, status, orderStatus }); });
app.get('/api/admin/distribution/orders', auth, requireAdminPermission('RELEASES'), async (_q, res) => res.json({ orders: (await pool.query(`select o.*,r.title release_title,a.stage_name from distribution_orders o join releases r on r.id=o.release_id join artists a on a.id=o.artist_id order by o.created_at desc`)).rows }));
app.post('/api/admin/distribution/deliveries/:id/status', auth, requireAdminPermission('RELEASES'), async (req, res) => { const { status, externalReleaseId, externalUrl, errorCode, errorMessage } = req.body || {}; if (!DIST_STATUSES.includes(status))
    return res.status(400).json({ error: 'Estado inválido' }); const d = (await pool.query(`select d.*,o.id order_id,p.name platform_name from distribution_deliveries d join distribution_orders o on o.id=d.order_id join distribution_platforms p on p.id=d.platform_id where d.id=$1`, [req.params.id])).rows[0]; if (!d)
    return res.status(404).json({ error: 'Entrega não encontrada' }); await pool.query(`update distribution_deliveries set status=$1,external_release_id=coalesce($2,external_release_id),external_url=coalesce($3,external_url),error_code=$4,error_message=$5,delivered_at=case when $1='DELIVERED' then now() else delivered_at end,published_at=case when $1='PUBLISHED' then now() else published_at end,updated_at=now() where id=$6`, [status, externalReleaseId || null, externalUrl || null, errorCode || null, errorMessage || null, d.id]); const c = (await pool.query(`select count(*)::int total,count(*) filter(where status='PUBLISHED')::int published,count(*) filter(where status='FAILED')::int failed from distribution_deliveries where order_id=$1`, [d.order_id])).rows[0]; const os = Number(c.published) === Number(c.total) ? 'PUBLISHED' : Number(c.failed) + Number(c.published) === Number(c.total) && Number(c.failed) > 0 ? 'FAILED' : 'PROCESSING'; await pool.query(`update distribution_orders set status=$1,error=$2,completed_at=case when $1 in ('PUBLISHED','FAILED') then now() else completed_at end,updated_at=now() where id=$3`, [os, errorMessage || null, d.order_id]); await distHistory(d.order_id, d.id, d.status, status, `Estado ${d.platform_name}: ${status}`, req.user.id); await audit(req.user.id, 'DISTRIBUTION_DELIVERY_STATUS', 'DISTRIBUTION_DELIVERY', d.id, { status }); res.json({ ok: true, status, orderStatus: os }); });
// V10.4.7 — Owner Advertising / BaBuLo Ads
app.get('/api/owner/ads/overview', auth, ownerOnly, async (_req, res) => {
    const [summary, campaigns, placements] = await Promise.all([
        pool.query(`select count(*) filter(where status='ACTIVE')::int active_campaigns,count(*) filter(where status in ('PENDING_PAYMENT','PENDING_APPROVAL'))::int pending_campaigns,coalesce(sum(budget) filter(where payment_status='PAID'),0) paid_budget,coalesce(sum(spend),0) spend,coalesce(sum(impressions),0)::bigint impressions,coalesce(sum(clicks),0)::bigint clicks,coalesce(sum(video_views),0)::bigint video_views from ad_campaigns`),
        pool.query(`select c.*,coalesce(cr.name,'Sem criativo') creative_name from ad_campaigns c left join lateral (select name from ad_creatives where campaign_id=c.id order by created_at desc limit 1) cr on true order by c.created_at desc limit 100`),
        pool.query(`select * from ad_placements order by active desc,sort_order,name`)
    ]);
    res.json({ summary: summary.rows[0], campaigns: campaigns.rows, placements: placements.rows });
});
app.get('/api/owner/ads/pricing', auth, ownerOnly, async (_req, res) => res.json({ pricing: (await pool.query('select * from ad_pricing order by active desc,sort_order,name')).rows }));
app.post('/api/owner/ads/campaigns/:id/approval', auth, ownerOnly, async (req, res) => {
    const { decision, reason = '' } = req.body || {};
    if (!['APPROVE', 'REJECT'].includes(decision))
        return res.status(400).json({ error: 'Decisão inválida.' });
    const status = decision === 'APPROVE' ? 'ACTIVE' : 'REJECTED';
    const q = await pool.query(`update ad_campaigns set status=$1,rejection_reason=$2,updated_at=now() where id=$3 and status='PENDING_APPROVAL' and payment_status='PAID' returning *`, [status, reason || null, req.params.id]);
    if (!q.rows[0])
        return res.status(404).json({ error: 'Campanha não encontrada ou ainda não está pendente de aprovação.' });
    const ownerMessage = decision === 'APPROVE' ? 'A tua publicidade foi aprovada pelo Owner e já está liberada.' : 'A tua publicidade foi rejeitada pelo Owner. Abre a campanha, corrige e envia novamente.';
    if (q.rows[0].created_by) {
        await pool.query(`insert into admin_notifications(admin_user_id,type,title,message,reference_id) values($1,$2,$3,$4,$5)`, [q.rows[0].created_by, decision === 'APPROVE' ? 'AD_APPROVED' : 'AD_REJECTED', decision === 'APPROVE' ? 'Publicidade aprovada' : 'Publicidade rejeitada', ownerMessage, q.rows[0].id]);
    }
    await audit(req.user.id, decision === 'APPROVE' ? 'OWNER_AD_CAMPAIGN_APPROVED' : 'OWNER_AD_CAMPAIGN_REJECTED', 'AD_CAMPAIGN', req.params.id, { reason });
    res.json({ campaign: q.rows[0], message: decision === 'APPROVE' ? 'Campanha aprovada e liberada automaticamente.' : 'Campanha rejeitada. O ADMIN responsável pode corrigir e reenviar.' });
});
app.post('/api/owner/ads/campaigns/:id/status', auth, ownerOnly, async (req, res) => { const { status, reason = '' } = req.body || {}; if (!['ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED'].includes(status))
    return res.status(400).json({ error: 'O Owner aprova ou monitoriza a campanha; edição fica com o ADMIN de Publicidade.' }); const q = await pool.query(`update ad_campaigns set status=$1,rejection_reason=$2,updated_at=now() where id=$3 and status in ('ACTIVE','PAUSED') returning *`, [status, reason || null, req.params.id]); if (!q.rows[0])
    return res.status(404).json({ error: 'Campanha não encontrada' }); await audit(req.user.id, 'OWNER_AD_CAMPAIGN_MONITOR_STATUS', 'AD_CAMPAIGN', req.params.id, { status, reason }); res.json({ campaign: q.rows[0] }); });
app.get('/api/owner/ads/reports', auth, ownerOnly, async (req, res) => { const from = req.query.from || new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10), to = req.query.to || new Date().toISOString().slice(0, 10); const q = await pool.query(`select c.id,c.name,c.advertiser_name,c.format,c.status,c.budget,c.spend,c.impressions,c.clicks,c.video_views,case when c.impressions>0 then round(c.clicks::numeric*100/c.impressions,2) else 0 end ctr,coalesce(sum(e.value),0) event_value from ad_campaigns c left join ad_events e on e.campaign_id=c.id and e.created_at>=($1::date) and e.created_at<($2::date+interval '1 day') where c.created_at<($2::date+interval '1 day') group by c.id order by c.created_at desc`, [from, to]); res.json({ from, to, reports: q.rows }); });
// API de entrega de anúncios — mesma API para Web, Android e iPhone.
app.get('/api/ads/serve', async (req, res) => {
    const placement = String(req.query.placement || 'HOME_BANNER');
    const country = String(req.query.country || req.headers['cf-ipcountry'] || req.headers['x-country'] || '').toUpperCase();
    const city = String(req.query.city || req.headers['cf-ipcity'] || req.headers['x-city'] || '');
    const token = String(req.headers.authorization || '').startsWith('Bearer ') ? String(req.headers.authorization).slice(7) : '';
    let userId = null;
    let premium = false;
    if (token) {
        try {
            const d = decodeToken(token);
            if (d?.sid) {
                const u = (await pool.query(`select id from users where id=$1 and status='ACTIVE'`, [d.sub])).rows[0];
                if (u) {
                    userId = u.id;
                    premium = Boolean((await pool.query(`select 1 from subscriptions where user_id=$1 and status='ACTIVE' and ends_at>now() limit 1`, [u.id])).rows[0]);
                }
            }
        }
        catch { }
    }
    if (premium)
        return res.json({ ad: null, premium: true });
    const q = await pool.query(`select c.id,c.name,c.advertiser_name,c.format,c.pricing_model,c.destination_url,c.target_country,c.target_city,c.target_audience,cr.id creative_id,cr.name creative_name,cr.asset_url,cr.headline,cr.body_text,cr.cta,cr.destination_url creative_destination from ad_campaigns c join ad_campaign_placements cp on cp.campaign_id=c.id join ad_placements ap on ap.id=cp.placement_id join lateral (select * from ad_creatives where campaign_id=c.id order by created_at desc limit 1) cr on true where c.status='ACTIVE' and ap.code=$1 and c.payment_status='PAID' and now() between c.start_at and c.end_at and (c.target_country is null or c.target_country='' or upper(c.target_country)=$2) and (c.target_city is null or c.target_city='' or lower(c.target_city)=lower($3)) and (c.target_audience='ALL' or c.target_audience='FREE_USERS') order by random() limit 1`, [placement, country, city]);
    if (!q.rows[0])
        return res.json({ ad: null, premium: false });
    const a = q.rows[0];
    await pool.query(`update ad_campaigns set impressions=impressions+1,updated_at=now() where id=$1`, [a.id]);
    await pool.query(`insert into ad_events(campaign_id,creative_id,event_type,user_id,country,city,visitor_key) values($1,$2,'IMPRESSION',$3,$4,$5,$6)`, [a.id, a.creative_id, userId, country || null, city || null, hashToken(userId || `${req.headers['user-agent'] || ''}|${country}|${city}`)]);
    res.json({ ad: { id: a.id, creativeId: a.creative_id, format: a.format, assetUrl: a.asset_url, headline: a.headline, bodyText: a.body_text, cta: a.cta, destinationUrl: a.creative_destination || a.destination_url, advertiserName: a.advertiser_name }, premium: false });
});
app.post('/api/ads/event', async (req, res) => { const { campaignId, creativeId, eventType, value = 0, country = '', city = '', visitorKey = '' } = req.body || {}; if (!campaignId || !['CLICK', 'VIDEO_VIEW', 'INTERACTION'].includes(eventType))
    return res.status(400).json({ error: 'Evento publicitário inválido' }); const key = String(visitorKey || `${req.headers['user-agent'] || ''}|${country}|${city}`).slice(0, 500); const q = await pool.query(`select id,pricing_model from ad_campaigns where id=$1 and status='ACTIVE'`, [campaignId]); if (!q.rows[0])
    return res.status(404).json({ error: 'Campanha não encontrada' }); const c = q.rows[0]; await pool.query(`insert into ad_events(campaign_id,creative_id,event_type,value,country,city,visitor_key) values($1,$2,$3,$4,$5,$6,$7)`, [campaignId, creativeId || null, eventType, Number(value) || 0, country || null, city || null, hashToken(key)]); const field = eventType === 'CLICK' ? 'clicks' : eventType === 'VIDEO_VIEW' ? 'video_views' : null; if (field)
    await pool.query(`update ad_campaigns set ${field}=${field}+1,updated_at=now() where id=$1`, [campaignId]); res.json({ ok: true }); });
// ===== V10.4.33 — DDEX/ERN inbound catalog, assets and controlled publication =====
function ddexDecodeXml(value) {
    return String(value || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
}
function ddexTag(xml, localName) {
    const escaped = localName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`<(?:(?:[A-Za-z0-9_.-]+):)?${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:(?:[A-Za-z0-9_.-]+):)?${escaped}\\s*>`, 'i');
    const m = xml.match(re);
    return m ? ddexDecodeXml(m[1].replace(/<[^>]+>/g, '')) : '';
}
function ddexBlocks(xml, localName) {
    const escaped = localName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`<(?:(?:[A-Za-z0-9_.-]+):)?${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:(?:[A-Za-z0-9_.-]+):)?${escaped}\\s*>`, 'gi');
    return [...String(xml || '').matchAll(re)].map(m => m[1]);
}
function ddexAttr(xml, tag, attr) {
    const re = new RegExp(`<(?:(?:[A-Za-z0-9_.-]+):)?${tag}\\b([^>]*)>`, 'i');
    const m = String(xml || '').match(re);
    if (!m)
        return '';
    const a = m[1].match(new RegExp(`\\b${attr}\\s*=\\s*["']([^"']*)["']`, 'i'));
    return a ? ddexDecodeXml(a[1]) : '';
}
function ddexText(xml, names) { for (const n of names) {
    const v = ddexTag(xml, n);
    if (v)
        return v;
} return ''; }
function ddexDurationMs(value) {
    const m = String(value || '').match(/^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/i);
    if (!m)
        return null;
    return Math.round(((Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0)) * 1000);
}
function parseErnCatalog(xml) {
    const releaseBlocks = ddexBlocks(xml, 'Release');
    const releases = releaseBlocks.map((block, index) => ({
        releaseReference: ddexAttr(block, 'Release', 'ReleaseReference') || `RELEASE_${index + 1}`,
        title: ddexText(block, ['ReferenceTitle', 'TitleText']),
        displayArtist: ddexText(block, ['DisplayArtistName', 'FullName']),
        label: ddexTag(block, 'LabelName'),
        upc: ddexText(block, ['ICPN', 'CatalogNumber']),
        releaseDate: ddexText(block, ['OriginalReleaseDate', 'ReleaseDate']),
        releaseId: ddexTag(block, 'ReleaseId'),
        resourceReferences: ddexBlocks(block, 'ReleaseResourceReference').map((x) => ddexDecodeXml(x.replace(/<[^>]+>/g, ''))).filter(Boolean),
        language: ddexTag(block, 'LanguageAndScriptCode')
    }));
    const recordings = ddexBlocks(xml, 'SoundRecording');
    const tracks = recordings.map((block, index) => ({
        resourceReference: ddexTag(block, 'ResourceReference') || ddexAttr(block, 'SoundRecording', 'ResourceReference') || `TRACK_${index + 1}`,
        title: ddexText(block, ['ReferenceTitle', 'TitleText']),
        displayArtist: ddexText(block, ['DisplayArtistName', 'FullName']),
        isrc: ddexTag(block, 'ISRC'),
        resourceId: ddexTag(block, 'ResourceId'),
        durationMs: ddexDurationMs(ddexTag(block, 'Duration')),
        language: ddexTag(block, 'LanguageAndScriptCode'),
        explicit: /<(?:[A-Za-z0-9_.-]+:)?ParentalWarningType[^>]*>Explicit/i.test(block)
    }));
    const messageType = ddexAttr(xml, 'NewReleaseMessage', 'MessageSchemaVersionId') ? 'NewReleaseMessage' : (ddexTag(xml, 'MessageType') || 'NewReleaseMessage');
    const artworkReferences = [...new Set([...ddexBlocks(xml, 'ReleaseArtwork').map((b) => ddexTag(b, 'ResourceReference')).filter(Boolean), ...ddexBlocks(xml, 'Image').map((b) => ddexTag(b, 'ResourceReference')).filter(Boolean)])];
    return { messageType, releases, tracks, artworkReferences };
}
function ddexInboundAuthorized(req, res, next) {
    const body = typeof req.body === 'string' ? {} : (req.body || {});
    const partner = String(body.partnerCode || req.headers['x-babulo-partner-code'] || '').trim().toUpperCase();
    const partnerKey = partner && /^[A-Z0-9_.-]{2,40}$/.test(partner) ? `DDEX_PARTNER_${partner.replace(/[^A-Z0-9]/g, '_')}_TOKEN` : '';
    const expected = String((partnerKey && process.env[partnerKey]) || process.env.DDEX_INBOUND_API_TOKEN || '');
    if (!expected)
        return res.status(503).json({ error: 'Recepção DDEX desativada. Configure DDEX_INBOUND_API_TOKEN ou o segredo específico do parceiro.' });
    const supplied = String(req.headers['x-babulo-inbound-token'] || req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const a = Buffer.from(supplied), b = Buffer.from(expected);
    if (a.length !== b.length || !node_crypto_1.default.timingSafeEqual(a, b))
        return res.status(401).json({ error: 'Credencial de integração inválida.' });
    next();
}
function validAudioSignature(filePath, ext) {
    const b = Buffer.alloc(16);
    const fd = node_fs_1.default.openSync(filePath, 'r');
    try {
        node_fs_1.default.readSync(fd, b, 0, 16, 0);
    }
    finally {
        node_fs_1.default.closeSync(fd);
    }
    if (ext === '.wav')
        return b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE';
    if (ext === '.flac')
        return b.toString('ascii', 0, 4) === 'fLaC';
    if (ext === '.aiff')
        return b.toString('ascii', 0, 4) === 'FORM' && ['AIFF', 'AIFC'].includes(b.toString('ascii', 8, 12));
    if (ext === '.m4a')
        return b.toString('ascii', 4, 8) === 'ftyp';
    if (ext === '.mp3')
        return b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
    if (ext === '.aac')
        return b[0] === 0xff && (b[1] & 0xf6) === 0xf0;
    return false;
}
function safeDDEXFileName(name) {
    const ext = node_path_1.default.extname(String(name || '')).toLowerCase().replace(/[^.a-z0-9]/g, '');
    return ext.slice(0, 12) || '.bin';
}
async function hashFileSha256(filePath) {
    return await new Promise((resolve, reject) => { const h = node_crypto_1.default.createHash('sha256'); const stream = node_fs_1.default.createReadStream(filePath); stream.on('data', d => h.update(d)); stream.on('error', reject); stream.on('end', () => resolve(h.digest('hex'))); });
}
async function storeInboundAsset(file, key) {
    if (r2) {
        await putR2File(key, file.path, file.mimetype || 'application/octet-stream');
        await node_fs_1.default.promises.unlink(file.path).catch(() => { });
    }
    else {
        await node_fs_1.default.promises.rename(file.path, node_path_1.default.join(uploadDir, key));
    }
}
app.post('/api/inbound/ddex/ern', ddexInboundAuthorized, async (req, res) => {
    try {
        const body = typeof req.body === 'string' ? {} : (req.body || {});
        const xml = String(body.ernXml || body.xml || (typeof req.body === 'string' ? req.body : ''));
        const partner = String(body.partnerCode || req.headers['x-babulo-partner-code'] || '').trim().toUpperCase();
        if (!xml || Buffer.byteLength(xml, 'utf8') > 2 * 1024 * 1024)
            return res.status(xml ? 413 : 400).json({ error: xml ? 'Mensagem ERN excede o limite de 2 MB.' : 'XML ERN obrigatório.' });
        if (/<!DOCTYPE|<!ENTITY/i.test(xml))
            return res.status(400).json({ error: 'Declarações DTD/ENTITY não são permitidas.' });
        if (!/<(?:[A-Za-z0-9_.-]+:)?(?:NewReleaseMessage|PurgeReleaseMessage|CatalogListMessage)\b/i.test(xml))
            return res.status(400).json({ error: 'O conteúdo não parece ser uma mensagem DDEX ERN válida.' });
        if (!partner || !/^[A-Z0-9_.-]{2,40}$/.test(partner))
            return res.status(400).json({ error: 'partnerCode obrigatório (2–40 caracteres alfanuméricos).' });
        const messageId = String(body.messageId || ddexTag(xml, 'MessageId')).trim();
        if (!messageId || messageId.length > 255)
            return res.status(400).json({ error: 'MessageId obrigatório e limitado a 255 caracteres.' });
        const parsed = parseErnCatalog(xml);
        if (!parsed.releases.length || !parsed.tracks.length)
            return res.status(422).json({ error: 'O XML não contém pelo menos um Release e uma SoundRecording reconhecíveis.' });
        const hash = node_crypto_1.default.createHash('sha256').update(xml).digest('hex');
        const senderBlock = ddexBlocks(xml, 'Sender')[0] || xml;
        const senderName = ddexText(senderBlock, ['PartyName', 'FullName']) || String(body.senderName || '');
        const senderPartyId = ddexTag(senderBlock, 'PartyId');
        const result = await pool.query(`insert into inbound_ddex_messages
      (partner_code,message_id,message_type,sender_name,sender_party_id,status,release_count,parsed_catalog,xml_payload,payload_sha256)
      values($1,$2,$3,$4,$5,'NEEDS_REVIEW',$6,$7::jsonb,$8,$9)
      on conflict(partner_code,message_id) do nothing returning id,status,received_at`, [partner, messageId, parsed.messageType, senderName, senderPartyId, parsed.releases.length, JSON.stringify(parsed), xml, hash]);
        if (!result.rows.length) {
            const existing = (await pool.query('select id,status,received_at,payload_sha256 from inbound_ddex_messages where partner_code=$1 and message_id=$2', [partner, messageId])).rows[0];
            if (existing?.payload_sha256 && existing.payload_sha256 !== hash)
                return res.status(409).json({ error: 'MessageId já utilizado por este distribuidor com um XML diferente.' });
            return res.status(200).json({ ok: true, duplicate: true, message: { id: existing.id, status: existing.status, received_at: existing.received_at } });
        }
        res.status(202).json({ ok: true, message: result.rows[0], summary: { releases: parsed.releases.length, tracks: parsed.tracks.length },
            nextStep: 'XML recebido. Envie cada áudio e capa para /api/inbound/ddex/assets usando a referência do recurso; depois o OWNER poderá validar e publicar.' });
    }
    catch (e) {
        console.error('DDEX inbound error:', e);
        res.status(500).json({ error: 'Não foi possível receber a mensagem DDEX.' });
    }
});
app.post('/api/inbound/ddex/assets', ddexInboundAuthorized, ddexAssetUpload.single('file'), async (req, res) => {
    const file = req.file;
    if (file?.path)
        res.on('finish', () => node_fs_1.default.promises.unlink(file.path).catch(() => { }));
    try {
        if (!file)
            return res.status(400).json({ error: 'Ficheiro obrigatório no campo file.' });
        if (process.env.NODE_ENV === 'production' && !r2)
            return res.status(503).json({ error: 'Cloudflare R2 não está configurado. O upload DDEX foi bloqueado para evitar guardar ficheiros apenas no disco temporário do Render.' });
        const partner = String(req.body?.partnerCode || req.headers['x-babulo-partner-code'] || '').trim().toUpperCase();
        const messageId = String(req.body?.messageId || '').trim();
        const resourceReference = String(req.body?.resourceReference || '').trim();
        const assetType = String(req.body?.assetType || '').trim().toUpperCase();
        if (!partner || !messageId || !resourceReference || !['AUDIO', 'ARTWORK'].includes(assetType))
            return res.status(400).json({ error: 'partnerCode, messageId, resourceReference e assetType (AUDIO/ARTWORK) são obrigatórios.' });
        const message = (await pool.query(`select id,status,parsed_catalog from inbound_ddex_messages where partner_code=$1 and message_id=$2`, [partner, messageId])).rows[0];
        if (!message)
            return res.status(404).json({ error: 'Mensagem DDEX não encontrada. Envie primeiro o XML ERN.' });
        if (!['NEEDS_REVIEW', 'RECEIVED'].includes(message.status))
            return res.status(409).json({ error: 'Esta mensagem já não aceita novos ficheiros.' });
        const catalog = typeof message.parsed_catalog === 'string' ? JSON.parse(message.parsed_catalog) : message.parsed_catalog;
        const knownAudio = (catalog?.tracks || []).some((t) => String(t.resourceReference) === resourceReference);
        const knownArtwork = (catalog?.artworkReferences || []).includes(resourceReference) || (catalog?.releases || []).some((r) => (r.resourceReferences || []).includes(resourceReference));
        if (assetType === 'AUDIO' && !knownAudio)
            return res.status(422).json({ error: 'A referência do áudio não existe nas gravações do XML ERN.' });
        if (assetType === 'ARTWORK' && !knownArtwork)
            return res.status(422).json({ error: 'A referência da capa não existe nos recursos do XML ERN.' });
        const existing = (await pool.query(`select id from inbound_ddex_assets where message_id=$1 and resource_reference=$2 and asset_type=$3`, [message.id, resourceReference, assetType])).rows[0];
        if (existing)
            return res.status(409).json({ error: 'Já existe um ficheiro associado a esta referência e tipo.' });
        const ext = safeDDEXFileName(file.originalname);
        const mime = String(file.mimetype || 'application/octet-stream').toLowerCase();
        if (assetType === 'AUDIO' && !['.mp3', '.wav', '.flac', '.m4a', '.aac', '.aiff'].includes(ext))
            return res.status(415).json({ error: 'Formato de áudio não suportado. Use MP3, WAV, FLAC, M4A, AAC ou AIFF.' });
        if (assetType === 'AUDIO' && !validAudioSignature(file.path, ext))
            return res.status(415).json({ error: 'O conteúdo do ficheiro não corresponde ao formato de áudio indicado.' });
        if (assetType === 'ARTWORK' && (!['.jpg', '.jpeg', '.png'].includes(ext) || !mime.startsWith('image/')))
            return res.status(415).json({ error: 'Artwork deve ser JPG, JPEG ou PNG.' });
        if (assetType === 'ARTWORK') {
            const dims = imageDimensions(file.path);
            if (!dims || dims.width !== 600 || dims.height !== 600)
                return res.status(422).json({ error: `A capa deve ter exatamente 600×600 px. Recebido: ${dims ? `${dims.width}×${dims.height}` : 'imagem inválida'}.` });
        }
        const key = `ddex-${message.id}-${node_crypto_1.default.randomUUID()}${ext}`;
        const checksum = await hashFileSha256(file.path);
        await storeInboundAsset(file, key);
        const row = (await pool.query(`insert into inbound_ddex_assets(message_id,resource_reference,asset_type,original_name,storage_key,mime_type,size_bytes,sha256,status)
      values($1,$2,$3,$4,$5,$6,$7,$8,'STORED') returning id,resource_reference,asset_type,original_name,storage_key,mime_type,size_bytes,sha256,status,created_at`, [message.id, resourceReference, assetType, String(file.originalname || 'ficheiro').slice(0, 255), key, mime, Number(file.size || 0), checksum])).rows[0];
        res.status(201).json({ ok: true, asset: row });
    }
    catch (e) {
        if (file?.path)
            await node_fs_1.default.promises.unlink(file.path).catch(() => { });
        console.error('DDEX asset upload error:', e);
        res.status(500).json({ error: 'Não foi possível guardar o ficheiro DDEX.' });
    }
});
app.get('/api/owner/inbound/ddex', auth, ownerOnly, async (_req, res) => {
    const rows = (await pool.query(`select m.id,m.partner_code,m.message_id,m.message_type,m.sender_name,m.sender_party_id,m.status,m.release_count,m.received_at,m.reviewed_at,m.review_note,m.payload_sha256,m.published_release_ids,m.associated_artist_id,ar.stage_name as associated_artist_name,
    (select count(*)::int from inbound_ddex_assets a where a.message_id=m.id) asset_count,
    (select count(*)::int from inbound_ddex_assets a where a.message_id=m.id and a.asset_type='AUDIO') audio_count,
    (select count(*)::int from inbound_ddex_assets a where a.message_id=m.id and a.asset_type='ARTWORK') artwork_count
    from inbound_ddex_messages m left join artists ar on ar.id=m.associated_artist_id order by m.received_at desc limit 200`)).rows;
    res.json({ messages: rows });
});
app.get('/api/owner/inbound/ddex/:id', auth, ownerOnly, async (req, res) => {
    const row = (await pool.query(`select m.id,m.partner_code,m.message_id,m.message_type,m.sender_name,m.sender_party_id,m.status,m.release_count,m.parsed_catalog,m.xml_payload,m.payload_sha256,m.received_at,m.reviewed_at,m.review_note,m.published_release_ids,m.associated_artist_id,ar.stage_name as associated_artist_name
    from inbound_ddex_messages m left join artists ar on ar.id=m.associated_artist_id where m.id=$1`, [req.params.id])).rows[0];
    if (!row)
        return res.status(404).json({ error: 'Mensagem DDEX não encontrada.' });
    const assets = (await pool.query(`select id,resource_reference,asset_type,original_name,storage_key,mime_type,size_bytes,sha256,status,created_at from inbound_ddex_assets where message_id=$1 order by asset_type,resource_reference`, [row.id])).rows;
    const artists = (await pool.query(`select id,stage_name,country,status from artists where status='ACTIVE' order by stage_name limit 500`)).rows;
    res.json({ message: row, assets, artists });
});
app.post('/api/owner/inbound/ddex/:id/decision', auth, ownerOnly, async (req, res) => {
    const status = String(req.body?.status || '').toUpperCase();
    if (!['APPROVED', 'REJECTED'].includes(status))
        return res.status(400).json({ error: 'Decisão inválida.' });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const message = (await client.query(`select * from inbound_ddex_messages where id=$1 for update`, [req.params.id])).rows[0];
        if (!message) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Mensagem DDEX não encontrada.' });
        }
        if (!['RECEIVED', 'NEEDS_REVIEW'].includes(message.status)) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: message.status === 'PUBLISHED' ? 'Este catálogo já foi publicado.' : 'Esta mensagem já foi revista e não aceita outra decisão.' });
        }
        if (status === 'REJECTED') {
            const note = String(req.body?.note || '').trim().slice(0, 2000);
            if (!note) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Indica o motivo da rejeição.' });
            }
            const row = (await client.query(`update inbound_ddex_messages set status='REJECTED',associated_artist_id=null,reviewed_by=$1,reviewed_at=now(),review_note=$2 where id=$3 returning id,status,reviewed_at,review_note`, [req.user.id, note, message.id])).rows[0];
            await client.query('COMMIT');
            await audit(req.user.id, 'DDEX_INBOUND_REJECTED', 'inbound_ddex_message', row.id, { note });
            return res.json({ ok: true, message: row });
        }
        const artistId = String(req.body?.artistId || '');
        if (!artistId) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Selecione o artista BaBuLo ao qual este catálogo pertence.' });
        }
        const artist = (await client.query(`select id,stage_name from artists where id=$1 and status='ACTIVE'`, [artistId])).rows[0];
        if (!artist) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Artista ativo não encontrado.' });
        }
        const catalog = typeof message.parsed_catalog === 'string' ? JSON.parse(message.parsed_catalog) : message.parsed_catalog;
        const assets = (await client.query(`select * from inbound_ddex_assets where message_id=$1 and status='STORED' order by created_at`, [message.id])).rows;
        const audioAssets = assets.filter((a) => a.asset_type === 'AUDIO');
        const artworkAssets = assets.filter((a) => a.asset_type === 'ARTWORK');
        const tracks = Array.isArray(catalog?.tracks) ? catalog.tracks : [];
        const releases = Array.isArray(catalog?.releases) ? catalog.releases : [];
        if (!releases.length || !tracks.length) {
            await client.query('ROLLBACK');
            return res.status(422).json({ error: 'O catálogo não contém lançamentos e faixas reconhecíveis.' });
        }
        const publishedIds = [];
        for (let ri = 0; ri < releases.length; ri++) {
            const rel = releases[ri];
            const relTracks = tracks.filter((t) => Array.isArray(rel.resourceReferences) && rel.resourceReferences.includes(t.resourceReference));
            const selectedTracks = relTracks.length ? relTracks : (releases.length === 1 ? tracks : []);
            if (!selectedTracks.length) {
                await client.query('ROLLBACK');
                return res.status(422).json({ error: `Não foi possível associar faixas ao lançamento “${rel.title || ri + 1}”. Verifique as referências ERN.` });
            }
            const coverRef = (catalog.artworkReferences || []).find((ref) => rel.resourceReferences?.includes(ref));
            const cover = artworkAssets.find((a) => coverRef && a.resource_reference === coverRef) || (releases.length === 1 && artworkAssets.length === 1 ? artworkAssets[0] : null);
            if (!cover) {
                await client.query('ROLLBACK');
                return res.status(422).json({ error: `Falta a capa 600×600 do lançamento “${rel.title || ri + 1}”.` });
            }
            const matched = selectedTracks.map((t) => ({ track: t, asset: audioAssets.find((a) => a.resource_reference === t.resourceReference) }));
            const missing = matched.filter((x) => !x.asset);
            if (missing.length) {
                await client.query('ROLLBACK');
                return res.status(422).json({ error: `Faltam ${missing.length} ficheiro(s) de áudio para o lançamento “${rel.title || ri + 1}”.`, missingResources: missing.map((x) => x.track.resourceReference) });
            }
            const type = selectedTracks.length === 1 ? 'SINGLE' : selectedTracks.length <= 6 ? 'EP' : 'ALBUM';
            const date = /^\d{4}-\d{2}-\d{2}$/.test(String(rel.releaseDate || '')) ? rel.releaseDate : null;
            const release = (await client.query(`insert into releases(title,type,primary_artist_id,language,country,release_date,cover_url,upc,label_name,status,preflight_status,submitted_at)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,'PUBLISHED','PASSED',now()) returning id`, [String(rel.title || 'Lançamento DDEX').slice(0, 255), type, artist.id, rel.language || 'pt', null, date, `/media/${cover.storage_key}`, rel.upc || null, rel.label || message.sender_name || null])).rows[0];
            for (let ti = 0; ti < matched.length; ti++) {
                const { track, asset } = matched[ti];
                const inserted = (await client.query(`insert into tracks(title,duration_ms,track_number,language,isrc,isrc_status,isrc_source,status,primary_release_id)
          values($1,$2,$3,$4,$5,$6,$7,'PUBLISHED',$8) returning id`, [String(track.title || `Faixa ${ti + 1}`).slice(0, 255), track.durationMs || null, ti + 1, track.language || rel.language || 'pt', track.isrc || null, track.isrc ? 'ASSIGNED' : 'PENDING_ASSIGNMENT', track.isrc ? 'DDEX' : 'NOT_PROVIDED', release.id])).rows[0];
                await client.query(`insert into track_artists(track_id,artist_id,role,display_order) values($1,$2,'PRIMARY',0) on conflict do nothing`, [inserted.id, artist.id]);
                const ext = node_path_1.default.extname(String(asset.original_name || asset.storage_key)).replace('.', '').toLowerCase() || 'bin';
                await client.query(`insert into track_files(track_id,storage_key,file_type,format,size_bytes,checksum,status) values($1,$2,'AUDIO',$3,$4,$5,'UPLOADED')`, [inserted.id, asset.storage_key, ext, asset.size_bytes, asset.sha256]);
            }
            publishedIds.push(release.id);
        }
        const note = String(req.body?.note || '').slice(0, 2000);
        const updated = (await client.query(`update inbound_ddex_messages set status='PUBLISHED',associated_artist_id=$5,reviewed_by=$1,reviewed_at=now(),review_note=$2,published_release_ids=$3::jsonb where id=$4 returning id,status,associated_artist_id,reviewed_at,review_note,published_release_ids`, [req.user.id, note, JSON.stringify(publishedIds), message.id, artist.id])).rows[0];
        await client.query(`update inbound_ddex_assets set status='LINKED' where message_id=$1`, [message.id]);
        await client.query('COMMIT');
        await audit(req.user.id, 'DDEX_INBOUND_PUBLISHED', 'inbound_ddex_message', message.id, { artistId, releaseIds: publishedIds });
        return res.json({ ok: true, message: updated, publishedReleaseIds: publishedIds, notice: 'Catálogo aprovado e publicado no catálogo BaBuLo Play.' });
    }
    catch (e) {
        try {
            await client.query('ROLLBACK');
        }
        catch { }
        console.error('DDEX review/publication error:', e);
        return res.status(500).json({ error: e?.message || 'Não foi possível aprovar e publicar o catálogo.' });
    }
    finally {
        client.release();
    }
});
// Garantir que erros inesperados da API nunca chegam ao frontend como HTML.
// Isto evita o erro "Unexpected token '<', '<!DOCTYPE'..." e permite mostrar a causa real.
app.use((err, _req, res, _next) => {
    console.error('Unhandled API error:', err);
    if (res.headersSent)
        return;
    res.status(Number(err?.statusCode || err?.status || 500)).json({
        error: err?.message || 'Erro interno do servidor.',
        code: err?.code || undefined
    });
});
ensureDatabaseSchema()
    .then(() => bootstrapFirstOwner())
    .then(() => app.listen(port, () => console.log(`BaBuLo API running on :${port}`)))
    .catch(() => process.exit(1));
