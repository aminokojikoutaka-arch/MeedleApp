const fs = require('fs/promises');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const queues = new Map();

const STORE_FILES = {
  users: 'users.json',
  schedules: 'schedules.json',
  bookings: 'bookings.json'
};

function getFilePath(name) {
  const filename = STORE_FILES[name];
  if (!filename) {
    throw new Error(`Invalid data store: ${name}`);
  }
  return path.join(DATA_DIR, filename);
}

async function readStore(name) {
  const filePath = getFilePath(name);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    if (!raw.trim()) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (err.code === 'ENOENT' || err instanceof SyntaxError) {
      return [];
    }
    throw err;
  }
}

function writeStore(name, updaterFn) {
  const filePath = getFilePath(name);
  const previous = queues.get(name) || Promise.resolve();

  const task = previous.catch(() => {}).then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const current = await readStore(name);
    const updated = await updaterFn(current);
    const tmpPath = `${filePath}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(updated, null, 2), 'utf8');
    await fs.rename(tmpPath, filePath);
    return updated;
  });

  queues.set(name, task);
  return task;
}

module.exports = { readStore, writeStore };