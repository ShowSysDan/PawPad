/* PawPad — app.js */

/* ══════════════════════════════════════════════════════════════
   UPLOAD PROGRESS OVERLAY
   Only shown when FormData actually contains files/blobs.
   Text-only saves skip it entirely.
══════════════════════════════════════════════════════════════ */
const overlay = {
  el:    () => document.getElementById('uploadOverlay'),
  fill:  () => document.getElementById('uploadFill'),
  pct:   () => document.getElementById('uploadPct'),
  label: () => document.getElementById('uploadLabel'),
  sub:   () => document.getElementById('uploadSub'),

  show(label = 'Uploading…', subtext = '') {
    this.el().classList.add('active');
    this.label().textContent = label;
    this.sub().textContent   = subtext;
    this.setProgress(0);
  },

  setProgress(pct) {
    const p = Math.round(Math.min(100, Math.max(0, pct)));
    this.fill().style.width = p + '%';
    this.pct().textContent  = p + '%';
    if (p >= 100) {
      this.label().textContent = 'Processing…';
      this.sub().textContent   = '';
    }
  },

  hide() {
    this.el().classList.remove('active');
    this.setProgress(0);
  }
};

/**
 * XHR wrapper with upload progress.
 * Returns a Promise that resolves with { status, responseText, redirectURL }.
 * showProgress — if true AND fd contains real file bytes, show the overlay.
 */
function xhrUpload(method, url, fd, { showProgress = true, label = 'Uploading…' } = {}) {
  return new Promise((resolve, reject) => {
    // Detect if there's anything binary in the FormData worth tracking
    let hasFiles = false;
    if (fd) {
      for (const [, val] of fd.entries()) {
        if (val instanceof File && val.size > 0) { hasFiles = true; break; }
        if (val instanceof Blob && val.size > 0) { hasFiles = true; break; }
      }
    }

    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    // Tell Flask not to follow the redirect on our behalf so we can capture it
    // (XHR follows 302s automatically; we detect arrival at the tasks page)

    if (showProgress && hasFiles) {
      overlay.show(label);

      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) {
          overlay.setProgress((e.loaded / e.total) * 100);
        }
      });

      xhr.upload.addEventListener('load', () => {
        // Upload done; server is now processing
        overlay.setProgress(100);
      });
    }

    xhr.addEventListener('load', () => {
      if (showProgress && hasFiles) overlay.hide();
      resolve({
        status:       xhr.status,
        responseText: xhr.responseText,
        finalURL:     xhr.responseURL,
      });
    });

    xhr.addEventListener('error', () => {
      if (showProgress && hasFiles) overlay.hide();
      reject(new Error('Network error during upload'));
    });

    xhr.addEventListener('abort', () => {
      if (showProgress && hasFiles) overlay.hide();
      reject(new Error('Upload aborted'));
    });

    xhr.send(fd || null);
  });
}

/* ══════════════════════════════════════════════════════════════
   URL HELPER
══════════════════════════════════════════════════════════════ */
function qp(key, value) {
  const url = new URL(window.location.href);
  url.searchParams.set(key, value);
  window.location.href = url.toString();
}

