(function initialiseThreadsNoteExport(globalScope) {
  "use strict";

  const EXPORT_VERSION = 2;

  function safeJson(value) {
    return JSON.stringify(value)
      .replaceAll("<", "\\u003c")
      .replaceAll(">", "\\u003e")
      .replaceAll("&", "\\u0026")
      .replaceAll("\u2028", "\\u2028")
      .replaceAll("\u2029", "\\u2029");
  }

  function cleanHistory(history) {
    return (Array.isArray(history) ? history : []).map((item) => ({
      value: String(item?.value || ""),
      firstSeenAt: String(item?.firstSeenAt || ""),
      lastSeenAt: String(item?.lastSeenAt || "")
    })).filter((item) => item.value);
  }

  function cleanAvatarHistory(history) {
    const seen = new Set();
    return (Array.isArray(history) ? history : []).map((item) => ({
      // Intentionally omit remote URLs: exported files must remain fully offline.
      dataUrl: String(item?.dataUrl || ""),
      capturedAt: String(item?.capturedAt || item?.firstSeenAt || ""),
      lastSeenAt: String(item?.lastSeenAt || "")
    })).filter((item) => {
      if (!/^data:image\//i.test(item.dataUrl) || seen.has(item.dataUrl)) return false;
      seen.add(item.dataUrl);
      return true;
    });
  }

  function makeExportData(notes) {
    const entries = Object.values(notes || {}).map((entry) => ({
      recordId: String(entry?.recordId || ""),
      username: String(entry?.username || ""),
      note: String(entry?.note || ""),
      tags: (Array.isArray(entry?.tags) ? entry.tags : []).map(String),
      usernameHistory: cleanHistory(entry?.usernameHistory),
      avatarHistory: cleanAvatarHistory(entry?.avatarHistory),
      avatarDataUrl: String(entry?.avatarDataUrl || ""),
      createdAt: String(entry?.createdAt || ""),
      updatedAt: String(entry?.updatedAt || ""),
      profileUpdatedAt: String(entry?.profileUpdatedAt || "")
    })).filter((entry) => entry.username);

    return {
      app: "ThreadsNote",
      exportVersion: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      entries
    };
  }

  function makeExportDocument(notes) {
    const data = makeExportData(notes);

    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <meta name="color-scheme" content="light">
  <meta name="format-detection" content="telephone=no">
  <title>ThreadsNote · 手机离线版</title>
  <style>
    :root {
      color-scheme: light;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background: #ececef;
      color: #19191b;
      -webkit-tap-highlight-color: transparent;
    }
    * { box-sizing: border-box; }
    html { min-height: 100%; background: #ececef; }
    body { min-height: 100vh; margin: 0; background: #ececef; }
    button, input { font: inherit; }
    button { cursor: pointer; }
    [hidden] { display: none !important; }

    .app {
      width: min(100%, 620px);
      min-height: 100vh;
      margin: 0 auto;
      padding: max(22px, env(safe-area-inset-top)) 20px max(36px, env(safe-area-inset-bottom));
      border-inline: 1px solid #dedee2;
      background: #f7f7f8;
      box-shadow: 0 0 42px rgba(0, 0, 0, .07);
    }
    .app-header {
      display: grid;
      grid-template-columns: 64px minmax(0, 1fr) auto;
      align-items: center;
      gap: 15px;
      margin: 0 0 24px;
    }
    .brand-mark {
      display: grid;
      width: 64px;
      height: 64px;
      place-items: center;
      border-radius: 21px;
      background: #19191b;
      color: #fff;
      font-family: Georgia, "Times New Roman", serif;
      font-size: 32px;
      font-weight: 800;
    }
    .brand-copy { min-width: 0; }
    .eyebrow {
      margin: 0 0 4px;
      color: #77777c;
      font-size: 12px;
      font-weight: 850;
      letter-spacing: .13em;
    }
    h1 { margin: 0; font-size: 28px; line-height: 1.1; }
    .version { margin-left: 5px; color: #96969b; font-size: 11px; font-weight: 700; }
    .count {
      min-width: 46px;
      padding: 8px 12px;
      border: 1px solid #dadadd;
      border-radius: 999px;
      background: #fff;
      color: #353538;
      font-size: 15px;
      font-weight: 800;
      text-align: center;
    }

    .search-wrap {
      position: sticky;
      top: 0;
      z-index: 10;
      display: grid;
      grid-template-columns: minmax(0, 1fr) 62px;
      gap: 12px;
      padding: 10px 0 14px;
      background: linear-gradient(#f7f7f8 82%, rgba(247, 247, 248, 0));
    }
    .search-field { position: relative; min-width: 0; }
    .search-field input {
      width: 100%;
      height: 62px;
      padding: 0 50px 0 18px;
      border: 1px solid #dedee2;
      border-radius: 19px;
      outline: none;
      background: #fff;
      color: #19191b;
      font-size: 16px;
    }
    .search-field input:focus {
      border-color: #77777c;
      box-shadow: 0 0 0 4px rgba(0, 0, 0, .055);
    }
    .clear-search {
      position: absolute;
      top: 50%;
      right: 11px;
      display: grid;
      width: 34px;
      height: 34px;
      padding: 0;
      place-items: center;
      border: 0;
      border-radius: 50%;
      background: #eeeeef;
      color: #76767c;
      font-size: 20px;
      line-height: 1;
      transform: translateY(-50%);
    }
    .info-button {
      display: grid;
      width: 62px;
      height: 62px;
      padding: 0;
      place-items: center;
      border: 0;
      border-radius: 19px;
      background: #19191b;
      color: #fff;
      font-size: 25px;
      font-weight: 800;
    }
    .info-panel {
      margin: 0 0 14px;
      padding: 13px 16px;
      border: 1px solid #dfdfe3;
      border-radius: 15px;
      background: #fff;
      color: #626268;
      font-size: 12px;
      line-height: 1.65;
    }
    .info-panel strong { color: #242427; }
    .status {
      margin: 0 0 15px;
      padding: 11px 14px;
      border: 1px solid #dfe9df;
      border-radius: 14px;
      background: #f2f8f2;
      color: #476247;
      font-size: 13px;
      text-align: center;
    }
    .notes-list {
      display: grid;
      gap: 14px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .note-card {
      padding: 17px;
      border: 1px solid #e1e1e5;
      border-radius: 22px;
      background: rgba(255, 255, 255, .94);
    }
    .card-top {
      display: grid;
      grid-template-columns: 56px minmax(0, 1fr);
      align-items: start;
      gap: 15px;
    }
    .avatar, .history-avatar, .lightbox-image-wrap {
      position: relative;
      display: grid;
      overflow: hidden;
      place-items: center;
      border: 1px solid #2b2b2d;
      background: #19191b;
      color: #fff;
      font-weight: 850;
      text-transform: uppercase;
    }
    .avatar { width: 56px; height: 56px; border-radius: 18px; font-size: 20px; }
    .avatar img, .history-avatar img, .lightbox-image-wrap img {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
    }
    .note-main { min-width: 0; }
    .username {
      display: block;
      overflow: hidden;
      margin: 1px 0 5px;
      color: #19191b;
      font-size: 18px;
      font-weight: 800;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .note {
      margin: 0;
      color: #5d5d62;
      font-size: 15px;
      line-height: 1.55;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .note.muted { color: #99999f; }
    .tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
    .tag {
      padding: 3px 8px;
      border: 1px solid #dedee1;
      border-radius: 999px;
      background: #f4f4f5;
      color: #4d4d51;
      font-size: 11px;
      font-weight: 700;
    }
    details { margin: 14px 0 0 71px; border-top: 1px solid #ededf0; }
    summary {
      position: relative;
      padding: 12px 4px 1px 17px;
      color: #828288;
      font-size: 12px;
      cursor: pointer;
      list-style: none;
      user-select: none;
    }
    summary::-webkit-details-marker { display: none; }
    summary::before {
      position: absolute;
      left: 2px;
      content: "▶";
      font-size: 9px;
      transform: translateY(2px);
      transition: transform 150ms ease;
    }
    details[open] summary::before { transform: translateY(2px) rotate(90deg); }
    .history-body { display: grid; gap: 13px; padding: 13px 3px 2px; }
    .history-row b { display: block; margin-bottom: 5px; color: #77777d; font-size: 10px; }
    .history-values { margin: 0; color: #4e4e53; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
    .history-dates { color: #a0a0a5; font-size: 10px; }
    .avatar-history { display: flex; flex-wrap: wrap; gap: 8px; }
    .history-avatar {
      width: 52px;
      height: 52px;
      padding: 0;
      border-radius: 50%;
      font-size: 14px;
    }
    .history-avatar.has-image { cursor: zoom-in; }
    .history-avatar time {
      position: absolute;
      right: 1px;
      bottom: 1px;
      z-index: 2;
      padding: 1px 4px;
      border-radius: 5px;
      background: rgba(0, 0, 0, .68);
      color: #fff;
      font-size: 7px;
      font-weight: 700;
      text-transform: none;
    }
    .empty {
      padding: 76px 24px;
      color: #68686d;
      text-align: center;
    }
    .empty-icon {
      display: grid;
      width: 52px;
      height: 52px;
      margin: 0 auto 14px;
      place-items: center;
      border: 1px solid #dedee1;
      border-radius: 17px;
      background: #fff;
      color: #29292c;
      font-size: 22px;
    }
    .empty strong { display: block; color: #252527; font-size: 15px; }
    .empty p { margin: 8px 0 0; font-size: 13px; line-height: 1.6; }
    .footer { margin: 28px 0 0; color: #96969b; font-size: 10px; line-height: 1.7; text-align: center; }

    .lightbox {
      position: fixed;
      inset: 0;
      z-index: 100;
      display: grid;
      padding: 24px;
      place-items: center;
      border: 0;
      background: rgba(0, 0, 0, .78);
    }
    .lightbox-card { width: min(100%, 420px); text-align: center; }
    .lightbox-image-wrap {
      width: min(78vw, 340px);
      aspect-ratio: 1;
      margin: auto;
      border: 0;
      border-radius: 28px;
      background: #242427;
      box-shadow: 0 24px 80px rgba(0, 0, 0, .38);
    }
    .lightbox-caption { margin: 14px 0 0; color: #fff; font-size: 13px; line-height: 1.6; }
    .lightbox-close {
      position: fixed;
      top: max(18px, env(safe-area-inset-top));
      right: 18px;
      display: grid;
      width: 42px;
      height: 42px;
      padding: 0;
      place-items: center;
      border: 0;
      border-radius: 50%;
      background: rgba(255, 255, 255, .17);
      color: #fff;
      font-size: 28px;
      line-height: 1;
    }

    @media (max-width: 520px) {
      .app { padding-inline: 14px; border: 0; }
      .app-header { grid-template-columns: 54px minmax(0, 1fr) auto; gap: 12px; margin-bottom: 16px; }
      .brand-mark { width: 54px; height: 54px; border-radius: 18px; font-size: 27px; }
      .eyebrow { font-size: 9px; }
      h1 { font-size: clamp(21px, 6.4vw, 26px); }
      .version { font-size: 9px; }
      .count { min-width: 40px; padding: 7px 10px; font-size: 13px; }
      .search-wrap { grid-template-columns: minmax(0, 1fr) 54px; gap: 9px; }
      .search-field input, .info-button { height: 54px; border-radius: 16px; }
      .info-button { width: 54px; font-size: 22px; }
      .search-field input { font-size: 15px; }
      .note-card { padding: 14px; border-radius: 19px; }
      .card-top { grid-template-columns: 50px minmax(0, 1fr); gap: 12px; }
      .avatar { width: 50px; height: 50px; border-radius: 16px; }
      .username { font-size: 16px; }
      .note { font-size: 14px; }
      details { margin-left: 62px; }
    }
    @media (max-width: 360px) {
      .app { padding-inline: 10px; }
      .version { display: none; }
      .note-card { padding: 12px; }
      details { margin-left: 0; }
    }
    @media (min-width: 900px) {
      body { padding-block: 22px; }
      .app { min-height: calc(100vh - 44px); border-radius: 25px; }
    }
  </style>
</head>
<body>
  <main class="app">
    <header class="app-header">
      <div class="brand-mark">T</div>
      <div class="brand-copy">
        <p class="eyebrow">YOUR PRIVATE LAYER</p>
        <h1>ThreadsNote <small class="version">手机离线版</small></h1>
      </div>
      <span class="count" id="total-count">${data.entries.length}</span>
    </header>

    <div class="search-wrap">
      <div class="search-field">
        <input id="search" type="search" placeholder="搜索账号名、备注或标签" autocomplete="off" enterkeyhint="search">
        <button id="clear-search" class="clear-search" type="button" aria-label="清空搜索" hidden>×</button>
      </div>
      <button id="info-button" class="info-button" type="button" aria-label="查看离线文件说明">i</button>
    </div>

    <div id="info-panel" class="info-panel" hidden>
      <strong>这是电脑端导出的只读快照。</strong><br>
      可以离线搜索和查看全部历史；要添加或修改备注，请在电脑 ThreadsNote 中完成后重新导出并发送到手机。
    </div>

    <div id="status" class="status">离线保存 ${data.entries.length} 条记录</div>
    <ul id="notes-list" class="notes-list"></ul>

    <div id="empty" class="empty" hidden>
      <div class="empty-icon">⌕</div>
      <strong>没有找到匹配的记录</strong>
      <p>可以搜索当前或曾用账号名、备注和标签。</p>
    </div>

    <footer class="footer">
      <span id="export-time"></span><br>
      数据和头像均保存在此 HTML 文件内 · 无需联网
    </footer>
  </main>

  <div id="lightbox" class="lightbox" role="dialog" aria-modal="true" aria-label="查看历史头像" hidden>
    <button id="lightbox-close" class="lightbox-close" type="button" aria-label="关闭">×</button>
    <div class="lightbox-card">
      <div class="lightbox-image-wrap"><img id="lightbox-image" alt="历史头像"></div>
      <p id="lightbox-caption" class="lightbox-caption"></p>
    </div>
  </div>

  <script id="threadsnote-data" type="application/json">${safeJson(data)}</script>
  <script>
    (() => {
      "use strict";

      const data = JSON.parse(document.querySelector("#threadsnote-data").textContent);
      const elements = {
        search: document.querySelector("#search"),
        clearSearch: document.querySelector("#clear-search"),
        infoButton: document.querySelector("#info-button"),
        infoPanel: document.querySelector("#info-panel"),
        status: document.querySelector("#status"),
        list: document.querySelector("#notes-list"),
        empty: document.querySelector("#empty"),
        exportTime: document.querySelector("#export-time"),
        lightbox: document.querySelector("#lightbox"),
        lightboxImage: document.querySelector("#lightbox-image"),
        lightboxCaption: document.querySelector("#lightbox-caption"),
        lightboxClose: document.querySelector("#lightbox-close")
      };

      function historyValues(history) {
        return (Array.isArray(history) ? history : []).map((item) => item && item.value).filter(Boolean);
      }

      function formatDate(value, includeTime) {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "";
        const options = includeTime
          ? { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }
          : { year: "numeric", month: "2-digit", day: "2-digit" };
        return date.toLocaleString("zh-CN", options);
      }

      function searchableText(entry) {
        return [
          entry.username,
          entry.note,
          ...(entry.tags || []),
          ...historyValues(entry.usernameHistory)
        ].join(" ").toLocaleLowerCase();
      }

      function createElement(name, className, text) {
        const element = document.createElement(name);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
      }

      function addImage(container, source, alt) {
        if (!source) return false;
        const image = new Image();
        image.alt = alt;
        image.loading = "lazy";
        image.decoding = "async";
        image.addEventListener("load", () => container.classList.add("has-image"));
        image.addEventListener("error", () => image.remove());
        image.src = source;
        container.appendChild(image);
        return true;
      }

      function makeValueHistory(label, history, prefix) {
        const row = createElement("div", "history-row");
        row.appendChild(createElement("b", "", label));
        const values = historyValues(history);
        const value = createElement("p", "history-values", values.map((item) => (prefix || "") + item).join(" · "));
        row.appendChild(value);
        const dates = (Array.isArray(history) ? history : []).map((item) => {
          const first = formatDate(item && item.firstSeenAt, false);
          const last = formatDate(item && item.lastSeenAt, false);
          if (!first) return "";
          return first === last || !last ? first : first + " — " + last;
        }).filter(Boolean);
        if (dates.length) row.appendChild(createElement("p", "history-values history-dates", dates.join(" · ")));
        return row;
      }

      function openLightbox(source, caption) {
        if (!source) return;
        elements.lightboxImage.src = source;
        elements.lightboxCaption.textContent = caption;
        elements.lightbox.hidden = false;
        document.body.style.overflow = "hidden";
      }

      function closeLightbox() {
        elements.lightbox.hidden = true;
        elements.lightboxImage.removeAttribute("src");
        document.body.style.overflow = "";
      }

      function makeHistory(entry) {
        const details = document.createElement("details");
        const usernames = historyValues(entry.usernameHistory);
        const avatars = Array.isArray(entry.avatarHistory) ? entry.avatarHistory : [];
        const summary = document.createElement("summary");
        summary.textContent = "历史：账号名 " + usernames.length + " · 头像 " + avatars.length;
        details.appendChild(summary);

        const body = createElement("div", "history-body");
        if (usernames.length) body.appendChild(makeValueHistory("曾用账号名", entry.usernameHistory, "@"));

        if (avatars.length) {
          const row = createElement("div", "history-row");
          row.appendChild(createElement("b", "", "头像历史"));
          const gallery = createElement("div", "avatar-history");
          [...avatars].reverse().forEach((avatar, index) => {
            const frame = createElement("button", "history-avatar", entry.username.slice(0, 1));
            frame.type = "button";
            const date = formatDate(avatar.capturedAt, false);
            const caption = "@" + entry.username + " · " + (index === 0 ? "当前或最近头像" : "历史头像") + (date ? " · " + date : "");
            frame.title = caption;
            frame.setAttribute("aria-label", caption);
            if (addImage(frame, avatar.dataUrl, "@" + entry.username + " 的历史头像")) {
              frame.addEventListener("click", () => openLightbox(avatar.dataUrl, caption));
            } else {
              frame.disabled = true;
              frame.title = caption + " · 原头像未能缓存";
            }
            if (date) frame.appendChild(createElement("time", "", date.slice(2, 7)));
            gallery.appendChild(frame);
          });
          row.appendChild(gallery);
          body.appendChild(row);
        }

        if (!body.children.length) {
          body.appendChild(createElement("p", "history-values", "这条记录暂时没有资料变更历史。"));
        }
        details.appendChild(body);
        return details;
      }

      function makeCard(entry) {
        const item = createElement("li", "note-card");
        const top = createElement("div", "card-top");
        const avatar = createElement("div", "avatar", entry.username.slice(0, 1));
        const latestAvatar = [...(entry.avatarHistory || [])].reverse().find((item) => item.dataUrl);
        addImage(avatar, entry.avatarDataUrl || (latestAvatar && latestAvatar.dataUrl), "@" + entry.username + " 的头像");

        const main = createElement("div", "note-main");
        main.appendChild(createElement("strong", "username", "@" + entry.username));
        main.appendChild(createElement("p", "note" + (entry.note ? "" : " muted"), entry.note || "只有标签，没有文字备注"));
        if (entry.tags && entry.tags.length) {
          const tags = createElement("div", "tags");
          entry.tags.forEach((tag) => tags.appendChild(createElement("span", "tag", "#" + tag)));
          main.appendChild(tags);
        }
        top.append(avatar, main);
        item.append(top, makeHistory(entry));
        return item;
      }

      function render() {
        const query = elements.search.value.trim().toLocaleLowerCase();
        const allEntries = [...data.entries].sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
        const entries = allEntries.filter((entry) => !query || searchableText(entry).includes(query));
        elements.list.replaceChildren(...entries.map(makeCard));
        elements.empty.hidden = entries.length !== 0;
        elements.clearSearch.hidden = query.length === 0;
        elements.status.textContent = query
          ? "找到 " + entries.length + " / " + allEntries.length + " 条记录"
          : "离线保存 " + allEntries.length + " 条记录";
      }

      elements.search.addEventListener("input", render);
      elements.clearSearch.addEventListener("click", () => {
        elements.search.value = "";
        elements.search.focus();
        render();
      });
      elements.infoButton.addEventListener("click", () => {
        elements.infoPanel.hidden = !elements.infoPanel.hidden;
        elements.infoButton.textContent = elements.infoPanel.hidden ? "i" : "×";
      });
      elements.lightboxClose.addEventListener("click", closeLightbox);
      elements.lightbox.addEventListener("click", (event) => {
        if (event.target === elements.lightbox) closeLightbox();
      });
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeLightbox();
      });

      elements.exportTime.textContent = "导出时间：" + formatDate(data.exportedAt, true);
      render();
    })();
  </script>
</body>
</html>`;
  }

  function exportHtml(notes) {
    const html = makeExportDocument(notes);
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const date = new Date();
    const stamp = [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0")
    ].join("-");
    const time = [String(date.getHours()).padStart(2, "0"), String(date.getMinutes()).padStart(2, "0")].join("");
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `ThreadsNote-mobile-${stamp}-${time}.html`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return {
      filename: anchor.download,
      bytes: blob.size,
      recordCount: Object.keys(notes || {}).length,
      exportVersion: EXPORT_VERSION
    };
  }

  globalScope.ThreadsNoteExport = { EXPORT_VERSION, makeExportData, makeExportDocument, exportHtml };
})(globalThis);
