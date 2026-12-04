require('dotenv').config();
const express = require('express');
const session = require('express-session');
const path = require('path');
const { readStore, writeStore } = require('./store');
const {
  requestRegisterCode,
  verifyRegisterCode,
  requestLoginCode,
  verifyLoginCode,
  requireAuth,
  toSafeUser
} = require('./auth');
const {
  listPublicOwners,
  listStudentBookings,
  getAvailableSlots,
  createBooking
} = require('./bookingEngine');

const app = express();
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!SESSION_SECRET) {
  console.error('Missing SESSION_SECRET in .env');
  process.exit(1);
}

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

const hits = new Map();
function rateLimit(maxHits, windowMs) {
  return (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now > entry.resetAt) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > maxHits) {
      return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
    }
    return next();
  };
}

app.use(express.json({ limit: '50kb' }));
app.use(express.urlencoded({ extended: false, limit: '50kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.use(
  session({
    name: 'appt.sid',
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: 1000 * 60 * 60 * 8
    }
  })
);

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'home.html'));
});

app.get('/book', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'book.html'));
});

app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'login.html'));
});

app.get('/student-login', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'student-login.html'));
});

app.get('/student-dashboard', async (req, res, next) => {
  try {
    if (!req.session || !req.session.userId) {
      return res.redirect('/student-login');
    }
    const users = await readStore('users');
    const me = users.find((u) => u.id === req.session.userId);
    if (!me) {
      return res.redirect('/student-login');
    }
    if (me.role === 'teacher') {
      return res.redirect('/dashboard');
    }
    return res.sendFile(path.join(__dirname, 'views', 'student-dashboard.html'));
  } catch (err) {
    return next(err);
  }
});

app.get('/dashboard', async (req, res, next) => {
  try {
    if (!req.session || !req.session.userId) {
      return res.redirect('/login');
    }
    const users = await readStore('users');
    const me = users.find((u) => u.id === req.session.userId);
    if (!me) {
      return res.redirect('/login');
    }
    if (me.role === 'student') {
      return res.redirect('/student-dashboard');
    }
    return res.sendFile(path.join(__dirname, 'views', 'dashboard.html'));
  } catch (err) {
    return next(err);
  }
});

app.get('/api/health', async (req, res) => {
  const [users, schedules, bookings] = await Promise.all([
    readStore('users'),
    readStore('schedules'),
    readStore('bookings')
  ]);
  res.json({
    ok: true,
    counts: {
      users: users.length,
      schedules: schedules.length,
      bookings: bookings.length
    }
  });
});

app.get('/api/owners', async (req, res, next) => {
  try {
    const owners = await listPublicOwners();
    res.json({ owners });
  } catch (err) {
    next(err);
  }
});

app.get('/api/slots', async (req, res, next) => {
  try {
    const { ownerId, date } = req.query;
    const result = await getAvailableSlots(ownerId, date);
    if (result.error && (!result.slots || result.slots.length === 0)) {
      return res.status(400).json({ error: result.error, slots: [] });
    }
    return res.json(result);
  } catch (err) {
    next(err);
  }
});

app.post('/api/bookings', rateLimit(30, 60 * 1000), async (req, res, next) => {
  try {
    const payload = {
      ...(req.body || {}),
      studentId: req.session && req.session.userId ? req.session.userId : null
    };
    const result = await createBooking(payload);
    if (result.error) {
      return res.status(result.statusCode || 400).json({ error: result.error });
    }
    return res.status(result.statusCode || 201).json({ booking: result.booking });
  } catch (err) {
    next(err);
  }
});