/* ══════════════════════════════════════════════════════════════
   TEXTAREA AUTO-GROW
══════════════════════════════════════════════════════════════ */
function grow(el) {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

/* ══════════════════════════════════════════════════════════════
   ATTACHMENT MANAGER
══════════════════════════════════════════════════════════════ */
class AttachZone {
  constructor({ dropZone, fileInput, previewEl, pastedField }) {
    this.dropZone     = dropZone;
    this.fileInput    = fileInput;
    this.previewEl    = previewEl;
    this.pastedField  = pastedField;
    this.pastedImages = [];
    this._files       = [];   // kept separately so we can read them for XHR
    this._bind();
  }

  _bind() {
    this.dropZone.addEventListener('click', (e) => {
      if (e.target === this.fileInput) return;
      this.fileInput.click();
    });
    this.fileInput.addEventListener('change', () => {
      this._addFilePreviews([...this.fileInput.files]);
      this._files.push(...this.fileInput.files);
    });
    this.dropZone.addEventListener('dragover', (e) => {
      e.preventDefault(); this.dropZone.classList.add('drag-over');
    });
    this.dropZone.addEventListener('dragleave', () => {
      this.dropZone.classList.remove('drag-over');
    });
    this.dropZone.addEventListener('drop', (e) => {
      e.preventDefault(); this.dropZone.classList.remove('drag-over');
      const files = [...e.dataTransfer.files];
      if (files.length) { this._addFilePreviews(files); this._files.push(...files); }
    });
  }

  addPastedImage(dataURL, name) {
    const MAX = (typeof UPLOAD_MAX_MB !== 'undefined' ? UPLOAD_MAX_MB : 10) * 1024 * 1024;
    const approxBytes = Math.ceil((dataURL.length - dataURL.indexOf(',') - 1) * 0.75);
    if (approxBytes > MAX) {
      alert(`Pasted image is too large (>${UPLOAD_MAX_MB} MB). Skipped.`); return;
    }
    const entry = { data: dataURL, name };
    this.pastedImages.push(entry);
    this._syncPastedField();
    this._renderPastedPreview(entry, this.pastedImages.length - 1);
  }

  _syncPastedField() {
    if (this.pastedField) this.pastedField.value = JSON.stringify(this.pastedImages);
  }

  _addFilePreviews(files) {
    const MAX = (typeof UPLOAD_MAX_MB !== 'undefined' ? UPLOAD_MAX_MB : 10) * 1024 * 1024;
    files.forEach(file => {
      if (file.size > MAX) {
        alert(`"${file.name}" exceeds the ${UPLOAD_MAX_MB} MB limit. Skipped.`); return;
      }
      const item = document.createElement('div');
      item.className = 'preview-item';
      if (file.type.startsWith('image/')) {
        const img = document.createElement('img');
        img.src = URL.createObjectURL(file);
        img.onload = () => URL.revokeObjectURL(img.src);
        item.appendChild(img);
      } else {
        const chip = document.createElement('div');
        chip.className = 'file-chip'; chip.textContent = file.name;
        item.appendChild(chip);
      }
      const rm = document.createElement('button');
      rm.type = 'button'; rm.className = 'preview-remove'; rm.textContent = '✕';
      rm.addEventListener('click', () => item.remove());
      item.appendChild(rm);
      this.previewEl.appendChild(item);
    });
  }

  _renderPastedPreview(entry, idx) {
    const item = document.createElement('div');
    item.className = 'preview-item'; item.dataset.pasteIdx = idx;
    const img = document.createElement('img'); img.src = entry.data;
    item.appendChild(img);
    const rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'preview-remove'; rm.textContent = '✕';
    rm.addEventListener('click', () => {
      this.pastedImages[parseInt(item.dataset.pasteIdx)] = null;
      this._syncPastedField(); item.remove();
    });
    item.appendChild(rm);
    this.previewEl.appendChild(item);
  }

  /** Build FormData entries for this zone's files + pasted images */
  appendTo(fd) {
    this._files.forEach(f => fd.append('attachments', f));
    fd.set('pasted_images', JSON.stringify(this.pastedImages.filter(Boolean)));
  }

  /** Summary text for the overlay sub-label */
  uploadSummary() {
    const fc = this._files.length;
    const pc = this.pastedImages.filter(Boolean).length;
    const parts = [];
    if (fc) parts.push(`${fc} file${fc>1?'s':''}`);
    if (pc) parts.push(`${pc} pasted image${pc>1?'s':''}`);
    return parts.join(', ');
  }

  hasUploads() {
    return this._files.length > 0 || this.pastedImages.filter(Boolean).length > 0;
  }

  reset() {
    this.pastedImages = []; this._files = [];
    this._syncPastedField();
    if (this.previewEl) this.previewEl.innerHTML = '';
    if (this.fileInput) this.fileInput.value = '';
  }
}

/* ══════════════════════════════════════════════════════════════
   GLOBAL PASTE HANDLER
══════════════════════════════════════════════════════════════ */
let addZone    = null;
let editZone   = null;
let activeZone = null;

document.addEventListener('paste', (e) => {
  const items = e.clipboardData && e.clipboardData.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      e.preventDefault();
      const blob = item.getAsFile(); if (!blob) continue;
      const ext  = item.type.split('/')[1] || 'png';
      const name = `pasted-${Date.now()}.${ext}`;
      const reader = new FileReader();
      reader.onload = (ev) => {
        const zone = activeZone || addZone;
        if (zone) zone.addPastedImage(ev.target.result, name);
      };
      reader.readAsDataURL(blob); return;
    }
  }
});

