"use strict";

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_ACCEPT = "image/avif,image/webp,image/apng,image/jpeg,image/png,image/gif,image/*;q=0.8,*/*;q=0.5";
const SAVABLE_IMAGE_TYPE = /^image\/(?:png|jpe?g|webp|gif|avif|apng)$/i;
const ALLOWED_AVATAR_HOSTS = [
  /(^|\.)cdninstagram\.com$/i,
  /(^|\.)fbcdn\.net$/i,
  /(^|\.)fbsbx\.com$/i,
  /(^|\.)threads\.(com|net)$/i
];

function isAllowedAvatarUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" && ALLOWED_AVATAR_HOSTS.some((pattern) => pattern.test(url.hostname));
  } catch {
    return false;
  }
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

async function optimiseImage(blob, maxSide, quality) {
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d", { alpha: true }).drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const optimised = await canvas.convertToBlob({ type: "image/webp", quality });
    return optimised.size && optimised.size < blob.size ? optimised : blob;
  } catch {
    return blob;
  }
}

async function optimiseAvatar(blob) {
  return optimiseImage(blob, 320, 0.84);
}

async function fetchAvatar(url, options) {
  const response = await fetch(url, {
    cache: options.cache,
    credentials: options.credentials,
    headers: { Accept: AVATAR_ACCEPT },
    redirect: "follow",
    referrer: "https://www.threads.com/",
    referrerPolicy: "strict-origin-when-cross-origin",
    signal: options.signal
  });
  if (!response.ok) throw new Error(`头像下载失败（${response.status}）`);
  if (response.url && !isAllowedAvatarUrl(response.url)) throw new Error("头像跳转地址不受支持");
  return response;
}

async function downloadAvatar(url) {
  if (!isAllowedAvatarUrl(url)) {
    throw new Error("头像地址不受支持");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    let response;
    let firstError;
    try {
      response = await fetchAvatar(url, {
        cache: "no-store",
        credentials: "omit",
        signal: controller.signal
      });
    } catch (error) {
      firstError = error;
      try {
        response = await fetchAvatar(url, {
          cache: "force-cache",
          credentials: "include",
          signal: controller.signal
        });
      } catch (retryError) {
        throw new Error(`${retryError.message || "头像下载失败"}；首次尝试：${firstError.message || "失败"}`);
      }
    }

    const contentType = String(response.headers.get("content-type") || "").split(";")[0].toLowerCase();
    if (!contentType.startsWith("image/")) throw new Error("返回内容不是图片");

    let blob = await response.blob();
    if (!blob.size || blob.size > MAX_AVATAR_BYTES) throw new Error("头像文件过大");
    blob = await optimiseAvatar(blob);
    if (!SAVABLE_IMAGE_TYPE.test(blob.type || contentType)) throw new Error("头像格式暂时无法保存");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return `data:${blob.type || contentType};base64,${bytesToBase64(bytes)}`;
  } finally {
    clearTimeout(timer);
  }
}

function cleanCaptureRect(value) {
  const source = value && typeof value === "object" ? value : {};
  const rect = {
    left: Number(source.left),
    top: Number(source.top),
    width: Number(source.width),
    height: Number(source.height),
    viewportWidth: Number(source.viewportWidth),
    viewportHeight: Number(source.viewportHeight)
  };
  if (!Object.values(rect).every(Number.isFinite)) return null;
  if (rect.width < 24 || rect.height < 24 || rect.viewportWidth < 100 || rect.viewportHeight < 100) return null;
  if (rect.left < 0 || rect.top < 0 || rect.left + rect.width > rect.viewportWidth || rect.top + rect.height > rect.viewportHeight) return null;
  return rect;
}

async function captureAvatar(sender, rawRect) {
  const rect = cleanCaptureRect(rawRect);
  const tab = sender?.tab;
  if (!rect || !Number.isInteger(tab?.id) || !Number.isInteger(tab?.windowId)) {
    throw new Error("当前头像区域不可截取");
  }

  const [activeTab] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (activeTab?.id !== tab.id) throw new Error("头像页面当前未激活");

  const screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  const response = await fetch(screenshot);
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const scaleX = bitmap.width / rect.viewportWidth;
    const scaleY = bitmap.height / rect.viewportHeight;
    const sourceX = Math.max(0, Math.round(rect.left * scaleX));
    const sourceY = Math.max(0, Math.round(rect.top * scaleY));
    const sourceWidth = Math.min(bitmap.width - sourceX, Math.max(1, Math.round(rect.width * scaleX)));
    const sourceHeight = Math.min(bitmap.height - sourceY, Math.max(1, Math.round(rect.height * scaleY)));
    const targetScale = Math.min(1, 320 / Math.max(sourceWidth, sourceHeight));
    const targetWidth = Math.max(1, Math.round(sourceWidth * targetScale));
    const targetHeight = Math.max(1, Math.round(sourceHeight * targetScale));
    const canvas = new OffscreenCanvas(targetWidth, targetHeight);
    canvas.getContext("2d", { alpha: true }).drawImage(
      bitmap,
      sourceX,
      sourceY,
      sourceWidth,
      sourceHeight,
      0,
      0,
      targetWidth,
      targetHeight
    );
    const blob = await canvas.convertToBlob({ type: "image/png" });
    if (!blob.size || blob.size > MAX_AVATAR_BYTES) throw new Error("截取的头像文件过大");
    return `data:image/png;base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}`;
  } finally {
    bitmap.close();
  }
}

