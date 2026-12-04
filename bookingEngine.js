const crypto = require('crypto');
const { readStore, writeStore } = require('./store');

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function parseDateStr(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return null;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return { y, m, d, utcDate: dt };
}

function getTodayStrLocal() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getNowMinutesLocal() {
  const now = new Date();
  return now.getHours() * 60 + now.getMinutes();
}

function parseTimeToMinutes(timeStr) {
  if (typeof timeStr !== 'string' || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(timeStr)) {
    return null;
  }
  const [hh, mm] = timeStr.split(':').map(Number);
  return hh * 60 + mm;
}

function minutesToTimeStr(mins) {
  const hh = String(Math.floor(mins / 60)).padStart(2, '0');
  const mm = String(mins % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function intervalsOverlap(startA, endA, startB, endB) {
  return startA < endB && startB < endA;
}

function cleanText(val, maxLen) {
  return String(val || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

async function listPublicOwners() {
  const users = await readStore('users');
  return users
    .filter((u) => !u.role || u.role === 'teacher')
    .map((u) => ({
      id: u.id,
      name: u.name,
      roleLabel: u.roleLabel,
      slug: u.slug
    }));
}

async function listStudentBookings(studentId, studentEmail) {
  const [bookings, users] = await Promise.all([
    readStore('bookings'),
    readStore('users')
  ]);
  const ownerMap = new Map(users.map((u) => [u.id, u]));
  const normalizedEmail = String(studentEmail || '').trim().toLowerCase();

  return bookings
    .filter((b) => {
      if (studentId && b.studentId === studentId) return true;
      if (normalizedEmail && String(b.clientEmail || '').toLowerCase() === normalizedEmail) {
        return true;
      }
      return false;
    })
    .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`))
    .map((b) => {
      const owner = ownerMap.get(b.ownerId);
      return {
        ...b,
        providerName: owner ? owner.name : 'Teacher / Tutor',
        providerRole: owner ? owner.roleLabel : 'Host'
      };
    });
}

async function getAvailableSlots(ownerId, dateStr, options = {}) {
  const parsedDate = parseDateStr(dateStr);
  if (!parsedDate) {
    return { error: 'Invalid date format. Use YYYY-MM-DD.', slots: [] };
  }

  const todayStr = getTodayStrLocal();
  if (dateStr < todayStr) {
    return { error: 'Cannot book appointments in the past.', slots: [] };
  }

  const schedules = await readStore('schedules');
  const schedule = schedules.find((s) => s.ownerId === ownerId);
  if (!schedule) {
    return { error: 'Teacher or tutor schedule not found.', slots: [] };
  }

  const blockedDates = Array.isArray(schedule.blockedDates) ? schedule.blockedDates : [];
  if (blockedDates.includes(dateStr)) {
    return { slots: [], reason: 'Date blocked by teacher/tutor' };
  }

  const dayKey = DAY_KEYS[parsedDate.utcDate.getUTCDay()];
  const dayCfg = schedule.weeklyHours && schedule.weeklyHours[dayKey];
  if (!dayCfg || !dayCfg.enabled) {
    return { slots: [], reason: 'Closed on this day' };
  }

  const workStart = parseTimeToMinutes(dayCfg.start);
  const workEnd = parseTimeToMinutes(dayCfg.end);
  const duration = Number(schedule.slotDurationMinutes) || 30;

  if (workStart === null || workEnd === null || workEnd <= workStart || duration < 10) {
    return { error: 'Invalid schedule configuration.', slots: [] };
  }

  const bookings = await readStore('bookings');
  const normalizedStudentEmail = String(options.clientEmail || '').trim().toLowerCase();
  const studentId = options.studentId || null;

  const blockingBookings = bookings.filter((b) => {
    if (b.date !== dateStr || b.status === 'cancelled') {
      return false;
    }
    if (b.ownerId === ownerId) {
      return true;
    }
    if (studentId && b.studentId && b.studentId === studentId) {
      return true;
    }
    if (normalizedStudentEmail && b.clientEmail && String(b.clientEmail).toLowerCase() === normalizedStudentEmail) {
      return true;
    }
    return false;
  });

  const nowMins = getNowMinutesLocal();
  const slots = [];

  for (let start = workStart; start + duration <= workEnd; start += duration) {
    const end = start + duration;
    if (dateStr === todayStr && start <= nowMins) {
      continue;
    }

    const hasConflict = blockingBookings.some((b) => {
      const bStart = parseTimeToMinutes(b.startTime);
      const bEnd = parseTimeToMinutes(b.endTime);
      if (bStart === null || bEnd === null) return true;
      return intervalsOverlap(start, end, bStart, bEnd);
    });

    if (!hasConflict) {
      slots.push({
        startTime: minutesToTimeStr(start),
        endTime: minutesToTimeStr(end),
        durationMinutes: duration
      });
    }
  }

  return { slots, durationMinutes: duration };
}

async function createBooking({ ownerId, studentId, date, startTime, clientName, clientEmail, notes }) {
  if (!ownerId || typeof ownerId !== 'string') {
    return { error: 'Please select a teacher or tutor.' };
  }
  const parsedDate = parseDateStr(date);
  if (!parsedDate) {
    return { error: 'Invalid date. Use YYYY-MM-DD.' };
  }

  const todayStr = getTodayStrLocal();
  if (date < todayStr) {
    return { error: 'Cannot book a date in the past.' };
  }

  const startMins = parseTimeToMinutes(startTime);
  if (startMins === null) {
    return { error: 'Invalid start time. Use HH:MM (24-hour).' };
  }
  if (date === todayStr && startMins <= getNowMinutesLocal()) {
    return { error: 'Cannot book a time slot that has already passed.' };
  }

  const name = cleanText(clientName, 80);
  const email = cleanText(clientEmail, 120).toLowerCase();
  const safeNotes = cleanText(notes, 300);

  if (name.length < 2) {
    return { error: 'Name must be at least 2 characters.' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: 'Please provide a valid email address.' };
  }

  const users = await readStore('users');
  const owner = users.find((u) => u.id === ownerId);
  if (!owner) {
    return { error: 'Teacher or tutor not found.' };
  }

  const schedules = await readStore('schedules');
  const schedule = schedules.find((s) => s.ownerId === ownerId);
  if (!schedule) {
    return { error: 'Schedule not configured.' };
  }

  const blockedDates = Array.isArray(schedule.blockedDates) ? schedule.blockedDates : [];
  if (blockedDates.includes(date)) {
    return { error: 'This date is blocked off.' };
  }

  const dayKey = DAY_KEYS[parsedDate.utcDate.getUTCDay()];
  const dayCfg = schedule.weeklyHours && schedule.weeklyHours[dayKey];
  if (!dayCfg || !dayCfg.enabled) {
    return { error: 'Not available on this day of the week.' };
  }

  const workStart = parseTimeToMinutes(dayCfg.start);
  const workEnd = parseTimeToMinutes(dayCfg.end);
  const duration = Number(schedule.slotDurationMinutes) || 30;
  const endMins = startMins + duration;

  if (workStart === null || workEnd === null || startMins < workStart || endMins > workEnd) {
    return { error: 'Requested time is outside working hours.' };
  }

  if ((startMins - workStart) % duration !== 0) {
    return { error: 'Requested start time does not match an available slot.' };
  }

  let createdBooking = null;

  try {
    await writeStore('bookings', async (bookings) => {
      const conflict = bookings.some((b) => {
        if (b.date !== date || b.status === 'cancelled') {
          return false;
        }

        const bStart = parseTimeToMinutes(b.startTime);
        const bEnd = parseTimeToMinutes(b.endTime);
        const overlaps = bStart === null || bEnd === null ? true : intervalsOverlap(startMins, endMins, bStart, bEnd);
        if (!overlaps) {
          return false;
        }

        const sameOwner = b.ownerId === ownerId;
        const sameStudentById = Boolean(studentId && b.studentId && b.studentId === studentId);
        const sameStudentByEmail = Boolean(
          email &&
          b.clientEmail &&
          String(b.clientEmail).toLowerCase() === email
        );

        return sameOwner || sameStudentById || sameStudentByEmail;
      });

      if (conflict) {
        throw new Error('SLOT_CONFLICT');
      }

      createdBooking = {
        id: crypto.randomUUID(),
        ownerId,
        studentId: studentId || null,
        date,
        startTime: minutesToTimeStr(startMins),
        endTime: minutesToTimeStr(endMins),
        clientName: name,
        clientEmail: email,
        notes: safeNotes,
        status: 'confirmed',
        createdAt: new Date().toISOString()
      };

      return [...bookings, createdBooking];
    });
  } catch (err) {
    if (err.message === 'SLOT_CONFLICT') {
      return { statusCode: 409, error: 'You or the selected teacher/tutor already has an overlapping meeting at that time.' };
    }
    throw err;
  }

  return { statusCode: 201, booking: createdBooking };
}

module.exports = {
  listPublicOwners,
  listStudentBookings,
  getAvailableSlots,
  createBooking
};