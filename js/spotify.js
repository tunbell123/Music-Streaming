(function (global) {
  const AUTH_URL = 'https://accounts.spotify.com/authorize';
  const TOKEN_URL = 'https://accounts.spotify.com/api/token';
  const API_ROOT = 'https://api.spotify.com/v1';

  const SCOPES = [
    'streaming',
    'user-read-private',
    'user-read-email',
    'user-library-read',
    'user-library-modify',
    'user-top-read',
    'user-read-playback-state',
    'user-modify-playback-state',
    'playlist-read-private',
    'playlist-read-collaborative',
  ].join(' ');

  const LS = {
    access: 'spotify_access_token',
    refresh: 'spotify_refresh_token',
    expires: 'spotify_expires_at',
    verifier: 'spotify_pkce_verifier',
    state: 'spotify_oauth_state',
  };

  /** Browse (new-releases, featured) cần `country`; cache từ /me — xóa khi đăng xuất. */
  let browseCountryCache = null;

  /** Cache genre hợp lệ từ API available-genre-seeds — xóa khi đăng xuất. */
  let genreSeedsSetCache = null;

  function shouldSkipBrowseApi() {
    try {
      return sessionStorage.getItem('spotify_browse_403') === '1';
    } catch {
      return false;
    }
  }

  function markBrowseApiForbidden() {
    try {
      sessionStorage.setItem('spotify_browse_403', '1');
    } catch {
      /* ignore */
    }
  }

  function shouldSkipRecommendationsApi() {
    try {
      return sessionStorage.getItem('spotify_recommendations_404') === '1';
    } catch {
      return false;
    }
  }

  function markRecommendationsApiUnavailable() {
    try {
      sessionStorage.setItem('spotify_recommendations_404', '1');
    } catch {
      /* ignore */
    }
  }

  /** Không gọi /recommendations khi config bật skip hoặc chưa khai báo (mặc định an toàn). Chỉ gọi API khi SPOTIFY_SKIP_RECOMMENDATIONS_API === false. */
  function recommendationsApiDisabledByConfig() {
    try {
      return typeof SPOTIFY_SKIP_RECOMMENDATIONS_API === 'undefined' || SPOTIFY_SKIP_RECOMMENDATIONS_API === true;
    } catch {
      return true;
    }
  }

  function base64UrlEncode(buf) {
    const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf;
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function randomVerifier() {
    const arr = new Uint8Array(64);
    crypto.getRandomValues(arr);
    return base64UrlEncode(arr);
  }

  async function sha256base64url(plain) {
    const data = new TextEncoder().encode(plain);
    const hash = await crypto.subtle.digest('SHA-256', data);
    return base64UrlEncode(hash);
  }

  function getAccessToken() {
    try {
      return localStorage.getItem(LS.access) || '';
    } catch {
      return '';
    }
  }

  function setTokens(access, refresh, expiresInSec) {
    try {
      if (access) localStorage.setItem(LS.access, access);
      else localStorage.removeItem(LS.access);
      if (refresh) localStorage.setItem(LS.refresh, refresh);
      else localStorage.removeItem(LS.refresh);
      if (expiresInSec != null) {
        localStorage.setItem(LS.expires, String(Date.now() + expiresInSec * 1000));
      } else {
        localStorage.removeItem(LS.expires);
      }
    } catch {
      /* ignore */
    }
  }

  function clearTokens() {
    setTokens(null, null, null);
    browseCountryCache = null;
    genreSeedsSetCache = null;
    try {
      sessionStorage.removeItem('spotify_browse_403');
    } catch {
      /* ignore */
    }
    try {
      sessionStorage.removeItem('spotify_recommendations_404');
    } catch {
      /* ignore */
    }
    try {
      localStorage.removeItem(LS.expires);
    } catch {
      /* ignore */
    }
  }

  async function refreshAccessToken() {
    const refresh = localStorage.getItem(LS.refresh);
    if (!refresh) return null;
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refresh,
      client_id: SPOTIFY_CLIENT_ID,
    });
    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = {};
      }
    }
    if (!res.ok) {
      clearTokens();
      const msg = data?.error_description || data?.error || `Lỗi làm mới token (${res.status})`;
      throw new Error(msg);
    }
    setTokens(data.access_token, data.refresh_token || refresh, data.expires_in);
    return data.access_token;
  }

  async function getValidAccessToken() {
    let access = getAccessToken();
    let exp = 0;
    try {
      exp = parseInt(localStorage.getItem(LS.expires) || '0', 10);
    } catch {
      exp = 0;
    }
    if (access && Date.now() < exp - 60_000) return access;
    if (localStorage.getItem(LS.refresh)) {
      return refreshAccessToken();
    }
    return access || null;
  }

  /** Spotify trả { error: { status, message } } hoặc { error, error_description } */
  function spotifyErrorMessage(data, status) {
    if (data && data.error) {
      const e = data.error;
      if (typeof e === 'object' && e && e.message) return `${e.message} (HTTP ${status})`;
      if (typeof e === 'string') return `${e} (HTTP ${status})`;
    }
    if (data && data.error_description) return String(data.error_description);
    return `Lỗi API HTTP ${status}`;
  }

  async function apiFetch(path, options = {}) {
    const token = await getValidAccessToken();
    if (!token) throw new Error('Chưa đăng nhập Spotify.');

    const url = path.startsWith('http') ? path : `${API_ROOT}${path.startsWith('/') ? path : `/${path}`}`;
    const headers = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...options.headers,
    };

    async function doRequest() {
      return fetch(url, { ...options, headers });
    }

    let res = await doRequest();

    if ((res.status === 401 || res.status === 403) && localStorage.getItem(LS.refresh)) {
      try {
        await refreshAccessToken();
        const t2 = await getValidAccessToken();
        if (t2) {
          headers.Authorization = `Bearer ${t2}`;
          res = await doRequest();
        }
      } catch {
        /* giữ res ban đầu để parse lỗi */
      }
    }

    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }
    if (!res.ok) {
      let msg = spotifyErrorMessage(data, res.status);
      const hint = msg.toLowerCase();
      if (hint.includes('premium') && (hint.includes('owner') || hint.includes('subscription'))) {
        msg +=
          ' — Spotify yêu cầu tài khoản tạo app trên developer.spotify.com phải có Premium đang hoạt động. Gia hạn Premium hoặc tạo app mới bằng tài khoản Premium, cập nhật Client ID trong config. Sau khi đổi gói, có thể chờ vài giờ rồi thử lại.';
      } else if (res.status === 403) {
        msg +=
          ' — Thử: Dashboard → User Management thêm email (Development mode); hoặc Đăng xuất rồi đăng nhập lại sau khi đổi scope.';
      }
      const err = new Error(msg);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function normalizeTrack(track) {
    if (!track || !track.id) return null;
    const img = track.album?.images?.[0]?.url || track.album?.images?.[1]?.url || '';
    const artists = (track.artists || []).map((a) => a.name).filter(Boolean);
    return {
      id: String(track.id),
      title: track.name || 'Không tên',
      artist: artists.join(', ') || '—',
      coverUrl: img,
      audioUrl: track.preview_url || '',
    };
  }

  function normalizeAlbum(album) {
    if (!album || !album.id) return null;
    const img = album.images?.[0]?.url || album.images?.[1]?.url || '';
    const artists = (album.artists || []).map((a) => a.name).filter(Boolean);
    return {
      id: String(album.id),
      title: album.name || 'Album',
      artist: artists.join(', ') || '—',
      coverUrl: img,
    };
  }

  function normalizePlaylist(pl) {
    if (!pl || !pl.id) return null;
    const img = pl.images?.[0]?.url || pl.images?.[1]?.url || '';
    return {
      id: String(pl.id),
      title: pl.name || 'Playlist',
      subtitle: (pl.description && String(pl.description).replace(/<[^>]+>/g, '').slice(0, 80)) || 'Playlist • Spotify',
      coverUrl: img,
    };
  }

  /** Album mới (Browse). 403 thường gặp với app Development — sau đó bỏ qua Browse, chỉ dùng Search. */
  async function getNewReleases(limit = 12) {
    const lim = clampIntLimit(limit, 12, 1, 50);
    if (shouldSkipBrowseApi()) {
      try {
        return await searchAlbumsNewFallback(lim);
      } catch {
        return [];
      }
    }
    const country = await resolveBrowseCountry();
    const qs = new URLSearchParams({ limit: String(lim), country });
    try {
      const data = await apiFetch(`/browse/new-releases?${qs.toString()}`);
      return (data.albums?.items || []).map(normalizeAlbum).filter(Boolean);
    } catch (e) {
      const st = e && e.status;
      if (st === 403 || st === 404) {
        markBrowseApiForbidden();
        try {
          return await searchAlbumsNewFallback(lim);
        } catch {
          return [];
        }
      }
      throw e;
    }
  }

  /** Playlist nổi bật (Browse). 403 → đánh dấu + Search playlist. */
  async function getFeaturedPlaylists(limit = 10) {
    const lim = clampIntLimit(limit, 10, 1, 50);
    if (shouldSkipBrowseApi()) {
      try {
        return await searchPlaylists('top hits', Math.min(10, lim));
      } catch {
        return [];
      }
    }
    const country = await resolveBrowseCountry();
    const qs = new URLSearchParams({ limit: String(lim), offset: '0', country });
    try {
      const data = await apiFetch(`/browse/featured-playlists?${qs.toString()}`);
      return (data.playlists?.items || []).map(normalizePlaylist).filter(Boolean);
    } catch (e) {
      const st = e && e.status;
      if (st === 403 || st === 404) {
        markBrowseApiForbidden();
        try {
          return await searchPlaylists('top hits', Math.min(10, lim));
        } catch {
          return [];
        }
      }
      throw e;
    }
  }

  /** Market cho Recommendations (bắt buộc có để giảm 404 ở một số khu vực). */
  async function resolveRecommendationMarket() {
    if (typeof SPOTIFY_MARKET !== 'undefined' && SPOTIFY_MARKET && String(SPOTIFY_MARKET).trim()) {
      return String(SPOTIFY_MARKET).trim().toUpperCase();
    }
    return await resolveBrowseCountry();
  }

  const STATIC_GENRE_SEEDS = new Set([
    'pop',
    'rock',
    'edm',
    'indie',
    'chill',
    'hip-hop',
    'k-pop',
    'latin',
    'dance',
    'electronic',
    'acoustic',
  ]);

  async function getGenreSeedsSet() {
    if (recommendationsApiDisabledByConfig()) {
      return STATIC_GENRE_SEEDS;
    }
    if (shouldSkipRecommendationsApi()) {
      return STATIC_GENRE_SEEDS;
    }
    if (genreSeedsSetCache) return genreSeedsSetCache;
    try {
      const data = await apiFetch('/recommendations/available-genre-seeds');
      genreSeedsSetCache = new Set((data.genres || []).map((g) => String(g).toLowerCase()));
    } catch (e) {
      const st = e && e.status;
      if (st === 404 || st === 403) {
        markRecommendationsApiUnavailable();
      }
      genreSeedsSetCache = STATIC_GENRE_SEEDS;
    }
    return genreSeedsSetCache;
  }

  /** Genre trong Recommendations phải thuộc available-genre-seeds (sai → 404). */
  async function pickValidGenreSeedsString(genreString) {
    const requested = String(genreString || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const valid = await getGenreSeedsSet();
    const picked = [];
    for (const g of requested) {
      if (valid.has(g)) picked.push(g);
      if (picked.length >= 5) break;
    }
    if (!picked.length) {
      const fallbacks = ['pop', 'rock', 'edm', 'indie', 'latin', 'dance', 'chill', 'hip-hop'];
      for (const g of fallbacks) {
        if (valid.has(g)) {
          picked.push(g);
          break;
        }
      }
    }
    return picked.length ? picked.join(',') : 'pop';
  }

  /** Khi /recommendations trả 404 (endpoint hạn chế / seed lỗi) — dùng Search track. */
  async function searchTracksDiscoveryFallback(limit, opts) {
    const lim = clampIntLimit(limit, 10, 1, 10);
    const queries = [];
    if (opts && opts.seed_tracks) {
      const first = String(opts.seed_tracks).split(',')[0].trim();
      if (first) {
        try {
          const t = await getTrack(first);
          if (t) {
            queries.push(`${t.title} ${t.artist}`);
            queries.push(t.artist);
          }
        } catch {
          /* ignore */
        }
      }
    }
    if (opts && opts.seed_genres) {
      const g = String(opts.seed_genres).split(',')[0].trim();
      if (g) queries.push(g);
    }
    queries.push('popular', 'hits', 'top hits', 'viral');
    for (const q of queries) {
      try {
        const tracks = await searchTracks(q, lim);
        if (tracks.length) return tracks;
      } catch {
        /* ignore */
      }
    }
    return [];
  }

  /**
   * Gợi ý: mặc định chỉ Search (Recommendations API thường 404 với app Development).
   * @param {{ seed_tracks?: string, seed_genres?: string, seed_artists?: string, limit?: number }} opts
   */
  async function getRecommendations(opts) {
    const limit = clampIntLimit(opts.limit, 12, 1, 100);

    if (recommendationsApiDisabledByConfig()) {
      return searchTracksDiscoveryFallback(limit, opts);
    }
    if (shouldSkipRecommendationsApi()) {
      return searchTracksDiscoveryFallback(limit, opts);
    }

    const market = await resolveRecommendationMarket();

    const buildQs = (partial) => {
      const qs = new URLSearchParams({ limit: String(limit) });
      if (market) qs.set('market', market);
      if (partial.seed_tracks) qs.set('seed_tracks', partial.seed_tracks);
      if (partial.seed_genres) qs.set('seed_genres', partial.seed_genres);
      if (partial.seed_artists) qs.set('seed_artists', partial.seed_artists);
      return qs.toString();
    };

    const fetchRec = async (partial) => {
      const data = await apiFetch(`/recommendations?${buildQs(partial)}`);
      return (data.tracks || []).map(normalizeTrack).filter(Boolean);
    };

    let firstPartial = { ...opts };
    if (opts.seed_genres && !opts.seed_tracks) {
      firstPartial = {
        ...opts,
        seed_genres: await pickValidGenreSeedsString(opts.seed_genres),
      };
    }

    if (shouldSkipRecommendationsApi()) {
      return searchTracksDiscoveryFallback(limit, opts);
    }

    try {
      const tracks = await fetchRec(firstPartial);
      if (tracks.length) return tracks;
    } catch (err) {
      const st = err && err.status;
      if (st === 404 || st === 400 || st === 403) {
        markRecommendationsApiUnavailable();
        return searchTracksDiscoveryFallback(limit, opts);
      }
      throw err;
    }

    return searchTracksDiscoveryFallback(limit, opts);
  }

  /** Track id trong album (để phát cả album). `apiFetch` chấp nhận URL đầy đủ từ `next`. */
  async function getAlbumTrackIds(albumId) {
    const out = [];
    let next = `/albums/${albumId}/tracks?limit=50`;
    while (next) {
      const data = await apiFetch(next);
      for (const t of data.items || []) {
        if (t && t.id) out.push(String(t.id));
      }
      next = data.next || null;
    }
    return out;
  }

  /** Track id trong playlist (giới hạn ~80 bài). */
  async function getPlaylistTrackIds(playlistId) {
    const out = [];
    let next = `/playlists/${playlistId}/tracks?limit=50`;
    while (next && out.length < 80) {
      const data = await apiFetch(next);
      for (const row of data.items || []) {
        const tr = row.track;
        if (tr && tr.id) out.push(String(tr.id));
      }
      next = data.next || null;
    }
    return out.slice(0, 80);
  }

  async function startLoginRedirect() {
    if (!SPOTIFY_CLIENT_ID || SPOTIFY_CLIENT_ID === 'THAY_BANG_CLIENT_ID_CUA_BAN') {
      throw new Error('Điền SPOTIFY_CLIENT_ID trong js/config.js.');
    }
    const verifier = randomVerifier();
    const challenge = await sha256base64url(verifier);
    const state = randomVerifier().slice(0, 32);
    try {
      sessionStorage.setItem(LS.verifier, verifier);
      sessionStorage.setItem(LS.state, state);
    } catch {
      /* ignore */
    }

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: SPOTIFY_CLIENT_ID,
      scope: SCOPES,
      redirect_uri: SPOTIFY_REDIRECT_URI,
      state,
      code_challenge_method: 'S256',
      code_challenge: challenge,
    });
    if (typeof SPOTIFY_SHOW_LOGIN_DIALOG !== 'undefined' && SPOTIFY_SHOW_LOGIN_DIALOG) {
      params.set('show_dialog', 'true');
    }
    window.location.href = `${AUTH_URL}?${params.toString()}`;
  }

  async function exchangeCodeForTokens(code) {
    const verifier = sessionStorage.getItem(LS.verifier);
    sessionStorage.removeItem(LS.verifier);
    if (!verifier) throw new Error('Thiếu PKCE verifier. Thử đăng nhập lại.');

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: SPOTIFY_REDIRECT_URI,
      client_id: SPOTIFY_CLIENT_ID,
      code_verifier: verifier,
    });

    const res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = {};
      }
    }
    if (!res.ok) {
      const msg = data?.error_description || data?.error || `Lỗi token ${res.status}`;
      throw new Error(msg);
    }
    setTokens(data.access_token, data.refresh_token, data.expires_in);
  }

  function handleOAuthCallback() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const err = params.get('error');

    if (err) {
      const desc = params.get('error_description') || err;
      return Promise.reject(new Error(desc));
    }
    if (!code) return Promise.resolve(false);

    const expected = sessionStorage.getItem(LS.state);
    sessionStorage.removeItem(LS.state);
    if (state && expected && state !== expected) {
      return Promise.reject(new Error('OAuth state không khớp.'));
    }

    return exchangeCodeForTokens(code).then(() => {
      const clean = window.location.pathname + window.location.hash;
      window.history.replaceState({}, document.title, clean);
      return true;
    });
  }

  /** Spotify bắt limit là số nguyên trong khoảng; tránh NaN / 0 gây 400 Invalid limit */
  function clampIntLimit(value, fallback, min, max) {
    let n = Number(value);
    if (!Number.isFinite(n)) n = fallback;
    n = Math.floor(n);
    return Math.min(max, Math.max(min, n));
  }

  async function getMe() {
    return apiFetch('/me');
  }

  /**
   * Browse API bắt buộc `country` (ISO 2 ký tự). Ưu tiên SPOTIFY_MARKET, sau đó profile /me, cuối US.
   */
  async function resolveBrowseCountry() {
    if (typeof SPOTIFY_MARKET !== 'undefined' && SPOTIFY_MARKET && String(SPOTIFY_MARKET).trim()) {
      return String(SPOTIFY_MARKET).trim().toUpperCase();
    }
    if (browseCountryCache) return browseCountryCache;
    try {
      const me = await getMe();
      const c = me && me.country ? String(me.country).trim().toUpperCase() : '';
      if (c && /^[A-Z]{2}$/.test(c)) {
        browseCountryCache = c;
        return browseCountryCache;
      }
    } catch {
      /* ignore */
    }
    browseCountryCache = 'US';
    return browseCountryCache;
  }

  /** Khi GET /browse/new-releases trả 403 — dùng Search album theo năm hiện tại. */
  async function searchAlbumsNewFallback(limit) {
    const lim = clampIntLimit(limit, 10, 1, 10);
    const year = new Date().getFullYear();
    const qs = new URLSearchParams({
      q: `year:${year}`,
      type: 'album',
      limit: String(lim),
    });
    if (typeof SPOTIFY_MARKET !== 'undefined' && SPOTIFY_MARKET) {
      qs.set('market', SPOTIFY_MARKET);
    }
    const data = await apiFetch(`/search?${qs.toString()}`);
    return (data.albums?.items || []).map(normalizeAlbum).filter(Boolean);
  }

  /**
   * Search: limit tối đa 10 (tài liệu Spotify — Range 0–10). Trên 10 → 400 Invalid limit.
   * @see https://developer.spotify.com/documentation/web-api/reference/search
   */
  async function searchTracks(q, limit = 10) {
    const query = (q && String(q).trim()) || SPOTIFY_DEFAULT_QUERY;
    const SEARCH_API_MAX = 10;
    const configuredMax =
      typeof SPOTIFY_SEARCH_LIMIT_MAX !== 'undefined' && Number(SPOTIFY_SEARCH_LIMIT_MAX) > 0
        ? clampIntLimit(SPOTIFY_SEARCH_LIMIT_MAX, 10, 1, SEARCH_API_MAX)
        : SEARCH_API_MAX;
    const lim = clampIntLimit(limit, 10, 1, configuredMax);
    const qs = new URLSearchParams({
      q: query,
      type: 'track',
      limit: String(lim),
    });
    if (typeof SPOTIFY_MARKET !== 'undefined' && SPOTIFY_MARKET) {
      qs.set('market', SPOTIFY_MARKET);
    }
    const data = await apiFetch(`/search?${qs.toString()}`);
    const items = data?.tracks?.items || [];
    return items.map(normalizeTrack).filter(Boolean);
  }

  /**
   * Tìm playlist (Search). Limit 1–10.
   * Dùng cho hàng "Fresh New Music" và gợi ý playlist theo từ khóa.
   */
  async function searchPlaylists(q, limit = 10) {
    const query = (q && String(q).trim()) || 'fresh finds';
    const SEARCH_API_MAX = 10;
    const configuredMax =
      typeof SPOTIFY_SEARCH_LIMIT_MAX !== 'undefined' && Number(SPOTIFY_SEARCH_LIMIT_MAX) > 0
        ? clampIntLimit(SPOTIFY_SEARCH_LIMIT_MAX, 10, 1, SEARCH_API_MAX)
        : SEARCH_API_MAX;
    const lim = clampIntLimit(limit, 10, 1, configuredMax);
    const qs = new URLSearchParams({
      q: query,
      type: 'playlist',
      limit: String(lim),
    });
    if (typeof SPOTIFY_MARKET !== 'undefined' && SPOTIFY_MARKET) {
      qs.set('market', SPOTIFY_MARKET);
    }
    const data = await apiFetch(`/search?${qs.toString()}`);
    const items = data?.playlists?.items || [];
    return items.map(normalizePlaylist).filter(Boolean);
  }

  async function fetchAllSavedTracks() {
    const out = [];
    let nextPath = '/me/tracks?limit=50';

    while (nextPath) {
      const data = await apiFetch(nextPath);
      const items = data?.items || [];
      for (const row of items) {
        const t = normalizeTrack(row.track);
        if (t) out.push(t);
      }
      nextPath = data?.next || null;
    }
    return out;
  }

  function normalizedTrackId(trackId) {
    const id = trackId != null ? String(trackId).trim() : '';
    if (!id) throw new Error('Thiếu mã bài hát (track id).');
    return id;
  }

  /**
   * Lưu bài vào thư viện — ưu tiên PUT /me/library (URI); fallback PUT /me/tracks nếu API cũ / 404.
   * @see https://developer.spotify.com/documentation/web-api/reference/save-library-items
   */
  async function saveTrack(trackId) {
    const id = normalizedTrackId(trackId);
    const qs = new URLSearchParams({ uris: `spotify:track:${id}` });
    try {
      await apiFetch(`/me/library?${qs.toString()}`, { method: 'PUT' });
    } catch (e) {
      const st = e && e.status;
      if (st === 404 || st === 405) {
        await apiFetch('/me/tracks', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: [id] }),
        });
        return;
      }
      throw e;
    }
  }

  async function removeTrack(trackId) {
    const id = normalizedTrackId(trackId);
    const qsLib = new URLSearchParams({ uris: `spotify:track:${id}` });
    try {
      await apiFetch(`/me/library?${qsLib.toString()}`, { method: 'DELETE' });
    } catch (e) {
      const st = e && e.status;
      if (st === 404 || st === 405) {
        const qs = new URLSearchParams({ ids: id });
        await apiFetch(`/me/tracks?${qs.toString()}`, { method: 'DELETE' });
        return;
      }
      throw e;
    }
  }

  /**
   * Top bài hát của user đang đăng nhập.
   * @param {'long_term'|'medium_term'|'short_term'} [timeRange]
   * @param {number} [limit] tối đa 50
   * @see https://developer.spotify.com/documentation/web-api/reference/get-users-top-artists-and-tracks
   */
  async function getTopTracks(timeRange = 'long_term', limit = 5) {
    const allowed = new Set(['long_term', 'medium_term', 'short_term']);
    const tr = allowed.has(timeRange) ? timeRange : 'long_term';
    const lim = clampIntLimit(limit, 5, 1, 50);
    const qs = new URLSearchParams({
      time_range: tr,
      limit: String(lim),
    });
    const data = await apiFetch(`/me/top/tracks?${qs.toString()}`);
    const items = data?.items || [];
    return items.map(normalizeTrack).filter(Boolean);
  }

  /** Chi tiết một track (album, độ dài) — GET /tracks/{id} */
  async function getTrack(trackId) {
    const id = normalizedTrackId(trackId);
    const data = await apiFetch(`/tracks/${id}`);
    const t = normalizeTrack(data);
    if (!t) return null;
    return {
      ...t,
      albumName: data.album?.name || '',
      durationMs: typeof data.duration_ms === 'number' ? data.duration_ms : 0,
    };
  }

  /** Web Playback: chuyển thiết bị phát sang trình duyệt (device_id từ SDK). */
  async function transferPlayback(deviceIds, play = false) {
    await apiFetch('/me/player', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_ids: deviceIds, play }),
    });
  }

  /** Phát danh sách track URI trên thiết bị (thường là Web Player). Cần Premium. */
  async function startPlayback(deviceId, uris) {
    const qs = new URLSearchParams({ device_id: deviceId });
    await apiFetch(`/me/player/play?${qs.toString()}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uris }),
    });
  }

  /**
   * Phát theo ngữ cảnh (playlist / album) — không cần GET /playlists/.../tracks (tránh 403).
   * @param {string} contextUri ví dụ spotify:playlist:xxx hoặc spotify:album:xxx
   * @param {number} [offsetPosition] vị trí bài đầu trong context
   */
  async function startPlaybackContext(deviceId, contextUri, offsetPosition = 0) {
    const qs = new URLSearchParams({ device_id: deviceId });
    const pos = Math.max(0, Math.floor(Number(offsetPosition) || 0));
    await apiFetch(`/me/player/play?${qs.toString()}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        context_uri: contextUri,
        offset: { position: pos },
      }),
    });
  }

  async function setShuffle(state, deviceIdOpt) {
    const q = new URLSearchParams({ state: state ? 'true' : 'false' });
    if (deviceIdOpt) q.set('device_id', deviceIdOpt);
    await apiFetch(`/me/player/shuffle?${q.toString()}`, { method: 'PUT' });
  }

  /** state: 'off' | 'context' | 'track' */
  async function setRepeat(state, deviceIdOpt) {
    const q = new URLSearchParams({ state });
    if (deviceIdOpt) q.set('device_id', deviceIdOpt);
    await apiFetch(`/me/player/repeat?${q.toString()}`, { method: 'PUT' });
  }

  global.SpotifyAPI = {
    getValidAccessToken,
    startLoginRedirect,
    handleOAuthCallback,
    clearTokens,
    getMe,
    searchTracks,
    searchPlaylists,
    fetchAllSavedTracks,
    saveTrack,
    removeTrack,
    getTopTracks,
    getTrack,
    getNewReleases,
    getFeaturedPlaylists,
    getRecommendations,
    getAlbumTrackIds,
    getPlaylistTrackIds,
    transferPlayback,
    startPlayback,
    startPlaybackContext,
    setShuffle,
    setRepeat,
    normalizeTrack,
    normalizeAlbum,
    normalizePlaylist,
  };
})(typeof window !== 'undefined' ? window : globalThis);
