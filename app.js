/* =====================================================================
   L O V E — Memory Vault Logic
   IndexedDB storage + Leaflet/Esri map + live location autocomplete
   ===================================================================== */

(() => {
    'use strict';

    const DB_NAME = 'OurMemoriesDB';
    const DB_VERSION = 1;
    const STORE_MEMORIES = 'memories';
    const STORE_SETTINGS = 'settings';
    const MAX_EXPORT_BYTES = 25 * 1024 * 1024;
    const DEFAULT_CENTER = [12.8797, 121.7740];

    const DEFAULT_SETTINGS = {
        key: 'profile',
        partnerA: 'Me',
        partnerB: 'My Love',
        startDate: '',
        message: 'A private keepsake for our favorite photos, videos, voice notes, and quiet moments together.'
    };

    const TYPE_META = {
        photo: { icon: 'bi-image', label: 'Photo' },
        video: { icon: 'bi-camera-video', label: 'Video' },
        audio: { icon: 'bi-music-note-beamed', label: 'Audio' },
        note:  { icon: 'bi-envelope-heart', label: 'Note' },
        file:  { icon: 'bi-paperclip', label: 'File' }
    };

    const state = {
        db: null,
        memories: [],
        filtered: [],
        settings: { ...DEFAULT_SETTINGS },
        filter: 'all',
        search: '',
        sort: 'date-desc',
        view: 'grid',
        uploadMode: 'file',
        selectedFiles: [],
        editingId: null,
        viewingId: null,
        deletingId: null,
        galleryUrls: [],
        previewUrls: [],
        viewerUrl: null,
        mapPopupUrls: [],
        pickerLat: null,
        pickerLng: null,
        pickerMap: null,
        pickerMarker: null,
        memoriesMap: null,
        mapMarkersLayer: null,
        mapMarkerById: new Map(),
        pendingFocusId: null,
        pinTouched: false,
        initialEditLocation: '',
        suggestTimer: null,
        suggestController: null,
        suggestions: [],
        activeSuggestionIdx: -1,
        mapUnlocked: false,
        lastMapTapTime: 0
    };

    const els = {};
    let uploadModal, viewerModal, settingsModal, deleteModal;

    document.addEventListener('DOMContentLoaded', async () => {
        cacheElements();
        initModals();
        bindEvents();

        try {
            state.db = await openDatabase();
            await Promise.all([loadSettings(), loadMemories()]);
            renderHero();
            applyFiltersAndRender();
        } catch (err) {
            console.error('Initialization failed:', err);
            showToast('Could not open browser storage. Please try a modern browser.', 'danger');
        }
    });

    function cacheElements() {
        const ids = [
            'heroTitle', 'heroMessage', 'daysTogetherCount', 'daysTogetherDetail',
            'statTotal', 'statPhotos', 'statVideos', 'statOther', 'footerCouple',
            'countAll', 'countPhoto', 'countVideo', 'countAudio', 'countNote', 'countFile', 'countFavorite',
            'filterPills', 'searchInput', 'sortSelect', 'viewGridBtn', 'viewTimelineBtn', 'viewMapBtn', 'navMapBtn',
            'emptyState', 'emptyTitle', 'emptyText', 'emptyUploadBtn', 'addSampleBtn',
            'memoryGrid', 'memoryTimeline', 'memoryMapSection', 'memoriesMap', 'mapLockToggleBtn',
            'mapSummaryText', 'fitMapPinsBtn', 'unpinnedLocations',
            'openUploadBtn', 'heroUploadBtn', 'heroNoteBtn', 'openSettingsBtn',
            'uploadModal', 'uploadModalLabel', 'memoryForm', 'editMemoryId',
            'modeFileTab', 'modeNoteTab', 'fileDropSection', 'dropzone', 'fileInput', 'filePreviewList',
            'memoryTitle', 'titleHint', 'memoryDate', 'memoryLocation', 'locationAutocompleteWrap',
            'locationSuggestions', 'findLocationBtn', 'togglePickerMapBtn', 'clearPinBtn', 'pinStatus',
            'pickerMapWrapper', 'pickerMap', 'memoryCategory', 'memoryFavorite', 'memoryCaption',
            'captionLabel', 'saveMemoryBtn',
            'viewerModal', 'viewerMediaContainer', 'viewerCategory', 'viewerTitle', 'viewerDate',
            'viewerLocationBtn', 'viewerCaption', 'viewerMeta', 'viewerPrevBtn', 'viewerNextBtn',
            'viewerFavBtn', 'viewerDownloadBtn', 'viewerEditBtn', 'viewerDeleteBtn',
            'settingsModal', 'settingsForm', 'settingPartnerA', 'settingPartnerB', 'settingStartDate',
            'settingMessage', 'storageText', 'storageBar', 'exportBackupBtn', 'importBackupInput',
            'deleteModal', 'confirmDeleteBtn', 'toastContainer'
        ];
        ids.forEach(id => { els[id] = document.getElementById(id); });
        els.mainContent = document.querySelector('main.container');
        els.modeTabsWrap = els.modeFileTab.closest('ul');
    }

    function initModals() {
        uploadModal = new bootstrap.Modal(els.uploadModal);
        viewerModal = new bootstrap.Modal(els.viewerModal);
        settingsModal = new bootstrap.Modal(els.settingsModal);
        deleteModal = new bootstrap.Modal(els.deleteModal);

        els.uploadModal.addEventListener('hidden.bs.modal', resetUploadForm);
        els.uploadModal.addEventListener('shown.bs.modal', () => {
            if (state.pickerMap && !els.pickerMapWrapper.classList.contains('d-none')) {
                state.pickerMap.invalidateSize();
            }
        });
        els.viewerModal.addEventListener('hidden.bs.modal', () => {
            revokeSingleUrl('viewerUrl');
            els.viewerMediaContainer.innerHTML = '';
            state.viewingId = null;
        });
        window.addEventListener('beforeunload', () => {
            revokeUrlList('galleryUrls');
            revokeUrlList('previewUrls');
            revokeUrlList('mapPopupUrls');
            revokeSingleUrl('viewerUrl');
        });
    }

    function bindEvents() {
        // Create actions
        [els.openUploadBtn, els.heroUploadBtn, els.emptyUploadBtn].forEach(btn =>
            btn.addEventListener('click', () => openCreateModal('file'))
        );
        els.heroNoteBtn.addEventListener('click', () => openCreateModal('note'));
        els.addSampleBtn.addEventListener('click', addSampleMemory);

        // Mode tabs
        els.modeFileTab.addEventListener('click', () => setUploadMode('file'));
        els.modeNoteTab.addEventListener('click', () => setUploadMode('note'));

        // Dropzone
        els.dropzone.addEventListener('click', () => els.fileInput.click());
        els.dropzone.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                els.fileInput.click();
            }
        });
        els.fileInput.addEventListener('change', (e) => {
            addSelectedFiles(Array.from(e.target.files || []));
            els.fileInput.value = '';
        });
        ['dragenter', 'dragover'].forEach(evt =>
            els.dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                els.dropzone.classList.add('drag-over');
            })
        );
        ['dragleave', 'drop'].forEach(evt =>
            els.dropzone.addEventListener(evt, (e) => {
                e.preventDefault();
                els.dropzone.classList.remove('drag-over');
            })
        );
        els.dropzone.addEventListener('drop', (e) =>
            addSelectedFiles(Array.from(e.dataTransfer?.files || []))
        );

        // Forms & filters
        els.memoryForm.addEventListener('submit', handleSaveMemory);
        els.filterPills.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-filter]');
            if (!btn) return;
            state.filter = btn.dataset.filter;
            els.filterPills.querySelectorAll('.filter-pill').forEach(b => b.classList.toggle('active', b === btn));
            applyFiltersAndRender();
        });
        els.searchInput.addEventListener('input', (e) => {
            state.search = e.target.value.trim().toLowerCase();
            applyFiltersAndRender();
        });
        els.sortSelect.addEventListener('change', (e) => {
            state.sort = e.target.value;
            applyFiltersAndRender();
        });

        // View toggles
        els.viewGridBtn.addEventListener('click', () => setView('grid'));
        els.viewTimelineBtn.addEventListener('click', () => setView('timeline'));
        els.viewMapBtn.addEventListener('click', () => setView('map'));
        els.navMapBtn.addEventListener('click', () => {
            setView('map');
            els.memoryMapSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });

        // Map controls & lock
        els.fitMapPinsBtn.addEventListener('click', fitAllMapPins);
        els.mapLockToggleBtn.addEventListener('click', () => setMapUnlocked(!state.mapUnlocked));
        els.memoriesMap.addEventListener('wheel', () => {
            if (!state.mapUnlocked) {
                els.mapLockToggleBtn.classList.remove('is-hinting');
                void els.mapLockToggleBtn.offsetWidth;
                els.mapLockToggleBtn.classList.add('is-hinting');
            }
        }, { passive: true });
        els.memoriesMap.addEventListener('dblclick', (e) => {
            if (state.mapUnlocked || isMapInteractiveTarget(e.target)) return;
            e.preventDefault();
            setMapUnlocked(true);
        });
        els.memoriesMap.addEventListener('touchend', (e) => {
            if (state.mapUnlocked || e.touches.length > 0 || isMapInteractiveTarget(e.target)) return;
            const now = Date.now();
            if (now - state.lastMapTapTime < 350) {
                state.lastMapTapTime = 0;
                setMapUnlocked(true);
            } else {
                state.lastMapTapTime = now;
            }
        }, { passive: true });

        // Location picker & live autocomplete
        els.findLocationBtn.addEventListener('click', handleFindLocation);
        els.togglePickerMapBtn.addEventListener('click', () => {
            const show = els.pickerMapWrapper.classList.contains('d-none');
            els.pickerMapWrapper.classList.toggle('d-none', !show);
            if (show) {
                ensurePickerMap();
                setTimeout(() => {
                    state.pickerMap?.invalidateSize();
                    if (hasCoords(state.pickerLat, state.pickerLng)) {
                        setPickerMarker(state.pickerLat, state.pickerLng, true);
                    }
                }, 120);
            }
        });
        els.clearPinBtn.addEventListener('click', () => {
            state.pinTouched = true;
            setPickerCoords(null, null);
        });
        els.memoryLocation.addEventListener('input', handleLocationInput);
        els.memoryLocation.addEventListener('keydown', handleLocationKeydown);
        els.memoryLocation.addEventListener('focus', () => {
            if (state.suggestions.length && els.memoryLocation.value.trim().length >= 2) {
                els.locationSuggestions.classList.remove('d-none');
                els.memoryLocation.setAttribute('aria-expanded', 'true');
            }
        });
        document.addEventListener('click', (e) => {
            if (!els.locationAutocompleteWrap.contains(e.target)) hideLocationSuggestions();
        });

        // Auto-capitalize first letter on text fields
        document.querySelectorAll('[data-autocap="true"]').forEach(attachAutoCapitalize);

        // Viewer actions
        els.viewerPrevBtn.addEventListener('click', () => navigateViewer(-1));
        els.viewerNextBtn.addEventListener('click', () => navigateViewer(1));
        els.viewerFavBtn.addEventListener('click', () => state.viewingId && toggleFavorite(state.viewingId));
        els.viewerDownloadBtn.addEventListener('click', downloadViewingMemory);
        els.viewerEditBtn.addEventListener('click', () => {
            if (!state.viewingId) return;
            const id = state.viewingId;
            viewerModal.hide();
            openEditModal(id);
        });
        els.viewerDeleteBtn.addEventListener('click', () => {
            if (!state.viewingId) return;
            state.deletingId = state.viewingId;
            deleteModal.show();
        });
        els.viewerLocationBtn.addEventListener('click', () => {
            const mem = state.memories.find(m => m.id === state.viewingId);
            if (!mem) return;
            viewerModal.hide();
            if (hasCoords(mem.lat, mem.lng)) {
                state.pendingFocusId = mem.id;
                setView('map');
                els.memoryMapSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
            } else {
                openEditModal(mem.id, true);
            }
        });
        document.addEventListener('keydown', (e) => {
            if (!els.viewerModal.classList.contains('show')) return;
            if (e.key === 'ArrowLeft') navigateViewer(-1);
            if (e.key === 'ArrowRight') navigateViewer(1);
        });

        // Delete & settings
        els.confirmDeleteBtn.addEventListener('click', confirmDeleteMemory);
        els.openSettingsBtn.addEventListener('click', openSettingsModal);
        els.settingsForm.addEventListener('submit', handleSaveSettings);
        els.exportBackupBtn.addEventListener('click', exportBackup);
        els.importBackupInput.addEventListener('change', importBackup);
    }

    /* ==================== IndexedDB ==================== */
    function openDatabase() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(STORE_MEMORIES)) {
                    const store = db.createObjectStore(STORE_MEMORIES, { keyPath: 'id' });
                    store.createIndex('date', 'date', { unique: false });
                    store.createIndex('fileType', 'fileType', { unique: false });
                }
                if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
                    db.createObjectStore(STORE_SETTINGS, { keyPath: 'key' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    function idbRequest(storeName, mode, action) {
        return new Promise((resolve, reject) => {
            const tx = state.db.transaction(storeName, mode);
            const req = action(tx.objectStore(storeName));
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    const idbGetAll = (store) => idbRequest(store, 'readonly', s => s.getAll()).then(r => r || []);
    const idbGet = (store, key) => idbRequest(store, 'readonly', s => s.get(key)).then(r => r || null);
    const idbPut = (store, val) => idbRequest(store, 'readwrite', s => s.put(val));
    const idbDelete = (store, key) => idbRequest(store, 'readwrite', s => s.delete(key));

    async function loadMemories() {
        state.memories = await idbGetAll(STORE_MEMORIES);
    }

    async function loadSettings() {
        const saved = await idbGet(STORE_SETTINGS, 'profile');
        state.settings = saved ? { ...DEFAULT_SETTINGS, ...saved } : { ...DEFAULT_SETTINGS };
    }

    /* ==================== Hero & Counts ==================== */
    function renderHero() {
        const nameA = state.settings.partnerA?.trim() || 'Me';
        const nameB = state.settings.partnerB?.trim() || 'My Love';
        els.heroTitle.textContent = `${nameA} & ${nameB}`;
        els.footerCouple.textContent = `${nameA} & ${nameB}`;
        els.heroMessage.textContent = state.settings.message?.trim() || DEFAULT_SETTINGS.message;

        if (!state.settings.startDate) {
            els.daysTogetherCount.textContent = 'Forever';
            els.daysTogetherDetail.textContent = 'Tap settings to set your anniversary date';
            return;
        }

        const start = parseLocalDate(state.settings.startDate);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const days = Math.floor((today - start) / 86400000);

        if (days >= 0) {
            els.daysTogetherCount.textContent = `${days.toLocaleString()} ${days === 1 ? 'Day' : 'Days'}`;
            els.daysTogetherDetail.textContent = `Since ${formatNiceDate(state.settings.startDate)} · ${formatDuration(start, today)}`;
        } else {
            els.daysTogetherCount.textContent = `In ${Math.abs(days)} days`;
            els.daysTogetherDetail.textContent = `Counting down to ${formatNiceDate(state.settings.startDate)}`;
        }
    }

    function updateCounts() {
        const counts = { photo: 0, video: 0, audio: 0, note: 0, file: 0, favorite: 0 };
        for (const m of state.memories) {
            if (counts[m.fileType] !== undefined) counts[m.fileType]++;
            if (m.favorite) counts.favorite++;
        }

        els.statTotal.textContent = state.memories.length;
        els.statPhotos.textContent = counts.photo;
        els.statVideos.textContent = counts.video;
        els.statOther.textContent = counts.audio + counts.note + counts.file;

        els.countAll.textContent = state.memories.length;
        els.countPhoto.textContent = counts.photo;
        els.countVideo.textContent = counts.video;
        els.countAudio.textContent = counts.audio;
        els.countNote.textContent = counts.note;
        els.countFile.textContent = counts.file;
        els.countFavorite.textContent = counts.favorite;
    }

    /* ==================== Filtering & Rendering ==================== */
    function setView(view) {
        state.view = view;
        els.viewGridBtn.classList.toggle('active', view === 'grid');
        els.viewTimelineBtn.classList.toggle('active', view === 'timeline');
        els.viewMapBtn.classList.toggle('active', view === 'map');
        renderMemories();
    }

    function applyFiltersAndRender() {
        updateCounts();
        let list = [...state.memories];

        if (state.filter === 'favorite') {
            list = list.filter(m => m.favorite);
        } else if (state.filter !== 'all') {
            list = list.filter(m => m.fileType === state.filter);
        }

        if (state.search) {
            list = list.filter(m =>
                `${m.title || ''} ${m.caption || ''} ${m.category || ''} ${m.location || ''} ${m.fileName || ''}`
                    .toLowerCase()
                    .includes(state.search)
            );
        }

        list.sort((a, b) => {
            if (state.sort === 'date-asc') return (a.date || '').localeCompare(b.date || '') || (a.createdAt - b.createdAt);
            if (state.sort === 'title-asc') return (a.title || '').localeCompare(b.title || '');
            if (state.sort === 'fav-first' && Boolean(b.favorite) !== Boolean(a.favorite)) return b.favorite ? 1 : -1;
            return (b.date || '').localeCompare(a.date || '') || (b.createdAt - a.createdAt);
        });

        state.filtered = list;
        renderMemories();
    }

    function renderMemories() {
        revokeUrlList('galleryUrls');
        const mapFirst = state.view === 'map';
        els.mainContent.classList.toggle('map-first', mapFirst);

        if (!state.filtered.length) {
            els.memoryGrid.innerHTML = '';
            els.memoryTimeline.innerHTML = '';
            els.memoryGrid.classList.add('d-none');
            els.memoryTimeline.classList.add('d-none');
            els.emptyState.classList.remove('d-none');

            const hasAny = state.memories.length > 0;
            els.emptyTitle.textContent = hasAny ? 'No matching memories' : 'Start filling our memory book';
            els.emptyText.textContent = hasAny
                ? 'Try another filter or clear your search to see everything again.'
                : 'Upload your favorite photos, videos, voice messages, documents, or sweet notes. Everything saves privately right in this browser.';
            els.addSampleBtn.classList.toggle('d-none', hasAny);

            els.memoryMapSection.classList.toggle('d-none', !mapFirst);
            if (mapFirst) renderMemoriesMap();
            return;
        }

        els.emptyState.classList.add('d-none');
        els.memoryMapSection.classList.remove('d-none');

        if (state.view === 'timeline') {
            els.memoryGrid.classList.add('d-none');
            els.memoryTimeline.classList.remove('d-none');
            els.memoryTimeline.innerHTML = state.filtered.map(renderTimelineItem).join('');
            bindCardEvents(els.memoryTimeline);
        } else {
            els.memoryTimeline.classList.add('d-none');
            els.memoryGrid.classList.remove('d-none');
            els.memoryGrid.innerHTML = state.filtered.map(renderGridCard).join('');
            bindCardEvents(els.memoryGrid);
        }

        renderMemoriesMap();
    }

    function renderThumbHtml(m) {
        const meta = TYPE_META[m.fileType] || TYPE_META.file;
        let inner = '';

        if (m.fileType === 'photo' && m.blob) {
            inner = `<img src="${trackUrl('galleryUrls', m.blob)}" alt="${escapeHtml(m.title)}" class="memory-thumb" loading="lazy">`;
        } else if (m.fileType === 'video' && m.blob) {
            inner = `
                <video src="${trackUrl('galleryUrls', m.blob)}#t=0.2" class="memory-thumb" muted playsinline preload="metadata"></video>
                <div class="video-badge-center"><span class="video-play-circle"><i class="bi bi-play-fill"></i></span></div>
            `;
        } else if (m.fileType === 'audio') {
            inner = `
                <div class="memory-thumb-placeholder thumb-audio">
                    <i class="bi bi-soundwave fs-1 mb-2"></i>
                    <div class="small opacity-75 text-truncate w-100 px-2">${escapeHtml(m.fileName || 'Voice Note')}</div>
                </div>
            `;
        } else if (m.fileType === 'note') {
            inner = `
                <div class="memory-thumb-placeholder thumb-note">
                    <i class="bi bi-quote fs-3 text-accent mb-1"></i>
                    <div class="thumb-note-quote">${escapeHtml(m.caption || m.title)}</div>
                </div>
            `;
        } else {
            const icon = m.mimeType === 'application/pdf' ? 'bi-file-earmark-pdf' : 'bi-file-earmark-text';
            inner = `
                <div class="memory-thumb-placeholder thumb-file">
                    <i class="bi ${icon} fs-1 text-accent mb-2"></i>
                    <div class="small fw-semibold text-truncate w-100 px-2">${escapeHtml(m.fileName || 'Attachment')}</div>
                    <div class="small text-muted">${formatBytes(m.fileSize)}</div>
                </div>
            `;
        }

        return `
            <div class="memory-thumb-wrap">
                ${inner}
                <span class="card-type-badge"><i class="bi ${meta.icon}"></i>${meta.label}</span>
                <button type="button" class="card-fav-btn ${m.favorite ? 'active' : ''}" data-fav-id="${m.id}" title="${m.favorite ? 'Remove from favorites' : 'Add to favorites'}" aria-label="Toggle favorite">
                    <i class="bi ${m.favorite ? 'bi-heart-fill' : 'bi-heart'}"></i>
                </button>
            </div>
        `;
    }

    function renderGridCard(m) {
        const caption = m.fileType === 'note' ? (m.caption ? 'A saved love note' : '') : (m.caption || '');
        return `
            <div class="col-12 col-sm-6 col-lg-4 col-xl-3">
                <article class="memory-card" data-memory-id="${m.id}">
                    ${renderThumbHtml(m)}
                    <div class="memory-body">
                        <div class="memory-meta-row">
                            <span class="category-badge">${escapeHtml(m.category || 'Special')}</span>
                            <span class="memory-date">${formatNiceDate(m.date)}</span>
                        </div>
                        <h3 class="memory-title">${escapeHtml(m.title)}</h3>
                        ${caption ? `<p class="memory-caption">${escapeHtml(caption)}</p>` : ''}
                        ${m.location ? `<div class="card-location"><i class="bi bi-geo-alt-fill"></i><span>${escapeHtml(m.location)}</span></div>` : ''}
                    </div>
                </article>
            </div>
        `;
    }

    function renderTimelineItem(m) {
        return `
            <div class="timeline-item">
                <span class="timeline-dot"></span>
                <article class="timeline-card" data-memory-id="${m.id}">
                    <div class="d-flex flex-column flex-sm-row gap-3 align-items-sm-center">
                        <div class="timeline-media">${renderThumbHtml(m)}</div>
                        <div class="flex-grow-1 min-w-0">
                            <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
                                <span class="category-badge">${escapeHtml(m.category || 'Special')}</span>
                                <span class="memory-date"><i class="bi bi-calendar3 me-1"></i>${formatNiceDate(m.date)}</span>
                            </div>
                            <h3 class="memory-title mb-2">${escapeHtml(m.title)}</h3>
                            <p class="memory-caption mb-0">${escapeHtml(m.caption || (m.fileName ? `Saved file: ${m.fileName}` : ''))}</p>
                            ${m.location ? `<div class="card-location"><i class="bi bi-geo-alt-fill"></i><span>${escapeHtml(m.location)}</span></div>` : ''}
                        </div>
                    </div>
                </article>
            </div>
        `;
    }

    function bindCardEvents(container) {
        container.querySelectorAll('[data-memory-id]').forEach(card => {
            card.addEventListener('click', (e) => {
                const favBtn = e.target.closest('[data-fav-id]');
                if (favBtn) {
                    e.stopPropagation();
                    toggleFavorite(favBtn.dataset.favId);
                    return;
                }
                openViewer(card.dataset.memoryId);
            });
        });
    }

    /* ==================== Upload & Edit ==================== */
    function openCreateModal(mode = 'file') {
        resetUploadForm();
        els.uploadModalLabel.textContent = mode === 'note' ? 'Write a Love Note' : 'Add a New Memory';
        els.saveMemoryBtn.innerHTML = '<i class="bi bi-heart-fill me-2"></i>Save Memory';
        els.memoryDate.value = getTodayISO();
        setUploadMode(mode);
        if (mode === 'note') els.memoryCategory.value = 'Love Note';
        uploadModal.show();
    }

    function openEditModal(id, expandMap = false) {
        const mem = state.memories.find(m => m.id === id);
        if (!mem) return;

        resetUploadForm();
        state.editingId = id;
        els.editMemoryId.value = id;
        els.uploadModalLabel.textContent = 'Edit Memory';
        els.saveMemoryBtn.innerHTML = '<i class="bi bi-check2 me-2"></i>Save Changes';
        els.modeTabsWrap.classList.add('d-none');
        els.fileDropSection.classList.add('d-none');

        els.memoryTitle.value = mem.title || '';
        els.memoryDate.value = mem.date || getTodayISO();
        els.memoryLocation.value = mem.location || '';
        state.initialEditLocation = mem.location || '';
        state.pinTouched = false;
        els.memoryCategory.value = mem.category || 'Special';
        els.memoryFavorite.checked = Boolean(mem.favorite);
        els.memoryCaption.value = mem.caption || '';
        els.captionLabel.textContent = mem.fileType === 'note' ? 'Your Note' : 'Story or Caption';
        els.titleHint.textContent = 'Update the title or story for this memory.';

        if (hasCoords(mem.lat, mem.lng)) setPickerCoords(mem.lat, mem.lng);

        if (expandMap) {
            els.pickerMapWrapper.classList.remove('d-none');
            ensurePickerMap();
            setTimeout(() => {
                state.pickerMap?.invalidateSize();
                if (hasCoords(mem.lat, mem.lng)) setPickerMarker(mem.lat, mem.lng, true);
            }, 220);
        }

        uploadModal.show();
    }

    function setUploadMode(mode) {
        state.uploadMode = mode;
        const isFile = mode === 'file';
        els.modeFileTab.classList.toggle('active', isFile);
        els.modeNoteTab.classList.toggle('active', !isFile);
        els.fileDropSection.classList.toggle('d-none', !isFile);
        els.captionLabel.textContent = isFile ? 'Story or Caption' : 'Your Love Note';
        els.memoryCaption.placeholder = isFile
            ? 'Write what made this moment special...'
            : 'Dear love, I just wanted to remember today because...';
        els.titleHint.textContent = isFile
            ? "Optional for uploads — we'll use the file name if left blank."
            : 'Give your love note a title.';
    }

    function addSelectedFiles(files) {
        if (!files.length) return;
        state.selectedFiles.push(...files);
        renderFilePreviews();
    }

    function renderFilePreviews() {
        revokeUrlList('previewUrls');
        if (!state.selectedFiles.length) {
            els.filePreviewList.classList.add('d-none');
            els.filePreviewList.innerHTML = '';
            return;
        }

        els.filePreviewList.classList.remove('d-none');
        els.filePreviewList.innerHTML = state.selectedFiles.map((file, idx) => {
            const type = detectFileType(file.type, file.name);
            let content = '';
            if (type === 'photo') {
                content = `<img src="${trackUrl('previewUrls', file)}" alt="${escapeHtml(file.name)}">`;
            } else if (type === 'video') {
                content = `<video src="${trackUrl('previewUrls', file)}#t=0.2" muted playsinline></video>`;
            } else {
                const icon = type === 'audio' ? 'bi-music-note-beamed' : 'bi-file-earmark';
                content = `<div class="file-preview-fallback"><i class="bi ${icon} fs-4 text-accent mb-1"></i><span class="text-truncate w-100">${escapeHtml(file.name)}</span></div>`;
            }
            return `
                <div class="file-preview-item">
                    ${content}
                    <button type="button" class="file-preview-remove" data-remove-idx="${idx}" aria-label="Remove file">
                        <i class="bi bi-x"></i>
                    </button>
                </div>
            `;
        }).join('');

        els.filePreviewList.querySelectorAll('[data-remove-idx]').forEach(btn => {
            btn.addEventListener('click', () => {
                state.selectedFiles.splice(Number(btn.dataset.removeIdx), 1);
                renderFilePreviews();
            });
        });
    }

    function resetUploadForm() {
        els.memoryForm.reset();
        els.editMemoryId.value = '';
        state.editingId = null;
        state.selectedFiles = [];
        state.pinTouched = false;
        state.initialEditLocation = '';
        revokeUrlList('previewUrls');
        els.filePreviewList.innerHTML = '';
        els.filePreviewList.classList.add('d-none');
        els.modeTabsWrap.classList.remove('d-none');
        els.pickerMapWrapper.classList.add('d-none');
        hideLocationSuggestions(true);
        setPickerCoords(null, null);
        els.saveMemoryBtn.disabled = false;
    }

    async function handleSaveMemory(e) {
        e.preventDefault();

        const titleInput = capitalizeFirst(els.memoryTitle.value.trim());
        const date = els.memoryDate.value || getTodayISO();
        const location = capitalizeFirst(els.memoryLocation.value.trim());
        const category = els.memoryCategory.value || 'Special';
        const favorite = els.memoryFavorite.checked;
        const caption = capitalizeFirst(els.memoryCaption.value.trim());

        let lat = hasCoords(state.pickerLat, state.pickerLng) ? Number(state.pickerLat) : null;
        let lng = hasCoords(state.pickerLat, state.pickerLng) ? Number(state.pickerLng) : null;

        els.saveMemoryBtn.disabled = true;

        const locationChanged = state.editingId && location.toLowerCase() !== state.initialEditLocation.trim().toLowerCase();
        if (location && (!hasCoords(lat, lng) || (locationChanged && !state.pinTouched))) {
            const coords = await geocodePlace(location);
            if (coords) {
                lat = coords.lat;
                lng = coords.lng;
            } else if (locationChanged && !state.pinTouched) {
                lat = null;
                lng = null;
            }
        }

        if (state.editingId) {
            const existing = state.memories.find(m => m.id === state.editingId);
            if (!existing) {
                els.saveMemoryBtn.disabled = false;
                return;
            }
            Object.assign(existing, {
                title: titleInput || existing.title,
                date,
                location,
                lat: location ? lat : (hasCoords(lat, lng) ? lat : null),
                lng: location ? lng : (hasCoords(lat, lng) ? lng : null),
                category,
                favorite,
                caption
            });

            try {
                await idbPut(STORE_MEMORIES, existing);
                await loadMemories();
                applyFiltersAndRender();
                uploadModal.hide();
                showToast('Memory updated.', 'success');
            } catch (err) {
                console.error(err);
                showToast('Could not update memory.', 'danger');
                els.saveMemoryBtn.disabled = false;
            }
            return;
        }

        try {
            if (state.uploadMode === 'note') {
                if (!caption && !titleInput) {
                    showToast('Please write a message or title for your note.', 'warning');
                    els.saveMemoryBtn.disabled = false;
                    return;
                }
                await idbPut(STORE_MEMORIES, {
                    id: createId(),
                    title: titleInput || 'A Love Note',
                    caption: caption || titleInput,
                    date, location, lat, lng, category,
                    fileType: 'note',
                    mimeType: 'text/plain',
                    fileName: '',
                    fileSize: caption.length,
                    blob: null,
                    favorite,
                    createdAt: Date.now()
                });
                showToast('Love note saved!', 'success');
            } else {
                if (!state.selectedFiles.length) {
                    showToast('Please choose at least one file (or switch to Love Note).', 'warning');
                    els.saveMemoryBtn.disabled = false;
                    return;
                }
                const multi = state.selectedFiles.length > 1;
                for (let i = 0; i < state.selectedFiles.length; i++) {
                    const file = state.selectedFiles[i];
                    const fallbackTitle = capitalizeFirst(stripExtension(file.name)) || 'Untitled Memory';
                    await idbPut(STORE_MEMORIES, {
                        id: createId(),
                        title: titleInput ? (multi ? `${titleInput} (${i + 1})` : titleInput) : fallbackTitle,
                        caption, date, location, lat, lng, category,
                        fileType: detectFileType(file.type, file.name),
                        mimeType: file.type || 'application/octet-stream',
                        fileName: file.name,
                        fileSize: file.size,
                        blob: file,
                        favorite,
                        createdAt: Date.now() + i
                    });
                }
                showToast(multi ? `${state.selectedFiles.length} memories saved!` : 'Memory saved!', 'success');
            }

            await loadMemories();
            applyFiltersAndRender();
            uploadModal.hide();
        } catch (err) {
            console.error(err);
            showToast('Failed to save memory. Storage may be full.', 'danger');
            els.saveMemoryBtn.disabled = false;
        }
    }

    async function toggleFavorite(id) {
        const mem = state.memories.find(m => m.id === id);
        if (!mem) return;
        mem.favorite = !mem.favorite;
        try {
            await idbPut(STORE_MEMORIES, mem);
            applyFiltersAndRender();
            if (state.viewingId === id) updateViewerFavButton(mem.favorite);
        } catch (err) {
            console.error(err);
        }
    }

    /* ==================== Viewer Lightbox ==================== */
    function openViewer(id) {
        const mem = state.memories.find(m => m.id === id);
        if (!mem) return;
        state.viewingId = id;
        renderViewerContent(mem);
        viewerModal.show();
    }

    function renderViewerContent(mem) {
        revokeSingleUrl('viewerUrl');

        els.viewerCategory.textContent = mem.category || 'Special';
        els.viewerTitle.textContent = mem.title || 'Untitled Memory';
        els.viewerDate.textContent = formatNiceDate(mem.date);
        els.viewerCaption.textContent = mem.caption || (mem.fileType === 'note' ? '' : 'No story added yet.');

        if (mem.location || hasCoords(mem.lat, mem.lng)) {
            const label = mem.location || `${Number(mem.lat).toFixed(4)}, ${Number(mem.lng).toFixed(4)}`;
            const hint = hasCoords(mem.lat, mem.lng) ? '' : ' · Tap to pin';
            els.viewerLocationBtn.innerHTML = `<i class="bi bi-geo-alt-fill"></i><span>${escapeHtml(label)}${hint}</span>`;
            els.viewerLocationBtn.classList.remove('d-none');
        } else {
            els.viewerLocationBtn.classList.add('d-none');
        }

        const metaParts = [];
        if (mem.fileName) metaParts.push(`<i class="bi bi-file-earmark me-1"></i>${escapeHtml(mem.fileName)}`);
        if (mem.fileSize && mem.fileType !== 'note') metaParts.push(formatBytes(mem.fileSize));
        els.viewerMeta.innerHTML = metaParts.join(' · ');

        updateViewerFavButton(mem.favorite);
        els.viewerDownloadBtn.classList.toggle('d-none', mem.fileType === 'note' && !mem.blob);

        const showNav = state.filtered.length > 1 && state.filtered.some(m => m.id === mem.id);
        els.viewerPrevBtn.classList.toggle('d-none', !showNav);
        els.viewerNextBtn.classList.toggle('d-none', !showNav);

        if (mem.fileType === 'photo' && mem.blob) {
            state.viewerUrl = URL.createObjectURL(mem.blob);
            els.viewerMediaContainer.innerHTML = `<img src="${state.viewerUrl}" alt="${escapeHtml(mem.title)}">`;
        } else if (mem.fileType === 'video' && mem.blob) {
            state.viewerUrl = URL.createObjectURL(mem.blob);
            els.viewerMediaContainer.innerHTML = `<video src="${state.viewerUrl}" controls autoplay playsinline></video>`;
        } else if (mem.fileType === 'audio' && mem.blob) {
            state.viewerUrl = URL.createObjectURL(mem.blob);
            els.viewerMediaContainer.innerHTML = `
                <div class="viewer-audio-card">
                    <i class="bi bi-music-note-beamed display-4 mb-3 d-block"></i>
                    <h5 class="mb-1 text-white">${escapeHtml(mem.title)}</h5>
                    <p class="small opacity-75 mb-4">${escapeHtml(mem.fileName || 'Audio Memory')}</p>
                    <audio src="${state.viewerUrl}" controls class="w-100"></audio>
                </div>
            `;
        } else if (mem.fileType === 'note') {
            els.viewerMediaContainer.innerHTML = `
                <div class="viewer-note-sheet">
                    <i class="bi bi-heart-fill text-accent fs-3 mb-3 d-block"></i>
                    <div class="viewer-note-text">${escapeHtml(mem.caption || mem.title)}</div>
                    <div class="mt-4 small text-muted">${formatNiceDate(mem.date)}</div>
                </div>
            `;
        } else if (mem.mimeType === 'application/pdf' && mem.blob) {
            state.viewerUrl = URL.createObjectURL(mem.blob);
            els.viewerMediaContainer.innerHTML = `<iframe src="${state.viewerUrl}" title="${escapeHtml(mem.title)}"></iframe>`;
        } else {
            els.viewerMediaContainer.innerHTML = `
                <div class="viewer-file-card">
                    <i class="bi bi-file-earmark-heart display-4 text-accent mb-3 d-block"></i>
                    <h5 class="mb-1">${escapeHtml(mem.fileName || mem.title)}</h5>
                    <p class="small text-muted mb-3">${formatBytes(mem.fileSize)}</p>
                    <button type="button" class="btn btn-love" id="inlineDownloadBtn">
                        <i class="bi bi-download me-2"></i>Download File
                    </button>
                </div>
            `;
            document.getElementById('inlineDownloadBtn')?.addEventListener('click', downloadViewingMemory);
        }
    }

    function updateViewerFavButton(isFav) {
        els.viewerFavBtn.classList.toggle('is-favorite', Boolean(isFav));
        els.viewerFavBtn.innerHTML = `<i class="bi ${isFav ? 'bi-heart-fill' : 'bi-heart'}"></i>`;
    }

    function navigateViewer(direction) {
        if (!state.viewingId || state.filtered.length < 2) return;
        const idx = state.filtered.findIndex(m => m.id === state.viewingId);
        if (idx === -1) return;
        const next = state.filtered[(idx + direction + state.filtered.length) % state.filtered.length];
        state.viewingId = next.id;
        renderViewerContent(next);
    }

    function downloadViewingMemory() {
        const mem = state.memories.find(m => m.id === state.viewingId);
        if (!mem?.blob) return;
        const url = URL.createObjectURL(mem.blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = mem.fileName || mem.title || 'memory';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function confirmDeleteMemory() {
        if (!state.deletingId) return;
        const id = state.deletingId;
        state.deletingId = null;

        try {
            await idbDelete(STORE_MEMORIES, id);
            deleteModal.hide();
            if (state.viewingId === id) viewerModal.hide();
            await loadMemories();
            applyFiltersAndRender();
            showToast('Memory removed.', 'success');
        } catch (err) {
            console.error(err);
            showToast('Could not delete memory.', 'danger');
        }
    }

    /* ==================== Settings & Backup ==================== */
    async function openSettingsModal() {
        els.settingPartnerA.value = state.settings.partnerA || '';
        els.settingPartnerB.value = state.settings.partnerB || '';
        els.settingStartDate.value = state.settings.startDate || '';
        els.settingMessage.value = state.settings.message || '';
        await updateStorageInfo();
        settingsModal.show();
    }

    async function handleSaveSettings(e) {
        e.preventDefault();
        state.settings = {
            key: 'profile',
            partnerA: capitalizeFirst(els.settingPartnerA.value.trim()) || 'Me',
            partnerB: capitalizeFirst(els.settingPartnerB.value.trim()) || 'My Love',
            startDate: els.settingStartDate.value,
            message: capitalizeFirst(els.settingMessage.value.trim()) || DEFAULT_SETTINGS.message
        };

        try {
            await idbPut(STORE_SETTINGS, state.settings);
            renderHero();
            settingsModal.hide();
            showToast('Saved your settings!', 'success');
        } catch (err) {
            console.error(err);
            showToast('Could not save settings.', 'danger');
        }
    }

    async function updateStorageInfo() {
        if (navigator.storage?.estimate) {
            try {
                const { usage = 0, quota = 0 } = await navigator.storage.estimate();
                const pct = quota > 0 ? Math.min(100, (usage / quota) * 100) : 0;
                els.storageText.textContent = `${formatBytes(usage)} used of ${formatBytes(quota)}`;
                els.storageBar.style.width = `${Math.max(pct, usage > 0 ? 2 : 0).toFixed(1)}%`;
                return;
            } catch (_) { /* fallback below */ }
        }
        els.storageText.textContent = `${state.memories.length} memories stored locally`;
        els.storageBar.style.width = '10%';
    }

    async function exportBackup() {
        try {
            let skipped = 0;
            const memories = [];

            for (const m of state.memories) {
                let dataUrl = null;
                if (m.blob) {
                    if (m.blob.size <= MAX_EXPORT_BYTES) dataUrl = await blobToDataUrl(m.blob);
                    else skipped++;
                }
                memories.push({
                    id: m.id,
                    title: m.title,
                    caption: m.caption,
                    date: m.date,
                    location: m.location || '',
                    lat: hasCoords(m.lat, m.lng) ? Number(m.lat) : null,
                    lng: hasCoords(m.lat, m.lng) ? Number(m.lng) : null,
                    category: m.category,
                    fileType: m.fileType,
                    mimeType: m.mimeType,
                    fileName: m.fileName,
                    fileSize: m.fileSize,
                    favorite: m.favorite,
                    createdAt: m.createdAt,
                    dataUrl
                });
            }

            const blob = new Blob([JSON.stringify({
                version: 1,
                exportedAt: new Date().toISOString(),
                settings: state.settings,
                memories
            })], { type: 'application/json' });

            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `our-memories-backup-${getTodayISO()}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);

            showToast(
                skipped > 0 ? `Backup exported (${skipped} large file(s) over 25 MB skipped).` : 'Backup exported successfully!',
                skipped > 0 ? 'warning' : 'success'
            );
        } catch (err) {
            console.error(err);
            showToast('Export failed.', 'danger');
        }
    }

    async function importBackup(e) {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;

        try {
            const data = JSON.parse(await file.text());
            if (!data || !Array.isArray(data.memories)) throw new Error('Invalid backup format');

            if (data.settings) {
                state.settings = { ...DEFAULT_SETTINGS, ...data.settings, key: 'profile' };
                await idbPut(STORE_SETTINGS, state.settings);
                renderHero();
            }

            for (const item of data.memories) {
                const blob = item.dataUrl ? await (await fetch(item.dataUrl)).blob() : null;
                await idbPut(STORE_MEMORIES, {
                    id: item.id || createId(),
                    title: item.title || 'Untitled Memory',
                    caption: item.caption || '',
                    date: item.date || getTodayISO(),
                    location: item.location || '',
                    lat: hasCoords(item.lat, item.lng) ? Number(item.lat) : null,
                    lng: hasCoords(item.lat, item.lng) ? Number(item.lng) : null,
                    category: item.category || 'Special',
                    fileType: item.fileType || 'note',
                    mimeType: item.mimeType || '',
                    fileName: item.fileName || '',
                    fileSize: item.fileSize || (blob ? blob.size : 0),
                    blob,
                    favorite: Boolean(item.favorite),
                    createdAt: item.createdAt || Date.now()
                });
            }

            await loadMemories();
            applyFiltersAndRender();
            await updateStorageInfo();
            showToast(`Imported ${data.memories.length} memories!`, 'success');
        } catch (err) {
            console.error(err);
            showToast('Could not import backup file.', 'danger');
        }
    }

    /* ==================== Map & Location Autocomplete ==================== */
    function isMapInteractiveTarget(target) {
        return Boolean(target.closest('.leaflet-control, .leaflet-popup, .love-map-pin, button'));
    }

    function hasCoords(lat, lng) {
        return lat !== null && lat !== undefined && lat !== '' &&
               lng !== null && lng !== undefined && lng !== '' &&
               Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
    }

    function createHeartIcon() {
        return L.divIcon({
            className: 'love-pin-wrapper',
            html: '<div class="love-map-pin"><i class="bi bi-heart-fill"></i></div>',
            iconSize: [34, 42],
            iconAnchor: [17, 40],
            popupAnchor: [0, -38]
        });
    }

    function addBaseTileLayer(map, includeLayerControl = false) {
        const streetLayer = L.tileLayer(
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
            { attribution: 'Tiles &copy; Esri', maxZoom: 19 }
        ).addTo(map);

        if (includeLayerControl) {
            const satelliteLayer = L.tileLayer(
                'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
                { attribution: 'Tiles &copy; Esri', maxZoom: 19 }
            );
            L.control.layers({ Street: streetLayer, Satellite: satelliteLayer }, null, { position: 'topright' }).addTo(map);
        }
    }

    function ensureMemoriesMap() {
        if (typeof L === 'undefined') {
            els.mapSummaryText.textContent = 'Map library could not load. Please check your internet connection.';
            return false;
        }
        if (!state.memoriesMap) {
            state.memoriesMap = L.map(els.memoriesMap, {
                scrollWheelZoom: false,
                dragging: false,
                touchZoom: false,
                doubleClickZoom: false
            }).setView(DEFAULT_CENTER, 5);
            addBaseTileLayer(state.memoriesMap, true);
            state.mapMarkersLayer = L.layerGroup().addTo(state.memoriesMap);
            setMapUnlocked(false);
        }
        return true;
    }

    function setMapUnlocked(unlocked) {
        state.mapUnlocked = Boolean(unlocked);
        els.memoriesMap.classList.toggle('is-locked', !state.mapUnlocked);
        els.mapLockToggleBtn.classList.toggle('is-unlocked', state.mapUnlocked);
        els.mapLockToggleBtn.setAttribute('aria-pressed', String(state.mapUnlocked));

        els.mapLockToggleBtn.innerHTML = state.mapUnlocked
            ? '<i class="bi bi-unlock-fill"></i><span>Map unlocked · Tap to lock</span>'
            : '<i class="bi bi-lock-fill"></i><span>Double-tap map to scroll &amp; zoom</span>';

        if (!state.memoriesMap) return;
        const method = state.mapUnlocked ? 'enable' : 'disable';
        state.memoriesMap.scrollWheelZoom[method]();
        state.memoriesMap.dragging[method]();
        state.memoriesMap.touchZoom[method]();
        state.memoriesMap.doubleClickZoom[method]();
    }

    function renderMemoriesMap() {
        if (!ensureMemoriesMap()) return;

        revokeUrlList('mapPopupUrls');
        state.mapMarkersLayer.clearLayers();
        state.mapMarkerById.clear();

        const pinned = state.filtered.filter(m => hasCoords(m.lat, m.lng));
        const unpinned = state.filtered.filter(m => !hasCoords(m.lat, m.lng) && m.location);

        els.mapSummaryText.textContent = pinned.length
            ? `${pinned.length} pinned ${pinned.length === 1 ? 'place' : 'places'} in your story`
            : 'No pinned places yet. Add a location when uploading or editing a memory.';

        pinned.forEach(m => {
            const marker = L.marker([Number(m.lat), Number(m.lng)], { icon: createHeartIcon() });
            const thumbHtml = (m.fileType === 'photo' && m.blob)
                ? `<img src="${trackUrl('mapPopupUrls', m.blob)}" alt="${escapeHtml(m.title)}" class="love-popup-thumb">`
                : `<div class="love-popup-placeholder"><i class="bi ${(TYPE_META[m.fileType] || TYPE_META.file).icon}"></i></div>`;

            marker.bindPopup(`
                <div class="love-popup-card">
                    ${thumbHtml}
                    <div class="love-popup-body">
                        <div class="love-popup-title">${escapeHtml(m.title)}</div>
                        <div class="love-popup-meta">
                            ${m.location ? `<i class="bi bi-geo-alt-fill text-accent me-1"></i>${escapeHtml(m.location)} · ` : ''}
                            ${formatNiceDate(m.date)}
                        </div>
                        <button type="button" class="btn btn-love btn-sm w-100" data-popup-view="${m.id}">View Memory</button>
                    </div>
                </div>
            `, { maxWidth: 230, minWidth: 220 });

            marker.on('popupopen', (ev) => {
                const btn = ev.popup.getElement()?.querySelector(`[data-popup-view="${m.id}"]`);
                if (btn) btn.onclick = () => openViewer(m.id);
            });

            marker.addTo(state.mapMarkersLayer);
            state.mapMarkerById.set(m.id, marker);
        });

        if (unpinned.length) {
            els.unpinnedLocations.classList.remove('d-none');
            els.unpinnedLocations.innerHTML = `
                <div class="small fw-semibold mb-2">
                    <i class="bi bi-pin-map text-accent me-1"></i>Locations waiting for a map pin
                </div>
                <div class="d-flex flex-wrap gap-2">
                    ${unpinned.map(m => `
                        <button type="button" class="unpinned-chip" data-pin-edit="${m.id}">
                            <i class="bi bi-geo-alt text-accent"></i>
                            <span>${escapeHtml(m.location)} (${escapeHtml(m.title)})</span>
                            <span class="text-accent fw-semibold">Pin</span>
                        </button>
                    `).join('')}
                </div>
            `;
            els.unpinnedLocations.querySelectorAll('[data-pin-edit]').forEach(btn =>
                btn.addEventListener('click', () => openEditModal(btn.dataset.pinEdit, true))
            );
        } else {
            els.unpinnedLocations.classList.add('d-none');
            els.unpinnedLocations.innerHTML = '';
        }

        setTimeout(() => {
            state.memoriesMap.invalidateSize();
            if (state.pendingFocusId && state.mapMarkerById.has(state.pendingFocusId)) {
                const marker = state.mapMarkerById.get(state.pendingFocusId);
                state.pendingFocusId = null;
                state.memoriesMap.setView(marker.getLatLng(), 13, { animate: true });
                marker.openPopup();
            } else {
                fitAllMapPins();
            }
        }, 120);
    }

    function fitAllMapPins() {
        if (!state.memoriesMap || !state.mapMarkerById.size) return;
        const markers = Array.from(state.mapMarkerById.values());
        if (markers.length === 1) {
            state.memoriesMap.setView(markers[0].getLatLng(), 12, { animate: true });
        } else {
            state.memoriesMap.fitBounds(L.featureGroup(markers).getBounds().pad(0.2), { maxZoom: 14 });
        }
    }

    function ensurePickerMap() {
        if (typeof L === 'undefined') {
            els.pinStatus.textContent = 'Map could not load. Check your internet connection.';
            return false;
        }
        if (!state.pickerMap) {
            state.pickerMap = L.map(els.pickerMap, { scrollWheelZoom: false }).setView(DEFAULT_CENTER, 5);
            addBaseTileLayer(state.pickerMap);
            state.pickerMap.on('click', async (e) => {
                const { lat, lng } = e.latlng;
                state.pinTouched = true;
                setPickerCoords(lat, lng, true);
                if (!els.memoryLocation.value.trim()) {
                    const place = await reverseGeocode(lat, lng);
                    if (place && !els.memoryLocation.value.trim()) {
                        els.memoryLocation.value = capitalizeFirst(place);
                    }
                }
            });
        }
        return true;
    }

    function setPickerMarker(lat, lng, recenter = false) {
        if (!ensurePickerMap()) return;
        if (state.pickerMarker) {
            state.pickerMarker.setLatLng([lat, lng]);
        } else {
            state.pickerMarker = L.marker([lat, lng], { icon: createHeartIcon(), draggable: true }).addTo(state.pickerMap);
            state.pickerMarker.on('dragend', () => {
                const pos = state.pickerMarker.getLatLng();
                state.pinTouched = true;
                setPickerCoords(pos.lat, pos.lng, false);
            });
        }
        if (recenter) state.pickerMap.setView([lat, lng], Math.max(state.pickerMap.getZoom(), 12));
    }

    function setPickerCoords(lat, lng, drawMarker = true) {
        if (!hasCoords(lat, lng)) {
            state.pickerLat = null;
            state.pickerLng = null;
            if (state.pickerMarker && state.pickerMap) {
                state.pickerMap.removeLayer(state.pickerMarker);
                state.pickerMarker = null;
            }
            els.pinStatus.textContent = 'Type a place and pick a suggestion, or click Pin to drop a heart on the map.';
            els.clearPinBtn.classList.add('d-none');
            return;
        }
        state.pickerLat = Number(lat);
        state.pickerLng = Number(lng);
        els.pinStatus.innerHTML = `<i class="bi bi-check-circle-fill text-accent me-1"></i>Pinned at ${state.pickerLat.toFixed(4)}, ${state.pickerLng.toFixed(4)}`;
        els.clearPinBtn.classList.remove('d-none');
        if (drawMarker && state.pickerMap) setPickerMarker(state.pickerLat, state.pickerLng, false);
    }

    function focusPickerAt(lat, lng) {
        els.pickerMapWrapper.classList.remove('d-none');
        ensurePickerMap();
        state.pinTouched = true;
        setPickerCoords(lat, lng, false);
        setTimeout(() => {
            state.pickerMap?.invalidateSize();
            setPickerMarker(lat, lng, true);
        }, 120);
    }

    function handleLocationInput(e) {
        if (e.isComposing) return;
        const query = els.memoryLocation.value.trim();

        clearTimeout(state.suggestTimer);
        state.suggestController?.abort();
        state.suggestController = null;

        if (query.length < 2) {
            hideLocationSuggestions(true);
            return;
        }

        showLocationStatus('Searching places...', true);
        state.suggestTimer = setTimeout(() => fetchLocationSuggestions(query), 300);
    }

    function handleLocationKeydown(e) {
        const isOpen = !els.locationSuggestions.classList.contains('d-none');
        if (!isOpen || !state.suggestions.length) {
            if (e.key === 'Escape') hideLocationSuggestions();
            return;
        }

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            state.activeSuggestionIdx = (state.activeSuggestionIdx + 1) % state.suggestions.length;
            highlightActiveSuggestion();
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            state.activeSuggestionIdx = state.activeSuggestionIdx <= 0
                ? state.suggestions.length - 1
                : state.activeSuggestionIdx - 1;
            highlightActiveSuggestion();
        } else if (e.key === 'Enter' && state.activeSuggestionIdx >= 0) {
            e.preventDefault();
            selectLocationSuggestion(state.suggestions[state.activeSuggestionIdx]);
        } else if (e.key === 'Escape') {
            hideLocationSuggestions();
        }
    }

    async function fetchLocationSuggestions(query) {
        const controller = new AbortController();
        state.suggestController = controller;

        try {
            const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&accept-language=en&limit=6&q=${encodeURIComponent(query)}`;
            const res = await fetch(url, { signal: controller.signal });
            if (!res.ok) throw new Error('Search failed');
            const rows = await res.json();
            if (state.suggestController !== controller) return;

            state.suggestions = Array.isArray(rows) ? rows : [];
            state.activeSuggestionIdx = -1;

            if (!state.suggestions.length) {
                showLocationStatus('No matching places found — you can still tap Pin to drop a heart manually.', false);
                return;
            }

            els.locationSuggestions.innerHTML = state.suggestions.map((row, idx) => {
                const { main, sub } = formatSuggestionLabel(row);
                return `
                    <button type="button" class="location-suggestion-item" role="option" data-suggestion-idx="${idx}">
                        <i class="bi bi-geo-alt-fill location-suggestion-icon"></i>
                        <div class="min-w-0">
                            <div class="location-suggestion-main text-truncate">${escapeHtml(main)}</div>
                            ${sub ? `<div class="location-suggestion-sub text-truncate">${escapeHtml(sub)}</div>` : ''}
                        </div>
                    </button>
                `;
            }).join('');

            els.locationSuggestions.classList.remove('d-none');
            els.memoryLocation.setAttribute('aria-expanded', 'true');
            els.locationSuggestions.querySelectorAll('[data-suggestion-idx]').forEach(btn =>
                btn.addEventListener('click', () => {
                    const item = state.suggestions[Number(btn.dataset.suggestionIdx)];
                    if (item) selectLocationSuggestion(item);
                })
            );
        } catch (err) {
            if (err.name === 'AbortError') return;
            showLocationStatus('Could not load suggestions right now. Check your connection or tap Pin.', false);
        } finally {
            if (state.suggestController === controller) state.suggestController = null;
        }
    }

    function formatSuggestionLabel(row) {
        const parts = (row.display_name || '').split(',').map(s => s.trim()).filter(Boolean);
        const main = capitalizeFirst(row.name || parts[0] || 'Unknown place');
        const sub = parts.slice(parts[0]?.toLowerCase() === main.toLowerCase() ? 1 : 0, 5).join(', ');
        return { main, sub };
    }

    function highlightActiveSuggestion() {
        els.locationSuggestions.querySelectorAll('.location-suggestion-item').forEach((el, i) => {
            const active = i === state.activeSuggestionIdx;
            el.classList.toggle('active', active);
            if (active) el.scrollIntoView({ block: 'nearest' });
        });
    }

    function selectLocationSuggestion(row) {
        const { main, sub } = formatSuggestionLabel(row);
        const city = row.address?.city || row.address?.town || row.address?.village || row.address?.state || '';
        const label = city && !main.toLowerCase().includes(city.toLowerCase()) ? `${main}, ${city}` : (main || sub);

        els.memoryLocation.value = capitalizeFirst(label);
        hideLocationSuggestions(true);

        const lat = Number(row.lat);
        const lng = Number(row.lon);
        if (hasCoords(lat, lng)) focusPickerAt(lat, lng);
    }

    function showLocationStatus(text, loading) {
        els.locationSuggestions.innerHTML = `
            <div class="location-suggestion-status">
                ${loading
                    ? '<span class="spinner-border spinner-border-sm text-accent" role="status" aria-hidden="true"></span>'
                    : '<i class="bi bi-info-circle text-accent"></i>'}
                <span>${escapeHtml(text)}</span>
            </div>
        `;
        els.locationSuggestions.classList.remove('d-none');
        els.memoryLocation.setAttribute('aria-expanded', 'true');
    }

    function hideLocationSuggestions(clearList = false) {
        clearTimeout(state.suggestTimer);
        state.suggestController?.abort();
        state.suggestController = null;
        els.locationSuggestions.classList.add('d-none');
        els.memoryLocation.setAttribute('aria-expanded', 'false');
        state.activeSuggestionIdx = -1;
        if (clearList) {
            state.suggestions = [];
            els.locationSuggestions.innerHTML = '';
        }
    }

    async function handleFindLocation() {
        hideLocationSuggestions(true);
        const query = els.memoryLocation.value.trim();
        if (!query) {
            showToast('Type a place name first (for example: Boracay Beach).', 'warning');
            els.memoryLocation.focus();
            return;
        }

        els.findLocationBtn.disabled = true;
        els.pinStatus.textContent = 'Searching for this place...';
        const coords = await geocodePlace(query);
        els.findLocationBtn.disabled = false;

        if (!coords) {
            els.pinStatus.textContent = 'Could not find that spot automatically — tap Pin to place it on the map.';
            showToast('Location not found. Try clicking Pin to place it manually.', 'warning');
            return;
        }

        focusPickerAt(coords.lat, coords.lng);
        showToast('Found it! You can drag the heart pin to adjust.', 'success');
    }

    async function geocodePlace(query) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4500);
        try {
            const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`;
            const res = await fetch(url, { signal: controller.signal });
            if (!res.ok) return null;
            const rows = await res.json();
            return Array.isArray(rows) && rows.length ? { lat: Number(rows[0].lat), lng: Number(rows[0].lon) } : null;
        } catch (_) {
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    async function reverseGeocode(lat, lng) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        try {
            const url = `https://nominatim.openstreetmap.org/reverse?format=json&zoom=14&lat=${lat}&lon=${lng}`;
            const res = await fetch(url, { signal: controller.signal });
            if (!res.ok) return '';
            const data = await res.json();
            const a = data.address || {};
            return a.attraction || a.cafe || a.restaurant || a.park || a.beach || a.city || a.town || a.village || a.suburb || data.name || '';
        } catch (_) {
            return '';
        } finally {
            clearTimeout(timer);
        }
    }

    /* ==================== Sample Memory ==================== */
    async function addSampleMemory() {
        await idbPut(STORE_MEMORIES, {
            id: createId(),
            title: 'The Start of Our Memory Book',
            caption: 'Every photo, silly video, voice message, and little thought we share belongs right here. I love making memories with you.',
            date: getTodayISO(),
            location: '',
            lat: null,
            lng: null,
            category: 'Love Note',
            fileType: 'note',
            mimeType: 'text/plain',
            fileName: '',
            fileSize: 0,
            blob: null,
            favorite: true,
            createdAt: Date.now()
        });
        await loadMemories();
        applyFiltersAndRender();
        showToast('Sample memory added! Now upload your own photos or videos.', 'success');
    }

    /* ==================== Utilities ==================== */
    function trackUrl(bucket, blob) {
        const url = URL.createObjectURL(blob);
        state[bucket].push(url);
        return url;
    }

    function revokeUrlList(bucket) {
        state[bucket].forEach(u => URL.revokeObjectURL(u));
        state[bucket] = [];
    }

    function revokeSingleUrl(key) {
        if (state[key]) {
            URL.revokeObjectURL(state[key]);
            state[key] = null;
        }
    }

    function capitalizeFirst(str = '') {
        return str ? str.replace(/^(\s*)(\p{Ll})/u, (_, sp, ch) => sp + ch.toUpperCase()) : '';
    }

    function attachAutoCapitalize(el) {
        if (!el) return;
        el.addEventListener('input', (e) => {
            if (e.isComposing) return;
            const next = capitalizeFirst(el.value);
            if (next === el.value) return;
            const { selectionStart: start, selectionEnd: end } = el;
            el.value = next;
            if (start !== null && end !== null) el.setSelectionRange(start, end);
        });
    }

    function detectFileType(mimeType = '', fileName = '') {
        const mime = mimeType.toLowerCase();
        const ext = fileName.split('.').pop()?.toLowerCase() || '';
        if (mime.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'heic'].includes(ext)) return 'photo';
        if (mime.startsWith('video/') || ['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v'].includes(ext)) return 'video';
        if (mime.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'].includes(ext)) return 'audio';
        return 'file';
    }

    function createId() {
        return crypto.randomUUID ? crypto.randomUUID() : `mem-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    }

    function getTodayISO() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function parseLocalDate(iso) {
        const [y, m, d] = iso.split('-').map(Number);
        return new Date(y, (m || 1) - 1, d || 1);
    }

    function formatNiceDate(iso) {
        if (!iso) return '';
        const d = parseLocalDate(iso);
        return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    }

    function formatDuration(start, end) {
        let years = end.getFullYear() - start.getFullYear();
        let months = end.getMonth() - start.getMonth();
        let days = end.getDate() - start.getDate();
        if (days < 0) {
            months -= 1;
            days += new Date(end.getFullYear(), end.getMonth(), 0).getDate();
        }
        if (months < 0) {
            years -= 1;
            months += 12;
        }
        const parts = [];
        if (years > 0) parts.push(`${years}y`);
        if (months > 0) parts.push(`${months}m`);
        parts.push(`${days}d`);
        return parts.join(' ');
    }

    function formatBytes(bytes = 0) {
        if (!bytes) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB'];
        const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
        return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
    }

    function stripExtension(name = '') {
        return name.replace(/\.[^/.]+$/, '').replace(/[-_]+/g, ' ').trim();
    }

    function blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
    }

    function escapeHtml(str = '') {
        return String(str).replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[ch]);
    }

    function showToast(message, variant = 'success') {
        const iconMap = {
            success: 'bi-heart-fill text-accent',
            warning: 'bi-exclamation-circle-fill text-warning',
            danger: 'bi-x-circle-fill text-danger'
        };
        const toastEl = document.createElement('div');
        toastEl.className = 'toast love-toast align-items-center shadow-sm mb-2';
        toastEl.setAttribute('role', 'status');
        toastEl.setAttribute('aria-live', 'polite');
        toastEl.innerHTML = `
            <div class="d-flex">
                <div class="toast-body d-flex align-items-center gap-2">
                    <i class="bi ${iconMap[variant] || iconMap.success}"></i>
                    <span>${escapeHtml(message)}</span>
                </div>
                <button type="button" class="btn-close me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
            </div>
        `;
        els.toastContainer.appendChild(toastEl);
        const toast = new bootstrap.Toast(toastEl, { delay: 3200 });
        toast.show();
        toastEl.addEventListener('hidden.bs.toast', () => toastEl.remove());
    }
})();