/* ══════════════════════════════════════════════════════════════
   INIT
══════════════════════════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {
  // ── Add-bar zone ──────────────────────────────────────────
  const addDropZone  = document.getElementById('addDropZone');
  const addFileInput = document.getElementById('addFileInput');
  const addPreviewEl = document.getElementById('addPreview');
  const addPastedFld = document.getElementById('addPastedImages');
  const addForm      = document.getElementById('addForm');

  if (addDropZone && addForm) {
    addZone    = new AttachZone({ dropZone: addDropZone, fileInput: addFileInput, previewEl: addPreviewEl, pastedField: addPastedFld });
    activeZone = addZone;

    const addNote = document.getElementById('addNote');
    if (addNote) {
      addNote.addEventListener('focus', () => { activeZone = addZone; });
      addNote.addEventListener('input', () => grow(addNote));
      addNote.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') _submitAddForm();
      });
    }
    addDropZone.addEventListener('click', () => { activeZone = addZone; });

    // Intercept the form submit → XHR with progress
    addForm.addEventListener('submit', (e) => {
      e.preventDefault();
      _submitAddForm();
    });
  }

  // ── Edit modal zone ────────────────────────────────────────
  const editDropZone  = document.getElementById('editDropZone');
  const editFileInput = document.getElementById('editFileInput');
  const editPreviewEl = document.getElementById('editPreview');
  const editPastedFld = document.getElementById('editPastedImages');

  if (editDropZone) {
    editZone = new AttachZone({ dropZone: editDropZone, fileInput: editFileInput, previewEl: editPreviewEl, pastedField: editPastedFld });
    editDropZone.addEventListener('click',  () => { activeZone = editZone; });
    const eNote = document.getElementById('eNote');
    if (eNote) eNote.addEventListener('focus', () => { activeZone = editZone; });
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeModal(); closeLightbox(); }
  });
});

/* ══════════════════════════════════════════════════════════════
   ADD FORM — XHR SUBMIT
══════════════════════════════════════════════════════════════ */
function _submitAddForm() {
  const form = document.getElementById('addForm');
  if (!form) return;

  const fd = new FormData(form);
  // Replace the hidden pasted_images field with the zone's live data
  if (addZone) addZone.appendTo(fd);

  const sub = addZone && addZone.uploadSummary();
  const hasUploads = addZone && addZone.hasUploads();

  xhrUpload('POST', form.action, fd, {
    showProgress: true,
    label:        hasUploads ? `Uploading ${sub}…` : 'Saving…',
  }).then(res => {
    // Flask redirects to /tasks — follow it
    window.location.href = res.finalURL || '/tasks';
  }).catch(err => {
    overlay.hide();
    alert('Upload failed: ' + err.message);
  });
}

/* ══════════════════════════════════════════════════════════════
   TASK — TOGGLE STATUS
══════════════════════════════════════════════════════════════ */
function toggleStatus(id, btn) {
  fetch(`/tasks/${id}/status`, { method: 'POST' })
    .then(r => r.json()).then(data => {
      if (!data.ok) return;
      const row  = document.getElementById('t' + id);
      const note = row.querySelector('.task-note');
      const icon = btn.querySelector('.chk');
      if (data.status === 'done') {
        row.classList.add('status-done'); note.classList.add('done');
        icon.innerHTML = `<circle cx="9" cy="9" r="8" fill="#3a7d44" stroke="#3a7d44"/>
          <path d="M5 9l3 3 5-5" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`;
      } else {
        row.classList.remove('status-done'); note.classList.remove('done');
        icon.innerHTML = `<circle cx="9" cy="9" r="8" stroke="#444" stroke-width="1.5"/>`;
      }
    });
}

