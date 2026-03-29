/**
 * Spotify Developer Dashboard: https://developer.spotify.com/dashboard
 * - Tạo app, lấy Client ID
 * - Redirect URI phải khớp CHÍNH XÁC (ví dụ http://127.0.0.1:5500/index.html)
 *
 * Spotify yêu cầu: tài khoản *sở hữu* app (owner trong Dashboard) phải có Spotify Premium đang hoạt động
 * thì Web API mới cho phép gọi. Sau khi đổi trạng thái gói, có thể phải chờ vài giờ.
 *
 * Nếu đổi cổng / đường dẫn file, cập nhật cả Spotify Dashboard và SPOTIFY_REDIRECT_URI bên dưới.
 *
 * Phát nhạc full trên trình duyệt (Web Playback SDK): tài khoản đang nghe cần Spotify Premium.
 * Nếu API trả 401 "Permissions missing": Đăng xuất → Đăng nhập lại (token cũ không có scope phát / playlist).
 * Sau khi thêm scope playlist-read-*: bắt buộc đăng xuất → đăng nhập lại để cấp quyền mới.
 * Nếu vẫn lỗi: đặt SPOTIFY_SHOW_LOGIN_DIALOG = true rồi đăng nhập lại để Spotify hiện lại màn hình quyền.
 */
const SPOTIFY_CLIENT_ID = '6bff56b584a944bc9a174daa8b434f2d';
const SPOTIFY_REDIRECT_URI = 'http://127.0.0.1:5500/index.html';

/** true = ép Spotify hiện lại màn hình chấp nhận quyền mỗi lần đăng nhập (khi thiếu scope sau khi đổi code) */
const SPOTIFY_SHOW_LOGIN_DIALOG = false;

/**
 * Market (Search) + nên đặt mã quốc gia 2 ký tự (VD: VN, US) để Browse (new-releases, featured) ít bị 403.
 * Để rỗng: Search dùng market từ token; Browse dùng /me.country, không có thì US.
 */
const SPOTIFY_MARKET = '';

/**
 * true (hoặc bỏ dòng này) = không gọi GET /recommendations* — nhiều app Development bị 404;
 * chỉ dùng Search cho hàng gợi ý. Chỉ đặt false khi Dashboard/Spotify đã cho phép Recommendations API.
 */
const SPOTIFY_SKIP_RECOMMENDATIONS_API = true;

/**
 * Search — limit tối đa mỗi loại: Spotify cho phép 0–10 (trên 10 → 400 Invalid limit).
 */
const SPOTIFY_SEARCH_LIMIT_MAX = 10;

/** Từ khóa tìm mặc định khi ô tìm kiếm trống (có thể đổi thành V-pop, artist, v.v.) */
const SPOTIFY_DEFAULT_QUERY = 'Vietnam';

/**
 * Từ khóa Search (playlist) cho hàng "Fresh New Music" ở tab Tất cả.
 * Nếu không có kết quả, app sẽ thử fallback "fresh finds".
 */
const SPOTIFY_FRESH_MUSIC_QUERY = 'fresh new music';
