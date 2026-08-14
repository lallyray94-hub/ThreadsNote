(function initialiseThreadsNote() {
  "use strict";

  if (globalThis.__threadsNoteLoaded) return;
  globalThis.__threadsNoteLoaded = true;

  const Store = globalThis.ThreadsNoteStore || globalThis.ThreadNoteStore;
  const APP_VERSION = chrome.runtime.getManifest().version;
  const PROFILE_PATH = /^\/@([a-zA-Z0-9._]+)\/?$/;
  const AVATAR_RETRY_DELAYS = [3000, 10000, 30000, 60000];
  const state = {
    notes: {},
    currentUsername: null,
    refreshQueued: false,
    profileUpdates: new Set(),
    avatarAttempts: new Map(),
    avatarRetryTimer: null,
    avatarRetryAt: 0,
    observedSignatures: new Set(),
    pageScanRunning: false,
    pageProfiles: [],
    pageProfilesAt: 0
  };
  let observer = null;

  function usernameFromPath(pathname) {
    const match = String(pathname || "").match(PROFILE_PATH);
    return match ? Store.normaliseUsername(match[1]) : null;
  }

  function usernameFromAnchor(anchor) {
    try {
      const url = new URL(anchor.href, location.origin);
      if (!/^(www\.)?threads\.(com|net)$/i.test(url.hostname)) return null;
      return usernameFromPath(url.pathname);
    } catch {
      return null;
    }
  }

  function entryForUsername(username) {
    const key = Store.normaliseUsername(username);
    return state.notes[key] || Object.values(state.notes).find((entry) =>
      entry.usernameHistory?.some((item) => item.value === key)
    ) || null;
  }

  function entryForIdentity(username) {
    return entryForUsername(username);
  }

  function usableImageUrl(value) {
    const url = Store.cleanAvatarUrl(value);
    if (!url) return "";
    if (/^https?:\/\/(?:www\.)?threads\.(?:com|net)\/favicon/i.test(url)) return "";
    if (/\.svg(?:\?|$)/i.test(url)) return "";
    return url;
  }

  function largestSrcsetUrl(srcset) {
    let best = { url: "", size: 0 };
    String(srcset || "").split(",").forEach((candidate) => {
      const match = candidate.trim().match(/^(\S+)(?:\s+(\d+(?:\.\d+)?)(w|x))?$/);
      if (!match) return;
      const url = usableImageUrl(match[1]);
      const size = Number(match[2] || 1);
      if (url && size >= best.size) best = { url, size };
    });
    return best.url;
  }

  function imageSource(image) {
    const source = image.closest("picture")?.querySelector("source[srcset]");
    return usableImageUrl(image.currentSrc) ||
      largestSrcsetUrl(image.getAttribute("srcset")) ||
      largestSrcsetUrl(source?.getAttribute("srcset")) ||
      usableImageUrl(image.src || image.getAttribute("src"));
  }

  function parseMetaImage(value) {
    const url = usableImageUrl(value);
    return url && /(?:cdninstagram|fbcdn|fbsbx)/i.test(url) ? url : "";
  }

  function metadataAvatarUrl(username) {
    const key = Store.normaliseUsername(username);
    if (!key || key !== usernameFromPath(location.pathname)) return "";
    const selectors = [
      'meta[property="og:image"]',
      'meta[name="twitter:image"]',
      'link[rel="image_src"]'
    ];
    for (const element of document.querySelectorAll(selectors.join(","))) {
      const url = parseMetaImage(element.getAttribute("content") || element.getAttribute("href"));
      if (url) return url;
    }
    return "";
  }

  function decodeJsonUrl(value) {
    try {
      return usableImageUrl(JSON.parse(`"${value}"`));
    } catch {
      return usableImageUrl(String(value || "").replaceAll("\\/", "/").replaceAll("\\u0026", "&"));
    }
  }

  function scriptedAvatarUrl(username) {
    const key = Store.normaliseUsername(username);
    if (!key || key !== usernameFromPath(location.pathname)) return "";
    const escapedUsername = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [
      new RegExp(`\\"username\\"\\s*:\\s*\\"${escapedUsername}\\"[\\s\\S]{0,4000}?\\"(?:profile_pic_url_hd|profile_pic_url|hd_profile_pic_url)\\"\\s*:\\s*\\"([^\\"]+)\\"`, "i"),
      new RegExp(`\\"(?:profile_pic_url_hd|profile_pic_url|hd_profile_pic_url)\\"\\s*:\\s*\\"([^\\"]+)\\"[\\s\\S]{0,4000}?\\"username\\"\\s*:\\s*\\"${escapedUsername}\\"`, "i")
    ];
    for (const script of document.querySelectorAll("script")) {
      const text = script.textContent || "";
      if (!text.toLowerCase().includes(key)) continue;
      for (const pattern of patterns) {
        const match = text.match(pattern);
        const url = match && decodeJsonUrl(match[1]);
        if (url) return url;
      }
    }
    return "";
  }

  function imageIsNearUsername(image, username) {
    let parent = image.parentElement;
    for (let depth = 0; parent && depth < 4; depth += 1, parent = parent.parentElement) {
      const text = String(parent.textContent || "").toLowerCase();
      if (text.includes(`@${username}`) || new RegExp(`(^|\\s)${username.replaceAll(".", "\\.")}($|\\s)`).test(text)) {
        return true;
      }
    }
    return false;
  }

  function profileAvatarDetails(username) {
    const key = Store.normaliseUsername(username);
    if (!key || key !== usernameFromPath(location.pathname)) return { url: "", image: null };

    const structuredProfile = profilesFromPageData().find((profile) => profile.username === key);
    if (structuredProfile?.avatarUrl) return { url: structuredProfile.avatarUrl, image: null };

    const candidates = [];
    document.querySelectorAll("img").forEach((image, index) => {
      if (image.closest(".threadnote-root")) return;
      const url = imageSource(image);
      if (!url) return;

      const alt = String(image.getAttribute("alt") || "").toLowerCase();
      const anchor = image.closest("a[href]");
      const directAnchorMatch = Boolean(anchor && usernameFromAnchor(anchor) === key);
      const exactAltMatch = alt.includes(key) || alt.includes(`@${key}`);
      if (!directAnchorMatch && !exactAltMatch) return;
      const rect = image.getBoundingClientRect();
      const width = rect.width || image.width || image.naturalWidth;
      const height = rect.height || image.height || image.naturalHeight;
      const ratio = width && height ? width / height : 0;
      let score = 0;

      if (alt.includes(key) || alt.includes(`@${key}`)) score += 80;
      if (/profile|avatar|头像|頭像|大头照|個人資料|个人资料|photo/i.test(alt)) score += 35;
      if (imageIsNearUsername(image, key)) score += 65;
      if (directAnchorMatch) score += 100;
      if (width >= 32 && width <= 320 && height >= 32 && height <= 320) score += 25;
      if (width >= 64 && height >= 64) score += 15;
      if (ratio >= 0.82 && ratio <= 1.18) score += 25;
      if (rect.top >= 0 && rect.top < Math.max(900, window.innerHeight)) score += 18;
      if (rect.left > window.innerWidth * 0.12 && rect.left < window.innerWidth * 0.88) score += 8;
      if (image.closest("header")) score += 18;
      if (image.closest("article")) score -= 70;
      if (image.closest("nav")) score -= 80;
      if (width < 24 || height < 24) score -= 80;

      const normalized = Store.cleanAvatarUrl(url);
      const savedMatch = Object.values(state.notes).some((entry) =>
        Store.cleanAvatarUrl(entry.avatarUrl) === normalized ||
        entry.avatarHistory?.some((item) => Store.cleanAvatarUrl(item.url) === normalized)
      );
      if (savedMatch && score < 60 && !imageIsNearUsername(image, key)) score -= 120;

      candidates.push({ url, score, index, image });
    });

    candidates.sort((a, b) => b.score - a.score || a.index - b.index);
    const domAvatar = candidates[0]?.score >= 80 ? candidates[0] : null;
    return domAvatar
      ? { url: domAvatar.url, image: domAvatar.image }
      : { url: metadataAvatarUrl(key) || scriptedAvatarUrl(key), image: null };
  }

  function profileAvatarUrl(username) {
    return profileAvatarDetails(username).url;
  }

  function captureRectForImage(image) {
    if (!(image instanceof HTMLImageElement) || !image.complete) return null;
    const rect = image.getBoundingClientRect();
    const width = rect.width || image.width;
    const height = rect.height || image.height;
    if (width < 24 || height < 24) return null;
    if (rect.left < 0 || rect.top < 0 || rect.right > window.innerWidth || rect.bottom > window.innerHeight) return null;
    return {
      left: rect.left,
      top: rect.top,
      width,
      height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight
    };
  }

  function profilesFromPageData() {
    const now = Date.now();
    if (now - state.pageProfilesAt < 1500) return state.pageProfiles;
    const profiles = new Map();
    const knownNames = new Set();
    Object.values(state.notes).forEach((entry) => {
      if (entry.username) knownNames.add(entry.username);
      entry.usernameHistory?.forEach((item) => item?.value && knownNames.add(item.value));
    });

    function add(object) {
      const username = Store.normaliseUsername(object.username);
      const looksLikeProfile = object.profile_pic_url || object.profile_pic_url_hd ||
        object.hd_profile_pic_url || object.full_name !== undefined ||
        object.is_private !== undefined || object.is_verified !== undefined;
      if (!username || !looksLikeProfile || !knownNames.has(username)) return;
      const avatarUrl = usableImageUrl(
        object.profile_pic_url_hd || object.profile_pic_url || object.hd_profile_pic_url?.url || object.hd_profile_pic_url
      );
      if (!avatarUrl) return;
      const current = profiles.get(username) || { username, avatarUrl: "" };
      if (avatarUrl) current.avatarUrl = avatarUrl;
      profiles.set(username, current);
    }

    function walk(root) {
      const pending = [root];
      const seen = new WeakSet();
      let visited = 0;
      while (pending.length && visited < 100_000) {
        const value = pending.pop();
        if (!value || typeof value !== "object" || seen.has(value)) continue;
        seen.add(value);
        visited += 1;
        if (!Array.isArray(value)) add(value);
        Object.values(value).forEach((child) => {
          if (child && typeof child === "object") pending.push(child);
        });
      }
    }

    for (const script of document.querySelectorAll('script[type="application/json"], script[data-content-len]')) {
      const text = script.textContent || "";
      if (!text.includes('"username"')) continue;
      const lowerText = text.toLowerCase();
      const couldContainSavedProfile = [...knownNames].some((value) => lowerText.includes(value));
      if (!couldContainSavedProfile) continue;
      try { walk(JSON.parse(text)); } catch { /* Ignore non-JSON script payloads. */ }
    }
    state.pageProfiles = [...profiles.values()];
    state.pageProfilesAt = now;
    return state.pageProfiles;
  }

  function cachedAvatarForUrl(entry, avatarUrl) {
    const history = Array.isArray(entry?.avatarHistory) ? entry.avatarHistory : [];
    const targetKey = avatarCacheKey(avatarUrl);
    const match = history.find((item) =>
      targetKey && avatarCacheKey(item.url) === targetKey && Store.cleanAvatarDataUrl(item.dataUrl)
    );
    const current = targetKey && avatarCacheKey(entry?.avatarUrl) === targetKey && Store.cleanAvatarDataUrl(entry.avatarDataUrl);
    return match?.dataUrl || current || "";
  }

  function avatarCacheKey(value) {
    const cleaned = Store.cleanAvatarUrl(value);
    if (!cleaned) return "";
    try {
      const url = new URL(cleaned);
      return `${url.origin}${url.pathname}`;
    } catch {
      return cleaned;
    }
  }

  function hasSavedAvatar(entry, avatarUrl) {
    return Boolean(cachedAvatarForUrl(entry, avatarUrl));
  }

  async function cacheAvatar(avatarUrl, captureRect) {
    if (!avatarUrl) return "";
    const response = await chrome.runtime.sendMessage({
      type: "THREADSNOTE_CACHE_AVATAR",
      url: avatarUrl,
      captureRect
    });
    if (!response?.ok) throw new Error(response?.error || "头像下载失败");
    const dataUrl = Store.cleanAvatarDataUrl(response.dataUrl);
    if (!dataUrl) throw new Error("头像格式暂时无法保存");
    return dataUrl;
  }

  function scheduleAvatarRetry(delay) {
    const dueAt = Date.now() + delay;
    if (state.avatarRetryTimer && state.avatarRetryAt <= dueAt) return;
    if (state.avatarRetryTimer) window.clearTimeout(state.avatarRetryTimer);
    state.avatarRetryAt = dueAt;
    state.avatarRetryTimer = window.setTimeout(() => {
      state.avatarRetryTimer = null;
      state.avatarRetryAt = 0;
      queueRefresh();
    }, Math.max(0, delay));
  }

  async function cacheAvatarWithRetry(entry, avatarUrl, options = {}) {
    const previousAttempt = state.avatarAttempts.get(avatarUrl);
    const savedDataUrl = cachedAvatarForUrl(entry, avatarUrl) || previousAttempt?.dataUrl || "";
    if (!avatarUrl) return { dataUrl: savedDataUrl, attempted: false, pending: false };

    const now = Date.now();
    if (!options.force && previousAttempt?.inFlight) {
      return { dataUrl: savedDataUrl, attempted: false, pending: true };
    }
    if (!options.force && previousAttempt?.dataUrl) {
      return { dataUrl: previousAttempt.dataUrl, attempted: false, pending: false };
    }
    if (!options.force && previousAttempt?.failures > AVATAR_RETRY_DELAYS.length) {
      return { dataUrl: savedDataUrl, attempted: false, pending: false, error: previousAttempt.error };
    }
    if (!options.force && previousAttempt?.nextRetryAt > now) {
      scheduleAvatarRetry(previousAttempt.nextRetryAt - now);
      return { dataUrl: savedDataUrl, attempted: false, pending: true, error: previousAttempt.error };
    }

    state.avatarAttempts.set(avatarUrl, { ...previousAttempt, inFlight: true });
    try {
      const dataUrl = await cacheAvatar(avatarUrl, options.captureRect);
      state.avatarAttempts.set(avatarUrl, { failures: 0, inFlight: false, dataUrl });
      return { dataUrl, attempted: true, pending: false };
    } catch (error) {
      const failures = Number(previousAttempt?.failures || 0) + 1;
      const delay = AVATAR_RETRY_DELAYS[failures - 1];
      const nextRetryAt = delay ? Date.now() + delay : 0;
      state.avatarAttempts.set(avatarUrl, {
        failures,
        inFlight: false,
        nextRetryAt,
        error: error.message || "头像下载失败"
      });
      if (delay) scheduleAvatarRetry(delay);
      return { dataUrl: savedDataUrl, attempted: true, pending: Boolean(delay), error };
    }
  }

  async function observeCurrentProfile() {
    const username = usernameFromPath(location.pathname);
    if (!username || state.profileUpdates.has(username)) return;
    const entry = entryForIdentity(username);
    if (!entry) return;
    const avatarDetails = profileAvatarDetails(username);
    const avatarUrl = avatarDetails.url;
    if (!avatarUrl) return;

    const signature = `${username}|${avatarUrl}`;
    if (state.profileUpdates.has(signature) || state.observedSignatures.has(signature)) return;
    if (entry.username === username && hasSavedAvatar(entry, avatarUrl)) {
      state.observedSignatures.add(signature);
      return;
    }
    state.profileUpdates.add(signature);
    try {
      const avatarResult = await cacheAvatarWithRetry(entry, avatarUrl, {
        captureRect: captureRectForImage(avatarDetails.image)
      });
      if (avatarResult.pending && !avatarResult.attempted) return;
      const avatarDataUrl = avatarResult.dataUrl;
      if (avatarResult.error) console.warn("[ThreadsNote] 头像缓存失败，将自动重试", avatarResult.error);
      const updated = await Store.observeProfile({ username, avatarUrl, avatarDataUrl });
      if (updated) {
        Object.keys(state.notes).forEach((key) => {
          if (state.notes[key].recordId === updated.recordId) delete state.notes[key];
        });
        state.notes[updated.username] = updated;
        if (!avatarResult.pending) state.observedSignatures.add(signature);
      }
    } catch (error) {
      console.warn(`[ThreadsNote] 无法更新 @${username} 的资料历史`, error);
    } finally {
      state.profileUpdates.delete(signature);
    }
  }

  async function observeLoadedProfiles() {
    if (state.pageScanRunning) return;
    state.pageScanRunning = true;
    try {
      for (const profile of profilesFromPageData()) {
        const signature = `page|${profile.username}|${profile.avatarUrl}`;
        if (state.observedSignatures.has(signature)) continue;
        const entry = entryForIdentity(profile.username);
        if (entry?.username === profile.username && hasSavedAvatar(entry, profile.avatarUrl)) {
          state.observedSignatures.add(signature);
          continue;
        }
        const avatarResult = await cacheAvatarWithRetry(entry, profile.avatarUrl);
        if (avatarResult.pending && !avatarResult.attempted) continue;
        const updated = await Store.observeProfile({ ...profile, avatarDataUrl: avatarResult.dataUrl });
        if (updated) {
          Object.keys(state.notes).forEach((key) => {
            if (state.notes[key].recordId === updated.recordId) delete state.notes[key];
          });
          state.notes[updated.username] = updated;
        }
        if (!avatarResult.pending) state.observedSignatures.add(signature);
      }
    } catch (error) {
      console.warn("[ThreadsNote] 页面账号资料扫描失败", error);
    } finally {
      state.pageScanRunning = false;
    }
  }

  function noteSummary(entry) {
    const parts = [];
    if (entry.note) parts.push(entry.note);
    if (entry.tags?.length) parts.push(entry.tags.map((tag) => `#${tag}`).join(" "));
    return parts.join(" · ");
  }

  function isVisibleUsernameLink(anchor, username) {
    if (anchor.closest(".threadnote-root")) return false;
    return Boolean((anchor.textContent || "").trim() && username);
  }

  function makeBadge(username, entry) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "threadnote-badge threadnote-root";
    button.dataset.threadnoteFor = username;
    button.title = `ThreadsNote：${noteSummary(entry)}（点击编辑）`;
    button.textContent = entry.note || entry.tags.map((tag) => `#${tag}`).join(" ");
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openEditor(entry.username);
    });
    return button;
  }

  function renderInlineBadges() {
    document.querySelectorAll(".threadnote-badge").forEach((badge) => badge.remove());
    document.querySelectorAll("a[href]").forEach((anchor) => {
      const username = usernameFromAnchor(anchor);
      const entry = username && entryForUsername(username);
      if (!entry || !isVisibleUsernameLink(anchor, username)) return;
      anchor.insertAdjacentElement("afterend", makeBadge(username, entry));
    });
  }

  function renderProfileControl() {
    document.querySelector(".threadnote-profile-control")?.remove();
    state.currentUsername = usernameFromPath(location.pathname);
    if (!state.currentUsername) return;

    const username = state.currentUsername;
    const entry = entryForIdentity(username);
    const control = document.createElement("button");
    control.type = "button";
    control.className = "threadnote-profile-control threadnote-root";
    control.setAttribute("aria-label", `编辑 @${username} 的 ThreadsNote 备注`);
    control.innerHTML = `
      <span class="threadnote-profile-icon">${entry ? "✦" : "+"}</span>
      <span class="threadnote-profile-copy">
        <strong>${entry ? "私人备注" : "添加私人备注"}</strong>
        <small>${entry ? escapeText(noteSummary(entry)) : `给 @${escapeText(username)} 做个标记`}</small>
      </span>
    `;
    control.addEventListener("click", () => openEditor(username));
    document.body.appendChild(control);
  }

  function escapeText(value) {
    return String(value || "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function closeEditor() {
    document.querySelector(".threadnote-dialog-layer")?.remove();
  }

  function openEditor(username) {
    closeEditor();
    const requestedUsername = Store.normaliseUsername(username);
    const existing = entryForIdentity(requestedUsername);
    const key = existing?.username || requestedUsername;
    const previewAvatarUrl = profileAvatarUrl(requestedUsername);
    const previewAvatarSource = cachedAvatarForUrl(existing, previewAvatarUrl) ||
      previewAvatarUrl || Store.avatarSource(existing);
    const layer = document.createElement("div");
    layer.className = "threadnote-dialog-layer threadnote-root";
    layer.innerHTML = `
      <div class="threadnote-dialog" role="dialog" aria-modal="true" aria-labelledby="threadnote-dialog-title">
        <div class="threadnote-dialog-heading">
          <div>
            <span class="threadnote-eyebrow">THREADSNOTE · v${escapeText(APP_VERSION)}</span>
            <h2 id="threadnote-dialog-title">@${escapeText(requestedUsername)}</h2>
          </div>
          <button type="button" class="threadnote-icon-button" data-action="close" aria-label="关闭">×</button>
        </div>
        <form class="threadnote-form">
          <div class="threadnote-avatar-status">
            <span class="threadnote-avatar-preview">${previewAvatarSource ? `<img src="${escapeText(previewAvatarSource)}" alt="">` : escapeText(requestedUsername.slice(0, 1).toUpperCase())}</span>
            <span><strong>${hasSavedAvatar(existing, previewAvatarUrl) ? "头像已保存在总库" : (previewAvatarUrl ? "已识别当前头像" : (Store.avatarSource(existing) ? "使用总库已保存头像" : "暂未识别到头像"))}</strong><small>${hasSavedAvatar(existing, previewAvatarUrl) ? "同一张头像不会重复保存" : (previewAvatarUrl ? "保存备注时会同步到总库" : "请等主页头像显示后再打开备注窗口")}</small></span>
          </div>
          <label>
            <span>私人备注</span>
            <textarea name="note" maxlength="500" rows="4" placeholder="写下你认识 TA 的线索">${escapeText(existing?.note || "")}</textarea>
          </label>
          <label>
            <span>标签</span>
            <input name="tags" maxlength="200" value="${escapeText(existing?.tags?.join(", ") || "")}" placeholder="">
          </label>
          <p class="threadnote-error" role="alert"></p>
          <div class="threadnote-form-actions">
            ${existing ? '<button type="button" class="threadnote-danger-button" data-action="delete">删除</button>' : "<span></span>"}
            <button type="submit" class="threadnote-primary-button">保存备注</button>
          </div>
        </form>
      </div>
    `;

    layer.addEventListener("mousedown", (event) => {
      if (event.target === layer) closeEditor();
    });
    layer.querySelector('[data-action="close"]').addEventListener("click", closeEditor);
    layer.querySelector('[data-action="delete"]')?.addEventListener("click", async () => {
      await Store.remove(key);
      Object.keys(state.notes).forEach((noteKey) => {
        if (state.notes[noteKey].recordId === existing.recordId) delete state.notes[noteKey];
      });
      closeEditor();
      render();
      showToast(`已删除 @${key} 的备注`);
    });
    layer.querySelector("form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const error = layer.querySelector(".threadnote-error");
      const saveButton = layer.querySelector('[type="submit"]');
      saveButton.disabled = true;
      saveButton.textContent = "正在保存…";
      try {
        const profileUsername = usernameFromPath(location.pathname) || requestedUsername;
        const avatarUrl = profileAvatarUrl(profileUsername);
        const avatarDetails = profileAvatarDetails(profileUsername);
        const resolvedAvatarUrl = avatarDetails.url || avatarUrl;
        const alreadySaved = hasSavedAvatar(existing, resolvedAvatarUrl);
        const avatarResult = alreadySaved
          ? { dataUrl: cachedAvatarForUrl(existing, resolvedAvatarUrl), pending: false }
          : await cacheAvatarWithRetry(existing, resolvedAvatarUrl, {
              captureRect: captureRectForImage(avatarDetails.image)
            });
        const avatarDataUrl = avatarResult.dataUrl;
        const entry = await Store.save(key, form.get("note"), form.get("tags"), {
          username: profileUsername,
          avatarUrl: resolvedAvatarUrl,
          avatarDataUrl
        });
        Object.keys(state.notes).forEach((noteKey) => {
          if (state.notes[noteKey].recordId === entry.recordId) delete state.notes[noteKey];
        });
        state.notes[entry.username] = entry;
        closeEditor();
        render();
        showToast(avatarResult.error
          ? `已保存 @${entry.username} 的备注；头像稍后会自动重试`
          : `已保存 @${entry.username} 的备注和资料历史`
        );
      } catch (saveError) {
        error.textContent = saveError.message || "保存失败，请重试";
        saveButton.disabled = false;
        saveButton.textContent = "保存备注";
      }
    });

    document.body.appendChild(layer);
    window.setTimeout(() => layer.querySelector("textarea")?.focus(), 0);
  }

  function showToast(message) {
    document.querySelector(".threadnote-toast")?.remove();
    const toast = document.createElement("div");
    toast.className = "threadnote-toast threadnote-root";
    toast.textContent = message;
    document.body.appendChild(toast);
    window.setTimeout(() => toast.remove(), 2400);
  }

  async function currentProfileSnapshot(requestedUsername) {
    const username = usernameFromPath(location.pathname);
    const requested = Store.normaliseUsername(requestedUsername);
    if (!username || (requested && username !== requested)) {
      throw new Error("当前打开的不是这个用户主页");
    }
    const avatarDetails = profileAvatarDetails(username);
    if (!avatarDetails.url) throw new Error("请等主页头像显示后再试");
    const entry = entryForIdentity(username);
    const alreadySaved = hasSavedAvatar(entry, avatarDetails.url);
    const avatarResult = alreadySaved
      ? { dataUrl: cachedAvatarForUrl(entry, avatarDetails.url), pending: false }
      : await cacheAvatarWithRetry(entry, avatarDetails.url, {
          captureRect: captureRectForImage(avatarDetails.image)
        });
    if (!avatarResult.dataUrl) throw new Error(avatarResult.error?.message || "当前头像暂时无法保存");
    return {
      username,
      avatarUrl: avatarDetails.url,
      avatarDataUrl: avatarResult.dataUrl,
      alreadySaved,
      avatarError: avatarResult.error?.message || avatarResult.error || ""
    };
  }

  function render() {
    observer?.disconnect();
    renderInlineBadges();
    renderProfileControl();
    observePage();
    observeCurrentProfile();
    observeLoadedProfiles();
  }

  function observePage() {
    observer?.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "srcset"] });
  }

  function queueRefresh() {
    if (state.refreshQueued) return;
    state.refreshQueued = true;
    window.setTimeout(() => {
      state.refreshQueued = false;
      render();
    }, 450);
  }

  async function start() {
    state.notes = await Store.getAll();
    observer = new MutationObserver(queueRefresh);
    render();

    let previousUrl = location.href;
    window.setInterval(() => {
      if (previousUrl !== location.href) {
        previousUrl = location.href;
        state.avatarAttempts.clear();
        if (state.avatarRetryTimer) window.clearTimeout(state.avatarRetryTimer);
        state.avatarRetryTimer = null;
        state.avatarRetryAt = 0;
        state.observedSignatures.clear();
        state.pageProfiles = [];
        state.pageProfilesAt = 0;
        queueRefresh();
      }
    }, 500);

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes[Store.STORAGE_KEY]) return;
      state.notes = changes[Store.STORAGE_KEY].newValue || {};
      queueRefresh();
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeEditor();
    });
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "THREADSNOTE_GET_CURRENT_PROFILE") return false;
    currentProfileSnapshot(message.username)
      .then((profile) => sendResponse({ ok: true, profile }))
      .catch((error) => sendResponse({ ok: false, error: error.message || "无法读取当前用户资料" }));
    return true;
  });

  start().catch((error) => console.error("[ThreadsNote] 启动失败", error));
})();