/* ══════════════════════════════════════════════════════════════
   TASK — DELETE
══════════════════════════════════════════════════════════════ */
function delTask(id) {
  const row = document.getElementById('t' + id);
  row.style.transition = 'opacity .2s,transform .2s';
  row.style.opacity = '0'; row.style.transform = 'translateX(20px)';
  setTimeout(() => {
    fetch(`/tasks/${id}/delete`, { method: 'POST' }).then(r => r.json()).then(data => {
      if (!data.ok) return;
      row.remove();
      const list = document.getElementById('taskList');
      if (list && !list.querySelector('.task-row'))
        list.innerHTML = `<div class="empty-state"><div class="empty-paw">🐾</div><p>No tasks here. Add one above.</p></div>`;
    });
  }, 190);
}

/* ══════════════════════════════════════════════════════════════
   EDIT MODAL — OPEN
══════════════════════════════════════════════════════════════ */
function openEdit(id) {
  const t = (typeof TD !== 'undefined') ? TD[id] : null;
  if (!t) return;

  document.getElementById('eId').value   = id;
  document.getElementById('eNote').value = t.n || '';
  document.getElementById('eWho').value  = t.w || '';
  document.getElementById('ePri').value  = t.p || 'none';

  if (editZone) editZone.reset();
  _renderExistingAttachments(t.a || []);

  document.getElementById('backdrop').classList.add('open');
  activeZone = editZone || addZone;

  setTimeout(() => {
    const ta = document.getElementById('eNote');
    if (ta) { ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length; grow(ta); ta.oninput = () => grow(ta); }
  }, 40);
}

