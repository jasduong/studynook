// Tiny IndexedDB wrapper. Everything lives in this browser only.
const DB_NAME = 'studynook';
const DB_VERSION = 1;
export const STORES = ['notebooks', 'sources', 'cards', 'guides', 'quizzes', 'audio', 'chats'];

let dbPromise;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (db.objectStoreNames.contains(name)) continue;
        const keyPath = name === 'chats' ? 'notebookId' : 'id';
        const store = db.createObjectStore(name, { keyPath });
        if (name !== 'notebooks' && name !== 'chats') store.createIndex('notebookId', 'notebookId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const result = fn(s);
    t.oncomplete = () => resolve(result && 'result' in result ? result.result : result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export const put = (store, obj) => tx(store, 'readwrite', s => s.put(obj)).then(() => obj);
export const get = (store, key) => tx(store, 'readonly', s => s.get(key));
export const del = (store, key) => tx(store, 'readwrite', s => s.delete(key));
export const all = (store) => tx(store, 'readonly', s => s.getAll());
export const byNotebook = (store, notebookId) =>
  tx(store, 'readonly', s => s.index('notebookId').getAll(notebookId));

export async function putMany(store, items) {
  await tx(store, 'readwrite', s => { for (const it of items) s.put(it); });
  return items;
}

export async function deleteNotebook(notebookId) {
  for (const store of ['sources', 'cards', 'guides', 'quizzes', 'audio']) {
    const items = await byNotebook(store, notebookId);
    await tx(store, 'readwrite', s => { for (const it of items) s.delete(it.id); });
  }
  await del('chats', notebookId);
  await del('notebooks', notebookId);
}

export async function exportAll() {
  const out = { app: 'studynook', version: 1, exportedAt: new Date().toISOString(), data: {} };
  for (const store of STORES) out.data[store] = await all(store);
  return out;
}

export async function importAll(json) {
  if (!json || json.app !== 'studynook' || !json.data) throw new Error('That file is not a StudyNook backup.');
  for (const store of STORES) {
    const items = json.data[store] || [];
    if (items.length) await putMany(store, items);
  }
}
