// Storage. Inside Claude, everything is saved privately to the viewer's own
// account (the `db` capability, under data/users/<id>/), so it syncs between
// devices. If that isn't available, it falls back to this browser (IndexedDB).

export const STORES = ['notebooks', 'sources', 'cards', 'guides', 'quizzes', 'audio', 'chats', 'meta'];
const CHUNK = 60_000; // characters per stored text chunk (documents are capped at 256 KiB)

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const keyOf = (store, obj) => (store === 'chats' ? obj.notebookId : obj.id);
const plain = (o) => JSON.parse(JSON.stringify(o));

// ---------------- Claude account backend ----------------
function cloudBackend(cdb, userId) {
  const root = cdb.doc(`data/users/${userId}/profile`);
  const col = (store) => root.collection(store);
  const chunks = () => root.collection('chunks');

  async function withText(meta) {
    if (!meta || meta.text !== undefined || !meta.chunkCount) return meta;
    const parts = await Promise.all(
      Array.from({ length: meta.chunkCount }, (_, i) => chunks().doc(`${meta.id}--${i}`).get()));
    return { ...meta, text: parts.map(p => (p.exists ? p.data().t : '')).join('') };
  }
  const read = (store, snap) => (store === 'sources' ? withText(snap.data()) : snap.data());

  async function put(store, obj) {
    const key = keyOf(store, obj);
    if (store === 'sources' && typeof obj.text === 'string' && obj.text.length > CHUNK) {
      const { text, ...meta } = obj;
      const n = Math.ceil(text.length / CHUNK);
      for (let i = 0; i < n; i++) await chunks().doc(`${key}--${i}`).set({ t: text.slice(i * CHUNK, (i + 1) * CHUNK) });
      const old = await col(store).doc(key).get();
      const oldN = old.exists ? old.data().chunkCount || 0 : 0;
      for (let i = n; i < oldN; i++) await chunks().doc(`${key}--${i}`).delete();
      await col(store).doc(key).set(plain({ ...meta, chunkCount: n }));
    } else {
      await col(store).doc(key).set(plain(obj));
    }
    return obj;
  }

  return {
    kind: 'cloud',
    put,
    async get(store, key) {
      const s = await col(store).doc(key).get();
      return s.exists ? read(store, s) : undefined;
    },
    async del(store, key) {
      if (store === 'sources') {
        const s = await col(store).doc(key).get();
        const n = s.exists ? s.data().chunkCount || 0 : 0;
        for (let i = 0; i < n; i++) await chunks().doc(`${key}--${i}`).delete();
      }
      await col(store).doc(key).delete();
    },
    async all(store) {
      const q = await col(store).get();
      return Promise.all(q.docs.map(d => read(store, d)));
    },
    async byNotebook(store, notebookId) {
      const q = await col(store).where('notebookId', '==', notebookId).get();
      return Promise.all(q.docs.map(d => read(store, d)));
    },
    async putMany(store, items) {
      for (let i = 0; i < items.length; i += 5) await Promise.all(items.slice(i, i + 5).map(it => put(store, it)));
      return items;
    },
  };
}

// ---------------- Browser backend (fallback) ----------------
function localBackend() {
  let dbp;
  const open = () => dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('studynook', 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      for (const name of STORES) {
        if (d.objectStoreNames.contains(name)) continue;
        const s = d.createObjectStore(name, { keyPath: name === 'chats' ? 'notebookId' : 'id' });
        if (!['notebooks', 'chats', 'meta'].includes(name)) s.createIndex('notebookId', 'notebookId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = (store, mode, fn) => open().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r && 'result' in r ? r.result : r);
    t.onerror = () => reject(t.error);
  }));
  return {
    kind: 'local',
    put: (s, o) => tx(s, 'readwrite', st => st.put(plain(o))).then(() => o),
    get: (s, k) => tx(s, 'readonly', st => st.get(k)),
    del: (s, k) => tx(s, 'readwrite', st => st.delete(k)),
    all: (s) => tx(s, 'readonly', st => st.getAll()),
    byNotebook: (s, id) => tx(s, 'readonly', st => st.index('notebookId').getAll(id)),
    putMany: (s, items) => tx(s, 'readwrite', st => { for (const it of items) st.put(plain(it)); }).then(() => items),
  };
}

// ---------------- selection ----------------
let backend;
const timeout = (ms) => new Promise(r => setTimeout(() => r(null), ms));

/** Pick the backend once at startup. Resolves to 'cloud' or 'local'. */
export async function init() {
  if (backend) return backend.kind;
  try {
    const use = window.claude?.use;
    if (use) {
      const [cdb, user] = await Promise.race([
        Promise.all([use('db'), use('user')]),
        timeout(15000).then(() => [null, null]),
      ]);
      const id = cdb && user ? await user.id() : null;
      if (cdb && id) {
        const b = cloudBackend(cdb, id);
        await b.all('notebooks'); // probe: fails fast if writes/reads are refused
        backend = b;
        return 'cloud';
      }
    }
  } catch (e) {
    console.warn('Account storage unavailable; using this browser.', e);
  }
  backend = localBackend();
  return 'local';
}

const B = () => {
  if (!backend) throw new Error('Storage not ready yet.');
  return backend;
};
export const storageKind = () => backend?.kind;
export const put = (s, o) => B().put(s, o);
export const get = (s, k) => B().get(s, k);
export const del = (s, k) => B().del(s, k);
export const all = (s) => B().all(s);
export const byNotebook = (s, id) => B().byNotebook(s, id);
export const putMany = (s, items) => B().putMany(s, items);

export async function deleteNotebook(notebookId) {
  for (const store of ['sources', 'cards', 'guides', 'quizzes', 'audio']) {
    for (const it of await byNotebook(store, notebookId)) await del(store, it.id);
  }
  await del('chats', notebookId);
  await del('notebooks', notebookId);
}

export async function exportAll() {
  const out = { app: 'studynook', version: 1, exportedAt: new Date().toISOString(), data: {} };
  for (const store of STORES) if (store !== 'meta') out.data[store] = await all(store);
  return out;
}

export async function importAll(json) {
  if (!json || json.app !== 'studynook' || !json.data) throw new Error('That file is not a StudyNook backup.');
  for (const store of STORES) {
    const items = json.data[store] || [];
    if (items.length) await putMany(store, items);
  }
}