function _renderExistingAttachments(atts) {
  const section = document.getElementById('existingAttachSection');
  const list    = document.getElementById('existingAttachList');
  if (!section || !list) return;
  list.innerHTML = '';
  if (!atts || atts.length === 0) { section.style.display = 'none'; return; }
  section.style.display = '';

  atts.forEach(a => {
    const row = document.createElement('div');
    row.className = 'exist-att-row'; row.dataset.attId = a.id;

    if (a.is_image) {
      const img = document.createElement('img');
      img.className = 'exist-att-thumb';
      img.src = `/attach/${a.id}`; img.alt = a.filename;
      img.addEventListener('click', () => lightbox(`/attach/${a.id}`));
      row.appendChild(img);
    } else {
      const icon = document.createElement('div');
      icon.className = 'exist-att-icon';
      icon.innerHTML = `<svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor">
        <path d="M4 0h8l4 4v12H0V0h4zm7 1v4h4L11 1zM2 14h12V6H9V2H2v12z"/></svg>`;
      row.appendChild(icon);
    }

    const name = document.createElement('a');
    name.className = 'exist-att-name';
    name.href = `/attach/${a.id}`; name.download = a.filename; name.textContent = a.filename;
    name.addEventListener('click', e => e.stopPropagation());
    row.appendChild(name);

    const size = document.createElement('span');
    size.className = 'exist-att-size'; size.textContent = a.size;
    row.appendChild(size);

    const del = document.createElement('button');
    del.type = 'button'; del.className = 'exist-att-del'; del.title = 'Remove attachment';
    del.innerHTML = `<svg width="13" height="13" viewBox="0 0 14 14">
      <path d="M1 1l12 12M13 1L1 13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
    del.addEventListener('click', () => _deleteAttachment(a.id, row));
    row.appendChild(del);

    list.appendChild(row);
  });
}

function _deleteAttachment(attId, rowEl) {
  rowEl.style.opacity = '0.4';
  fetch(`/attach/${attId}/delete`, { method: 'POST' })
    .then(r => r.json()).then(data => {
      if (data.ok) {
        rowEl.remove();
        const taskId = parseInt(document.getElementById('eId').value);
        if (TD[taskId]) {
          TD[taskId].a = TD[taskId].a.filter(a => a.id !== attId);
          if (TD[taskId].a.length === 0)
            document.getElementById('existingAttachSection').style.display = 'none';
          _refreshAttachChip(taskId, TD[taskId].a);
        }
      } else { rowEl.style.opacity = '1'; }
    });
}

/* ══════════════════════════════════════════════════════════════
   EDIT MODAL — SAVE (XHR with progress)
══════════════════════════════════════════════════════════════ */
function saveEdit() {
  const id   = document.getElementById('eId').value;
  const note = document.getElementById('eNote').value;
  const who  = document.getElementById('eWho').value;
  const pri  = document.getElementById('ePri').value;

  const fd = new FormData();
  fd.append('note', note);
  fd.append('requester', who);
  fd.append('priority', pri);
  if (editZone) editZone.appendTo(fd);

  const sub      = editZone && editZone.uploadSummary();
  const hasFiles = editZone && editZone.hasUploads();

  xhrUpload('POST', `/tasks/${id}/edit`, fd, {
    showProgress: true,
    label: hasFiles ? `Uploading ${sub}…` : 'Saving…',
  }).then(res => {
    let data;
    try { data = JSON.parse(res.responseText); } catch { data = {}; }
    if (!data.ok) return;

    TD[id] = { n: note, w: who, p: pri, a: data.attachments || TD[id]?.a || [] };

    const row = document.getElementById('t' + id);
    if (row) {
      const noteEl = row.querySelector('.task-note');
      noteEl.textContent = note || '';
      if (!note) {
        const s = document.createElement('span'); s.className='blank'; s.textContent='(no note)';
        noteEl.appendChild(s);
      }
      row.className = row.className.replace(/priority-\S+/g,'').trim() + ' priority-' + (pri||'none');
      const chips   = row.querySelector('.task-chips');
      chips.querySelectorAll('.chip-who,.chip-low,.chip-norm,.chip-high,.chip-urg').forEach(c=>c.remove());
      const dateChip = chips.querySelector('.chip-date');
      const priMap   = {low:'chip-low',normal:'chip-norm',high:'chip-high',urgent:'chip-urg'};
      if (who) {
        const c=document.createElement('span'); c.className='chip chip-who'; c.textContent=who;
        chips.insertBefore(c, dateChip);
      }
      if (pri && pri!=='none' && priMap[pri]) {
        const c=document.createElement('span'); c.className=`chip ${priMap[pri]}`; c.textContent=pri;
        chips.insertBefore(c, dateChip);
      }
      _refreshTaskAttachments(id, data.attachments || []);
      _refreshAttachChip(id, data.attachments || []);
    }

    if (data.warnings && data.warnings.length) alert('Warnings:\n' + data.warnings.join('\n'));
    closeModal();
  }).catch(err => {
    overlay.hide();
    alert('Save failed: ' + err.message);
  });
}

/* ══════════════════════════════════════════════════════════════
   DOM REFRESH HELPERS
══════════════════════════════════════════════════════════════ */
function _refreshTaskAttachments(taskId, atts) {
  const row = document.getElementById('t' + taskId);
  if (!row) return;
  let strip = row.querySelector('.task-attachments');
  if (!atts || atts.length === 0) { if (strip) strip.remove(); return; }
  if (!strip) {
    strip = document.createElement('div');
    strip.className = 'task-attachments';
    row.querySelector('.task-body').insertBefore(strip, row.querySelector('.task-chips'));
  }
  strip.innerHTML = '';
  atts.slice(0,5).forEach(a => {
    if (a.is_image) {
      const d = document.createElement('div');
      d.className = 'att-thumb'; d.title = a.filename;
      d.addEventListener('click', ev => { ev.stopPropagation(); lightbox(`/attach/${a.id}`); });
      const img = document.createElement('img'); img.src = `/attach/${a.id}`; img.loading = 'lazy';
      d.appendChild(img); strip.appendChild(d);
    } else {
      const lnk = document.createElement('a');
      lnk.className = 'att-file'; lnk.href = `/attach/${a.id}`; lnk.download = a.filename; lnk.title = a.filename;
      lnk.addEventListener('click', ev => ev.stopPropagation());
      lnk.innerHTML = `<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
        <path d="M4 0h8l4 4v12H0V0h4zm7 1v4h4L11 1zM2 14h12V6H9V2H2v12z"/></svg>${a.filename}`;
      strip.appendChild(lnk);
    }
  });
  if (atts.length > 5) {
    const sp = document.createElement('span'); sp.className = 'att-count'; sp.textContent = `+${atts.length-5} more`;
    strip.appendChild(sp);
  }
}

function _refreshAttachChip(taskId, atts) {
  const row = document.getElementById('t' + taskId); if (!row) return;
  const chips = row.querySelector('.task-chips');
  chips.querySelectorAll('.chip-attach').forEach(c => c.remove());
  if (atts && atts.length > 0) {
    const c = document.createElement('span');
    c.className = 'chip chip-date chip-attach'; c.textContent = `📎 ${atts.length}`;
    chips.appendChild(c);
  }
}

/* ══════════════════════════════════════════════════════════════
   MODAL HELPERS
══════════════════════════════════════════════════════════════ */
function closeModal() {
  document.getElementById('backdrop').classList.remove('open');
  activeZone = addZone;
}
function maybeClose(e) {
  if (e.target === document.getElementById('backdrop')) closeModal();
}

/* ══════════════════════════════════════════════════════════════
   LIGHTBOX
══════════════════════════════════════════════════════════════ */
function lightbox(src) {
  const lb = document.getElementById('lightbox'); const img = document.getElementById('lightboxImg');
  if (!lb || !img) return;
  img.src = src; lb.classList.add('open');
}
function closeLightbox() {
  const lb = document.getElementById('lightbox');
  if (lb) { lb.classList.remove('open'); document.getElementById('lightboxImg').src = ''; }
}

/* ══════════════════════════════════════════════════════════════
   ADMIN PANEL JS
══════════════════════════════════════════════════════════════ */

/* adminTab — switch between Overview / All Tasks / Attachments */
function adminTab(name) {
  document.querySelectorAll('.admin-tab-content').forEach(el => { el.style.display = 'none'; });
  document.querySelectorAll('.admin-tab-btn').forEach(btn => {
    const active = btn.dataset.tab === name;
    btn.style.color = active ? 'var(--accent)' : 'var(--muted)';
    btn.style.borderBottomColor = active ? 'var(--accent)' : 'transparent';
  });
  const tab = document.getElementById('adminTab_' + name);
  if (tab) tab.style.display = '';
  if (name === 'tasks') updateAtCount();
}

/* filterAdminTasks — show/hide rows in the All Tasks tab */
function filterAdminTasks(status) {
  document.querySelectorAll('.at-filter').forEach(btn => {
    const active = btn.dataset.status === status;
    btn.style.background = active ? 'var(--accent)' : '';
    btn.style.color = active ? '#111' : '';
    btn.style.borderColor = active ? 'var(--accent)' : '';
  });
  document.querySelectorAll('.at-row').forEach(row => {
    row.style.display = (status === 'all' || row.dataset.status === status) ? '' : 'none';
  });
  updateAtCount();
}

function updateAtCount() {
  const visible = document.querySelectorAll('.at-row:not([style*="display: none"])').length;
  const el = document.getElementById('atCount');
  if (el) el.textContent = `${visible} task${visible !== 1 ? 's' : ''}`;
}

/* doPurge — delete attachments from tasks closed >7 days (btnId/resultId optional for Attachments tab) */
function doPurge(btnId, resultId) {
  btnId    = btnId    || 'purgeBtn';
  resultId = resultId || 'purgeResult';
  const btn = document.getElementById(btnId);
  if (!btn || btn.disabled) return;
  if (!confirm('Delete all attachments from tasks completed more than 7 days ago?\n\nTasks and their notes are kept. This cannot be undone.')) return;

  btn.disabled = true;
  btn.textContent = 'Purging…';

  fetch('/admin/purge_attachments', { method: 'POST' })
    .then(r => r.json())
    .then(data => {
      const box = document.getElementById(resultId);
      if (data.ok) {
        if (box) { box.style.display = ''; box.textContent = data.count > 0
          ? `✓ Purged ${data.count} file${data.count!==1?'s':''} (${data.size} freed). Reload to refresh counts.`
          : '✓ Nothing to purge — all clear.'; }
        btn.textContent = '✓ Done';
        // Dim attachment chips on rows that just got purged (rough visual feedback)
        document.querySelectorAll('[id^="atr"]').forEach(row => {
          row.querySelectorAll('.att-thumb, .att-file').forEach(el => {
            el.style.opacity = '0.3';
            el.style.pointerEvents = 'none';
          });
        });
      } else {
        btn.disabled = false;
        btn.textContent = 'Retry';
      }
    })
    .catch(() => { btn.disabled = false; btn.textContent = 'Error — retry'; });
}

function adminOpenEdit(tid) {
  const t = (typeof ADMIN_TASKS !== 'undefined') ? ADMIN_TASKS[tid] : null;
  if (!t) return;
  document.getElementById('adminTid').value    = tid;
  document.getElementById('adminNote').value   = t.n || '';
  document.getElementById('adminWho').value    = t.w || '';
  document.getElementById('adminPri').value    = t.p || 'none';
  document.getElementById('adminStatus').value = t.s || 'open';
  document.getElementById('adminEditLabel').textContent = `#${tid}`;
  // Populate reassign dropdown
  const sel = document.getElementById('adminReassign');
  if (sel && typeof ADMIN_USERS !== 'undefined') {
    sel.innerHTML = ADMIN_USERS.map(u =>
      `<option value="${u.id}"${u.id === t.uid ? ' selected' : ''}>${u.label}</option>`
    ).join('');
  }
  document.getElementById('adminBackdrop').classList.add('open');
  setTimeout(() => {
    const ta = document.getElementById('adminNote');
    if (ta) { ta.focus(); grow(ta); ta.oninput = () => grow(ta); }
  }, 40);
}

function closeAdminEdit() {
  document.getElementById('adminBackdrop').classList.remove('open');
}

function adminSaveEdit() {
  const tid    = document.getElementById('adminTid').value;
  const note   = document.getElementById('adminNote').value;
  const who    = document.getElementById('adminWho').value;
  const pri    = document.getElementById('adminPri').value;
  const status = document.getElementById('adminStatus').value;
  const selEl  = document.getElementById('adminReassign');
  const newUid = selEl ? parseInt(selEl.value) : null;
  const oldUid = (typeof ADMIN_TASKS !== 'undefined' && ADMIN_TASKS[tid]) ? ADMIN_TASKS[tid].uid : null;

  const fd = new FormData();
  fd.append('note',      note);
  fd.append('requester', who);
  fd.append('priority',  pri);
  fd.append('status',    status);

  const editPromise = fetch(`/admin/task/${tid}/edit`, { method: 'POST', body: fd }).then(r => r.json());

  const reassignPromise = (newUid && newUid !== oldUid)
    ? (() => { const rf = new FormData(); rf.append('user_id', newUid);
               return fetch(`/admin/task/${tid}/reassign`, { method: 'POST', body: rf }).then(r => r.json()); })()
    : Promise.resolve({ ok: true });

  Promise.all([editPromise, reassignPromise]).then(([editData, reassignData]) => {
    if (!editData.ok) return;
    if (!reassignData.ok) { alert('Reassign failed: ' + (reassignData.error || 'Unknown error')); return; }
    // Update local cache
    if (typeof ADMIN_TASKS !== 'undefined' && ADMIN_TASKS[tid]) {
      ADMIN_TASKS[tid] = { n: note, w: who, p: pri, s: status, uid: newUid || oldUid };
    }
    // If reassigned, remove the row from the current user's accordion and reload
    if (newUid && newUid !== oldUid) {
      const row = document.getElementById('atr' + tid);
      if (row) row.remove();
      closeAdminEdit();
      return;
    }
    // Update the row in the DOM
    const row = document.getElementById('atr' + tid);
    if (row) {
      const noteEl = row.querySelector('div[style*="word-break"]');
      if (noteEl) {
        noteEl.textContent = note || '(no note)';
        if (status === 'done') {
          noteEl.style.textDecoration = 'line-through';
          noteEl.style.color = 'var(--muted)';
          row.style.background = 'rgba(0,0,0,.12)';
        } else {
          noteEl.style.textDecoration = '';
          noteEl.style.color = 'var(--text)';
          row.style.background = 'var(--surf)';
        }
      }
      const statusBtn = row.querySelector('.btn-ghost');
      if (statusBtn) statusBtn.textContent = status === 'done' ? '✓ Done' : '◯ Open';
    }
    closeAdminEdit();
  });
}

function adminResetPin(uid) {
  const newPin = prompt(`Set a new PIN for User #${uid}:\n(4–6 digits, cannot be 999999)`);
  if (newPin === null) return; // cancelled
  const fd = new FormData();
  fd.append('pin', newPin);
  fetch(`/admin/user/${uid}/reset_pin`, { method: 'POST', body: fd })
    .then(r => r.json())
    .then(data => {
      if (data.ok) {
        alert(`PIN for User #${uid} has been updated.`);
      } else {
        alert('Error: ' + (data.error || 'Could not reset PIN'));
      }
    })
    .catch(() => alert('Network error — PIN not changed'));
}

function adminToggleStatus(tid, btn) {
  const current = btn.textContent.trim().startsWith('✓') ? 'done' : 'open';
  const newStatus = current === 'done' ? 'open' : 'done';
  const fd = new FormData();
  fd.append('status', newStatus);
  fetch(`/admin/task/${tid}/edit`, { method: 'POST', body: fd })
    .then(r => r.json())
    .then(data => {
      if (!data.ok) return;
      btn.textContent = newStatus === 'done' ? '✓ Done' : '◯ Open';
      if (typeof ADMIN_TASKS !== 'undefined' && ADMIN_TASKS[tid])
        ADMIN_TASKS[tid].s = newStatus;
      const row = document.getElementById('atr' + tid);
      if (row) {
        const noteEl = row.querySelector('div[style*="word-break"]');
        if (noteEl) {
          noteEl.style.textDecoration = newStatus==='done' ? 'line-through' : '';
          noteEl.style.color = newStatus==='done' ? 'var(--muted)' : 'var(--text)';
        }
        row.style.background = newStatus==='done' ? 'rgba(0,0,0,.12)' : 'var(--surf)';
      }
      // Sync matching row in All Tasks tab
      const atRow = document.querySelector(`#allTasksList .at-row[data-tid="${tid}"]`);
      if (atRow) {
        atRow.dataset.status = newStatus;
        atRow.style.background = newStatus==='done' ? 'rgba(0,0,0,.12)' : 'var(--surf2)';
        const noteEl = atRow.querySelector('div[style*="word-break"]');
        if (noteEl) {
          noteEl.style.textDecoration = newStatus==='done' ? 'line-through' : '';
          noteEl.style.color = newStatus==='done' ? 'var(--muted)' : 'var(--text)';
        }
        const statusBtn = atRow.querySelector('.btn-ghost');
        if (statusBtn) statusBtn.textContent = newStatus === 'done' ? '✓ Done' : '◯ Open';
      }
    });
}

/* doPurgeAll — delete ALL attachments from every done task (no time limit) */
function doPurgeAll() {
  const btn = document.getElementById('purgeAllBtn');
  if (!btn || btn.disabled) return;
  if (!confirm('Delete ALL attachments from EVERY closed task?\n\nThis removes files regardless of when the task was closed. Tasks and notes are kept. This cannot be undone.')) return;

  btn.disabled = true;
  btn.textContent = 'Purging…';

  fetch('/admin/purge_closed_attachments', { method: 'POST' })
    .then(r => r.json())
    .then(data => {
      const box = document.getElementById('purgeAllResult');
      if (data.ok) {
        if (box) {
          box.style.display = '';
          box.textContent = data.count > 0
            ? `✓ Deleted ${data.count} file${data.count!==1?'s':''} (${data.size} freed). Reload to refresh counts.`
            : '✓ No attachments on closed tasks — all clear.';
        }
        btn.textContent = '✓ Done';
        // Fade out attachment rows belonging to done tasks in the Attachments tab
        document.querySelectorAll('#attListContainer > div').forEach(row => {
          if (row.querySelector('.chip[style*="muted"]')) {
            row.style.transition = 'opacity .4s';
            row.style.opacity = '0.25';
            row.style.pointerEvents = 'none';
          }
        });
      } else {
        btn.disabled = false;
        btn.textContent = 'Retry';
      }
    })
    .catch(() => { btn.disabled = false; btn.textContent = 'Error — retry'; });
}

/* adminDeleteAttachment — delete a single attachment from the Attachments tab */
function adminDeleteAttachment(aid, btn) {
  if (!confirm('Delete this attachment? This cannot be undone.')) return;
  btn.disabled = true;
  btn.textContent = '…';
  fetch(`/admin/attach/${aid}/delete`, { method: 'POST' })
    .then(r => r.json())
    .then(data => {
      if (data.ok) {
        const row = document.getElementById('attrow' + aid);
        if (row) {
          row.style.transition = 'opacity .3s';
          row.style.opacity = '0';
          setTimeout(() => row.remove(), 320);
        }
      } else {
        btn.disabled = false;
        btn.textContent = 'Delete';
      }
    })
    .catch(() => { btn.disabled = false; btn.textContent = 'Delete'; });
}
