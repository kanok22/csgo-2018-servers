(function () {
  'use strict';

  const DOC_SOURCE_URL = '/lua-api.md?v=1.6';
  const AI_SYSTEM_PROMPT = [
    'You are an expert Lua 5.4 developer writing scripts for the Family addon (CS:GO 2018).',
    'Follow the exact API, callbacks, types, offsets, and constraints documented below.',
    'Do not invent undocumented functions or use forbidden libraries (io, os, package, debug, dofile, loadfile).',
    'Keep scripts clean, safe, and ready to drop into Documents\\family_addon\\scripts\\.',
    '',
    '=== FAMILY ADDON LUA API DOCUMENTATION ===',
    ''
  ].join('\n');

  const elDocContent = document.getElementById('doc-content');
  const elTocNav = document.getElementById('toc-nav');
  const elSearchInput = document.getElementById('doc-search');
  const elSearchCount = document.getElementById('search-count');
  const elToastContainer = document.getElementById('toast-container');

  const btnCopyAi = document.getElementById('btn-copy-ai');
  const btnDownloadMd = document.getElementById('btn-download-md');
  const btnOpenMcp = document.getElementById('btn-open-mcp');
  const elMcpModal = document.getElementById('mcp-modal');
  const btnCloseMcp = document.getElementById('btn-close-mcp');
  const btnModalCopyPrompt = document.getElementById('btn-modal-copy-prompt');
  const btnModalDownload = document.getElementById('btn-modal-download');

  let rawMarkdown = '';
  let sectionNodes = [];
  let tocLinks = [];

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function slugify(text, usedSlugs) {
    const base = text
      .toLowerCase()
      .replace(/`[^`]*`/g, (m) => m.slice(1, -1))
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'section';
    let slug = base;
    let i = 2;
    while (usedSlugs.has(slug)) {
      slug = `${base}-${i++}`;
    }
    usedSlugs.add(slug);
    return slug;
  }

  function renderInline(text) {
    const codeTokens = [];
    let safe = text.replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code>${escapeHtml(code)}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });

    safe = escapeHtml(safe);

    // Links: [label](url)
    safe = safe.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+|#[^\s)]+)\)/g, (_, label, href) => {
      const external = href.startsWith('http') ? ' target="_blank" rel="noopener noreferrer"' : '';
      return `<a href="${href}"${external}>${label}</a>`;
    });

    // Bold & italic
    safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    safe = safe.replace(/\*([^*]+)\*/g, '<em>$1</em>');

    // Restore inline code
    safe = safe.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeTokens[Number(idx)]);
    return safe;
  }

  function splitTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);

    const cells = [];
    let cur = '';
    let inCode = false;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (ch === '`') {
        inCode = !inCode;
        cur += ch;
      } else if (ch === '|' && !inCode) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  }

  function isTableSeparator(line) {
    return /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(line);
  }

  function parseMarkdownToHtml(md) {
    const lines = md.replace(/\r\n/g, '\n').split('\n');
    const usedSlugs = new Set();
    const toc = [];
    const htmlParts = [];

    let i = 0;
    let inSection = false;

    const openSection = (slug, title) => {
      if (inSection) htmlParts.push('</section>');
      htmlParts.push(`<section class="doc-section" data-section-id="${slug}" data-section-title="${escapeHtml(title.toLowerCase())}">`);
      inSection = true;
    };

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      const fenceMatch = line.match(/^```([\w+-]*)\s*$/);
      if (fenceMatch) {
        const lang = fenceMatch[1] || 'text';
        const codeLines = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i++;
        }
        i++; // skip closing fence
        const codeText = codeLines.join('\n');
        htmlParts.push(
          `<div class="code-block-wrap">` +
            `<div class="code-block-header">` +
              `<span>${escapeHtml(lang)}</span>` +
              `<button class="code-copy-btn" data-action="copy-code">copy</button>` +
            `</div>` +
            `<pre><code>${escapeHtml(codeText)}</code></pre>` +
          `</div>`
        );
        continue;
      }

      // Headings
      const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const rawTitle = headingMatch[2].trim();
        const slug = slugify(rawTitle, usedSlugs);

        if (level === 1 || level === 2) {
          openSection(slug, rawTitle);
        }
        if (level === 2 || level === 3) {
          toc.push({ level, title: rawTitle.replace(/`/g, ''), slug });
        }

        htmlParts.push(
          `<h${level} id="${slug}">${renderInline(rawTitle)}<a class="heading-anchor" href="#${slug}" aria-label="link to section">#</a></h${level}>`
        );
        i++;
        continue;
      }

      // Horizontal rule
      if (/^\s*---+\s*$/.test(line)) {
        htmlParts.push('<hr>');
        i++;
        continue;
      }

      // Table
      if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const headers = splitTableRow(line);
        i += 2; // skip header & separator
        const rows = [];
        while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
          rows.push(splitTableRow(lines[i]));
          i++;
        }

        const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join('')}</tr></thead>`;
        const tbody = `<tbody>${rows.map((r) => `<tr>${headers.map((_, idx) => `<td>${renderInline(r[idx] || '')}</td>`).join('')}</tr>`).join('')}</tbody>`;
        htmlParts.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
        continue;
      }

      // Blockquote
      if (line.startsWith('>')) {
        const quoteLines = [];
        while (i < lines.length && lines[i].startsWith('>')) {
          quoteLines.push(lines[i].replace(/^>\s?/, ''));
          i++;
        }
        htmlParts.push(`<blockquote>${renderInline(quoteLines.join(' '))}</blockquote>`);
        continue;
      }

      // Unordered list
      if (/^\s*[-*]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
          i++;
        }
        htmlParts.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
          i++;
        }
        htmlParts.push(`<ol>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</ol>`);
        continue;
      }

      // Blank line
      if (line.trim() === '') {
        i++;
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() !== '' &&
        !/^(#{1,4})\s+/.test(lines[i]) &&
        !/^```/.test(lines[i]) &&
        !/^\s*---+\s*$/.test(lines[i]) &&
        !/^\s*[-*]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !lines[i].startsWith('>') &&
        !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      if (paraLines.length > 0) {
        htmlParts.push(`<p>${renderInline(paraLines.join(' '))}</p>`);
      }
    }

    if (inSection) htmlParts.push('</section>');

    return { html: htmlParts.join('\n'), toc };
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

  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        showToast(successMsg);
        return;
      }
    } catch (e) {}

    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(successMsg);
    } catch (e) {
      showToast('copy failed');
    }
    document.body.removeChild(ta);
  }

  function downloadMarkdown() {
    if (!rawMarkdown) {
      window.location.href = DOC_SOURCE_URL;
      return;
    }
    const blob = new Blob([rawMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'family_lua_api.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast('downloaded family_lua_api.md');
  }

  function copyForAi() {
    if (!rawMarkdown) {
      showToast('docs still loading...');
      return;
    }
    copyText(AI_SYSTEM_PROMPT + rawMarkdown, 'copied full prompt + lua api for ai');
  }

  function openMcpModal() {
    if (!elMcpModal) return;
    elMcpModal.classList.add('is-open');
    elMcpModal.setAttribute('aria-hidden', 'false');
  }

  function closeMcpModal() {
    if (!elMcpModal) return;
    elMcpModal.classList.remove('is-open');
    elMcpModal.setAttribute('aria-hidden', 'true');
  }

  function renderToc(toc) {
    if (!elTocNav) return;
    elTocNav.innerHTML = toc
      .map((item) => {
        const cls = item.level === 3 ? 'toc-link toc-h3' : 'toc-link';
        return `<a href="#${item.slug}" class="${cls}" data-toc-slug="${item.slug}" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</a>`;
      })
      .join('');
    tocLinks = Array.from(elTocNav.querySelectorAll('.toc-link'));
  }

  function setupScrollSpy() {
    const headings = Array.from(elDocContent.querySelectorAll('h2[id], h3[id]'));
    if (headings.length === 0 || tocLinks.length === 0) return;

    const linkMap = new Map(tocLinks.map((a) => [a.getAttribute('data-toc-slug'), a]));

    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        const scrollPos = window.scrollY + 90;
        let activeId = headings[0].id;
        for (const h of headings) {
          if (h.offsetParent !== null && h.offsetTop <= scrollPos) {
            activeId = h.id;
          }
        }
        tocLinks.forEach((a) => a.classList.remove('is-active'));
        const activeLink = linkMap.get(activeId);
        if (activeLink) activeLink.classList.add('is-active');
        ticking = false;
      });
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  function applySearchFilter(query) {
    const q = query.trim().toLowerCase();
    if (!q) {
      sectionNodes.forEach((sec) => sec.classList.remove('is-hidden'));
      tocLinks.forEach((a) => (a.style.display = ''));
      if (elSearchCount) elSearchCount.textContent = '';
      return;
    }

    let visibleCount = 0;
    const visibleSectionIds = new Set();

    sectionNodes.forEach((sec) => {
      const text = sec.textContent.toLowerCase();
      const matched = text.includes(q);
      sec.classList.toggle('is-hidden', !matched);
      if (matched) {
        visibleCount++;
        visibleSectionIds.add(sec.getAttribute('data-section-id'));
        sec.querySelectorAll('h2[id], h3[id]').forEach((h) => visibleSectionIds.add(h.id));
      }
    });

    tocLinks.forEach((a) => {
      const slug = a.getAttribute('data-toc-slug');
      a.style.display = visibleSectionIds.has(slug) ? '' : 'none';
    });

    if (elSearchCount) {
      elSearchCount.textContent = `${visibleCount}`;
    }
  }

  function initEvents() {
    if (btnCopyAi) btnCopyAi.addEventListener('click', copyForAi);
    if (btnDownloadMd) btnDownloadMd.addEventListener('click', downloadMarkdown);
    if (btnOpenMcp) btnOpenMcp.addEventListener('click', openMcpModal);
    if (btnCloseMcp) btnCloseMcp.addEventListener('click', closeMcpModal);
    if (btnModalCopyPrompt) btnModalCopyPrompt.addEventListener('click', copyForAi);
    if (btnModalDownload) btnModalDownload.addEventListener('click', downloadMarkdown);

    if (elMcpModal) {
      elMcpModal.addEventListener('click', (e) => {
        if (e.target === elMcpModal) closeMcpModal();
        const copyBtn = e.target.closest('[data-copy-target]');
        if (copyBtn) {
          const targetId = copyBtn.getAttribute('data-copy-target');
          const el = document.getElementById(targetId);
          if (el) copyText(el.textContent, 'copied to clipboard');
        }
      });
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeMcpModal();
      if (e.key === '/' && document.activeElement !== elSearchInput && !elMcpModal.classList.contains('is-open')) {
        e.preventDefault();
        if (elSearchInput) elSearchInput.focus();
      }
    });

    if (elSearchInput) {
      elSearchInput.addEventListener('input', (e) => {
        applySearchFilter(e.target.value);
      });
    }

    if (elDocContent) {
      elDocContent.addEventListener('click', (e) => {
        const copyBtn = e.target.closest('[data-action="copy-code"]');
        if (copyBtn) {
          const wrap = copyBtn.closest('.code-block-wrap');
          const code = wrap && wrap.querySelector('pre code');
          if (code) {
            copyText(code.textContent, 'code copied');
            const orig = copyBtn.textContent;
            copyBtn.textContent = 'copied!';
            setTimeout(() => (copyBtn.textContent = orig), 1200);
          }
        }
      });
    }
  }

  async function init() {
    initEvents();
    try {
      const res = await fetch(DOC_SOURCE_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      rawMarkdown = await res.text();
      const { html, toc } = parseMarkdownToHtml(rawMarkdown);
      elDocContent.innerHTML = html;
      sectionNodes = Array.from(elDocContent.querySelectorAll('.doc-section'));
      renderToc(toc);
      setupScrollSpy();
    } catch (err) {
      elDocContent.innerHTML = `<div class="doc-loading">failed to load lua api docs (${escapeHtml(err.message)}).</div>`;
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