async function resolveAvatar(message, sender) {
  let downloadError;
  try {
    return await downloadAvatar(message.url);
  } catch (error) {
    downloadError = error;
  }
  try {
    return await captureAvatar(sender, message.captureRect);
  } catch (captureError) {
    throw new Error(`${downloadError.message || "头像下载失败"}；页面截取：${captureError.message || "失败"}`);
  }
}

function decodeProfileImageUrl(value) {
  const decoded = String(value || "")
    .replaceAll("\\/", "/")
    .replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)))
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll("&#38;", "&")
    .trim();
  try {
    return new URL(decoded).href;
  } catch {
    return "";
  }
}

function avatarUrlsFromProfileHtml(html, username) {
  const searchable = String(html || "").replaceAll('\\"', '"');
  const candidates = new Map();
  const add = (rawUrl, score) => {
    const url = decodeProfileImageUrl(rawUrl);
    if (!isAllowedAvatarUrl(url)) return;
    candidates.set(url, Math.max(score, candidates.get(url) || 0));
  };

  const metaPatterns = [
    /<meta\b[^>]*(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*content=["']([^"']+)["'][^>]*>/gi,
    /<meta\b[^>]*content=["']([^"']+)["'][^>]*(?:property|name)=["'](?:og:image|twitter:image)["'][^>]*>/gi
  ];
  metaPatterns.forEach((pattern) => {
    for (const match of searchable.matchAll(pattern)) add(match[1], 200);
  });

  const key = String(username || "").trim().replace(/^@+/, "").toLowerCase();
  if (key) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const exactPatterns = [
      new RegExp(`["']username["']\\s*:\\s*["']${escaped}["'][\\s\\S]{0,1200}?["'](?:profile_pic_url_hd|profile_pic_url|hd_profile_pic_url)["']\\s*:\\s*["']([^"']+)["']`, "gi"),
      new RegExp(`["'](?:profile_pic_url_hd|profile_pic_url|hd_profile_pic_url)["']\\s*:\\s*["']([^"']+)["'][\\s\\S]{0,1200}?["']username["']\\s*:\\s*["']${escaped}["']`, "gi")
    ];
    exactPatterns.forEach((pattern) => {
      for (const match of searchable.matchAll(pattern)) add(match[1], 160);
    });
  }

  return [...candidates.entries()].sort((a, b) => b[1] - a[1]).map(([url]) => url);
}

async function recoverProfileAvatar(username) {
  const key = String(username || "").trim().replace(/^@+/, "").toLowerCase();
  if (!/^[a-z0-9._]{1,30}$/.test(key)) throw new Error("账号名格式不正确");
  const profileUrl = `https://www.threads.com/@${key}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(profileUrl, {
      cache: "no-store",
      credentials: "include",
      headers: { Accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`无法读取账号主页（${response.status}）`);
    const html = await response.text();
    const candidates = avatarUrlsFromProfileHtml(html, key);
    if (!candidates.length) throw new Error("账号主页没有返回可保存的头像");

    let lastError;
    for (const url of candidates.slice(0, 12)) {
      try {
        return { url, dataUrl: await downloadAvatar(url) };
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(lastError?.message || "主页头像下载失败");
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "THREADSNOTE_RECOVER_PROFILE_AVATAR") {
    recoverProfileAvatar(message.username)
      .then((avatar) => sendResponse({ ok: true, ...avatar }))
      .catch((error) => sendResponse({ ok: false, error: error.message || "头像补存失败" }));
    return true;
  }
  if (!["THREADSNOTE_CACHE_AVATAR", "THREADNOTE_CACHE_AVATAR"].includes(message?.type)) return false;

  resolveAvatar(message, sender)
    .then((dataUrl) => sendResponse({ ok: true, dataUrl }))
    .catch((error) => sendResponse({ ok: false, error: error.message || "头像下载失败" }));
  return true;
});
