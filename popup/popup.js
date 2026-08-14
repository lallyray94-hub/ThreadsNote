(function initialiseThreadsNotePopup() {
  "use strict";

  const Store = globalThis.ThreadsNoteStore || globalThis.ThreadNoteStore;
  const Exporter = globalThis.ThreadsNoteExport;
  const POPUP_BUILD_VERSION = "0.8.1";
  const MAX_POPUP_AVATAR_BYTES = 2 * 1024 * 1024;
  const elements = {
    browser: document.querySelector("#browser"),
    editor: document.querySelector("#editor"),
    list: document.querySelector("#notes-list"),
    count: document.querySelector("#count"),
    version: document.querySelector("#version-mark"),
    empty: document.querySelector("#empty"),
    noResults: document.querySelector("#no-results"),
    migrationStatus: document.querySelector("#migration-status"),
    search: document.querySelector("#search"),
    add: document.querySelector("#add-note"),
    exportHtml: document.querySelector("#export-html"),
    exportStatus: document.querySelector("#export-status"),
    close: document.querySelector("#close-editor"),
    form: document.querySelector("#note-form"),
    title: document.querySelector("#editor-title"),
    username: document.querySelector("#username"),
    note: document.querySelector("#note"),
    tags: document.querySelector("#tags"),
    deleteButton: document.querySelector("#delete-note"),
    error: document.querySelector("#form-error")
  };

  let notes = {};
  let editingUsername = null;
  let runtimeNeedsReload = false;

  function historyValues(history) {
    return (Array.isArray(history) ? history : []).map((item) => item?.value).filter(Boolean);
  }

  function matchesQuery(entry, query) {
    if (!query) return true;
    return [
      entry.username,
      entry.note,
      ...(entry.tags || []),
      ...historyValues(entry.usernameHistory)
    ].join(" ").toLowerCase().includes(query.toLowerCase());
  }

  function formatDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("zh-CN");
  }

  function addImage(container, source, alt, className = "avatar-image") {
    if (!source) return;
    const image = document.createElement("img");
    image.className = className;
    image.alt = alt;
    image.loading = "lazy";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("load", () => container.classList.add("has-image"));
    image.addEventListener("error", () => image.remove());
    image.src = source;
    container.appendChild(image);
  }

  function showLibraryStatus(message) {
    elements.migrationStatus.textContent = message;
    elements.migrationStatus.hidden = !message;
  }

  function hasLocalAvatar(entry) {
    return Boolean(
      Store.cleanAvatarDataUrl(entry?.avatarDataUrl) ||
      (entry?.avatarHistory || []).some((avatar) => Store.cleanAvatarDataUrl(avatar?.dataUrl))
    );
  }

  function allowedAvatarUrl(value) {
    const cleaned = Store.cleanAvatarUrl(value);
    if (!cleaned) return "";
    try {
      const host = new URL(cleaned).hostname;
      return /(^|\.)(?:cdninstagram\.com|fbcdn\.net|fbsbx\.com)$/i.test(host) ? cleaned : "";
    } catch {
      return "";
    }
  }

  function decodeProfileImageUrl(value) {
    const decoded = String(value || "")
      .replaceAll("\\/", "/")
      .replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)))
      .replaceAll("&amp;", "&")
      .replaceAll("&#38;", "&")
      .trim();
    return allowedAvatarUrl(decoded);
  }

  function profileAvatarUrlsFromHtml(html, username) {
    const source = String(html || "").replaceAll('\\"', '"');
    const candidates = new Map();
    const add = (value, score) => {
      const url = decodeProfileImageUrl(value);
      if (url) candidates.set(url, Math.max(score, candidates.get(url) || 0));
    };

    const documentCopy = new DOMParser().parseFromString(source, "text/html");
    documentCopy.querySelectorAll('meta[property="og:image"],meta[name="twitter:image"],link[rel="image_src"]').forEach((element) => {
      add(element.getAttribute("content") || element.getAttribute("href"), 200);
    });

    const key = Store.normaliseUsername(username);
    if (key) {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const exactPatterns = [
        new RegExp(`["']username["']\\s*:\\s*["']${escaped}["'][\\s\\S]{0,1200}?["'](?:profile_pic_url_hd|profile_pic_url|hd_profile_pic_url)["']\\s*:\\s*["']([^"']+)["']`, "gi"),
        new RegExp(`["'](?:profile_pic_url_hd|profile_pic_url|hd_profile_pic_url)["']\\s*:\\s*["']([^"']+)["'][\\s\\S]{0,1200}?["']username["']\\s*:\\s*["']${escaped}["']`, "gi")
      ];
      exactPatterns.forEach((pattern) => {
        for (const match of source.matchAll(pattern)) add(match[1], 160);
      });
    }
    return [...candidates.entries()].sort((left, right) => right[1] - left[1]).map(([url]) => url);
  }

  function blobAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => resolve(String(reader.result || "")), { once: true });
      reader.addEventListener("error", () => reject(new Error("头像图片读取失败")), { once: true });
      reader.readAsDataURL(blob);
    });
  }

  async function downloadAvatarInPopup(url) {
    let lastError;
    for (const credentials of ["omit", "include"]) {
      try {
        const response = await fetch(url, {
          cache: credentials === "omit" ? "no-store" : "force-cache",
          credentials,
          headers: { Accept: "image/avif,image/webp,image/apng,image/jpeg,image/png,image/gif,image/*;q=0.8" },
          redirect: "follow",
          referrer: "https://www.threads.com/"
        });
        if (!response.ok) throw new Error(`头像下载失败（${response.status}）`);
        if (response.url && !allowedAvatarUrl(response.url)) throw new Error("头像跳转地址不受支持");
        const contentType = String(response.headers.get("content-type") || "").split(";")[0];
        if (!contentType.startsWith("image/")) throw new Error("返回内容不是图片");
        const blob = await response.blob();
        if (!blob.size || blob.size > MAX_POPUP_AVATAR_BYTES) throw new Error("头像图片过大");
        const dataUrl = Store.cleanAvatarDataUrl(await blobAsDataUrl(blob));
        if (!dataUrl) throw new Error("头像格式暂时无法保存");
        return dataUrl;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("头像下载失败");
  }

  async function recoverProfileAvatarInPopup(username) {
    const key = Store.normaliseUsername(username);
    if (!/^[a-z0-9._]{1,30}$/.test(key)) throw new Error("账号名格式不正确");
    const response = await fetch(`https://www.threads.com/@${key}`, {
      cache: "no-store",
      credentials: "include",
      headers: { Accept: "text/html,application/xhtml+xml" },
      redirect: "follow"
    });
    if (!response.ok) throw new Error(`无法读取账号主页（${response.status}）`);
    const candidates = profileAvatarUrlsFromHtml(await response.text(), key);
    if (!candidates.length) throw new Error("账号主页没有返回可保存的头像");
    let lastError;
    for (const url of candidates.slice(0, 12)) {
      try {
        return { url, dataUrl: await downloadAvatarInPopup(url) };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("主页头像下载失败");
  }

  function makeHistory(entry) {
    const details = document.createElement("details");
    details.className = "history-details";
    const usernames = historyValues(entry.usernameHistory);
    const avatars = Array.isArray(entry.avatarHistory) ? entry.avatarHistory : [];
    const savedAvatars = [];
    const seenAvatarCopies = new Set();
    avatars.forEach((avatar) => {
      const dataUrl = Store.cleanAvatarDataUrl(avatar?.dataUrl);
      if (!dataUrl || seenAvatarCopies.has(dataUrl)) return;
      seenAvatarCopies.add(dataUrl);
      savedAvatars.push({ ...avatar, dataUrl });
    });
    const pendingAvatars = avatars.length - savedAvatars.length;
    const summary = document.createElement("summary");
    summary.textContent = `历史：账号名 ${usernames.length} · 头像 ${savedAvatars.length}${pendingAvatars ? ` · 待补 ${pendingAvatars}` : ""}`;
    details.appendChild(summary);

    const body = document.createElement("div");
    body.className = "history-body";

    if (usernames.length) {
      const row = document.createElement("div");
      row.className = "history-row";
      const label = document.createElement("b");
      label.textContent = "曾用账号名";
      const value = document.createElement("p");
      value.textContent = usernames.map((name) => `@${name}`).join(" · ");
      row.append(label, value);
      body.appendChild(row);
    }

    if (savedAvatars.length) {
      const row = document.createElement("div");
      row.className = "history-row";
      const label = document.createElement("b");
      label.textContent = "头像历史";
      const gallery = document.createElement("div");
      gallery.className = "avatar-history";
      [...savedAvatars].reverse().forEach((avatar, index) => {
        const item = document.createElement("div");
        item.className = "history-avatar-item";
        const frame = document.createElement("div");
        frame.className = "history-avatar";
        frame.title = `${index === 0 ? "当前或最近头像" : "历史头像"}${avatar.capturedAt ? ` · ${formatDate(avatar.capturedAt)}` : ""}`;
        const letter = document.createElement("span");
        letter.textContent = entry.username.slice(0, 1).toUpperCase();
        frame.appendChild(letter);
        addImage(frame, avatar.dataUrl, `@${entry.username} 的历史头像`, "history-avatar-image");
        const removeAvatar = document.createElement("button");
        removeAvatar.type = "button";
        removeAvatar.className = "history-avatar-remove";
        removeAvatar.title = "删除这张错误头像";
        removeAvatar.setAttribute("aria-label", `删除 @${entry.username} 的这张历史头像`);
        removeAvatar.textContent = "×";
        removeAvatar.addEventListener("click", async (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!window.confirm("确定删除这张错误头像吗？其他头像历史不会受影响。")) return;
          removeAvatar.disabled = true;
          try {
            await Store.removeAvatar(entry.username, avatar.imageHash || avatar.dataUrl);
            render();
            showLibraryStatus(`已删除 @${entry.username} 的一张错误头像。`);
          } catch (error) {
            removeAvatar.disabled = false;
            showLibraryStatus(error.message || "头像删除失败，请重试。");
          }
        });
        item.append(frame, removeAvatar);
        gallery.appendChild(item);
      });
      row.append(label, gallery);
      body.appendChild(row);
    }

    if (pendingAvatars) {
      const message = document.createElement("p");
      message.className = "history-empty";
      message.textContent = `${pendingAvatars} 张头像只有旧网址，插件会在可访问时自动补存。`;
      body.appendChild(message);
    }

    if (missingAvatarCopies({ [entry.username]: entry }, true).length) {
      const actions = document.createElement("div");
      actions.className = "avatar-repair-actions";
      const repair = document.createElement("button");
      repair.type = "button";
      repair.textContent = "重新获取头像";
      repair.addEventListener("click", async () => {
        repair.disabled = true;
        repair.textContent = "正在获取…";
        showLibraryStatus(`正在重新获取 @${entry.username} 的头像…`);
        try {
          const result = await repairAvatarCopies(
            missingAvatarCopies({ [entry.username]: entry }, true),
            null,
            { recoverCurrent: true, currentOnly: true }
          );
          render();
          showLibraryStatus(result.failed
            ? `暂时没能获取 @${entry.username} 的头像，可以打开主页后再试。`
            : `已把 @${entry.username} 的头像保存到总库。`
          );
        } catch (error) {
          showLibraryStatus(error.message || `暂时没能获取 @${entry.username} 的头像。`);
        } finally {
          repair.disabled = false;
          repair.textContent = "重新获取头像";
        }
      });
      const openProfile = document.createElement("button");
      openProfile.type = "button";
      openProfile.textContent = "打开主页补头像";
      openProfile.addEventListener("click", () => {
        chrome.tabs.create({ url: `https://www.threads.com/@${entry.username}` });
      });
      actions.append(repair, openProfile);
      body.appendChild(actions);
    }

    if (!body.children.length) {
      const message = document.createElement("p");
      message.className = "history-empty";
      message.textContent = "以后访问该用户主页时，会自动记录资料变化。";
      body.appendChild(message);
    }
    details.appendChild(body);
    return details;
  }

  function makeCard(entry) {
    const item = document.createElement("li");
    item.className = "note-card";

    const top = document.createElement("div");
    top.className = "card-top";
    const avatar = document.createElement("div");
    avatar.className = "avatar";
    const avatarLetter = document.createElement("span");
    avatarLetter.className = "avatar-letter";
    avatarLetter.textContent = entry.username.slice(0, 1);
    avatar.appendChild(avatarLetter);
    addImage(avatar, Store.avatarSource(entry), `@${entry.username} 的头像`);

    const main = document.createElement("div");
    main.className = "note-main";
    const username = document.createElement("strong");
    username.textContent = `@${entry.username}`;
    const note = document.createElement("p");
    note.textContent = entry.note || "只有标签，没有文字备注";
    const tags = document.createElement("div");
    tags.className = "tags";
    (entry.tags || []).forEach((value) => {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = `#${value}`;
      tags.appendChild(tag);
    });
    main.append(username, note, tags);

    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "edit-button";
    edit.textContent = "编辑";
    edit.addEventListener("click", () => openEditor(entry.username));
    top.append(avatar, main, edit);
    item.append(top, makeHistory(entry));
    return item;
  }

  function render() {
    const allEntries = Object.values(notes).sort((a, b) =>
      String(b.updatedAt).localeCompare(String(a.updatedAt))
    );
    const query = elements.search.value.trim();
    const entries = allEntries.filter((entry) => matchesQuery(entry, query));
    elements.count.textContent = allEntries.length;
    elements.empty.hidden = allEntries.length !== 0;
    elements.noResults.hidden = allEntries.length === 0 || entries.length !== 0;
    elements.list.replaceChildren(...entries.map(makeCard));
  }

  function openEditor(username = null) {
    editingUsername = username;
    const entry = username ? notes[username] : null;
    elements.title.textContent = entry ? `编辑 @${entry.username}` : "添加备注";
    elements.username.value = entry?.username || "";
    elements.username.disabled = Boolean(entry);
    elements.note.value = entry?.note || "";
    elements.tags.value = entry?.tags?.join(", ") || "";
    elements.deleteButton.hidden = !entry;
    elements.error.textContent = "";
    elements.browser.hidden = true;
    elements.editor.hidden = false;
    window.setTimeout(() => (entry ? elements.note : elements.username).focus(), 0);
  }

  function closeEditor() {
    editingUsername = null;
    elements.form.reset();
    elements.username.disabled = false;
    elements.editor.hidden = true;
    elements.browser.hidden = false;
    render();
  }

  elements.search.addEventListener("input", render);
  elements.add.addEventListener("click", () => openEditor());
  elements.close.addEventListener("click", closeEditor);

  function missingAvatarCopies(currentNotes, currentOnly = false) {
    const unique = new Map();
    Object.values(currentNotes).forEach((entry) => {
      const currentUrl = Store.cleanAvatarUrl(entry.avatarUrl);
      const currentHistoryAvatar = (entry.avatarHistory || []).find((avatar) =>
        currentUrl && Store.cleanAvatarUrl(avatar?.url) === currentUrl
      );
      const currentDataUrl = Store.cleanAvatarDataUrl(currentHistoryAvatar?.dataUrl) ||
        (currentUrl ? Store.cleanAvatarDataUrl(entry.avatarDataUrl) : "");
      const avatars = currentOnly
        ? [{ url: currentUrl, dataUrl: currentDataUrl, isCurrent: true }]
        : (entry.avatarHistory || []).map((avatar) => ({
            ...avatar,
            isCurrent: Boolean(currentUrl && Store.cleanAvatarUrl(avatar?.url) === currentUrl)
          }));
      avatars.forEach((avatar) => {
        const url = Store.cleanAvatarUrl(avatar?.url);
        if (!entry.recordId || Store.cleanAvatarDataUrl(avatar?.dataUrl)) return;
        if (!url && (!currentOnly || hasLocalAvatar(entry))) return;
        unique.set(`${entry.recordId}|${url || "current"}`, {
          recordId: entry.recordId,
          username: entry.username,
          url,
          isCurrent: Boolean(avatar.isCurrent || currentOnly)
        });
      });
    });
    return [...unique.values()];
  }

  async function repairAvatarCopies(items, onProgress, options = {}) {
    const copies = [];
    const failedCurrent = [];
    let cursor = 0;
    const worker = async () => {
      while (cursor < items.length) {
        const item = items[cursor++];
        onProgress?.(Math.min(cursor, items.length), items.length);
        let repaired = false;
        try {
          if (item.url) {
            const response = await chrome.runtime.sendMessage({ type: "THREADSNOTE_CACHE_AVATAR", url: item.url });
            const dataUrl = response?.ok && Store.cleanAvatarDataUrl(response.dataUrl);
            if (dataUrl) {
              copies.push({ ...item, dataUrl });
              repaired = true;
            }
          }
        } catch { /* An expired legacy URL cannot be recovered. */ }
        if (!repaired && item.isCurrent && options.recoverCurrent) failedCurrent.push(item);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
    if (copies.length) notes = await Store.cacheAvatarCopies(copies);

    const recoveredUsernames = new Set();
    for (const item of failedCurrent) {
      if (!item.username || recoveredUsernames.has(item.username)) continue;
      recoveredUsernames.add(item.username);
      try {
        let recovered;
        try {
          const response = await chrome.runtime.sendMessage({
            type: "THREADSNOTE_RECOVER_PROFILE_AVATAR",
            username: item.username
          });
          const dataUrl = response?.ok && Store.cleanAvatarDataUrl(response.dataUrl);
          const url = response?.ok && Store.cleanAvatarUrl(response.url);
          if (dataUrl && url) recovered = { dataUrl, url };
        } catch { /* The currently running background may still be an older version. */ }
        if (!recovered) recovered = await recoverProfileAvatarInPopup(item.username);
        const dataUrl = Store.cleanAvatarDataUrl(recovered.dataUrl);
        const url = Store.cleanAvatarUrl(recovered.url);
        if (!dataUrl || !url) continue;
        const updated = await Store.observeProfile({ username: item.username, avatarUrl: url, avatarDataUrl: dataUrl });
        if (!updated) continue;
        Object.keys(notes).forEach((key) => {
          if (notes[key].recordId === updated.recordId) delete notes[key];
        });
        notes[updated.username] = updated;
      } catch { /* Opening the profile page remains the final fallback. */ }
    }

    const remaining = missingAvatarCopies(notes, Boolean(options.currentOnly));
    return { repaired: Math.max(0, items.length - remaining.length), failed: remaining.length };
  }

  async function readCurrentProfile(username = "") {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!Number.isInteger(activeTab?.id)) return null;
    const response = await chrome.tabs.sendMessage(activeTab.id, {
      type: "THREADSNOTE_GET_CURRENT_PROFILE",
      username
    });
    if (!response?.ok) throw new Error(response?.error || "无法读取当前用户资料");
    return response.profile;
  }

  elements.exportHtml.addEventListener("click", async () => {
    elements.exportStatus.textContent = "";
    elements.exportHtml.disabled = true;
    try {
      const missing = missingAvatarCopies(notes);
      const repair = await repairAvatarCopies(missing, (current, total) => {
        elements.exportStatus.textContent = `正在补存旧头像 ${current} / ${total}…`;
      }, { recoverCurrent: true });
      const result = Exporter.exportHtml(notes);
      elements.exportStatus.textContent = `已导出手机版 HTML：${result.filename}${repair.failed ? `；${repair.failed} 张失效旧头像无法恢复` : ""}`;
    } catch (error) {
      elements.exportStatus.textContent = error.message || "导出失败，请重试";
    } finally {
      elements.exportHtml.disabled = false;
    }
  });

  elements.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    elements.error.textContent = "";
    try {
      const username = editingUsername || elements.username.value;
      let profileSnapshot;
      try {
        profileSnapshot = await readCurrentProfile(username);
      } catch { /* If another page is open, the saved avatar vault or a later profile visit can supply the image. */ }
      const entry = await Store.save(username, elements.note.value, elements.tags.value, profileSnapshot);
      Object.keys(notes).forEach((key) => {
        if (notes[key].recordId === entry.recordId) delete notes[key];
      });
      notes[entry.username] = entry;
      closeEditor();
    } catch (error) {
      elements.error.textContent = error.message || "保存失败，请重试";
    }
  });

  elements.deleteButton.addEventListener("click", async () => {
    if (!editingUsername) return;
    await Store.remove(editingUsername);
    delete notes[editingUsername];
    closeEditor();
  });

  async function start() {
    const runtimeVersion = chrome.runtime.getManifest().version;
    runtimeNeedsReload = runtimeVersion !== POPUP_BUILD_VERSION;
    elements.version.textContent = runtimeNeedsReload
      ? `v${POPUP_BUILD_VERSION}（待重载）`
      : `v${runtimeVersion}`;
    notes = await Store.getAll();
    const result = await chrome.storage.local.get(Store.MIGRATION_KEY);
    const migration = result[Store.MIGRATION_KEY];
    if (migration?.version === Store.SCHEMA_VERSION) {
      showLibraryStatus(`已安全兼容 ${migration.recordCount} 条旧记录`);
    }
    render();

    try {
      const profile = await readCurrentProfile();
      const updated = profile && !profile.alreadySaved && await Store.observeProfile(profile);
      if (updated) {
        Object.keys(notes).forEach((key) => {
          if (notes[key].recordId === updated.recordId) delete notes[key];
        });
        notes[updated.username] = updated;
        render();
        showLibraryStatus(`已从当前主页保存 @${updated.username} 的头像`);
      }
    } catch { /* The popup may be opened outside a Threads profile page. */ }

    const missingCurrent = missingAvatarCopies(notes, true);
    if (missingCurrent.length) {
      showLibraryStatus(`正在自动补存 ${missingCurrent.length} 个账号的头像…`);
      const repair = await repairAvatarCopies(missingCurrent, null, {
        recoverCurrent: true,
        currentOnly: true
      });
      render();
      showLibraryStatus(repair.failed
        ? `已自动补存 ${repair.repaired} 个头像，另有 ${repair.failed} 个需要打开主页后再补。${runtimeNeedsReload ? " Chrome 后台仍是旧版，请重新加载扩展。" : ""}`
        : `已自动补存 ${repair.repaired} 个头像。${runtimeNeedsReload ? " Chrome 后台仍是旧版，请重新加载扩展。" : ""}`
      );
    } else if (runtimeNeedsReload) {
      showLibraryStatus("Chrome 后台仍是旧版，请在扩展管理页点击“重新加载”。");
    }

  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[Store.STORAGE_KEY]) return;
    notes = changes[Store.STORAGE_KEY].newValue || {};
    render();
  });

  start().catch((error) => {
    elements.empty.hidden = false;
    elements.empty.querySelector("strong").textContent = "加载备注失败";
    elements.empty.querySelector("p").textContent = error.message || "请重新打开扩展";
  });
})();
