import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const maxSessionAge = 8 * 60 * 60;
export const adminLoginPattern = '^[a-zA-Z0-9_.-]{3,48}$';
const validLogin = new RegExp(adminLoginPattern);
const randomToken = () => randomBytes(32).toString('hex');
export const normalizeAdminLogin = (login) => login.trim().toLowerCase();

export async function hashAdminPassword(password) {
  const salt = randomBytes(16);
  const result = await derive(password, salt, 64, options);
  return salt.toString('hex') + ':' + result.toString('hex');
}

async function passwordMatches(password, stored) {
  const [salt, expected] = (stored || '0'.repeat(32) + ':' + '0'.repeat(128)).split(':');
  const actual = await derive(password, Buffer.from(salt, 'hex'), 64, options);
  return timingSafeEqual(actual, Buffer.from(expected, 'hex')) && Boolean(stored);
}

export async function bootstrapConfiguredAdmin(data, { required = false } = {}) {
  const login = normalizeAdminLogin(process.env.PSH_ADMIN_LOGIN || '');
  const passwordFile = process.env.PSH_ADMIN_PASSWORD_FILE;
  const supplied = process.env.PSH_ADMIN_PASSWORD;
  if (!required && !login && !passwordFile && !supplied) return;
  if (!validLogin.test(login)) throw new Error('Укажите PSH_ADMIN_LOGIN (3–48 латинских букв, цифр или знаков . _ -)');
  if ((await data.listAdmins()).some((admin) => admin.can_manage_admins)) return;
  const password = passwordFile ? (await readFile(passwordFile, 'utf8')).replace(/\r?\n$/, '') : supplied;
  if (!password || password.length < 12 || password.length > 128) {
    throw new Error('Укажите пароль длиной 12–128 символов в PSH_ADMIN_PASSWORD_FILE или PSH_ADMIN_PASSWORD');
  }
  await data.bootstrapAdmin(login, process.env.PSH_ADMIN_NAME?.trim() || 'Основной администратор', await hashAdminPassword(password));
}

export function adminAuth(data, origin, fail) {
  const cookie = (req) => /(?:^|; *)pshik_admin=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
  const flags = 'Path=/; HttpOnly; SameSite=Strict' + (origin.startsWith('https:') ? '; Secure' : '');
  const attempts = new Map();
  function limit(req) {
    const now = Date.now();
    for (const [ip, record] of attempts) {
      if (record.expires > now) break;
      attempts.delete(ip);
    }
    let record = attempts.get(req.ip);
    if (!record) {
      if (attempts.size >= 10000) fail(429, 'too_many_attempts', 'Повторите вход позже');
      record = { count: 0, expires: now + 60_000 };
      attempts.set(req.ip, record);
    }
    if (++record.count > 6) fail(429, 'too_many_attempts', 'Повторите вход через минуту');
  }

  async function requireAdmin(req) {
    const admin = await data.adminSession(cookie(req));
    if (!admin) fail(401, 'admin_session_required', 'Войдите как администратор');
    return admin;
  }

  return {
    requireAdmin,
    requireManager: async (req) => {
      const admin = await requireAdmin(req);
      if (!admin.can_manage_admins) fail(403, 'admin_management_required', 'Нужны права управления администраторами');
      return admin;
    },
    login: async (req, reply) => {
      limit(req);
      const admin = await data.adminByLogin(normalizeAdminLogin(req.body.login));
      if (!await passwordMatches(req.body.password, admin?.password_hash)) {
        fail(401, 'invalid_credentials', 'Неверный логин или пароль');
      }
      const token = randomToken();
      await data.deleteAdminSession(cookie(req));
      await data.addAdminSession(admin.id, token);
      reply.header('set-cookie', `pshik_admin=${token}; ${flags}; Max-Age=${maxSessionAge}`);
      return { id: admin.id, display_name: admin.display_name, can_manage_admins: admin.can_manage_admins };
    },
    logout: async (req, reply) => {
      await data.deleteAdminSession(cookie(req));
      reply.header('set-cookie', `pshik_admin=; ${flags}; Max-Age=0`);
      return reply.code(204).send();
    },
    activate: async (req, reply) => {
      limit(req);
      const { login, token, password } = req.body;
      const admin = await data.activateAdmin(normalizeAdminLogin(login), token, await hashAdminPassword(password));
      if (!admin) fail(400, 'invalid_invitation', 'Приглашение недействительно или истекло');
      return reply.code(204).send();
    },
    invite: async (req, reply) => {
      const actor = await requireAdmin(req);
      if (!actor.can_manage_admins) fail(403, 'admin_management_required', 'Нужны права управления администраторами');
      const token = randomToken();
      const admin = await data.inviteAdmin(actor.id, { ...req.body, login: normalizeAdminLogin(req.body.login) }, token);
      return reply.code(201).send({ ...admin, token });
    },
  };
}
