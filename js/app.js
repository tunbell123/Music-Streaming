(function () {
  const sp = window.SpotifyAPI;
  if (!sp) {
    console.error('SpotifyAPI chưa được tải.');
    return;
  }

  let currentUser = null;
  let allSongs = [];
  let topSongs = [];
  let savedSongs = [];
  let favoriteIds = new Set();
  let searchDebounce = null;
  /** Bài đang mở trong modal chi tiết (đồng bộ nút thích / phát). */
  let detailTrack = null;
  let detailContextTrackIds = null;

  const el = (id) => document.getElementById(id);

  function showGlobalError(msg) {
    const box = el('globalError');
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
      return;
    }
    box.textContent = msg;
    box.classList.remove('hidden');
  }

  function userDisplayName() {
    if (!currentUser) return '';
    return currentUser.display_name || currentUser.email || currentUser.id || 'Spotify';
  }

  function userAvatarLetter() {
    const name = userDisplayName();
    const ch = name.trim().charAt(0);
    return ch ? ch.toUpperCase() : '?';
  }

  function updateAuthUI() {
    sp.getValidAccessToken().then((token) => {
      const loggedIn = !!token;
      el('btnSpotifyLogin').classList.toggle('hidden', loggedIn);
      el('btnLogout').classList.toggle('hidden', !loggedIn);
      const label = el('userLabel');
      const avatar = el('btnUserAvatar');
      if (loggedIn && currentUser) {
        const name = userDisplayName();
        label.textContent = name;
        label.classList.add('hidden');
        avatar.textContent = userAvatarLetter();
        avatar.title = name;
        avatar.setAttribute('aria-label', `Tài khoản: ${name}`);
        avatar.classList.remove('hidden');
      } else {
        label.classList.add('hidden');
        label.textContent = '';
        avatar.textContent = '';
        avatar.removeAttribute('aria-label');
        avatar.classList.add('hidden');
      }
    });
  }

  function refreshBrowseTitle() {
    const h = el('panelBrowseTitle');
    if (!h) return;
    if (currentUser) {
      const raw = userDisplayName();
      const first = String(raw).trim().split(/\s+/)[0] || raw;
      h.textContent = first ? `Dành cho ${first}` : 'Khám phá';
    } else {
      h.textContent = 'Khám phá';
    }
  }

  async function loadCurrentUser() {
    try {
      currentUser = await sp.getMe();
    } catch {
      currentUser = null;
    }
    refreshBrowseTitle();
    updateAuthUI();
  }

  function songCard(song, opts) {
    const { showFav, isFavorite, trackIds, compact } = opts;
    const card = document.createElement('article');
    card.className = 'song-card';
    if (compact) card.classList.add('song-card--compact');
    card.dataset.songId = song.id;

    const cover = document.createElement('div');
    cover.className = 'song-cover';
    cover.style.cursor = 'pointer';
    cover.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openTrackDetailModal(song, trackIds);
    });
    if (song.coverUrl) {
      const img = document.createElement('img');
      img.src = song.coverUrl;
      img.alt = '';
      img.loading = 'lazy';
      cover.appendChild(img);
    } else {
      const ph = document.createElement('span');
      ph.className = 'placeholder';
      ph.setAttribute('aria-hidden', 'true');
      ph.textContent = '♪';
      cover.appendChild(ph);
    }

    if (showFav) {
      const fav = document.createElement('button');
      fav.type = 'button';
      fav.className = 'fav-btn';
      fav.setAttribute('aria-label', isFavorite ? 'Bỏ khỏi thư viện' : 'Lưu vào thư viện');
      fav.setAttribute('aria-pressed', isFavorite ? 'true' : 'false');
      fav.textContent = isFavorite ? '♥' : '♡';
      fav.disabled = false;
      fav.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFavorite(song.id, fav);
      });
      cover.appendChild(fav);
    }

    const btnPlay = document.createElement('button');
    btnPlay.type = 'button';
    btnPlay.className = 'play-btn-corner';
    btnPlay.setAttribute('aria-label', 'Phát trên web');
    btnPlay.textContent = '▶';
    btnPlay.addEventListener('click', async (e) => {
      e.stopPropagation();
      showGlobalError('');
      const WP = window.SpotifyWebPlayer;
      if (!WP) {
        showGlobalError('Web Playback SDK chưa tải. Kiểm tra mạng và tải lại trang.');
        return;
      }
      btnPlay.disabled = true;
      try {
        await WP.playTrack(song.id, trackIds);
      } catch (err) {
        showGlobalError(err.message || 'Không phát được.');
      } finally {
        btnPlay.disabled = false;
      }
    });
    cover.appendChild(btnPlay);

    const meta = document.createElement('div');
    meta.className = 'song-meta';
    const h3 = document.createElement('h3');
    h3.className = 'song-title';
    h3.textContent = song.title;
    const p = document.createElement('p');
    p.className = 'song-artist';
    p.textContent = song.artist || '—';
    meta.appendChild(h3);
    meta.appendChild(p);

    card.appendChild(cover);
    card.appendChild(meta);

    if (!compact && song.audioUrl) {
      const row = document.createElement('div');
      row.className = 'play-row';
      const wrap = document.createElement('div');
      wrap.className = 'preview-audio';
      const lab = document.createElement('span');
      lab.className = 'song-artist';
      lab.style.display = 'block';
      lab.style.marginBottom = '0.35rem';
      lab.textContent = 'Preview 30 giây:';
      wrap.appendChild(lab);
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'none';
      audio.src = song.audioUrl;
      wrap.appendChild(audio);
      row.appendChild(wrap);
      card.appendChild(row);
    }

    return card;
  }

  function formatDuration(ms) {
    if (ms == null || ms <= 0) return '';
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${String(sec).padStart(2, '0')}`;
  }

  function closeTrackDetailModal() {
    const m = el('trackDetailModal');
    if (m) m.classList.add('hidden');
    const grid = el('trackDetailRecs');
    if (grid) grid.innerHTML = '';
    detailTrack = null;
    detailContextTrackIds = null;
  }

  async function loadTrackRecommendations(trackId) {
    const loading = el('trackDetailRecLoading');
    const errEl = el('trackDetailRecError');
    const grid = el('trackDetailRecs');
    if (loading) loading.classList.remove('hidden');
    if (errEl) {
      errEl.classList.add('hidden');
      errEl.textContent = '';
    }
    if (grid) grid.innerHTML = '';
    try {
      const recs = await sp.getRecommendations({ seed_tracks: trackId, limit: 12 });
      const filtered = recs.filter((t) => t.id !== trackId);
      if (!filtered.length) {
        if (errEl) {
          errEl.textContent = 'Chưa có gợi ý thêm.';
          errEl.classList.remove('hidden');
        }
        return;
      }
      renderGrid(grid, filtered, true, { compact: true });
    } catch (e) {
      if (errEl) {
        errEl.textContent = e.message || 'Không tải được gợi ý.';
        errEl.classList.remove('hidden');
      }
    } finally {
      if (loading) loading.classList.add('hidden');
    }
  }

  async function openTrackDetailModal(song, trackIdsFromCard) {
    const token = await sp.getValidAccessToken();
    if (!token) {
      showGlobalError('Đăng nhập Spotify để xem chi tiết và gợi ý.');
      return;
    }
    detailContextTrackIds = trackIdsFromCard && trackIdsFromCard.length ? trackIdsFromCard : [song.id];
    let display = {
      ...song,
      albumName: song.albumName || '',
      durationMs: song.durationMs || 0,
    };
    try {
      const full = await sp.getTrack(song.id);
      if (full) display = full;
    } catch {
      /* giữ dữ liệu từ thẻ */
    }
    detailTrack = display;
    const modal = el('trackDetailModal');
    if (modal) modal.classList.remove('hidden');

    const art = el('trackDetailArt');
    const ph = el('trackDetailArtPh');
    if (display.coverUrl && art && ph) {
      art.src = display.coverUrl;
      art.hidden = false;
      ph.classList.add('hidden');
    } else if (art && ph) {
      art.hidden = true;
      ph.classList.remove('hidden');
    }
    const titleEl = el('trackDetailTitle');
    const artistEl = el('trackDetailArtist');
    if (titleEl) titleEl.textContent = display.title;
    if (artistEl) artistEl.textContent = display.artist || '—';
    const albumEl = el('trackDetailAlbum');
    if (albumEl) {
      if (display.albumName) {
        albumEl.textContent = display.albumName;
        albumEl.classList.remove('hidden');
      } else {
        albumEl.textContent = '';
        albumEl.classList.add('hidden');
      }
    }
    const durEl = el('trackDetailDuration');
    if (durEl) {
      if (display.durationMs) {
        durEl.textContent = formatDuration(display.durationMs);
        durEl.classList.remove('hidden');
      } else {
        durEl.textContent = '';
        durEl.classList.add('hidden');
      }
    }
    const favBtn = el('trackDetailFav');
    if (favBtn) {
      const isFav = favoriteIds.has(song.id);
      favBtn.setAttribute('aria-pressed', isFav ? 'true' : 'false');
      favBtn.textContent = isFav ? '♥' : '♡';
      favBtn.setAttribute('aria-label', isFav ? 'Bỏ khỏi thư viện' : 'Lưu vào thư viện');
    }

    await loadTrackRecommendations(song.id);
  }

  async function toggleFavorite(songId, btn) {
    const token = await sp.getValidAccessToken();
    if (!token) {
      showGlobalError('Đăng nhập Spotify để lưu bài hát.');
      return;
    }
    const on = btn.getAttribute('aria-pressed') === 'true';
    btn.disabled = true;
    try {
      if (on) await sp.removeTrack(songId);
      else await sp.saveTrack(songId);
      await loadSavedFromSpotify();
      render();
      if (detailTrack && detailTrack.id === songId) {
        const fb = el('trackDetailFav');
        if (fb) {
          const on = favoriteIds.has(songId);
          fb.setAttribute('aria-pressed', on ? 'true' : 'false');
          fb.textContent = on ? '♥' : '♡';
          fb.setAttribute('aria-label', on ? 'Bỏ khỏi thư viện' : 'Lưu vào thư viện');
        }
      }
    } catch (err) {
      showGlobalError(err.message || 'Không cập nhật được thư viện Spotify.');
    } finally {
      btn.disabled = false;
    }
  }

  function renderGrid(container, songs, showFav, gridOpts) {
    const compact = gridOpts && gridOpts.compact;
    container.innerHTML = '';
    const trackIds = songs.map((s) => s.id);
    for (const song of songs) {
      const isFav = favoriteIds.has(song.id);
      container.appendChild(songCard(song, { showFav, isFavorite: isFav, trackIds, compact }));
    }
  }

  function renderFavoritesSection() {
    const container = el('songListFav');
    const empty = el('emptyFav');
    sp.getValidAccessToken().then((token) => {
      if (!token) {
        empty.textContent = 'Đăng nhập Spotify để xem bài đã lưu.';
        empty.classList.remove('hidden');
        container.innerHTML = '';
        return;
      }
      empty.classList.toggle('hidden', savedSongs.length > 0);
      renderGrid(container, savedSongs, true);
    });
  }

  function renderTopSection() {
    const container = el('songListTop');
    const empty = el('emptyTop');
    empty.classList.toggle('hidden', topSongs.length > 0);
    renderGrid(container, topSongs, true);
  }

  function render() {
    const empty = el('emptyAll');
    sp.getValidAccessToken().then((token) => {
      if (!token) {
        empty.classList.remove('hidden');
        el('songListAll').innerHTML = '';
        const bh = el('browseHome');
        if (bh) bh.innerHTML = '';
        const bhHint = el('browseHomeLoginHint');
        if (bhHint) bhHint.classList.remove('hidden');
        renderFavoritesSection();
        return;
      }
      empty.classList.toggle('hidden', allSongs.length > 0);
      renderGrid(el('songListAll'), allSongs, true);
      renderFavoritesSection();
      if (topSongs.length) renderTopSection();
    });
  }

  async function loadSavedFromSpotify() {
    const token = await sp.getValidAccessToken();
    if (!token) {
      savedSongs = [];
      favoriteIds = new Set();
      return;
    }
    try {
      savedSongs = await sp.fetchAllSavedTracks();
      favoriteIds = new Set(savedSongs.map((s) => s.id));
    } catch {
      savedSongs = [];
      favoriteIds = new Set();
    }
  }

  function updateSearchResultsTitle() {
    const title = el('searchResultsTitle');
    if (!title) return;
    const q = (el('searchInput').value || '').trim();
    title.textContent = q ? `Kết quả cho «${q}»` : 'Gợi ý theo từ khóa';
    const main = el('panelAllMain');
    if (main) main.classList.toggle('search-active', q.length > 0);
  }

  async function loadHomeBrowse() {
    const root = el('browseHome');
    const hint = el('browseHomeLoginHint');
    if (!root) return;
    root.innerHTML = '';
    const token = await sp.getValidAccessToken();
    if (!token) {
      if (hint) hint.classList.remove('hidden');
      return;
    }
    if (hint) hint.classList.add('hidden');

    const WP = window.SpotifyWebPlayer;

    async function playAlbumFirst(albumId) {
      if (!WP) {
        showGlobalError('Web Playback SDK chưa tải.');
        return;
      }
      try {
        const ids = await sp.getAlbumTrackIds(albumId);
        if (!ids.length) return;
        await WP.playTrack(ids[0], ids);
        showGlobalError('');
      } catch (err) {
        showGlobalError(err.message || 'Không phát được album.');
      }
    }

    async function playPlaylistFirst(playlistId) {
      if (!WP) {
        showGlobalError('Web Playback SDK chưa tải.');
        return;
      }
      try {
        showGlobalError('');
        if (typeof WP.playPlaylistByContext === 'function') {
          await WP.playPlaylistByContext(playlistId);
          return;
        }
        const ids = await sp.getPlaylistTrackIds(playlistId);
        if (!ids.length) return;
        await WP.playTrack(ids[0], ids);
      } catch (err) {
        try {
          const ids = await sp.getPlaylistTrackIds(playlistId);
          if (ids.length) {
            await WP.playTrack(ids[0], ids);
            showGlobalError('');
            return;
          }
        } catch {
          /* bỏ qua */
        }
        showGlobalError(err.message || 'Không phát được playlist.');
      }
    }

    function makeRow(titleText) {
      const section = document.createElement('section');
      section.className = 'spotify-row';
      const head = document.createElement('div');
      head.className = 'spotify-row-head';
      const h3 = document.createElement('h3');
      h3.className = 'spotify-row-title';
      h3.textContent = titleText;
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'spotify-row-more';
      more.textContent = 'Hiện tất cả';
      more.disabled = true;
      more.title = 'Danh sách đầy đủ sẽ bổ sung sau';
      head.appendChild(h3);
      head.appendChild(more);
      const scroll = document.createElement('div');
      scroll.className = 'spotify-row-scroll';
      section.appendChild(head);
      section.appendChild(scroll);
      return { section, scroll };
    }

    function albumTile(album) {
      const art = document.createElement('article');
      art.className = 'tile-card tile-card--album';
      art.setAttribute('role', 'listitem');
      const cover = document.createElement('div');
      cover.className = 'tile-card-cover';
      if (album.coverUrl) {
        const img = document.createElement('img');
        img.src = album.coverUrl;
        img.alt = '';
        img.loading = 'lazy';
        cover.appendChild(img);
      } else {
        const ph = document.createElement('span');
        ph.className = 'tile-card-ph';
        ph.setAttribute('aria-hidden', 'true');
        ph.textContent = '♪';
        cover.appendChild(ph);
      }
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'tile-card-play';
      play.setAttribute('aria-label', `Phát album ${album.title}`);
      play.textContent = '▶';
      play.addEventListener('click', (e) => {
        e.stopPropagation();
        playAlbumFirst(album.id);
      });
      cover.appendChild(play);
      const meta = document.createElement('div');
      meta.className = 'tile-card-meta';
      const t = document.createElement('p');
      t.className = 'tile-card-title';
      t.textContent = album.title;
      const s = document.createElement('p');
      s.className = 'tile-card-sub';
      s.textContent = album.artist;
      meta.appendChild(t);
      meta.appendChild(s);
      art.appendChild(cover);
      art.appendChild(meta);
      art.addEventListener('click', () => playAlbumFirst(album.id));
      art.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          playAlbumFirst(album.id);
        }
      });
      art.tabIndex = 0;
      return art;
    }

    function playlistTile(pl) {
      const art = document.createElement('article');
      art.className = 'tile-card tile-card--playlist';
      art.setAttribute('role', 'listitem');
      const cover = document.createElement('div');
      cover.className = 'tile-card-cover';
      if (pl.coverUrl) {
        const img = document.createElement('img');
        img.src = pl.coverUrl;
        img.alt = '';
        img.loading = 'lazy';
        cover.appendChild(img);
      } else {
        const ph = document.createElement('span');
        ph.className = 'tile-card-ph';
        ph.setAttribute('aria-hidden', 'true');
        ph.textContent = '♪';
        cover.appendChild(ph);
      }
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'tile-card-play';
      play.setAttribute('aria-label', `Phát playlist ${pl.title}`);
      play.textContent = '▶';
      play.addEventListener('click', (e) => {
        e.stopPropagation();
        playPlaylistFirst(pl.id);
      });
      cover.appendChild(play);
      const meta = document.createElement('div');
      meta.className = 'tile-card-meta';
      const t = document.createElement('p');
      t.className = 'tile-card-title';
      t.textContent = pl.title;
      const s = document.createElement('p');
      s.className = 'tile-card-sub';
      s.textContent = pl.subtitle || 'Playlist';
      meta.appendChild(t);
      meta.appendChild(s);
      art.appendChild(cover);
      art.appendChild(meta);
      art.addEventListener('click', () => playPlaylistFirst(pl.id));
      art.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          playPlaylistFirst(pl.id);
        }
      });
      art.tabIndex = 0;
      return art;
    }

    function appendTrackRow(titleText, songs) {
      if (!songs || !songs.length) return;
      const { section, scroll } = makeRow(titleText);
      const trackIds = songs.map((s) => s.id);
      for (const song of songs) {
        const isFav = favoriteIds.has(song.id);
        scroll.appendChild(
          songCard(song, { showFav: true, isFavorite: isFav, trackIds, compact: true })
        );
      }
      root.appendChild(section);
    }

    try {
      const slice = savedSongs.slice(0, 12);
      if (slice.length) {
        appendTrackRow('Từ thư viện của bạn', slice);
      }
    } catch {
      /* bỏ qua */
    }

    try {
      const albums = await sp.getNewReleases(12);
      if (albums.length) {
        const { section, scroll } = makeRow('Mới phát hành');
        for (const a of albums) scroll.appendChild(albumTile(a));
        root.appendChild(section);
      }
    } catch {
      /* bỏ qua */
    }

    try {
      const qFresh =
        typeof SPOTIFY_FRESH_MUSIC_QUERY !== 'undefined' && String(SPOTIFY_FRESH_MUSIC_QUERY).trim()
          ? String(SPOTIFY_FRESH_MUSIC_QUERY).trim()
          : 'fresh new music';
      let freshPl = await sp.searchPlaylists(qFresh, 10);
      if (!freshPl.length) freshPl = await sp.searchPlaylists('fresh finds', 10);
      if (freshPl.length) {
        const { section, scroll } = makeRow('Fresh New Music');
        for (const p of freshPl) scroll.appendChild(playlistTile(p));
        root.appendChild(section);
      }
    } catch {
      /* bỏ qua */
    }

    try {
      const playlists = await sp.getFeaturedPlaylists(10);
      if (playlists.length) {
        const { section, scroll } = makeRow('Playlist nổi bật');
        for (const p of playlists) scroll.appendChild(playlistTile(p));
        root.appendChild(section);
      }
    } catch {
      /* bỏ qua */
    }

    try {
      const topShort = await sp.getTopTracks('short_term', 5);
      if (topShort.length) {
        const seeds = topShort
          .slice(0, 3)
          .map((t) => t.id)
          .join(',');
        const rec = await sp.getRecommendations({ seed_tracks: seeds, limit: 12 });
        if (rec.length) appendTrackRow('Mix dựa trên Top của bạn', rec);
      }
    } catch {
      /* bỏ qua */
    }

    try {
      const rec = await sp.getRecommendations({ seed_genres: 'pop,k-pop,edm', limit: 12 });
      if (rec.length) appendTrackRow('Gợi ý cho bạn', rec);
    } catch {
      /* bỏ qua */
    }

    try {
      const rec2 = await sp.getRecommendations({ seed_genres: 'chill,acoustic,indie', limit: 12 });
      if (rec2.length) appendTrackRow('Thư giãn & acoustic', rec2);
    } catch {
      /* bỏ qua */
    }
  }

  async function loadSongs(q) {
    showGlobalError('');
    updateSearchResultsTitle();
    const token = await sp.getValidAccessToken();
    if (!token) {
      allSongs = [];
      render();
      return;
    }
    try {
      allSongs = await sp.searchTracks(q);
      render();
    } catch (err) {
      allSongs = [];
      render();
      showGlobalError(err.message || 'Không tìm được. Kiểm tra mạng hoặc đăng nhập lại.');
    }
  }

  function setTab(which) {
    document.querySelectorAll('.lib-item[data-tab]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-tab') === which);
    });
    el('sectionAll').classList.toggle('hidden', which !== 'all');
    el('sectionTop').classList.toggle('hidden', which !== 'top');
    el('sectionFav').classList.toggle('hidden', which !== 'fav');
  }

  async function loadTopTracks() {
    showGlobalError('');
    const token = await sp.getValidAccessToken();
    if (!token) {
      topSongs = [];
      el('emptyTop').textContent = 'Đăng nhập Spotify để xem top bài hát.';
      el('emptyTop').classList.remove('hidden');
      el('songListTop').innerHTML = '';
      return;
    }
    try {
      topSongs = await sp.getTopTracks('long_term', 5);
      el('emptyTop').textContent = 'Chưa tải được hoặc chưa đủ dữ liệu nghe.';
      renderTopSection();
    } catch (err) {
      topSongs = [];
      el('songListTop').innerHTML = '';
      el('emptyTop').classList.remove('hidden');
      el('emptyTop').textContent = 'Không tải được top.';
      showGlobalError(err.message || 'Không lấy được top tracks (cần scope user-top-read — đăng xuất và đăng nhập lại).');
    }
  }

  el('btnSpotifyLogin').addEventListener('click', () => {
    showGlobalError('');
    sp.startLoginRedirect().catch((e) => showGlobalError(e.message));
  });

  el('btnLogout').addEventListener('click', () => {
    if (window.SpotifyWebPlayer) window.SpotifyWebPlayer.disconnect();
    sp.clearTokens();
    currentUser = null;
    allSongs = [];
    topSongs = [];
    savedSongs = [];
    favoriteIds = new Set();
    const bh = el('browseHome');
    if (bh) bh.innerHTML = '';
    const bhHint = el('browseHomeLoginHint');
    if (bhHint) bhHint.classList.remove('hidden');
    refreshBrowseTitle();
    updateAuthUI();
    closeTrackDetailModal();
    render();
    updateSearchResultsTitle();
    showGlobalError('');
  });

  function goHomeTab() {
    setTab('all');
    el('searchInput')?.focus();
  }

  el('navHome').addEventListener('click', goHomeTab);
  el('navBrand').addEventListener('click', (e) => {
    e.preventDefault();
    goHomeTab();
  });

  document.querySelectorAll('.lib-item[data-tab]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const t = btn.getAttribute('data-tab');
      setTab(t);
      if (t === 'top') await loadTopTracks();
      if (t === 'all') el('searchInput').focus();
    });
  });

  document.querySelectorAll('.panel-pill:not([disabled])').forEach((pill) => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('.panel-pill:not([disabled])').forEach((p) => p.classList.remove('is-active'));
      pill.classList.add('is-active');
      const kind = pill.getAttribute('data-pill');
      if (kind === 'all' || kind === 'music') goHomeTab();
    });
  });

  const trackDetailClose = el('trackDetailClose');
  if (trackDetailClose) trackDetailClose.addEventListener('click', closeTrackDetailModal);
  const trackDetailBackdrop = el('trackDetailBackdrop');
  if (trackDetailBackdrop) trackDetailBackdrop.addEventListener('click', closeTrackDetailModal);
  const trackDetailPlay = el('trackDetailPlay');
  if (trackDetailPlay) {
    trackDetailPlay.addEventListener('click', async () => {
      if (!detailTrack) return;
      const WP = window.SpotifyWebPlayer;
      if (!WP) {
        showGlobalError('Web Playback SDK chưa tải.');
        return;
      }
      try {
        showGlobalError('');
        await WP.playTrack(detailTrack.id, detailContextTrackIds);
      } catch (e) {
        showGlobalError(e.message || 'Không phát được.');
      }
    });
  }
  const trackDetailFav = el('trackDetailFav');
  if (trackDetailFav) {
    trackDetailFav.addEventListener('click', async () => {
      if (!detailTrack) return;
      await toggleFavorite(detailTrack.id, trackDetailFav);
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const m = el('trackDetailModal');
    if (m && !m.classList.contains('hidden')) closeTrackDetailModal();
  });

  el('searchInput').addEventListener('input', () => {
    updateSearchResultsTitle();
    clearTimeout(searchDebounce);
    const q = el('searchInput').value;
    searchDebounce = setTimeout(() => loadSongs(q), 350);
  });

  async function bootstrap() {
    try {
      const exchanged = await sp.handleOAuthCallback();
      if (exchanged) showGlobalError('');
    } catch (e) {
      showGlobalError(e.message || 'Đăng nhập Spotify thất bại.');
    }

    const token = await sp.getValidAccessToken();
    if (token) await loadCurrentUser();
    else updateAuthUI();

    if (token && window.SpotifyWebPlayer) {
      window.SpotifyWebPlayer.init().catch(() => {});
    }

    await loadSavedFromSpotify();
    await loadSongs(el('searchInput').value);
    updateSearchResultsTitle();
    await loadHomeBrowse();
  }

  bootstrap();
})();
