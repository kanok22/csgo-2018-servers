(function () {
  'use strict';

  const MAX_BYTES = 150 * 1024;

  const state = {
    user: null,
    discordConfigured: true,
    storageConfigured: true,
    posts: [],
    filter: 'all',
    search: '',
    sort: 'newest',
    uploadType: 'lua',
    previewContent: ''
  };

  const elForumList = document.getElementById('forum-list');
  const elBtnUploadTop = document.getElementById('btn-upload-top');
  const elBtnLoginTop = document.getElementById('btn-login-top');
  const elUserPill = document.getElementById('user-pill');
  const elUserAvatar = document.getElementById('user-avatar');
  const elUserName = document.getElementById('user-name');
  const elBtnLogout = document.getElementById('btn-logout');
  const elTabMine = document.getElementById('tab-mine');

  const elSetupBanner = document.getElementById('setup-banner');
  const elSetupBannerText = document.getElementById('setup-banner-text');

  const elSearch = document.getElementById('forum-search');
  const elSort = document.getElementById('forum-sort');
  const elFilterTabs = Array.from(document.querySelectorAll('.filter-tab'));

  const elLoginModal = document.getElementById('login-modal');
  const elUploadModal = document.getElementById('upload-modal');
  const elPreviewModal = document.getElementById('preview-modal');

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
    }, 2400);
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
    closeModal(elLoginModal);
    closeModal(elUploadModal);
    closeModal(elPreviewModal);
  }

  function updateAuthUI() {
    if (state.user) {
      elBtnLoginTop.classList.add('is-hidden');
      elUserPill.classList.remove('is-hidden');
      elUserAvatar.src = state.user.avatar || 'icon.png';
      elUserName.textContent = state.user.displayName || state.user.username;
      elTabMine.classList.remove('is-hidden');
    } else {
      elBtnLoginTop.classList.remove('is-hidden');
      elUserPill.classList.add('is-hidden');
      elTabMine.classList.add('is-hidden');
      if (state.filter === 'mine') {
        state.filter = 'all';
      }
    }

    const missing = [];
    if (!state.discordConfigured) {
      missing.push('<code>DISCORD_CLIENT_ID</code> &amp; <code>DISCORD_CLIENT_SECRET</code>');
    }
    if (!state.storageConfigured) {
      missing.push('<code>GITHUB_TOKEN</code> &amp; <code>FORUM_GIST_ID</code>');
    }
    if (missing.length > 0) {
      elSetupBanner.classList.remove('is-hidden');
      elSetupBannerText.innerHTML =
        `set ${missing.join(' and ')} in your vercel project environment variables and redeploy to activate discord login &amp; zero-database gist storage.`;
    } else {
      elSetupBanner.classList.add('is-hidden');
    }
  }

  function updateCounts() {
    const all = state.posts.length;
    const luas = state.posts.filter((p) => p.type === 'lua').length;
    const cfgs = state.posts.filter((p) => p.type === 'config').length;
    const mine = state.user
      ? state.posts.filter((p) => p.author && p.author.id === state.user.id).length
      : 0;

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
      if (state.filter === 'mine' && (!state.user || !p.author || p.author.id !== state.user.id)) return false;

      if (q) {
        const hay = `${p.title} ${p.description || ''} ${p.filename} ${(p.author && (p.author.displayName || p.author.username)) || ''}`.toLowerCase();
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
        ? 'no configs or luas uploaded yet. be the first to publish!'
        : 'no matching uploads found.';
      elForumList.innerHTML = `<div class="empty-state">${escapeHtml(msg)}</div>`;
      return;
    }

    elForumList.innerHTML = list
      .map((p) => {
        const badgeCls = p.type === 'lua' ? 'is-lua' : 'is-config';
        const authorName = (p.author && (p.author.displayName || p.author.username)) || 'anonymous';
        const authorAvatar = (p.author && p.author.avatar) || 'icon.png';
        const canDelete = Boolean(
          state.user && ((p.author && p.author.id === state.user.id) || state.user.isAdmin)
        );
        const dlUrl = `/api/forum?id=${encodeURIComponent(p.id)}&download=1`;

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
                  `<img src="${escapeHtml(authorAvatar)}" alt="" loading="lazy">` +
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
                `<a href="${dlUrl}" class="mini-btn mini-btn-primary" data-action="download" data-id="${escapeHtml(p.id)}">download</a>` +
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

  async function openPreview(id) {
    try {
      const res = await fetch(`/api/forum?id=${encodeURIComponent(id)}`);
      const data = await res.json();
      if (!res.ok || !data.post) {
        showToast(data.error || 'failed to load preview');
        return;
      }

      const p = data.post;
      state.previewContent = data.content || '';
      elPreviewBadge.textContent = p.type;
      elPreviewBadge.className = `type-badge ${p.type === 'lua' ? 'is-lua' : 'is-config'}`;
      elPreviewTitle.textContent = p.title;
      const authorName = (p.author && (p.author.displayName || p.author.username)) || 'anonymous';
      elPreviewMeta.textContent = `by ${authorName} • ${formatBytes(p.size)} • ${p.lines || 0} lines`;

      if (p.description) {
        elPreviewDesc.textContent = p.description;
        elPreviewDesc.classList.remove('is-hidden');
      } else {
        elPreviewDesc.classList.add('is-hidden');
      }

      elPreviewFilename.textContent = p.filename;
      elPreviewCode.textContent = state.previewContent;
      elBtnPreviewDownload.href = `/api/forum?id=${encodeURIComponent(p.id)}&download=1`;
      openModal(elPreviewModal);
    } catch (e) {
      showToast('failed to load preview');
    }
  }

  async function deletePost(id) {
    if (!window.confirm('Delete this upload permanently?')) return;
    try {
      const res = await fetch(`/api/forum?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'delete failed');
        return;
      }
      state.posts = state.posts.filter((p) => p.id !== id);
      renderFeed();
      showToast('upload deleted');
    } catch (e) {
      showToast('delete failed');
    }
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: state.uploadType,
          title: elUpTitle.value.trim(),
          filename: elUpFilename.value.trim(),
          description: elUpDesc.value.trim(),
          content
        })
      });

      const data = await res.json();
      if (!res.ok) {
        showToast(data.error || 'upload failed');
        return;
      }

      if (data.post) {
        state.posts.unshift(data.post);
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
    elBtnLoginTop.addEventListener('click', () => openModal(elLoginModal));

    elBtnUploadTop.addEventListener('click', () => {
      if (!state.user) {
        openModal(elLoginModal);
      } else {
        openModal(elUploadModal);
      }
    });

    elBtnLogout.addEventListener('click', async () => {
      await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
      state.user = null;
      updateAuthUI();
      renderFeed();
      showToast('logged out');
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-close-modal');
        closeModal(document.getElementById(id));
      });
    });

    [elLoginModal, elUploadModal, elPreviewModal].forEach((modal) => {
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
      } else if (action === 'delete') {
        deletePost(id);
      } else if (action === 'download') {
        const item = state.posts.find((p) => p.id === id);
        if (item) {
          item.downloads = (Number(item.downloads) || 0) + 1;
          setTimeout(renderFeed, 400);
        }
        showToast('downloading file...');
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
  }

  function checkQueryErrors() {
    const params = new URLSearchParams(window.location.search);
    const err = params.get('error');
    if (err) {
      const msgs = {
        discord_not_configured: 'discord login is not configured on vercel yet',
        invalid_oauth_state: 'discord login expired, please try again',
        token_exchange_failed: 'discord auth failed, check redirect uri',
        oauth_error: 'discord login error'
      };
      showToast(msgs[err] || `auth error: ${err}`);
      window.history.replaceState({}, '', '/forum');
    }
    if (window.location.hash === '#login') {
      openModal(elLoginModal);
    }
  }

  async function init() {
    initEvents();
    checkQueryErrors();

    try {
      const [authRes, forumRes] = await Promise.all([
        fetch('/api/auth/me').then((r) => r.json()).catch(() => ({ user: null, discordConfigured: false, storageConfigured: false })),
        fetch('/api/forum').then((r) => r.json()).catch(() => ({ configured: false, posts: [] }))
      ]);

      state.user = authRes.user || null;
      state.discordConfigured = authRes.discordConfigured !== false;
      state.storageConfigured = authRes.storageConfigured !== false && forumRes.configured !== false;
      state.posts = Array.isArray(forumRes.posts) ? forumRes.posts : [];

      updateAuthUI();
      renderFeed();
    } catch (err) {
      elForumList.innerHTML = '<div class="empty-state">failed to load forum.</div>';
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
