(function (global) {
  let player = null;
  let deviceId = null;
  let initPromise = null;
  let progressTimer = null;
  let isSeeking = false;
  /** Hàng chờ theo tab hiện tại (id bài) */
  let queue = [];
  let queueIndex = 0;
  let lastDurationMs = 0;
  let currentTrackId = null;
  let shuffleOn = false;
  /** 0 off, 1 context, 2 track */
  let repeatIdx = 0;
  const REPEAT_STATES = ['off', 'context', 'track'];

  function el(id) {
    return document.getElementById(id);
  }

  function showBarError(msg) {
    const box = el('globalError');
    if (box && msg) {
      box.textContent = msg;
      box.classList.remove('hidden');
    }
  }

  function formatTime(ms) {
    if (ms == null || Number.isNaN(ms) || ms < 0) return '0:00';
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${sec.toString().padStart(2, '0')}`;
  }

  function updateProgressUI(position, duration) {
    lastDurationMs = duration > 0 ? duration : lastDurationMs;
    const cur = el('timeCurrent');
    const tot = el('timeTotal');
    const range = el('progressRange');
    if (cur) cur.textContent = formatTime(position);
    if (tot) tot.textContent = formatTime(duration);
    if (range && duration > 0 && !isSeeking) {
      range.max = 1000;
      range.value = String(Math.round((position / duration) * 1000));
    }
  }

  function stopProgressLoop() {
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
  }

  function startProgressLoop() {
    stopProgressLoop();
    progressTimer = setInterval(async () => {
      if (!player || isSeeking) return;
      try {
        const state = await player.getCurrentState();
        if (!state || !state.track_window || !state.track_window.current_track) return;
        const track = state.track_window.current_track;
        const dur = track.duration_ms || 0;
        const pos = state.position;
        updateProgressUI(pos, dur);
      } catch {
        /* ignore */
      }
    }, 500);
  }

  const SVG_PLAY =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" data-icon="play" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
  const SVG_PAUSE =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" data-icon="pause" aria-hidden="true"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>';

  /** paused=true → hiện nút Phát; paused=false → hiện nút Tạm dừng (chỉ một icon trong nút) */
  function setPlayPauseIcons(paused) {
    const wrap = el('npPlayPauseIcon');
    const btn = el('btnTogglePlay');
    if (wrap) wrap.innerHTML = paused ? SVG_PLAY : SVG_PAUSE;
    if (btn) {
      btn.setAttribute('aria-label', paused ? 'Phát' : 'Tạm dừng');
      btn.title = paused ? 'Phát' : 'Tạm dừng';
    }
  }

  function updateAlbumArt(track) {
    const img = el('npAlbumArt');
    const ph = el('npArtPlaceholder');
    if (!img || !ph) return;
    const images = track && track.album && track.album.images;
    if (images && images.length) {
      const thumb = images[images.length - 1] || images[0];
      img.src = thumb.url;
      img.hidden = false;
      ph.hidden = true;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      ph.hidden = false;
    }
  }

  function updateNowPlayingBar(state) {
    const bar = el('nowPlayingBar');
    const titleEl = el('nowPlayingTitle');
    const artistEl = el('nowPlayingArtist');
    if (!bar || !titleEl) return;

    if (!state) {
      setPlayPauseIcons(true);
      stopProgressLoop();
      currentTrackId = null;
      updateAlbumArt(null);
      return;
    }

    const track = state.track_window && state.track_window.current_track;
    if (track) {
      currentTrackId = track.id || null;
      titleEl.textContent = track.name || '—';
      artistEl.textContent = (track.artists || []).map((a) => a.name).join(', ') || '';
      bar.classList.remove('hidden');
      bar.hidden = false;
      updateAlbumArt(track);
      const dur = track.duration_ms || 0;
      const pos = state.position;
      if (!isSeeking) updateProgressUI(pos, dur);
    }
    setPlayPauseIcons(!!state.paused);
    if (state && !state.paused) startProgressLoop();
    else stopProgressLoop();
  }

  function bindTransportControls() {
    const playBtn = el('btnTogglePlay');
    if (playBtn && !playBtn.dataset.bound) {
      playBtn.dataset.bound = '1';
      playBtn.addEventListener('click', () => {
        if (player) player.togglePlay();
      });
    }

    const sh = el('btnShuffle');
    if (sh && !sh.dataset.bound) {
      sh.dataset.bound = '1';
      sh.addEventListener('click', () => {
        ensureReady()
          .then(() => {
            shuffleOn = !shuffleOn;
            global.SpotifyAPI.setShuffle(shuffleOn, deviceId).catch(() => {
              shuffleOn = !shuffleOn;
            });
            sh.classList.toggle('is-active', shuffleOn);
          })
          .catch(() => {});
      });
    }

    const rp = el('btnRepeat');
    if (rp && !rp.dataset.bound) {
      rp.dataset.bound = '1';
      rp.addEventListener('click', () => {
        ensureReady()
          .then(() => {
            repeatIdx = (repeatIdx + 1) % REPEAT_STATES.length;
            const st = REPEAT_STATES[repeatIdx];
            global.SpotifyAPI.setRepeat(st, deviceId).catch(() => {});
            rp.classList.toggle('is-active', st !== 'off');
            rp.title =
              st === 'off'
                ? 'Lặp: tắt / danh sách / một bài'
                : st === 'context'
                  ? 'Lặp danh sách (đang bật)'
                  : 'Lặp một bài (đang bật)';
          })
          .catch(() => {});
      });
    }

    const add = el('btnNpAdd');
    if (add && !add.dataset.bound) {
      add.dataset.bound = '1';
      add.addEventListener('click', () => {
        if (!currentTrackId) return;
        global.SpotifyAPI.saveTrack(currentTrackId).catch((e) => showBarError(e.message || 'Không lưu được.'));
      });
    }

    const prevBtn = el('btnPrev');
    if (prevBtn && !prevBtn.dataset.bound) {
      prevBtn.dataset.bound = '1';
      prevBtn.addEventListener('click', () => {
        playPrevious().catch((e) => showBarError(e.message || 'Không chuyển được bài.'));
      });
    }

    const nextBtn = el('btnNext');
    if (nextBtn && !nextBtn.dataset.bound) {
      nextBtn.dataset.bound = '1';
      nextBtn.addEventListener('click', () => {
        playNext().catch((e) => showBarError(e.message || 'Không chuyển được bài.'));
      });
    }

    const vol = el('volumeRange');
    if (vol && !vol.dataset.bound) {
      vol.dataset.bound = '1';
      try {
        const saved = localStorage.getItem('music_spotify_volume');
        if (saved != null) vol.value = saved;
      } catch {
        /* ignore */
      }
      vol.addEventListener('input', () => {
        const v = Number(vol.value) / 100;
        if (player) player.setVolume(v);
        try {
          localStorage.setItem('music_spotify_volume', vol.value);
        } catch {
          /* ignore */
        }
      });
    }

    const pr = el('progressRange');
    if (pr && !pr.dataset.bound) {
      pr.dataset.bound = '1';
      pr.addEventListener('pointerdown', () => {
        isSeeking = true;
      });
      pr.addEventListener('pointerup', async () => {
        isSeeking = false;
        if (!player) return;
        const state = await player.getCurrentState();
        if (!state || !state.track_window || !state.track_window.current_track) return;
        const dur = state.track_window.current_track.duration_ms;
        if (!dur) return;
        const pct = Number(pr.value) / 1000;
        const pos = pct * dur;
        try {
          await player.seek(Math.floor(pos));
        } catch {
          /* ignore */
        }
      });
      pr.addEventListener('input', () => {
        if (!isSeeking) return;
        const dur = lastDurationMs;
        if (!dur) return;
        const pct = Number(pr.value) / 1000;
        const cur = el('timeCurrent');
        if (cur) cur.textContent = formatTime(pct * dur);
      });
    }
  }

  function runWhenSDKReady(fn) {
    if (global.Spotify) {
      fn();
      return;
    }
    global.onSpotifyWebPlaybackSDKReady = fn;
  }

  async function doStartPlayback(uris) {
    const SpotifyAPI = global.SpotifyAPI;
    try {
      await SpotifyAPI.startPlayback(deviceId, uris);
    } catch (e) {
      const st = e.status;
      if (st === 404) {
        await SpotifyAPI.transferPlayback([deviceId], false);
        await SpotifyAPI.startPlayback(deviceId, uris);
      } else {
        throwPlaybackError(e);
      }
    }
  }

  async function doStartPlaybackContext(contextUri, offsetPosition) {
    const SpotifyAPI = global.SpotifyAPI;
    try {
      await SpotifyAPI.startPlaybackContext(deviceId, contextUri, offsetPosition);
    } catch (e) {
      const st = e.status;
      if (st === 404) {
        await SpotifyAPI.transferPlayback([deviceId], false);
        await SpotifyAPI.startPlaybackContext(deviceId, contextUri, offsetPosition);
      } else {
        throwPlaybackError(e);
      }
    }
  }

  function init() {
    const SpotifyAPI = global.SpotifyAPI;
    if (!SpotifyAPI) return Promise.reject(new Error('SpotifyAPI không có.'));

    if (initPromise) return initPromise;

    initPromise = new Promise((resolve, reject) => {
      runWhenSDKReady(() => {
        const Spotify = global.Spotify;
        if (!Spotify) {
          reject(new Error('Spotify Web Playback SDK không tải được.'));
          return;
        }

        if (player) {
          resolve(deviceId);
          return;
        }

        let initialVol = 0.85;
        try {
          const v = localStorage.getItem('music_spotify_volume');
          if (v != null) initialVol = Number(v) / 100;
        } catch {
          /* ignore */
        }

        player = new Spotify.Player({
          name: 'MusicStream Web',
          getOAuthToken: (cb) => {
            SpotifyAPI.getValidAccessToken()
              .then((t) => cb(t || ''))
              .catch(() => cb(''));
          },
          volume: initialVol,
        });

        player.addListener('ready', ({ device_id }) => {
          deviceId = device_id;
          bindTransportControls();
          const vol = el('volumeRange');
          if (vol && player && typeof player.getVolume === 'function') {
            player.getVolume().then((v) => {
              if (v != null) vol.value = String(Math.round(v * 100));
            }).catch(() => {});
          }
          resolve(device_id);
        });

        player.addListener('not_ready', () => {
          deviceId = null;
        });

        player.addListener('player_state_changed', (state) => {
          updateNowPlayingBar(state);
        });

        player.addListener('authentication_error', ({ message }) => {
          console.error('Spotify Player auth:', message);
        });

        player.addListener('initialization_error', ({ message }) => {
          initPromise = null;
          try {
            player.disconnect();
          } catch {
            /* ignore */
          }
          player = null;
          reject(new Error(message || 'Lỗi khởi tạo Web Player.'));
        });

        player.connect();
      });
    });

    return initPromise;
  }

  async function ensureReady() {
    const SpotifyAPI = global.SpotifyAPI;
    const token = await SpotifyAPI.getValidAccessToken();
    if (!token) throw new Error('Đăng nhập Spotify trước.');
    await init();
    if (!deviceId) throw new Error('Chưa có thiết bị phát — thử tải lại trang.');
    return deviceId;
  }

  /**
   * @param {string} trackId
   * @param {string[]} [trackIds] — danh sách id cùng tab để Prev/Next
   */
  async function playTrack(trackId, trackIds) {
    if (Array.isArray(trackIds) && trackIds.length) {
      queue = trackIds.slice();
      const i = queue.indexOf(trackId);
      queueIndex = i >= 0 ? i : 0;
    } else {
      queue = [trackId];
      queueIndex = 0;
    }

    await ensureReady();
    const uri = `spotify:track:${queue[queueIndex]}`;
    try {
      await doStartPlayback([uri]);
    } catch (e) {
      throwPlaybackError(e);
    }
    startProgressLoop();
  }

  /**
   * Phát playlist qua context_uri (không gọi GET /playlists/{id}/tracks — tránh 403).
   * Prev/Next dùng hàng chờ của Spotify khi queue nội bộ rỗng.
   */
  async function playPlaylistByContext(playlistId) {
    await ensureReady();
    queue = [];
    queueIndex = 0;
    const uri = `spotify:playlist:${playlistId}`;
    try {
      await doStartPlaybackContext(uri, 0);
    } catch (e) {
      throwPlaybackError(e);
    }
    startProgressLoop();
  }

  async function playNext() {
    await ensureReady();
    if (queueIndex < queue.length - 1) {
      queueIndex++;
      const uri = `spotify:track:${queue[queueIndex]}`;
      try {
        await doStartPlayback([uri]);
      } catch (e) {
        throwPlaybackError(e);
      }
      startProgressLoop();
    } else if (player && typeof player.nextTrack === 'function') {
      player.nextTrack().catch(() => showBarError('Không có bài kế trong hàng chờ Spotify.'));
    }
  }

  async function playPrevious() {
    await ensureReady();
    if (queueIndex > 0) {
      queueIndex--;
      const uri = `spotify:track:${queue[queueIndex]}`;
      try {
        await doStartPlayback([uri]);
      } catch (e) {
        throwPlaybackError(e);
      }
      startProgressLoop();
    } else if (player && typeof player.previousTrack === 'function') {
      player.previousTrack().catch(() => showBarError('Không có bài trước trong hàng chờ Spotify.'));
    }
  }

  function throwPlaybackError(e) {
    const msg = (e && e.message) || '';
    const low = msg.toLowerCase();
    const st = e && e.status;
    if (st === 401 || low.includes('permission')) {
      throw new Error(
        'Thiếu quyền phát (401 Permissions missing). Token hiện tại không có scope điều khiển phát. ' +
          'Bấm Đăng xuất rồi Đăng nhập Spotify lại. Nếu vẫn lỗi: trong config.js đặt SPOTIFY_SHOW_LOGIN_DIALOG = true rồi đăng nhập lại.'
      );
    }
    if (st === 403 || low.includes('premium') || low.includes('subscription')) {
      throw new Error('Phát full trên web cần Spotify Premium và quyền streaming (đăng xuất → đăng nhập lại).');
    }
    throw new Error(msg || 'Không phát được (kiểm tra Premium và mạng).');
  }

  async function disconnect() {
    stopProgressLoop();
    lastDurationMs = 0;
    queue = [];
    queueIndex = 0;
    initPromise = null;
    deviceId = null;
    if (player) {
      try {
        player.disconnect();
      } catch {
        /* ignore */
      }
      player = null;
    }
    const bar = el('nowPlayingBar');
    if (bar) {
      bar.classList.add('hidden');
      bar.hidden = true;
    }
    currentTrackId = null;
    updateAlbumArt(null);
    const t1 = el('nowPlayingTitle');
    const t2 = el('nowPlayingArtist');
    if (t1) t1.textContent = '';
    if (t2) t2.textContent = '';
    setPlayPauseIcons(true);
    updateProgressUI(0, 0);
    const pr = el('progressRange');
    if (pr) pr.value = '0';
  }

  global.SpotifyWebPlayer = {
    init,
    ensureReady,
    playTrack,
    playPlaylistByContext,
    playNext,
    playPrevious,
    disconnect,
    getDeviceId: () => deviceId,
  };
})(typeof window !== 'undefined' ? window : globalThis);
