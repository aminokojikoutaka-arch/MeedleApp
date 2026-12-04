const bcrypt = require('bcrypt');
const crypto = require('crypto');
const { readStore, writeStore } = require('./store');

const SALT_ROUNDS = 10;
const CODE_TTL_MS = 10 * 60 * 1000;
const pendingCodes = new Map();

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function normalizeRole(role) {
  return String(role || '').trim().toLowerCase() === 'student' ? 'student' : 'teacher';
}

function makeSlug(name) {
  const base = String(name || 'user')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const suffix = crypto.randomBytes(2).toString('hex');
  return `${base || 'user'}-${suffix}`;
}

function generateSixDigitCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function toSafeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: normalizeRole(user.role),
    roleLabel: user.roleLabel || (normalizeRole(user.role) === 'student' ? 'Student' : 'Teacher / Tutor'),
    slug: user.slug
  };
}

async function sendCodeEmail(email, code, flow) {
  console.log(`[Email Code | ${flow.toUpperCase()}] To: ${email} -> Code: ${code}`);
}

async function requestRegisterCode({ name, email, password, role, roleLabel }) {
  const cleanName = String(name || '').trim();
  const cleanEmail = normalizeEmail(email);
  const accountRole = normalizeRole(role);
  const defaultLabel = accountRole === 'student' ? 'Student' : 'Teacher / Tutor';
  const cleanLabel = String(roleLabel || defaultLabel).trim().slice(0, 40) || defaultLabel;
  const rawPassword = String(password || '');

  if (cleanName.length < 2 || cleanName.length > 80) {
    return { error: 'Name must be between 2 and 80 characters.' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { error: 'Please enter a valid email address.' };
  }
  if (rawPassword.length < 8 || rawPassword.length > 128) {
    return { error: 'Password must be between 8 and 128 characters.' };
  }

  const users = await readStore('users');
  if (users.some((u) => u.email === cleanEmail)) {
    return { error: 'An account with this email already exists.' };
  }

  const code = generateSixDigitCode();
  pendingCodes.set(`reg:${cleanEmail}`, {
    code,
    expiresAt: Date.now() + CODE_TTL_MS,
    data: {
      name: cleanName,
      email: cleanEmail,
      password: rawPassword,
      role: accountRole,
      roleLabel: cleanLabel
    }
  });

  await sendCodeEmail(cleanEmail, code, 'register');
  return { ok: true, devCode: code };
}

async function verifyRegisterCode(email, code) {
  const cleanEmail = normalizeEmail(email);
  const cleanCode = String(code || '').trim();
  const key = `reg:${cleanEmail}`;
  const entry = pendingCodes.get(key);

  if (!entry || Date.now() > entry.expiresAt) {
    pendingCodes.delete(key);
    return { error: 'Verification code expired or missing. Request a new code.' };
  }
  if (entry.code !== cleanCode) {
    return { error: 'Incorrect verification code. Please try again.' };
  }

  pendingCodes.delete(key);
  const { name, password, role, roleLabel } = entry.data;
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  const newUser = {
    id: crypto.randomUUID(),
    name,
    email: cleanEmail,
    passwordHash,
    role,
    roleLabel,
    slug: makeSlug(name),
    emailVerified: true,
    createdAt: new Date().toISOString()
  };

  await writeStore('users', async (users) => {
    if (users.some((u) => u.email === cleanEmail)) {
      throw new Error('DUPLICATE_EMAIL');
    }
    return [...users, newUser];
  });

  if (role === 'teacher') {
    await writeStore('schedules', async (schedules) => {
      if (schedules.some((s) => s.ownerId === newUser.id)) {
        return schedules;
      }
      return [
        ...schedules,
        {
          ownerId: newUser.id,
          slotDurationMinutes: 30,
          weeklyHours: {
            mon: { enabled: true, start: '09:00', end: '17:00' },
            tue: { enabled: true, start: '09:00', end: '17:00' },
            wed: { enabled: true, start: '09:00', end: '17:00' },
            thu: { enabled: true, start: '09:00', end: '17:00' },
            fri: { enabled: true, start: '09:00', end: '17:00' },
            sat: { enabled: false, start: '10:00', end: '14:00' },
            sun: { enabled: false, start: '10:00', end: '14:00' }
          },
          blockedDates: []
        }
      ];
    });
  }

  return { user: toSafeUser(newUser) };
}

async function requestLoginCode(email, password, expectedRole) {
  const cleanEmail = normalizeEmail(email);
  const rawPassword = String(password || '');
  if (!cleanEmail || !rawPassword) {
    return { error: 'Email and password are required.' };
  }

  const users = await readStore('users');
  const user = users.find((u) => u.email === cleanEmail);
  if (!user) {
    return { error: 'Invalid email or password.' };
  }

  const ok = await bcrypt.compare(rawPassword, user.passwordHash);
  if (!ok) {
    return { error: 'Invalid email or password.' };
  }

  const actualRole = normalizeRole(user.role);
  if (expectedRole && normalizeRole(expectedRole) !== actualRole) {
    return {
      error: `This account belongs to a ${actualRole}. Please sign in from the ${actualRole} portal.`
    };
  }

  const code = generateSixDigitCode();
  pendingCodes.set(`login:${cleanEmail}`, {
    code,
    expiresAt: Date.now() + CODE_TTL_MS,
    data: { userId: user.id }
  });

  await sendCodeEmail(cleanEmail, code, 'login');
  return { ok: true, devCode: code };
}

async function verifyLoginCode(email, code) {
  const cleanEmail = normalizeEmail(email);
  const cleanCode = String(code || '').trim();
  const key = `login:${cleanEmail}`;
  const entry = pendingCodes.get(key);

  if (!entry || Date.now() > entry.expiresAt) {
    pendingCodes.delete(key);
    return { error: 'Verification code expired or missing. Request a new code.' };
  }
  if (entry.code !== cleanCode) {
    return { error: 'Incorrect verification code. Please try again.' };
  }

  pendingCodes.delete(key);
  const users = await readStore('users');
  const user = users.find((u) => u.id === entry.data.userId);
  if (!user) {
    return { error: 'Account not found.' };
  }

  return { user: toSafeUser(user) };
}

function requireAuth(req, res, next) {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  return next();
}

module.exports = {
  requestRegisterCode,
  verifyRegisterCode,
  requestLoginCode,
  verifyLoginCode,
  requireAuth,
  toSafeUser
};