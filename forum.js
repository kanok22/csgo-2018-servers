(function () {
  'use strict';

  const MAX_BYTES = 150 * 1024;
  const COOKIE_USERNAME = 'fh_username';
  const COOKIE_TOKEN = 'fh_token';
  const STORAGE_BACKUP_KEY = 'fh_forum_backup_v1';

  const state = {
    username: '',
    token: '',
    tokenHash: '',
    storageMode: 'memory',
    posts: [],
    localContents: new Map(),
    filter: 'all',
    search: '',
    sort: 'newest',
    uploadType: 'lua',
    pendingUploadAfterName: false,
    previewPost: null,
    previewContent: ''
  };

  const elForumList = document.getElementById('forum-list');
  const elBtnUsername = document.getElementById('btn-username');
  const elUserInitial = document.getElementById('user-initial');
  const elUserLabel = document.getElementById('user-label');
  const elBtnUploadTop = document.getElementById('btn-upload-top');

  const elSearch = document.getElementById('forum-search');
  const elSort = document.getElementById('forum-sort');
  const elFilterTabs = Array.from(document.querySelectorAll('.filter-tab'));

  const elUsernameModal = document.getElementById('username-modal');
  const elUsernameForm = document.getElementById('username-form');
  const elInputUsername = document.getElementById('input-username');

  const elUploadModal = document.getElementById('upload-modal');
  const elUploadAsName = document.getElementById('upload-as-name');
  const elUploadForm = document.getElementById('upload-form');
  const elTypeBtns = Array.from(document.querySelectorAll('.type-btn'));
  const elUpTitle = document.getElementById('up-title');
  const elUpFilename = document.getElementById('up-filename');
  const elUpDesc = document.getElementById('up-desc');
  const elUpContent = document.getElementById('up-content');
  const elUpSizeMeter = document.getElementById('up-size-meter');
  const elDropZone = document.getElementById('drop-zone');
  const elUpFile = document.getElementById('up-file');
  const elBtnSubmitUpload = document.getElementById('btn-submit-upload');

  const elPreviewModal = document.getElementById('preview-modal');
  const elPreviewBadge = document.getElementById('preview-badge');
  const elPreviewTitle = document.getElementById('preview-title');
  const elPreviewMeta = document.getElementById('preview-meta');
  const elPreviewDesc = document.getElementById('preview-desc');
  const elPreviewFilename = document.getElementById('preview-filename');
  const elPreviewCode = document.getElementById('preview-code');
  const elBtnPreviewCopy = document.getElementById('btn-preview-copy');
  const elBtnPreviewDownload = document.getElementById('btn-preview-download');

  const elToastContainer = document.getElementById('toast-container');

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getCookie(name) {
    const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return m ? decodeURIComponent(m[1]) : '';
  }

  function setCookie(name, value) {
    const maxAge = 365 * 24 * 60 * 60;
    document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=${maxAge}; SameSite=Lax`;
  }

  function randomHex(len) {
    const arr = new Uint8Array(len);
    if (window.crypto && window.crypto.getRandomValues) {
      window.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < len; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function sha256Prefix16(str) {
    if (window.crypto && window.crypto.subtle) {
      const buf = new TextEncoder().encode(str);
      const digest = await window.crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
    }
    return '';
  }

  async function loadUserIdentity() {
    let token = getCookie(COOKIE_TOKEN) || localStorage.getItem(COOKIE_TOKEN) || '';
    if (!token || token.length < 16) {
      token = randomHex(16);
    }
    setCookie(COOKIE_TOKEN, token);
    localStorage.setItem(COOKIE_TOKEN, token);
    state.token = token;
    state.tokenHash = await sha256Prefix16(token);

    const savedName = (getCookie(COOKIE_USERNAME) || localStorage.getItem(COOKIE_USERNAME) || '').trim();
    if (savedName.length >= 2) {
      state.username = savedName.slice(0, 24);
      setCookie(COOKIE_USERNAME, state.username);
      localStorage.setItem(COOKIE_USERNAME, state.username);
    }
    updateUserUI();
  }

  function saveUsername(name) {
    const clean = name.replace(/[\r\n\t<>]/g, '').trim().slice(0, 24);
    if (clean.length < 2) return false;
    state.username = clean;
    setCookie(COOKIE_USERNAME, clean);
    localStorage.setItem(COOKIE_USERNAME, clean);
    updateUserUI();
    return true;
  }

  function updateUserUI() {
    if (state.username) {
      elUserInitial.textContent = state.username.charAt(0).toUpperCase();
      elUserLabel.textContent = `@${state.username}`;
    } else {
      elUserInitial.textContent = '?';
      elUserLabel.textContent = 'set username';
    }
  }

  function loadLocalBackup() {
    try {
      const raw = localStorage.getItem(STORAGE_BACKUP_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function saveLocalBackup(entries) {
    try {
      localStorage.setItem(STORAGE_BACKUP_KEY, JSON.stringify(entries.slice(0, 40)));
    } catch (e) {}
  }

  function backupLocalPost(post, content) {
    state.localContents.set(post.id, content);
    const list = loadLocalBackup().filter((x) => x.post && x.post.id !== post.id);
    list.unshift({ post, content });
    saveLocalBackup(list);
  }

  function removeLocalBackup(id) {
    state.localContents.delete(id);
    const list = loadLocalBackup().filter((x) => x.post && x.post.id !== id);
    saveLocalBackup(list);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 1024) return `${bytes || 0} b`;
    return `${(bytes / 1024).toFixed(1)} kb`;
  }

  function timeAgo(ts) {
    const diff = Math.max(0, Math.floor((Date.now() - (ts || Date.now())) / 1000));
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  function showToast(message) {
    if (!elToastContainer) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML =
      `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">` +
        `<polyline points="20 6 9 17 4 12"></polyline>` +
      `</svg>` +
      `<span>${escapeHtml(message)}</span>`;
    elToastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px)';
      setTimeout(() => toast.remove(), 220);
    }, 2200);
  }

  function openModal(el) {
    if (!el) return;
    el.classList.add('is-open');
    el.setAttribute('aria-hidden', 'false');
  }

  function closeModal(el) {
    if (!el) return;
    el.classList.remove('is-open');
    el.setAttribute('aria-hidden', 'true');
  }

  function closeAllModals() {
    closeModal(elUsernameModal);
    closeModal(elUploadModal);
    closeModal(elPreviewModal);
  }

  function isMyPost(p) {
    return Boolean(p && state.tokenHash && p.authorHash && p.authorHash === state.tokenHash);
  }

  function updateCounts() {
    const all = state.posts.length;
    const luas = state.posts.filter((p) => p.type === 'lua').length;
    const cfgs = state.posts.filter((p) => p.type === 'config').length;
    const mine = state.posts.filter(isMyPost).length;

    document.getElementById('count-all').textContent = all;
    document.getElementById('count-lua').textContent = luas;
    document.getElementById('count-config').textContent = cfgs;
    document.getElementById('count-mine').textContent = mine;
  }

  function getFilteredPosts() {
    const q = state.search.trim().toLowerCase();
    let list = state.posts.filter((p) => {
      if (state.filter === 'lua' && p.type !== 'lua') return false;
      if (state.filter === 'config' && p.type !== 'config') return false;
      if (state.filter === 'mine' && !isMyPost(p)) return false;

      if (q) {
        const hay = `${p.title} ${p.description || ''} ${p.filename} ${(p.author && p.author.name) || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (state.sort === 'downloads') {
      list = [...list].sort((a, b) => (b.downloads || 0) - (a.downloads || 0) || (b.createdAt || 0) - (a.createdAt || 0));
    } else {
      list = [...list].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }
    return list;
  }

  function renderFeed() {
    updateCounts();
    const list = getFilteredPosts();

    if (list.length === 0) {
      const msg = state.posts.length === 0
        ? 'no configs or luas uploaded yet. click upload to share the first one!'
        : 'no matching uploads found.';
      elForumList.innerHTML = `<div class="empty-state">${escapeHtml(msg)}</div>`;
      return;
    }

    elForumList.innerHTML = list
      .map((p) => {
        const badgeCls = p.type === 'lua' ? 'is-lua' : 'is-config';
        const authorName = (p.author && p.author.name) || 'anon';
        const authorInit = authorName.charAt(0).toUpperCase();
        const canDelete = isMyPost(p);

        return (
          `<article class="post-card" data-id="${escapeHtml(p.id)}">` +
            `<div class="post-top">` +
              `<div class="post-title-wrap">` +
                `<span class="type-badge ${badgeCls}">${escapeHtml(p.type)}</span>` +
                `<span class="post-title">${escapeHtml(p.title)}</span>` +
              `</div>` +
              `<span class="post-filename">${escapeHtml(p.filename)}</span>` +
            `</div>` +
            (p.description ? `<p class="post-desc">${escapeHtml(p.description)}</p>` : '') +
            `<div class="post-bottom">` +
              `<div class="post-meta">` +
                `<span class="post-author">` +
                  `<span class="author-badge">${escapeHtml(authorInit)}</span>` +
                  `<span>${escapeHtml(authorName)}</span>` +
                `</span>` +
                `<span>&middot;</span>` +
                `<span>${escapeHtml(timeAgo(p.createdAt))}</span>` +
                `<span>&middot;</span>` +
                `<span>${escapeHtml(formatBytes(p.size))}</span>` +
                `<span>&middot;</span>` +
                `<span>${Number(p.downloads) || 0} dl</span>` +
              `</div>` +
              `<div class="post-actions">` +
                `<button class="mini-btn" data-action="preview" data-id="${escapeHtml(p.id)}">preview</button>` +
                `<button class="mini-btn mini-btn-primary" data-action="download" data-id="${escapeHtml(p.id)}">download</button>` +
                (canDelete
                  ? `<button class="mini-btn mini-btn-danger" data-action="delete" data-id="${escapeHtml(p.id)}">delete</button>`
                  : '') +
              `</div>` +
            `</div>` +
          `</article>`
        );
      })
      .join('');
  }

  function triggerBlobDownload(filename, content) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'file.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function downloadPost(id) {
    const post = state.posts.find((p) => p.id === id);
    if (!post) return;

    try {
      const res = await fetch(`/api/forum?id=${encodeURIComponent(id)}&download=1`);
      if (res.ok) {
        const text = await res.text();
        triggerBlobDownload(post.filename, text);
        post.downloads = (Number(post.downloads) || 0) + 1;
        renderFeed();
        showToast(`downloaded ${post.filename}`);
        return;
      }
    } catch (e) {}

    if (state.localContents.has(id)) {
      triggerBlobDownload(post.filename, state.localContents.get(id));
      post.downloads = (Number(post.downloads) || 0) + 1;
      renderFeed();
      showToast(`downloaded ${post.filename}`);
      return;
    }

    showToast('file unavailable');
  }

  async function openPreview(id) {
    const post = state.posts.find((p) => p.id === id);
    if (!post) return;

    let content = null;
    try {
      const res = await fetch(`/api/forum?id=${encodeURIComponent(id)}`);
      if (res.ok) {
        const data = await res.json();
        content = data.content;
      }
    } catch (e) {}

    if (content === null && state.localContents.has(id)) {
      content = state.localContents.get(id);
    }

    if (content === null) {
      showToast('failed to load preview');
      return;
    }

    state.previewPost = post;
    state.previewContent = content;
    elPreviewBadge.textContent = post.type;
    elPreviewBadge.className = `type-badge ${post.type === 'lua' ? 'is-lua' : 'is-config'}`;
    elPreviewTitle.textContent = post.title;
    const authorName = (post.author && post.author.name) || 'anon';
    elPreviewMeta.textContent = `by ${authorName} • ${formatBytes(post.size)} • ${post.lines || 0} lines`;

    if (post.description) {
      elPreviewDesc.textContent = post.description;
      elPreviewDesc.classList.remove('is-hidden');
    } else {
      elPreviewDesc.classList.add('is-hidden');
    }

    elPreviewFilename.textContent = post.filename;
    elPreviewCode.textContent = content;
    openModal(elPreviewModal);
  }

  async function deletePost(id) {
    if (!window.confirm('Delete this upload?')) return;
    try {
      await fetch(`/api/forum?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { 'X-Author-Token': state.token }
      });
    } catch (e) {}

    removeLocalBackup(id);
    state.posts = state.posts.filter((p) => p.id !== id);
    renderFeed();
    showToast('upload deleted');
  }

  function setUploadType(type) {
    state.uploadType = type === 'config' ? 'config' : 'lua';
    elTypeBtns.forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-type') === state.uploadType);
    });
    elUpFilename.placeholder = state.uploadType === 'lua' ? 'resolver.lua' : 'hvh.cfg';
  }

  function updateSizeMeter() {
    const bytes = new Blob([elUpContent.value || '']).size;
    elUpSizeMeter.textContent = `${(bytes / 1024).toFixed(1)} kb / 150 kb`;
    elUpSizeMeter.classList.toggle('is-over', bytes > MAX_BYTES);
  }

  function handlePickedFile(file) {
    if (!file) return;
    if (file.size > MAX_BYTES) {
      showToast('file exceeds 150 kb limit');
      return;
    }

    const name = file.name || '';
    const lower = name.toLowerCase();
    if (lower.endsWith('.lua')) {
      setUploadType('lua');
    } else if (lower.endsWith('.cfg') || lower.endsWith('.json') || lower.endsWith('.txt') || lower.endsWith('.ini')) {
      setUploadType('config');
    }

    if (!elUpFilename.value.trim()) {
      elUpFilename.value = name;
    }
    if (!elUpTitle.value.trim()) {
      elUpTitle.value = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    }

    const reader = new FileReader();
    reader.onload = () => {
      elUpContent.value = String(reader.result || '');
      updateSizeMeter();
      showToast(`loaded ${name}`);
    };
    reader.readAsText(file);
  }

  function openUploadFlow() {
    if (!state.username) {
      state.pendingUploadAfterName = true;
      elInputUsername.value = '';
      openModal(elUsernameModal);
      setTimeout(() => elInputUsername.focus(), 50);
      return;
    }
    elUploadAsName.textContent = `@${state.username}`;
    openModal(elUploadModal);
  }

  async function submitUpload(e) {
    e.preventDefault();
    const content = elUpContent.value || '';
    const bytes = new Blob([content]).size;
    if (bytes === 0) {
      showToast('paste or select a file first');
      return;
    }
    if (bytes > MAX_BYTES) {
      showToast('file exceeds 150 kb limit');
      return;
    }

    elBtnSubmitUpload.disabled = true;
    elBtnSubmitUpload.textContent = 'publishing...';

    try {
      const res = await fetch('/api/forum', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Author-Token': state.token
        },
        body: JSON.stringify({
          type: state.uploadType,
          title: elUpTitle.value.trim(),
          filename: elUpFilename.value.trim(),
          description: elUpDesc.value.trim(),
          content,
          authorName: state.username,
          authorToken: state.token
        })
      });

      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'upload failed');
        return;
      }

      if (data.post) {
        state.posts.unshift(data.post);
        backupLocalPost(data.post, content);
        renderFeed();
      }
      elUploadForm.reset();
      updateSizeMeter();
      closeModal(elUploadModal);
      showToast('published!');
    } catch (err) {
      showToast('upload failed');
    } finally {
      elBtnSubmitUpload.disabled = false;
      elBtnSubmitUpload.textContent = 'publish upload';
    }
  }

  function initEvents() {
    elBtnUsername.addEventListener('click', () => {
      state.pendingUploadAfterName = false;
      elInputUsername.value = state.username || '';
      openModal(elUsernameModal);
      setTimeout(() => elInputUsername.focus(), 50);
    });

    elBtnUploadTop.addEventListener('click', openUploadFlow);

    elUsernameForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!saveUsername(elInputUsername.value)) {
        showToast('username must be at least 2 characters');
        return;
      }
      closeModal(elUsernameModal);
      showToast(`signed in as @${state.username}`);
      if (state.pendingUploadAfterName) {
        state.pendingUploadAfterName = false;
        openUploadFlow();
      }
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-close-modal');
        closeModal(document.getElementById(id));
      });
    });

    [elUsernameModal, elUploadModal, elPreviewModal].forEach((modal) => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal(modal);
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAllModals();
    });

    elFilterTabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        state.filter = tab.getAttribute('data-filter');
        elFilterTabs.forEach((t) => t.classList.toggle('is-active', t === tab));
        renderFeed();
      });
    });

    elSearch.addEventListener('input', (e) => {
      state.search = e.target.value;
      renderFeed();
    });

    elSort.addEventListener('change', (e) => {
      state.sort = e.target.value;
      renderFeed();
    });

    elTypeBtns.forEach((btn) => {
      btn.addEventListener('click', () => setUploadType(btn.getAttribute('data-type')));
    });

    elUpContent.addEventListener('input', updateSizeMeter);
    elUploadForm.addEventListener('submit', submitUpload);

    elDropZone.addEventListener('click', () => elUpFile.click());
    elUpFile.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        handlePickedFile(e.target.files[0]);
      }
    });

    elDropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      elDropZone.classList.add('is-dragover');
    });
    elDropZone.addEventListener('dragleave', () => elDropZone.classList.remove('is-dragover'));
    elDropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      elDropZone.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        handlePickedFile(e.dataTransfer.files[0]);
      }
    });

    elForumList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      const id = btn.getAttribute('data-id');

      if (action === 'preview') {
        openPreview(id);
      } else if (action === 'download') {
        downloadPost(id);
      } else if (action === 'delete') {
        deletePost(id);
      }
    });

    elBtnPreviewCopy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(state.previewContent);
        showToast('code copied');
      } catch (e) {
        showToast('copy failed');
      }
    });

    elBtnPreviewDownload.addEventListener('click', () => {
      if (state.previewPost) {
        downloadPost(state.previewPost.id);
      }
    });
  }

  async function init() {
    initEvents();
    await loadUserIdentity();

    const localBackups = loadLocalBackup();
    localBackups.forEach((entry) => {
      if (entry && entry.post && typeof entry.content === 'string') {
        state.localContents.set(entry.post.id, entry.content);
      }
    });

    try {
      const res = await fetch('/api/forum');
      const data = await res.json();
      state.storageMode = data.storage || 'memory';
      const serverPosts = Array.isArray(data.posts) ? data.posts : [];

      if (state.storageMode === 'memory' && localBackups.length > 0) {
        const seen = new Set(serverPosts.map((p) => p.id));
        const merged = [...serverPosts];
        localBackups.forEach((entry) => {
          if (entry && entry.post && !seen.has(entry.post.id)) {
            merged.push(entry.post);
          }
        });
        state.posts = merged;
      } else {
        state.posts = serverPosts;
      }

      renderFeed();
    } catch (err) {
      state.posts = localBackups.map((e) => e.post).filter(Boolean);
      renderFeed();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