app.post('/api/auth/request-register-code', rateLimit(15, 60 * 1000), async (req, res, next) => {
  try {
    const result = await requestRegisterCode(req.body || {});
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    return res.json({ ok: true, devCode: result.devCode });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/auth/verify-register-code', rateLimit(20, 60 * 1000), async (req, res, next) => {
  try {
    const { email, code } = req.body || {};
    const result = await verifyRegisterCode(email, code);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    req.session.userId = result.user.id;
    return res.status(201).json({ user: result.user });
  } catch (err) {
    if (err.message === 'DUPLICATE_EMAIL') {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }
    return next(err);
  }
});

app.post('/api/auth/request-login-code', rateLimit(15, 60 * 1000), async (req, res, next) => {
  try {
    const { email, password, role } = req.body || {};
    const result = await requestLoginCode(email, password, role);
    if (result.error) {
      return res.status(401).json({ error: result.error });
    }
    return res.json({ ok: true, devCode: result.devCode });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/auth/verify-login-code', rateLimit(20, 60 * 1000), async (req, res, next) => {
  try {
    const { email, code } = req.body || {};
    const result = await verifyLoginCode(email, code);
    if (result.error) {
      return res.status(401).json({ error: result.error });
    }
    req.session.userId = result.user.id;
    return res.json({ user: result.user });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('appt.sid');
    res.json({ ok: true });
  });
});

app.get('/api/auth/me', requireAuth, async (req, res, next) => {
  try {
    const users = await readStore('users');
    const user = users.find((u) => u.id === req.session.userId);
    if (!user) {
      return res.status(401).json({ error: 'Session user not found.' });
    }
    return res.json({ user: toSafeUser(user) });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/student/bookings', requireAuth, async (req, res, next) => {
  try {
    const users = await readStore('users');
    const me = users.find((u) => u.id === req.session.userId);
    if (!me) {
      return res.status(401).json({ error: 'Session user not found.' });
    }
    const bookings = await listStudentBookings(me.id, me.email);
    return res.json({ bookings });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/dashboard/bookings', requireAuth, async (req, res, next) => {
  try {
    const bookings = await readStore('bookings');
    const mine = bookings
      .filter((b) => b.ownerId === req.session.userId)
      .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`));
    return res.json({ bookings: mine });
  } catch (err) {
    return next(err);
  }
});

app.patch('/api/dashboard/bookings/:id/accept', requireAuth, async (req, res, next) => {
  try {
    const bookingId = String(req.params.id || '');
    let found = false;
    let updatedBooking = null;

    await writeStore('bookings', async (bookings) => {
      return bookings.map((b) => {
        if (b.id === bookingId && b.ownerId === req.session.userId && b.status !== 'cancelled') {
          found = true;
          updatedBooking = { ...b, status: 'accepted' };
          return updatedBooking;
        }
        return b;
      });
    });

    if (!found) {
      return res.status(404).json({ error: 'Booking not found or cannot be accepted while cancelled.' });
    }
    return res.json({ booking: updatedBooking });
  } catch (err) {
    return next(err);
  }
});

app.patch('/api/dashboard/bookings/:id/cancel', requireAuth, async (req, res, next) => {
  try {
    const bookingId = String(req.params.id || '');
    let found = false;
    let updatedBooking = null;

    await writeStore('bookings', async (bookings) => {
      return bookings.map((b) => {
        if (b.id === bookingId && b.ownerId === req.session.userId) {
          found = true;
          updatedBooking = { ...b, status: 'cancelled', cancelledAt: new Date().toISOString() };
          return updatedBooking;
        }
        return b;
      });
    });

    if (!found) {
      return res.status(404).json({ error: 'Booking not found.' });
    }
    return res.json({ booking: updatedBooking });
  } catch (err) {
    return next(err);
  }
});

app.patch('/api/dashboard/bookings/:id/toggle-cancel', requireAuth, async (req, res, next) => {
  try {
    const bookingId = String(req.params.id || '');
    let found = false;
    let updatedBooking = null;

    await writeStore('bookings', async (bookings) => {
      return bookings.map((b) => {
        if (b.id === bookingId && b.ownerId === req.session.userId) {
          found = true;
          const nextCancelled = b.status !== 'cancelled';
          updatedBooking = {
            ...b,
            status: nextCancelled ? 'cancelled' : 'confirmed',
            cancelledAt: nextCancelled ? new Date().toISOString() : null
          };
          return updatedBooking;
        }
        return b;
      });
    });

    if (!found) {
      return res.status(404).json({ error: 'Booking not found.' });
    }
    return res.json({ booking: updatedBooking });
  } catch (err) {
    return next(err);
  }
});

app.delete('/api/dashboard/bookings/:id', requireAuth, async (req, res, next) => {
  try {
    const bookingId = String(req.params.id || '');
    let deleted = false;

    await writeStore('bookings', async (bookings) => {
      return bookings.filter((b) => {
        if (b.id === bookingId && b.ownerId === req.session.userId && b.status !== 'cancelled') {
          deleted = true;
          return false;
        }
        return true;
      });
    });

    if (!deleted) {
      return res.status(404).json({ error: 'Booking not found or cannot be deleted while cancelled.' });
    }
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/dashboard/schedule', requireAuth, async (req, res, next) => {
  try {
    const schedules = await readStore('schedules');
    const schedule = schedules.find((s) => s.ownerId === req.session.userId);
    if (!schedule) {
      return res.status(404).json({ error: 'Schedule not found.' });
    }
    return res.json({ schedule });
  } catch (err) {
    return next(err);
  }
});

app.put('/api/dashboard/schedule', requireAuth, async (req, res, next) => {
  try {
    const { slotDurationMinutes, weeklyHours, blockedDates } = req.body || {};
    const duration = Number(slotDurationMinutes);
    if (!Number.isInteger(duration) || duration < 10 || duration > 240) {
      return res.status(400).json({ error: 'Slot duration must be between 10 and 240 minutes.' });
    }

    const dayKeys = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    const cleanHours = {};
    for (const k of dayKeys) {
      const entry = weeklyHours && weeklyHours[k];
      if (!entry || typeof entry.start !== 'string' || typeof entry.end !== 'string') {
        return res.status(400).json({ error: `Invalid hours for ${k}.` });
      }
      if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(entry.start) || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(entry.end)) {
        return res.status(400).json({ error: `Invalid time format for ${k}.` });
      }
      const enabled = Boolean(entry.enabled);
      if (enabled && entry.end <= entry.start) {
        return res.status(400).json({ error: `End time must be after start time for ${k.toUpperCase()}.` });
      }
      cleanHours[k] = {
        enabled,
        start: entry.start,
        end: entry.end
      };
    }

    const cleanBlocked = Array.isArray(blockedDates)
      ? [...new Set(blockedDates.filter((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)))]
      : [];

    let saved = null;
    await writeStore('schedules', async (schedules) => {
      const idx = schedules.findIndex((s) => s.ownerId === req.session.userId);
      const nextSchedule = {
        ownerId: req.session.userId,
        slotDurationMinutes: duration,
        weeklyHours: cleanHours,
        blockedDates: cleanBlocked
      };
      saved = nextSchedule;
      if (idx === -1) {
        return [...schedules, nextSchedule];
      }
      const copy = [...schedules];
      copy[idx] = nextSchedule;
      return copy;
    });

    return res.json({ schedule: saved });
  } catch (err) {
    return next(err);
  }
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});

