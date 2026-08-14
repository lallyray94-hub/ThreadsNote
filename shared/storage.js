(function initialiseThreadsNoteStore(globalScope) {
  "use strict";

  const STORAGE_KEY = "threadnoteNotes";
  const BACKUP_KEY = "threadnoteNotesBackupBeforeV3";
  const MIGRATION_KEY = "threadnoteMigration";
  const AVATAR_VAULT_KEY = "threadsNoteAvatarVault";
  const SCHEMA_VERSION = 5;

  function normaliseUsername(username) {
    return String(username || "")
      .trim()
      .replace(/^@+/, "")
      .toLowerCase();
  }

  function cleanTags(tags) {
    const values = Array.isArray(tags) ? tags : String(tags || "").split(/[，,、\n]+/);
    return [...new Set(values.map((tag) => String(tag).trim()).filter(Boolean))].slice(0, 20);
  }

  function cleanAvatarUrl(avatarUrl) {
    const value = String(avatarUrl || "").trim();
    if (!value) return "";
    try {
      const url = new URL(value);
      return ["https:", "http:"].includes(url.protocol) ? url.href.slice(0, 8192) : "";
    } catch {
      return "";
    }
  }

  function cleanAvatarDataUrl(dataUrl) {
    const value = String(dataUrl || "").trim();
    if (!/^data:image\/(?:png|jpe?g|webp|gif|avif|apng);base64,[a-z0-9+/=\r\n]+$/i.test(value)) return "";
    return value.length <= 3_000_000 ? value : "";
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function makeRecordId() {
    if (globalScope.crypto?.randomUUID) return globalScope.crypto.randomUUID();
    return `tn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }

  function imageFingerprint(dataUrl) {
    if (!dataUrl) return "";
    let hash = 2166136261;
    for (let index = 0; index < dataUrl.length; index += 1) {
      hash ^= dataUrl.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return `fnv1a-${(hash >>> 0).toString(16).padStart(8, "0")}-${dataUrl.length}`;
  }

  function cleanTimestamp(value, fallback) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
  }

  function normaliseValueHistory(history, cleaner, seedValues, fallbackTime) {
    const items = [];
    const indexByValue = new Map();
    const input = Array.isArray(history) ? history : [];

    function add(rawItem) {
      const rawValue = typeof rawItem === "object" && rawItem !== null ? rawItem.value : rawItem;
      const value = cleaner(rawValue);
      if (!value) return;
      const firstSeenAt = cleanTimestamp(rawItem?.firstSeenAt, fallbackTime);
      const lastSeenAt = cleanTimestamp(rawItem?.lastSeenAt, firstSeenAt);
      const existingIndex = indexByValue.get(value);
      if (existingIndex !== undefined) {
        const existing = items[existingIndex];
        if (firstSeenAt < existing.firstSeenAt) existing.firstSeenAt = firstSeenAt;
        if (lastSeenAt > existing.lastSeenAt) existing.lastSeenAt = lastSeenAt;
        return;
      }
      indexByValue.set(value, items.length);
      items.push({ value, firstSeenAt, lastSeenAt });
    }

    input.forEach(add);
    seedValues.forEach(add);
    return items;
  }

  function touchValueHistory(history, cleaner, value, time) {
    const cleaned = cleaner(value);
    const next = normaliseValueHistory(history, cleaner, [], time);
    if (!cleaned) return next;
    const match = next.find((item) => item.value === cleaned);
    if (match) match.lastSeenAt = time;
    else next.push({ value: cleaned, firstSeenAt: time, lastSeenAt: time });
    return next;
  }

  function normaliseAvatarHistory(history, legacyUrl, legacyDataUrl, fallbackTime) {
    const items = [];

    function add(rawItem) {
      const source = typeof rawItem === "string" ? { url: rawItem } : (rawItem || {});
      const url = cleanAvatarUrl(source.url || source.avatarUrl);
      const dataUrl = cleanAvatarDataUrl(source.dataUrl || source.avatarDataUrl);
      if (!url && !dataUrl) return;
      const imageHash = String(source.imageHash || "").trim() || imageFingerprint(dataUrl);
      const capturedAt = cleanTimestamp(source.capturedAt || source.firstSeenAt, fallbackTime);
      const lastSeenAt = cleanTimestamp(source.lastSeenAt, capturedAt);
      let match = items.find((item) => imageHash
        ? item.imageHash === imageHash
        : Boolean(url && !item.imageHash && item.url === url)
      );
      if (!match && imageHash && url) {
        match = items.find((item) => !item.imageHash && item.url === url);
      }
      if (match) {
        if (dataUrl && !match.dataUrl) match.dataUrl = dataUrl;
        if (url) match.url = url;
        if (lastSeenAt > match.lastSeenAt) match.lastSeenAt = lastSeenAt;
        return;
      }
      const item = { capturedAt, lastSeenAt };
      if (url) item.url = url;
      if (dataUrl) item.dataUrl = dataUrl;
      if (imageHash) item.imageHash = imageHash;
      items.push(item);
    }

    if (Array.isArray(history)) history.forEach(add);
    add({ url: legacyUrl, dataUrl: legacyDataUrl, capturedAt: fallbackTime, lastSeenAt: fallbackTime });
    return items.sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)));
  }

  function addAvatarSnapshot(entry, snapshot, time) {
    const url = cleanAvatarUrl(snapshot?.avatarUrl);
    const dataUrl = cleanAvatarDataUrl(snapshot?.avatarDataUrl);
    if (!url && !dataUrl) return entry;

    const history = normaliseAvatarHistory(entry.avatarHistory, entry.avatarUrl, entry.avatarDataUrl, entry.createdAt || time);
    const imageHash = imageFingerprint(dataUrl);
    let match = history.find((item) => imageHash
      ? item.imageHash === imageHash
      : Boolean(url && !item.imageHash && item.url === url)
    );
    if (!match && imageHash && url) {
      match = history.find((item) => !item.imageHash && item.url === url);
    }
    if (!match) {
      match = { capturedAt: time, lastSeenAt: time };
      history.push(match);
    }
    if (url) match.url = url;
    if (dataUrl) {
      match.dataUrl = dataUrl;
      match.imageHash = imageHash;
    }
    match.lastSeenAt = time;

    entry.avatarHistory = history;
    if (url) entry.avatarUrl = url;
    if (dataUrl) entry.avatarDataUrl = dataUrl;
    else if (match.dataUrl) entry.avatarDataUrl = match.dataUrl;
    else delete entry.avatarDataUrl;
    entry.avatarUpdatedAt = time;
    return entry;
  }

  function normaliseEntry(rawKey, rawEntry) {
    const source = rawEntry && typeof rawEntry === "object" ? rawEntry : {};
    const username = normaliseUsername(source.username || rawKey);
    if (!username) return null;
    const createdAt = cleanTimestamp(source.createdAt, nowIso());
    const updatedAt = cleanTimestamp(source.updatedAt, createdAt);
    const usernameSeeds = [source.username, rawKey, ...(source.previousUsernames || [])];
    const currentAvatarUrl = cleanAvatarUrl(source.avatarUrl);
    const rawAvatarHistory = Array.isArray(source.avatarHistory) ? source.avatarHistory : [];
    const rawCurrentAvatar = [...rawAvatarHistory].reverse().find((avatar) =>
      currentAvatarUrl && cleanAvatarUrl(avatar?.url || avatar?.avatarUrl) === currentAvatarUrl
    );
    const currentAvatarDataUrl = rawAvatarHistory.length
      ? cleanAvatarDataUrl(rawCurrentAvatar?.dataUrl || rawCurrentAvatar?.avatarDataUrl)
      : cleanAvatarDataUrl(source.avatarDataUrl);
    const avatarHistory = normaliseAvatarHistory(
      source.avatarHistory,
      currentAvatarUrl,
      currentAvatarDataUrl,
      createdAt
    );
    const latestAvatar = avatarHistory[avatarHistory.length - 1];

    const entry = {
      ...source,
      schemaVersion: SCHEMA_VERSION,
      recordId: String(source.recordId || "").trim() || makeRecordId(),
      username,
      note: String(source.note || "").slice(0, 500),
      tags: cleanTags(source.tags),
      usernameHistory: normaliseValueHistory(source.usernameHistory, normaliseUsername, usernameSeeds, createdAt),
      avatarHistory,
      createdAt,
      updatedAt
    };
    if (currentAvatarUrl) entry.avatarUrl = currentAvatarUrl;
    else if (latestAvatar?.url) entry.avatarUrl = latestAvatar.url;
    else delete entry.avatarUrl;
    if (currentAvatarDataUrl) entry.avatarDataUrl = currentAvatarDataUrl;
    else if (!currentAvatarUrl && latestAvatar?.dataUrl) entry.avatarDataUrl = latestAvatar.dataUrl;
    else delete entry.avatarDataUrl;
    delete entry.previousUsernames;
    delete entry.previousIds;
    delete entry.userId;
    delete entry.threadsUserId;
    delete entry.pk;
    delete entry.idHistory;
    return entry;
  }

  function normaliseCollection(rawNotes) {
    const source = rawNotes && typeof rawNotes === "object" && !Array.isArray(rawNotes) ? rawNotes : {};
    const notes = {};
    Object.entries(source).forEach(([rawKey, rawEntry]) => {
      const entry = normaliseEntry(rawKey, rawEntry);
      if (!entry) return;
      let targetKey = entry.username;
      if (notes[targetKey] && notes[targetKey].recordId !== entry.recordId) {
        targetKey = normaliseUsername(rawKey) || `${entry.username}.${entry.recordId.slice(0, 6)}`;
      }
      notes[targetKey] = entry;
    });
    return notes;
  }

  function archiveAvatarEntries(rawVault, entries) {
    const vault = {};
    const oldSnapshots = rawVault && typeof rawVault === "object" && !Array.isArray(rawVault)
      ? Object.values(rawVault)
      : [];
    [...oldSnapshots, ...(Array.isArray(entries) ? entries : [])].forEach((rawEntry) => {
      const entry = normaliseEntry(rawEntry?.username, rawEntry);
      if (!entry) return;
      const avatarHistory = normaliseAvatarHistory(
        entry.avatarHistory,
        entry.avatarUrl,
        entry.avatarDataUrl,
        entry.createdAt || nowIso()
      );
      if (!avatarHistory.some((avatar) => cleanAvatarDataUrl(avatar.dataUrl))) return;
      const snapshot = {
        username: entry.username,
        usernameHistory: entry.usernameHistory,
        avatarHistory,
        avatarUrl: cleanAvatarUrl(entry.avatarUrl),
        avatarDataUrl: cleanAvatarDataUrl(entry.avatarDataUrl),
        avatarUpdatedAt: entry.avatarUpdatedAt || entry.profileUpdatedAt || entry.updatedAt,
        savedAt: entry.savedAt || entry.avatarUpdatedAt || entry.profileUpdatedAt || entry.updatedAt
      };
      const identityKeys = new Set([
        entry.username,
        ...entry.usernameHistory.map((item) => item.value)
      ]);
      identityKeys.forEach((key) => {
        if (!key) return;
        const existing = vault[key] && typeof vault[key] === "object" ? vault[key] : {};
        const combinedHistory = normaliseAvatarHistory(
          [...(existing.avatarHistory || []), ...snapshot.avatarHistory],
          "",
          "",
          existing.savedAt || snapshot.avatarUpdatedAt || nowIso()
        );
        const latestAvatar = [...combinedHistory].reverse().find((avatar) => avatar.dataUrl) || combinedHistory[combinedHistory.length - 1];
        const existingUpdatedAt = cleanTimestamp(existing.avatarUpdatedAt, "1970-01-01T00:00:00.000Z");
        const snapshotUpdatedAt = cleanTimestamp(snapshot.avatarUpdatedAt, "1970-01-01T00:00:00.000Z");
        const preferSnapshot = !existing.avatarHistory?.length || snapshotUpdatedAt >= existingUpdatedAt;
        const currentAvatarUrl = preferSnapshot
          ? snapshot.avatarUrl
          : cleanAvatarUrl(existing.avatarUrl);
        const currentAvatarDataUrl = preferSnapshot
          ? snapshot.avatarDataUrl
          : cleanAvatarDataUrl(existing.avatarDataUrl);
        vault[key] = {
          ...existing,
          ...snapshot,
          username: preferSnapshot ? snapshot.username : (existing.username || snapshot.username),
          usernameHistory: normaliseValueHistory(
            [...(existing.usernameHistory || []), ...snapshot.usernameHistory],
            normaliseUsername,
            [entry.username],
            snapshot.avatarUpdatedAt || nowIso()
          ),
          avatarHistory: combinedHistory,
          avatarUrl: currentAvatarUrl || latestAvatar?.url || "",
          avatarDataUrl: currentAvatarDataUrl || latestAvatar?.dataUrl || "",
          avatarUpdatedAt: preferSnapshot ? snapshot.avatarUpdatedAt : existing.avatarUpdatedAt,
          savedAt: existing.savedAt || snapshot.savedAt || nowIso()
        };
      });
    });
    return vault;
  }

  async function loadAndMigrate() {
    const result = await chrome.storage.local.get([STORAGE_KEY, BACKUP_KEY, MIGRATION_KEY, AVATAR_VAULT_KEY]);
    const rawNotes = result[STORAGE_KEY] || {};
    const notes = normaliseCollection(rawNotes);
    const backupNotes = normaliseCollection(result[BACKUP_KEY] || {});
    const recoverableBackupEntries = Object.values(backupNotes).filter((entry) => {
      const current = findIdentity(notes, entry.username)?.[1];
      return !current || !(current.avatarHistory || []).some((avatar) => cleanAvatarDataUrl(avatar.dataUrl));
    });
    const avatarVault = archiveAvatarEntries(
      result[AVATAR_VAULT_KEY],
      recoverableBackupEntries
    );
    const changed = JSON.stringify(rawNotes) !== JSON.stringify(notes);
    const vaultChanged = JSON.stringify(result[AVATAR_VAULT_KEY] || {}) !== JSON.stringify(avatarVault);
    if (changed || vaultChanged) {
      const update = {};
      if (changed) {
        update[STORAGE_KEY] = notes;
        update[MIGRATION_KEY] = { version: SCHEMA_VERSION, migratedAt: nowIso(), recordCount: Object.keys(notes).length };
      }
      if (vaultChanged) update[AVATAR_VAULT_KEY] = avatarVault;
      if (result[BACKUP_KEY] === undefined) update[BACKUP_KEY] = rawNotes;
      await chrome.storage.local.set(update);
    }
    return notes;
  }

  async function getAll() {
    return loadAndMigrate();
  }

  async function get(username) {
    const key = normaliseUsername(username);
    const notes = await getAll();
    return notes[key] || Object.values(notes).find((entry) =>
      entry.usernameHistory?.some((item) => item.value === key)
    ) || null;
  }

  function findIdentity(notes, username) {
    const values = Object.entries(notes);
    if (username && notes[username]) return [username, notes[username]];
    if (username) {
      const byUsername = values.find(([, entry]) =>
        entry.usernameHistory?.some((item) => item.value === username)
      );
      if (byUsername) return byUsername;
    }
    return null;
  }

  function applyProfile(entry, username, snapshot, time) {
    const previousUsername = normaliseUsername(entry.username);
    const next = { ...entry, schemaVersion: SCHEMA_VERSION, profileUpdatedAt: time };
    next.usernameHistory = touchValueHistory(entry.usernameHistory, normaliseUsername, previousUsername, time);
    next.usernameHistory = touchValueHistory(next.usernameHistory, normaliseUsername, username, time);
    if (username) next.username = username;
    return addAvatarSnapshot(next, snapshot, time);
  }

  function normaliseSnapshot(value) {
    if (typeof value === "string") return { avatarUrl: value };
    return value && typeof value === "object" ? value : {};
  }

  async function save(username, note, tags, profileSnapshot) {
    const requestedUsername = normaliseUsername(username);
    const snapshot = normaliseSnapshot(profileSnapshot);
    const snapshotUsername = normaliseUsername(snapshot.username);
    const key = snapshotUsername || requestedUsername;
    if (!key) throw new Error("请输入 Threads 用户名");
    if (!/^[a-z0-9._]{1,30}$/.test(key)) throw new Error("用户名只能包含字母、数字、句点和下划线");

    const cleanedNote = String(note || "").trim().slice(0, 500);
    const cleanedTags = cleanTags(tags);
    if (!cleanedNote && cleanedTags.length === 0) throw new Error("请至少填写一条备注或一个标签");

    const notes = await getAll();
    const found = findIdentity(notes, key);
    const oldKey = found?.[0];
    let previous = found?.[1];
    if (!previous) {
      const vaultResult = await chrome.storage.local.get(AVATAR_VAULT_KEY);
      const vault = vaultResult[AVATAR_VAULT_KEY] || {};
      previous = vault[key] || null;
    }
    const time = nowIso();
    let nextEntry = normaliseEntry(key, {
      ...(previous || {}),
      username: key,
      note: cleanedNote,
      tags: cleanedTags,
      createdAt: previous?.createdAt || time,
      updatedAt: time
    });
    nextEntry = applyProfile(nextEntry, key, snapshot, time);
    if (oldKey && oldKey !== key) delete notes[oldKey];
    notes[key] = nextEntry;
    await chrome.storage.local.set({ [STORAGE_KEY]: notes });
    return nextEntry;
  }

  async function observeProfile(profileSnapshot) {
    const snapshot = normaliseSnapshot(profileSnapshot);
    const username = normaliseUsername(snapshot.username);
    if (!username) return null;

    const notes = await getAll();
    const found = findIdentity(notes, username);
    if (!found) return null;
    const [oldKey, previous] = found;
    const nextKey = username;
    const entry = applyProfile(previous, nextKey, snapshot, nowIso());
    if (oldKey !== nextKey) delete notes[oldKey];
    notes[nextKey] = entry;
    await chrome.storage.local.set({ [STORAGE_KEY]: notes });
    return entry;
  }

  async function updateAvatar(username, avatarUrl, avatarDataUrl) {
    return observeProfile({ username, avatarUrl, avatarDataUrl });
  }

  async function cacheAvatarCopies(copies) {
    const input = Array.isArray(copies) ? copies : [];
    if (!input.length) return getAll();
    const notes = await getAll();
    let changed = false;

    input.forEach((copy) => {
      const recordId = String(copy?.recordId || "").trim();
      const url = cleanAvatarUrl(copy?.url);
      const dataUrl = cleanAvatarDataUrl(copy?.dataUrl);
      if (!recordId || !url || !dataUrl) return;
      const entry = Object.values(notes).find((item) => item.recordId === recordId);
      if (!entry) return;
      const history = normaliseAvatarHistory(
        entry.avatarHistory,
        entry.avatarUrl,
        entry.avatarDataUrl,
        entry.createdAt || nowIso()
      );
      const target = history.find((item) => item.url === url);
      if (!target || target.dataUrl === dataUrl) return;
      target.dataUrl = dataUrl;
      target.imageHash = imageFingerprint(dataUrl);
      entry.avatarHistory = normaliseAvatarHistory(history, "", "", entry.createdAt || nowIso());
      if (entry.avatarUrl === url) entry.avatarDataUrl = dataUrl;
      changed = true;
    });

    if (changed) await chrome.storage.local.set({ [STORAGE_KEY]: notes });
    return notes;
  }

  function removeAvatarFromEntry(entry, token) {
    const target = String(token || "").trim();
    if (!target || !entry) return false;
    const history = normaliseAvatarHistory(
      entry.avatarHistory,
      entry.avatarUrl,
      entry.avatarDataUrl,
      entry.createdAt || nowIso()
    );
    const remaining = history.filter((avatar) => {
      const dataUrl = cleanAvatarDataUrl(avatar.dataUrl);
      const imageHash = String(avatar.imageHash || "").trim() || imageFingerprint(dataUrl);
      return target !== imageHash && target !== dataUrl;
    });
    if (remaining.length === history.length) return false;

    entry.avatarHistory = remaining;
    const latest = [...remaining].reverse().find((avatar) => cleanAvatarDataUrl(avatar.dataUrl)) || remaining[remaining.length - 1];
    const latestUrl = cleanAvatarUrl(latest?.url);
    const latestDataUrl = cleanAvatarDataUrl(latest?.dataUrl);
    if (latestUrl) entry.avatarUrl = latestUrl;
    else delete entry.avatarUrl;
    if (latestDataUrl) entry.avatarDataUrl = latestDataUrl;
    else delete entry.avatarDataUrl;
    entry.avatarUpdatedAt = nowIso();
    entry.updatedAt = entry.avatarUpdatedAt;
    return true;
  }

  async function removeAvatar(username, token) {
    const key = normaliseUsername(username);
    const notes = await getAll();
    const found = findIdentity(notes, key);
    if (!found) throw new Error("没有找到这条用户记录");
    if (!removeAvatarFromEntry(found[1], token)) throw new Error("没有找到要删除的头像");

    const result = await chrome.storage.local.get(AVATAR_VAULT_KEY);
    const avatarVault = result[AVATAR_VAULT_KEY] && typeof result[AVATAR_VAULT_KEY] === "object"
      ? { ...result[AVATAR_VAULT_KEY] }
      : {};
    const identityKeys = new Set([
      found[1].username,
      ...(found[1].usernameHistory || []).map((item) => normaliseUsername(item?.value))
    ]);
    Object.entries(avatarVault).forEach(([vaultKey, snapshot]) => {
      const snapshotNames = new Set([
        normaliseUsername(vaultKey),
        normaliseUsername(snapshot?.username),
        ...(snapshot?.usernameHistory || []).map((item) => normaliseUsername(item?.value))
      ]);
      if (![...snapshotNames].some((name) => identityKeys.has(name))) return;
      const nextSnapshot = snapshot && typeof snapshot === "object" ? { ...snapshot } : null;
      if (nextSnapshot && removeAvatarFromEntry(nextSnapshot, token)) avatarVault[vaultKey] = nextSnapshot;
    });

    await chrome.storage.local.set({ [STORAGE_KEY]: notes, [AVATAR_VAULT_KEY]: avatarVault });
    return found[1];
  }

  async function remove(username) {
    const key = normaliseUsername(username);
    const notes = await getAll();
    const found = findIdentity(notes, key);
    if (found) {
      const result = await chrome.storage.local.get(AVATAR_VAULT_KEY);
      const avatarVault = archiveAvatarEntries(result[AVATAR_VAULT_KEY], [found[1]]);
      delete notes[found[0]];
      await chrome.storage.local.set({ [STORAGE_KEY]: notes, [AVATAR_VAULT_KEY]: avatarVault });
      return;
    }
    await chrome.storage.local.set({ [STORAGE_KEY]: notes });
  }

  function avatarSource(entry) {
    const current = cleanAvatarDataUrl(entry?.avatarDataUrl);
    if (current) return current;
    const history = Array.isArray(entry?.avatarHistory) ? entry.avatarHistory : [];
    const latestSaved = [...history].reverse().find((avatar) => cleanAvatarDataUrl(avatar?.dataUrl));
    return cleanAvatarDataUrl(latestSaved?.dataUrl) || cleanAvatarUrl(entry?.avatarUrl);
  }

  const publicApi = {
    STORAGE_KEY,
    BACKUP_KEY,
    MIGRATION_KEY,
    AVATAR_VAULT_KEY,
    SCHEMA_VERSION,
    normaliseUsername,
    cleanTags,
    cleanAvatarUrl,
    cleanAvatarDataUrl,
    avatarSource,
    getAll,
    get,
    save,
    observeProfile,
    updateAvatar,
    cacheAvatarCopies,
    removeAvatar,
    remove
  };
  globalScope.ThreadsNoteStore = publicApi;
  // Keep the old global name so already-open tabs can upgrade safely.
  globalScope.ThreadNoteStore = publicApi;
})(globalThis);
