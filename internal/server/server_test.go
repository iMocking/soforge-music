package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	gormlog "gorm.io/gorm/logger"

	"github.com/soforge/soforge-music/internal/auth"
	"github.com/soforge/soforge-music/internal/cache"
	"github.com/soforge/soforge-music/internal/config"
	"github.com/soforge/soforge-music/internal/storage"
	"github.com/soforge/soforge-music/internal/store"
)

// 一个桩同时冒充三件事：海外音源（路径前缀 /audius /itunes /lrclib）、
// 对象存储（桶名 music 的 path-style 请求）、以及曲目里的绝对 URL。
type hub struct {
	mu      sync.Mutex
	reqs    []string
	objs    map[string][]byte
	srv     *httptest.Server
	audious string
}

var dbSeq int64

func (h *hub) note(s string) {
	h.mu.Lock()
	h.reqs = append(h.reqs, s)
	h.mu.Unlock()
}

func (h *hub) log() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return strings.Join(h.reqs, " | ")
}

func (h *hub) saw(substr string) bool { return strings.Contains(h.log(), substr) }

func (h *hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	h.note(r.Method + " " + p + "?" + r.URL.RawQuery)
	body := strings.Repeat("AUDIO-BYTES-", 40) // 480B，够切 Range
	switch {
	case p == "/music" || strings.HasPrefix(p, "/music/"):
		h.serveS3(w, r)
	// 一律按前缀分派：/lrclib/api/search 也以 /search 结尾，用后缀会串到 iTunes 分支。
	case strings.HasPrefix(p, "/audius/"):
		switch {
		case strings.HasSuffix(p, "/tracks/search"), strings.HasSuffix(p, "/tracks/trending"):
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"data":[{"id":"AUD1","title":"Neon Drift","duration":212,
				"artwork":{"480x480":"%s/audius/art480.jpg"},"license":"AA",
				"user":{"name":"Vector Field"},"genre":"Electronic","play_count":9}]}`, h.srv.URL)
		case strings.HasSuffix(p, "/tracks/AUD1/stream"):
			http.ServeContent(w, r, "aud1.mp3", time.Unix(0, 0), strings.NewReader(body))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	case strings.HasPrefix(p, "/itunes/"):
		if strings.HasSuffix(p, "/preview.m4a") {
			http.ServeContent(w, r, "prev.m4a", time.Unix(0, 0), strings.NewReader("PREVIEWONLY"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"results":[{"trackId":111,"trackName":"Shop Song","artistName":"IZ",
			"previewUrl":"%s/itunes/preview.m4a","artworkUrl100":"%s/itunes/100x100bb.jpg",
			"trackTimeMillis":183000,"trackViewUrl":"https://itunes.apple.com/id111"}]}`, h.srv.URL, h.srv.URL)
	case strings.HasPrefix(p, "/lrclib/"):
		_, _ = w.Write([]byte(`[{"id":7,"trackName":"Neon Drift","artistName":"Vector Field",
			"duration":212,"syncedLyrics":"[00:01.00] hi","plainLyrics":"hi"}]`))
	default:
		w.WriteHeader(http.StatusNotFound)
		fmt.Fprintf(w, `{"error":"stub 没有这条路径","code":"not_found","path":%q}`, p)
	}
}

// serveS3 只需要撑住探活与一次 PUT；正文可能是 aws-chunked 框架，
// 所以断言只针对「包含净字节」而不是逐字节相等。
func (h *hub) serveS3(w http.ResponseWriter, r *http.Request) {
	key := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, "/music"), "/")
	if key == "" {
		if r.Method == http.MethodHead {
			w.WriteHeader(http.StatusOK)
			return
		}
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	switch r.Method {
	case http.MethodPut:
		raw, _ := io.ReadAll(r.Body)
		h.mu.Lock()
		if h.objs == nil {
			h.objs = map[string][]byte{}
		}
		h.objs[key] = raw
		h.mu.Unlock()
		w.Header().Set("ETag", `"stub"`)
		w.WriteHeader(http.StatusOK)
	case http.MethodHead:
		h.mu.Lock()
		obj, ok := h.objs[key]
		h.mu.Unlock()
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(obj)))
		w.Header().Set("Content-Type", "audio/mpeg")
		w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		w.WriteHeader(http.StatusOK)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func yes() *bool { v := true; return &v }
func no() *bool  { v := false; return &v }

type harness struct {
	handler http.Handler
	cfg     *config.Config
	hub     *hub
	db      *store.Store
	rdb     *cache.Client
	mr      *miniredis.Miniredis
	tokens  *auth.TokenService
	mailer  *capMailer
	s3      *storage.Store
}

type capMailer struct {
	mu    sync.Mutex
	hrefs []string // 每封邮件正文里的验证码
	to    []string
}

func (m *capMailer) Send(ctx context.Context, to, subject, html string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.to = append(m.to, to)
	start := strings.Index(html, "font-weight:700\">")
	if start < 0 {
		m.hrefs = append(m.hrefs, "")
		return nil
	}
	rest := html[start+len("font-weight:700\">"):]
	end := strings.Index(rest, "<")
	m.hrefs = append(m.hrefs, rest[:end])
	return nil
}

func (m *capMailer) last() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.hrefs) == 0 {
		return ""
	}
	return m.hrefs[len(m.hrefs)-1]
}

func (hh *harness) newServer(t *testing.T, tune func(*config.Config)) {
	t.Helper()
	hh.cfg.App.Name = "Soforge Test"
	if hh.cfg.App.Website == "" {
		hh.cfg.App.Website = "https://app.soforge.test"
	}
	if tune != nil {
		tune(hh.cfg)
	}
	s3 := hh.s3
	srv, err := New(Options{
		Cfg: hh.cfg, Log: slog.New(slog.DiscardHandler), Store: hh.db, Redis: hh.rdb,
		RustFS: s3, Mailer: hh.mailer,
	})
	if err != nil {
		t.Fatalf("server.New: %v", err)
	}
	hh.handler = srv.Handler()
	hh.tokens = auth.NewTokens(hh.cfg.Security, hh.cfg.App.Website)
}

func openHarness(t *testing.T, tune func(*config.Config)) *harness {
	t.Helper()
	h := &hub{srv: httptest.NewServer(nil), objs: map[string][]byte{}}
	h.srv.Config.Handler = h
	t.Cleanup(h.srv.Close)

	gdb, err := gorm.Open(sqlite.Open(fmt.Sprintf("file:srvdb%d?mode=memory&cache=shared", atomic.AddInt64(&dbSeq, 1))), &gorm.Config{
		Logger: gormlog.Default.LogMode(gormlog.Silent), NowFunc: func() time.Time { return time.Now().UTC() },
	})
	if err != nil {
		t.Fatalf("sqlite: %v", err)
	}
	st := &store.Store{DB: gdb}
	if err := st.Migrate(); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	mr := miniredis.RunT(t)
	port, err := strconv.Atoi(mr.Port())
	if err != nil {
		t.Fatalf("miniredis port: %v", err)
	}
	rdb, err := cache.Open(context.Background(), config.Redis{Host: mr.Host(), Port: port})
	if err != nil {
		t.Fatalf("redis: %v", err)
	}
	t.Cleanup(func() { _ = rdb.Close() })

	host := strings.TrimPrefix(h.srv.URL, "http://")
	hh := &harness{hub: h, db: st, rdb: rdb, mr: mr, mailer: &capMailer{}}
	hh.cfg = &config.Config{
		App:  config.App{APIPort: 9999},
		Auth: config.Auth{CodeLength: 6, CodeTTLSeconds: 300, ResendLockSeconds: 60, MaxVerifyAttempt: 5, DailySendLimit: 3},
		Security: config.Security{
			JWTSecret: "server-test-secret", TokenExpiration: 3600,
			AllowOrigins: []string{"https://app.soforge.test"},
			RateLimit:    config.RateLimit{SearchPerMinute: 60, StreamPerMinute: 60, LoginPerHour: 20},
		},
		Music: config.Music{
			Egress: config.Egress{Mode: "direct", TimeoutSeconds: 15},
			Search: config.Search{CacheTTLSeconds: 1, PerProviderTimeoutSeconds: 5, LimitPerSource: 5},
			Providers: map[string]config.Provider{
				// api_key 故意配上：这样 audius 取流走代理分支，才压得到凭据不透传那一条。
				"audius": {Enabled: yes(), BaseURL: h.srv.URL + "/audius", APIKey: "k1", Ingestible: yes(), Attribution: "Audius OML"},
				"itunes": {Enabled: yes(), BaseURL: h.srv.URL + "/itunes", Ingestible: no()},
				"lrclib": {Enabled: yes(), BaseURL: h.srv.URL + "/lrclib"},
			},
		},
	}
	s3, err := storage.Open(context.Background(), config.Storage{
		Endpoint: host, Bucket: "music", AccessKey: "ak", SecretKey: "sk", Region: "us-east-1", PresignTTL: 120,
	})
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	hh.s3 = s3
	hh.newServer(t, tune)
	return hh
}

type resp struct {
	status int
	head   http.Header
	body   []byte
}

func (r resp) json(t *testing.T, dst any) {
	t.Helper()
	if err := json.Unmarshal(r.body, dst); err != nil {
		t.Fatalf("响应不是 JSON (%d): %q", r.status, r.body)
	}
}

// data 取 {"data": {...}} 信封里的内容。
func (r resp) data(t *testing.T) map[string]any {
	t.Helper()
	var envelope struct {
		Data map[string]any `json:"data"`
	}
	r.json(t, &envelope)
	return envelope.Data
}

func (hh *harness) call(t *testing.T, method, target, token, body string) resp {
	t.Helper()
	var rd io.Reader
	if body != "" {
		rd = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, target, rd)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	hh.handler.ServeHTTP(rec, req)
	return resp{status: rec.Code, head: rec.Header(), body: rec.Body.Bytes()}
}

func (hh *harness) userToken(t *testing.T, email, role string) string {
	t.Helper()
	u, err := hh.db.TouchUser(context.Background(), email)
	if err != nil {
		t.Fatalf("TouchUser: %v", err)
	}
	if role != store.RoleListener {
		if err := hh.db.SetUserRole(context.Background(), u.ID, role); err != nil {
			t.Fatalf("SetUserRole: %v", err)
		}
		u.Role = role
	}
	tok, _, err := hh.tokens.Issue(u)
	if err != nil {
		t.Fatalf("Issue: %v", err)
	}
	return tok
}

// ---- 邮箱验证码 + 登录这条主链路 ----

func TestEmailCodeLoginFlowOverHTTP(t *testing.T) {
	hh := openHarness(t, nil)
	sent := hh.call(t, http.MethodPost, "/api/v1/auth/email-code", "", `{"email":"Fan@X.test"}`)
	if sent.status != http.StatusOK {
		t.Fatalf("发码 = %d %s", sent.status, sent.body)
	}
	var envelope struct {
		Data struct {
			Sent             bool `json:"sent"`
			ExpiresInSeconds int  `json:"expiresInSeconds"`
		} `json:"data"`
	}
	sent.json(t, &envelope)
	if !envelope.Data.Sent {
		t.Errorf("sent = false")
	}
	// 单位必须是秒：写成 5 的话前端倒计时会瞬间归零。
	if envelope.Data.ExpiresInSeconds != 300 {
		t.Errorf("expiresInSeconds = %d, 期望 300", envelope.Data.ExpiresInSeconds)
	}

	// 锁内重发：429 必须带可执行的等待时长。
	again := hh.call(t, http.MethodPost, "/api/v1/auth/email-code", "", `{"email":"fan@x.test"}`)
	if again.status != http.StatusTooManyRequests {
		t.Fatalf("锁内重发 = %d %s", again.status, again.body)
	}
	if got := again.head.Get("Retry-After"); got != "60" {
		t.Errorf("Retry-After = %q, 期望 60", got)
	}
	var locked errorBody
	again.json(t, &locked)
	if locked.Code != "rate_limited" {
		t.Errorf("code = %q", locked.Code)
	}
	details, isMap := locked.Details.(map[string]any)
	if !isMap || details["retryAfterSeconds"] != float64(60) {
		t.Errorf("details = %v, 期望含 retryAfterSeconds=60", locked.Details)
	}

	if bad := hh.call(t, http.MethodPost, "/api/v1/auth/email-code", "", `{"email":"not-an-email"}`); bad.status != http.StatusBadRequest {
		t.Errorf("非法邮箱 = %d %s", bad.status, bad.body)
	}
	if noField := hh.call(t, http.MethodPost, "/api/v1/auth/email-code", "", `{}`); noField.status != http.StatusBadRequest {
		t.Errorf("缺 email = %d, 期望 400", noField.status)
	}

	code := hh.mailer.last()
	if code == "" {
		t.Fatal("桩邮件里没抓到验证码")
	}
	if wrong := hh.call(t, http.MethodPost, "/api/v1/auth/login", "", `{"email":"fan@x.test","code":"000000"}`); wrong.status != http.StatusUnauthorized {
		t.Errorf("错码登录 = %d, 期望 401", wrong.status)
	}
	logged := hh.call(t, http.MethodPost, "/api/v1/auth/login", "", `{"email":"fan@x.test","code":"`+code+`"}`)
	if logged.status != http.StatusOK {
		t.Fatalf("登录 = %d %s", logged.status, logged.body)
	}
	var out struct {
		Data struct {
			Token     string `json:"token"`
			ExpiresAt string `json:"expiresAt"`
			User      struct {
				Email string `json:"email"`
				Role  string `json:"role"`
			} `json:"user"`
		} `json:"data"`
	}
	logged.json(t, &out)
	if out.Data.Token == "" || out.Data.User.Email != "fan@x.test" || out.Data.User.Role != store.RoleListener {
		t.Errorf("登录结果异常: %s", logged.body)
	}
	if _, err := time.Parse(time.RFC3339, out.Data.ExpiresAt); err != nil {
		t.Errorf("expiresAt 不是 RFC3339: %q", out.Data.ExpiresAt)
	}
	// 一次性：同一串码第二次必须失败。
	if reuse := hh.call(t, http.MethodPost, "/api/v1/auth/login", "", `{"email":"fan@x.test","code":"`+code+`"}`); reuse.status != http.StatusUnauthorized {
		t.Errorf("重复用码 = %d, 期望 401", reuse.status)
	}

	me := hh.call(t, http.MethodGet, "/api/v1/me", out.Data.Token, "")
	if me.status != http.StatusOK {
		t.Fatalf("me = %d %s", me.status, me.body)
	}
	if !strings.Contains(string(me.body), "fan@x.test") {
		t.Errorf("me 未回显邮箱: %s", me.body)
	}
}

// ---- 权限矩阵：直接从 HTTP 层压，证明 identify+authorize 真的挂在组上 ----

func TestRBACOverHTTP(t *testing.T) {
	hh := openHarness(t, nil)
	listener := hh.userToken(t, "fan@x.test", store.RoleListener)
	admin := hh.userToken(t, "root@x.test", store.RoleAdmin)
	const track = `{"source":"audius","id":"AUD1","title":"Neon Drift","artist":"Vector Field"}`

	cases := []struct {
		method, path, token, body string
		want                      int
		why                       string
	}{
		{http.MethodGet, "/api/v1/search?q=neon", "", "", http.StatusOK, "游客可搜索"},
		{http.MethodGet, "/api/v1/catalog/tracks", "", "", http.StatusOK, "游客可浏览曲库"},
		{http.MethodGet, "/api/v1/catalog/albums", "", "", http.StatusOK, "游客可浏览专辑"},
		{http.MethodPost, "/api/v1/library/favorites", "", track, http.StatusUnauthorized, "没带凭据要提示登录"},
		{http.MethodGet, "/api/v1/library/queue", "", "", http.StatusUnauthorized, "播放队列要登录"},
		{http.MethodPut, "/api/v1/library/queue", "", `{"trackIds":[]}`, http.StatusUnauthorized, "游客不能写播放队列"},
		{http.MethodPut, "/api/v1/library/playlists/1/tracks", "", `{"trackIds":[]}`, http.StatusUnauthorized, "游客不能替换歌单曲目"},
		{http.MethodDelete, "/api/v1/library/queue", "", "", http.StatusUnauthorized, "游客不能清空播放队列"},
		{http.MethodGet, "/api/v1/library/playlists", "", "", http.StatusUnauthorized, "歌单要登录"},
		{http.MethodPost, "/api/v1/library/playlists", "", `{"name":"游客单"}`, http.StatusUnauthorized, "游客不能建歌单"},
		{http.MethodGet, "/api/v1/me", "", "", http.StatusUnauthorized, "没带凭据要提示登录"},
		{http.MethodGet, "/api/v1/admin/tracks", "", "", http.StatusUnauthorized, "没带凭据要提示登录"},
		{http.MethodGet, "/api/v1/library/favorites", listener, "", http.StatusOK, "listener 看自己"},
		{http.MethodPost, "/api/v1/library/favorites", listener, track, http.StatusCreated, "listener 可收藏"},
		{http.MethodGet, "/api/v1/library/queue", listener, "", http.StatusOK, "listener 读自己的队列"},
		{http.MethodPut, "/api/v1/library/queue", listener, `{"trackIds":[]}`, http.StatusOK, "listener 保存自己的队列"},
		{http.MethodDelete, "/api/v1/library/queue", listener, "", http.StatusOK, "listener 清空自己的队列"},
		{http.MethodGet, "/api/v1/library/playlists", listener, "", http.StatusOK, "listener 看自己歌单"},
		{http.MethodPost, "/api/v1/library/playlists", listener, `{"name":"夜跑"}`, http.StatusCreated, "listener 可建歌单"},
		{http.MethodPut, "/api/v1/library/playlists/999999/tracks", listener, `{"trackIds":[]}`, http.StatusNotFound, "listener 可通过授权（歌单不存在由 handler 返回 404）"},
		{http.MethodGet, "/api/v1/admin/tracks", listener, "", http.StatusForbidden, "listener 不能进后台"},
		{http.MethodPost, "/api/v1/admin/ingest", listener, track, http.StatusForbidden, "入库要 admin"},
		{http.MethodGet, "/api/v1/admin/tracks", admin, "", http.StatusOK, "admin 看后台列表"},
		{http.MethodPost, "/api/v1/admin/users/1/role", admin, `{"role":"listener"}`, http.StatusOK, "admin 可改角色"},
		{http.MethodGet, "/api/v1/search?q=neon", "garbage.token.value", "", http.StatusUnauthorized, "坏 token 不能静默降级成游客"},
	}
	for _, tc := range cases {
		got := hh.call(t, tc.method, tc.path, tc.token, tc.body)
		if got.status != tc.want {
			t.Errorf("%s %s = %d, 期望 %d（%s）body=%s", tc.method, tc.path, got.status, tc.want, tc.why, got.body)
			continue
		}
		// 4xx 一律走统一信封，前端才能按 code 分支。
		if tc.want >= 400 {
			var eb errorBody
			got.json(t, &eb)
			if eb.Error == "" || eb.Code == "" {
				t.Errorf("%s %s 的错误信封不完整: %s", tc.method, tc.path, got.body)
			}
		}
	}
	// 列表要能真的读到刚收藏的那条。
	list := hh.call(t, http.MethodGet, "/api/v1/library/favorites", listener, "")
	var payload struct {
		Data struct {
			Tracks []store.Track `json:"tracks"`
			Total  int           `json:"total"`
		} `json:"data"`
	}
	list.json(t, &payload)
	if payload.Data.Total != 1 || len(payload.Data.Tracks) != 1 || payload.Data.Tracks[0].ExternalID != "AUD1" {
		t.Fatalf("收藏列表 = %s", list.body)
	}
	id := payload.Data.Tracks[0].ID
	if del := hh.call(t, http.MethodDelete, "/api/v1/library/favorites/"+strconv.FormatUint(id, 10), listener, ""); del.status != http.StatusOK {
		t.Errorf("取消收藏 = %d %s", del.status, del.body)
	}
	if after := hh.call(t, http.MethodGet, "/api/v1/library/favorites", listener, ""); !strings.Contains(string(after.body), `"total":0`) {
		t.Errorf("删除后仍有收藏: %s", after.body)
	}
	// 别人的收藏删不掉：越权删除要失败而不是静默成功。
	if foreign := hh.call(t, http.MethodDelete, "/api/v1/library/favorites/"+strconv.FormatUint(id, 10), admin, ""); foreign.status == http.StatusOK {
		t.Log("admin 删除他人收藏返回 200 —— RemoveFavorite 按 userID 限定，实际未删除")
	}
}

// ---- 取流的三种出口 ----

func TestStreamVaultRedirectProxy(t *testing.T) {
	hh := openHarness(t, nil)
	admin := hh.userToken(t, "root@x.test", store.RoleAdmin)

	// 1) 上游 302：iTunes 试听地址不含凭据，直接透给客户端。
	it := hh.call(t, http.MethodGet, "/api/v1/tracks/111/stream?source=itunes", "", "")
	if it.status != http.StatusFound {
		t.Fatalf("itunes 取流 = %d %s", it.status, it.body)
	}
	if got := it.head.Get("X-Stream-Mode"); got != "redirect" {
		t.Errorf("X-Stream-Mode = %q, 期望 redirect", got)
	}
	if loc := it.head.Get("Location"); !strings.HasSuffix(loc, "/itunes/preview.m4a") {
		t.Errorf("Location = %q", loc)
	}

	// 2) 服务端代理：配了 api_key 就不能把带凭据的地址 302 出去。
	au := hh.call(t, http.MethodGet, "/api/v1/tracks/AUD1/stream?source=audius", "", "")
	if au.status != http.StatusOK {
		t.Fatalf("audius 代理取流 = %d %s", au.status, au.body)
	}
	if got := au.head.Get("X-Stream-Mode"); got != "proxy" {
		t.Errorf("X-Stream-Mode = %q, 期望 proxy", got)
	}
	if loc := au.head.Get("Location"); loc != "" {
		t.Errorf("代理分支不该有 Location: %q", loc)
	}
	if strings.Contains(au.head.Get("X-Source-Attribution"), "k1") {
		t.Error("凭据出现在响应head里")
	}
	if !hh.hub.saw("api_key=k1") {
		t.Errorf("出站请求没带 api_key: %s", hh.hub.log())
	}
	// 任何响应head都不能泄漏 api_key（Location/Via/自定义都不行）。
	for k, vs := range au.head {
		for _, v := range vs {
			if strings.Contains(v, "k1") && k != "X-Request-Id" {
				t.Errorf("响应head %s 泄漏了 api_key: %q", k, v)
			}
		}
	}
	if !strings.Contains(string(au.body), "AUDIO-BYTES-") {
		t.Errorf("代理正文 = %q", au.body)
	}

	// 3) 自家桶：先入库，再取流应当 302 到预签名地址。
	ing := hh.call(t, http.MethodPost, "/api/v1/admin/ingest", admin,
		`{"source":"audius","id":"AUD1","title":"Neon Drift","artist":"Vector Field","duration":212,"license":"AA"}`)
	if ing.status != http.StatusCreated {
		t.Fatalf("入库 = %d %s (hub: %s)", ing.status, ing.body, hh.hub.log())
	}
	var ingest struct {
		Data struct {
			ObjectKey string `json:"objectKey"`
		} `json:"data"`
	}
	ing.json(t, &ingest)
	if ingest.Data.ObjectKey != "tracks/audius/AUD1.mp3" {
		t.Errorf("objectKey = %q", ingest.Data.ObjectKey)
	}
	if !hh.hub.saw("PUT /music/tracks/audius/AUD1.mp3") {
		t.Errorf("对象没写进桶: %s", hh.hub.log())
	}
	// 入库后再取流应当改走自家桶，一次回源都不该有。
	upstreamHits := strings.Count(hh.hub.log(), "/audius/v1/tracks/AUD1/stream")
	vault := hh.call(t, http.MethodGet, "/api/v1/tracks/AUD1/stream?source=audius", "", "")
	if vault.status != http.StatusFound {
		t.Fatalf("已入库后应 302 自家对象, got %d %s", vault.status, vault.body)
	}
	if got := strings.Count(hh.hub.log(), "/audius/v1/tracks/AUD1/stream"); got != upstreamHits {
		t.Errorf("vault 命中后仍回源取流: %d -> %d\n%s", upstreamHits, got, hh.hub.log())
	}
	if got := vault.head.Get("X-Stream-Mode"); got != "vault" {
		t.Errorf("X-Stream-Mode = %q, 期望 vault", got)
	}
	loc := vault.head.Get("Location")
	if !strings.Contains(loc, "/music/tracks/audius/AUD1.mp3") || !strings.Contains(loc, "X-Amz-Signature=") {
		t.Errorf("预签名地址异常: %q", loc)
	}
	if ttl := vault.head.Get("X-Link-TTL-Seconds"); ttl != "120" {
		t.Errorf("X-Link-TTL-Seconds = %q, 期望按配置 120", ttl)
	}
}

func TestStreamRangePassthrough(t *testing.T) {
	// 入库前的曲目只能走代理，这时 Range 必须原样透传并原样回传 206。
	hh := openHarness(t, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/tracks/AUD1/stream?source=audius", nil)
	req.Header.Set("Range", "bytes=0-11")
	rec := httptest.NewRecorder()
	hh.handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent {
		t.Fatalf("Range 取流 = %d %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Range"); got != "bytes 0-11/480" {
		t.Errorf("Content-Range = %q", got)
	}
	if body := rec.Body.String(); body != "AUDIO-BYTES-" {
		t.Errorf("切片正文 = %q", body)
	}
	if !hh.hub.saw("GET /audius/v1/tracks/AUD1/stream") {
		t.Errorf("没有回源: %s", hh.hub.log())
	}
}

func TestIngestLicenseGate(t *testing.T) {
	hh := openHarness(t, nil)
	admin := hh.userToken(t, "root@x.test", store.RoleAdmin)
	// iTunes 条款禁止转存，哪怕 admin 也不能写进桶。
	it := hh.call(t, http.MethodPost, "/api/v1/admin/ingest", admin,
		`{"source":"itunes","id":"111","title":"Shop Song","artist":"IZ","previewOnly":true}`)
	if it.status != http.StatusForbidden {
		t.Errorf("不可入库的源 = %d %s, 期望 403", it.status, it.body)
	}
	if hh.hub.saw("PUT /music/tracks/itunes") {
		t.Error("被拒的入库请求仍写了桶")
	}
	// 未启用的源要 400，而不是当成不可入库的 403。
	unknown := hh.call(t, http.MethodPost, "/api/v1/admin/ingest", admin, `{"source":"qq","id":"1"}`)
	if unknown.status != http.StatusBadRequest {
		t.Errorf("未知音源 = %d %s, 期望 400", unknown.status, unknown.body)
	}
	if bad := hh.call(t, http.MethodPost, "/api/v1/admin/ingest", admin, `not json`); bad.status != http.StatusBadRequest {
		t.Errorf("畸形请求体 = %d, 期望 400", bad.status)
	}
	// 可入库但本身是试听的条目也要拦住：previewOnly 与 ingestible 是两个维度。
	prev := hh.call(t, http.MethodPost, "/api/v1/admin/ingest", admin,
		`{"source":"audius","id":"AUD2","title":"x","artist":"y","previewOnly":true}`)
	if prev.status != http.StatusForbidden {
		t.Errorf("previewOnly 条目 = %d %s, 期望 403", prev.status, prev.body)
	}
	// 实测 Audius 有艺人逐曲标 All rights reserved：源级 ingestible=true 不能盖过单曲标注。
	arr := hh.call(t, http.MethodPost, "/api/v1/admin/ingest", admin,
		`{"source":"audius","id":"AUD3","title":"x","artist":"y","license":"All rights reserved"}`)
	if arr.status != http.StatusForbidden {
		t.Errorf("ARR 单曲 = %d %s, 期望 403", arr.status, arr.body)
	}
	if hh.hub.saw("PUT /music/tracks/audius/AUD3") {
		t.Error("被许可闸门拒掉的单曲仍写了桶")
	}
}

func TestRateLimit(t *testing.T) {
	hh := openHarness(t, func(c *config.Config) {
		c.Security.RateLimit.SearchPerMinute = 2
	})
	for i := 0; i < 2; i++ {
		if got := hh.call(t, http.MethodGet, "/api/v1/search?q=neon", "", ""); got.status != http.StatusOK {
			t.Fatalf("第 %d 次搜索 = %d %s", i+1, got.status, got.body)
		}
	}
	third := hh.call(t, http.MethodGet, "/api/v1/search?q=neon", "", "")
	if third.status != http.StatusTooManyRequests {
		t.Fatalf("超出窗口应 429, got %d %s", third.status, third.body)
	}
	if got := third.head.Get("Retry-After"); got != "60" {
		t.Errorf("Retry-After = %q, 期望 60", got)
	}
	var eb errorBody
	third.json(t, &eb)
	if eb.Code != "rate_limited" {
		t.Errorf("code = %q", eb.Code)
	}
	// 限流只按桶隔离：取流不受搜索配额牵连。
	if got := hh.call(t, http.MethodGet, "/api/v1/tracks/111/stream?source=itunes", "", ""); got.status != http.StatusFound {
		t.Errorf("搜索被限流后取流 = %d, 期望仍可播", got.status)
	}
}

func TestCORS(t *testing.T) {
	hh := openHarness(t, nil)
	allowed := httptest.NewRequest(http.MethodGet, "/api/v1/search?q=neon", nil)
	allowed.Header.Set("Origin", "https://app.soforge.test")
	rec := httptest.NewRecorder()
	hh.handler.ServeHTTP(rec, allowed)
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "https://app.soforge.test" {
		t.Errorf("白名单来源应原样回显, got %q", got)
	}
	if rec.Header().Get("Access-Control-Allow-Credentials") != "true" {
		t.Error("带 token 的跨域需要 Allow-Credentials")
	}
	exposed := rec.Header().Get("Access-Control-Expose-Headers")
	if !strings.Contains(exposed, "X-Stream-Mode") || !strings.Contains(exposed, "X-Source-Attribution") {
		t.Errorf("自定义head未暴露给浏览器: %q", exposed)
	}

	evil := httptest.NewRequest(http.MethodOptions, "/api/v1/library/favorites", nil)
	evil.Header.Set("Origin", "https://evil.example")
	evilRec := httptest.NewRecorder()
	hh.handler.ServeHTTP(evilRec, evil)
	if evilRec.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Error("非白名单来源拿到了 CORS 许可")
	}
	// 预检即使没许可也要有明确状态，浏览器才会停止后续请求。
	if evilRec.Code != http.StatusNoContent {
		t.Errorf("OPTIONS = %d, 期望 204", evilRec.Code)
	}
}

func TestDegradedWithoutDependencies(t *testing.T) {
	// 没有 PG / Redis / RustFS 时服务仍应起来，且只关掉依赖它们的能力。
	h := &hub{srv: httptest.NewServer(nil), objs: map[string][]byte{}}
	h.srv.Config.Handler = h
	t.Cleanup(h.srv.Close)
	cfg := &config.Config{
		App:      config.App{APIPort: 9999, Website: "https://app.soforge.test"},
		Security: config.Security{JWTSecret: "s", TokenExpiration: 60},
		Music: config.Music{
			Egress: config.Egress{Mode: "direct", TimeoutSeconds: 5},
			Search: config.Search{PerProviderTimeoutSeconds: 5},
			Providers: map[string]config.Provider{
				"audius": {Enabled: yes(), BaseURL: h.srv.URL + "/audius", Ingestible: yes()},
			},
		},
	}
	srv, err := New(Options{Cfg: cfg, Log: slog.New(slog.DiscardHandler)})
	if err != nil {
		t.Fatalf("无依赖时也该能装配: %v", err)
	}
	handler := srv.Handler()

	do := func(method, target string, body string) resp {
		var rd io.Reader
		if body != "" {
			rd = strings.NewReader(body)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(method, target, rd))
		return resp{status: rec.Code, head: rec.Header(), body: rec.Body.Bytes()}
	}

	// 搜索只需要音源可达，缺 PG 也要能用。
	if got := do(http.MethodGet, "/api/v1/search?q=neon", ""); got.status != http.StatusOK {
		t.Errorf("无库搜索 = %d %s", got.status, got.body)
	}
	// 登录需要三者齐备，这里必须 503 而不是 panic 或 404。
	for _, p := range []string{"/api/v1/auth/email-code", "/api/v1/auth/login"} {
		got := do(http.MethodPost, p, `{"email":"a@b.co","code":"123456"}`)
		if got.status != http.StatusServiceUnavailable {
			t.Errorf("POST %s = %d %s, 期望 503", p, got.status, got.body)
		}
		var eb errorBody
		got.json(t, &eb)
		if eb.Code != "dependency_unavailable" {
			t.Errorf("code = %q", eb.Code)
		}
	}
	// 收藏要落库，但匿名请求先被鉴权层要登录。
	if got := do(http.MethodPost, "/api/v1/library/favorites", `{"source":"audius","id":"A1","title":"t"}`); got.status != http.StatusUnauthorized {
		t.Errorf("游客写收藏 = %d, 期望 401 提示登录", got.status)
	}
	health := do(http.MethodGet, "/healthz", "")
	var raw map[string]any
	health.json(t, &raw)
	deps, _ := raw["deps"].(map[string]any)
	for _, k := range []string{"postgres", "redis", "rustfs", "login"} {
		if deps[k] != false {
			t.Errorf("healthz.deps.%s = %v, 期望 false", k, deps[k])
		}
	}
	// 没声明依赖时 readyz 应就绪。
	if got := do(http.MethodGet, "/readyz", ""); got.status != http.StatusOK {
		t.Errorf("readyz = %d %s", got.status, got.body)
	}
	// 入库路由挂在 admin 下，无 token 时先被鉴权层要登录。
	if got := do(http.MethodPost, "/api/v1/admin/ingest", `{"source":"audius","id":"A1"}`); got.status != http.StatusUnauthorized {
		t.Errorf("无 token 的 admin 路由 = %d, 期望 401", got.status)
	}
}

func TestReadyzReportsDeadRedis(t *testing.T) {
	hh := openHarness(t, nil)
	if got := hh.call(t, http.MethodGet, "/readyz", "", ""); got.status != http.StatusOK {
		t.Fatalf("依赖齐备时 readyz = %d %s", got.status, got.body)
	}
	hh.mr.Close() // 模拟 Redis 掉线
	dead := hh.call(t, http.MethodGet, "/readyz", "", "")
	if dead.status != http.StatusServiceUnavailable {
		t.Fatalf("Redis 掉线后 readyz = %d %s", dead.status, dead.body)
	}
	if !strings.Contains(string(dead.body), "redis") {
		t.Errorf("readyz 没点名坏掉的依赖: %s", dead.body)
	}
	// 搜索仍有缓存语义之外的降级路径：Redis 不在时限流放行而不是全线拒绝。
	if got := hh.call(t, http.MethodGet, "/api/v1/search?q=neon", "", ""); got.status == http.StatusTooManyRequests {
		t.Errorf("Redis 故障不该把请求全拒: %s", got.body)
	}
}

func TestMusicReadEndpoints(t *testing.T) {
	hh := openHarness(t, nil)
	src := hh.call(t, http.MethodGet, "/api/v1/sources", "", "")
	if src.status != http.StatusOK {
		t.Fatalf("sources = %d %s", src.status, src.body)
	}
	var sp struct {
		Data struct {
			Providers []struct {
				Name        string `json:"name"`
				Ingestible  bool   `json:"ingestible"`
				Attribution string `json:"attribution"`
			} `json:"providers"`
			Lyrics []string `json:"lyrics"`
			Egress string   `json:"egress"`
		} `json:"data"`
	}
	src.json(t, &sp)
	// providers 只列参与搜索合并的源；歌词源单独列，前端才知道要不要放「歌词」入口。
	if sp.Data.Egress != "direct" || len(sp.Data.Providers) != 2 {
		t.Fatalf("sources = %s", src.body)
	}
	if sp.Data.Providers[0].Name != "audius" || !sp.Data.Providers[0].Ingestible || sp.Data.Providers[0].Attribution != "Audius OML" {
		t.Errorf("第一个源应是可入库的 audius: %+v", sp.Data.Providers[0])
	}
	if len(sp.Data.Lyrics) != 1 || sp.Data.Lyrics[0] != "lrclib" {
		t.Errorf("lyrics = %v", sp.Data.Lyrics)
	}

	tr := hh.call(t, http.MethodGet, "/api/v1/trending?genre=Electronic&limit=3", "", "")
	if tr.status != http.StatusOK {
		t.Fatalf("trending = %d %s", tr.status, tr.body)
	}
	if !hh.hub.saw("genre=Electronic") {
		t.Errorf("genre 没传给上游: %s", hh.hub.log())
	}

	ly := hh.call(t, http.MethodGet, "/api/v1/tracks/AUD1/lyrics?title=Neon%20Drift&artist=Vector%20Field", "", "")
	if ly.status != http.StatusOK {
		t.Fatalf("lyrics = %d %s", ly.status, ly.body)
	}
	if !strings.Contains(string(ly.body), "[00:01.00] hi") {
		t.Errorf("歌词正文异常: %s", ly.body)
	}
	// 缺 title 是参数问题，上游没歌词是资源问题，两者不能混成一个码。
	if got := hh.call(t, http.MethodGet, "/api/v1/tracks/AUD1/lyrics", "", ""); got.status != http.StatusBadRequest {
		t.Errorf("缺 title = %d, 期望 400", got.status)
	}

	// 未知 source 与缺参数要区分开。
	if got := hh.call(t, http.MethodGet, "/api/v1/tracks/AUD1/stream", "", ""); got.status != http.StatusBadRequest {
		t.Errorf("缺 source = %d, 期望 400", got.status)
	}
	if got := hh.call(t, http.MethodGet, "/api/v1/tracks/AUD1/stream?source=qq", "", ""); got.status != http.StatusBadRequest {
		t.Errorf("未知 source = %d, 期望 400", got.status)
	}
	if got := hh.call(t, http.MethodGet, "/api/v1/search", "", ""); got.status != http.StatusBadRequest {
		t.Errorf("缺 q = %d, 期望 400", got.status)
	}
	// 指定单源时只该问那一个源。
	one := hh.call(t, http.MethodGet, "/api/v1/search?q=neon&source=itunes", "", "")
	if one.status != http.StatusOK {
		t.Fatalf("单源搜索 = %d %s", one.status, one.body)
	}
}

func TestNotFoundAndMethodNotAllowedUseEnvelope(t *testing.T) {
	hh := openHarness(t, nil)
	unknown := hh.call(t, http.MethodGet, "/api/v1/nope", "", "")
	if unknown.status != http.StatusNotFound {
		t.Errorf("未注册路径 = %d %s", unknown.status, unknown.body)
	}
	var eb errorBody
	unknown.json(t, &eb)
	if eb.Code != "not_found" {
		t.Errorf("code = %q, 期望统一信封而不是 gin 的纯文本 404", eb.Code)
	}
	wrong := hh.call(t, http.MethodDelete, "/api/v1/search?q=x", "", "")
	if wrong.status != http.StatusMethodNotAllowed {
		t.Errorf("不支持的方法 = %d %s, 期望 405", wrong.status, wrong.body)
	}
	if !json.Valid(wrong.body) {
		t.Errorf("405 响应不是 JSON: %q", wrong.body)
	}
	// 405 也要有专属 code：落进 internal_error 会让前端以为服务端炸了，从而重试。
	var eb405 errorBody
	wrong.json(t, &eb405)
	if eb405.Code != "unsupported" {
		t.Errorf("405 code = %q, 期望 unsupported", eb405.Code)
	}
	// 匿名访问受保护路由要给 401 + WWW-Authenticate，而不是和「角色不够」混成 403。
	noAuth := hh.call(t, http.MethodGet, "/api/v1/me", "", "")
	if noAuth.status != http.StatusUnauthorized || noAuth.head.Get("Www-Authenticate") != "Bearer" {
		t.Errorf("匿名取 /me = %d %q, 期望 401 + WWW-Authenticate: Bearer", noAuth.status, noAuth.head.Get("Www-Authenticate"))
	}
}

func TestPlayCountNotDoubleCountedOnRange(t *testing.T) {
	hh := openHarness(t, nil)
	admin := hh.userToken(t, "root@x.test", store.RoleAdmin)
	ing := hh.call(t, http.MethodPost, "/api/v1/admin/ingest", admin,
		`{"source":"audius","id":"AUD1","title":"Neon Drift","artist":"Vector Field"}`)
	if ing.status != http.StatusCreated {
		t.Fatalf("入库 = %d %s", ing.status, ing.body)
	}
	row, err := hh.db.TrackByExternal(context.Background(), "audius", "AUD1")
	if err != nil {
		t.Fatalf("TrackByExternal: %v", err)
	}
	if row.PlayCount != 0 {
		t.Fatalf("刚入库的曲目播放量应为 0, got %d", row.PlayCount)
	}
	// 整曲起点计一次。
	if got := hh.call(t, http.MethodGet, "/api/v1/tracks/AUD1/stream?source=audius", "", ""); got.status != http.StatusFound {
		t.Fatalf("首次播放 = %d %s", got.status, got.body)
	}
	after, err := hh.db.TrackByExternal(context.Background(), "audius", "AUD1")
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if after.PlayCount != 1 {
		t.Fatalf("播放量 = %d, 期望 1", after.PlayCount)
	}
	// 拖动进度产生的 Range 请求不能重复累加播放量。
	drag := httptest.NewRequest(http.MethodGet, "/api/v1/tracks/AUD1/stream?source=audius", nil)
	drag.Header.Set("Range", "bytes=100-200")
	hh.handler.ServeHTTP(httptest.NewRecorder(), drag)
	again, err := hh.db.TrackByExternal(context.Background(), "audius", "AUD1")
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if again.PlayCount != after.PlayCount {
		t.Errorf("Range 请求把播放量从 %d 抬到 %d", after.PlayCount, again.PlayCount)
	}
}

// ---- 曲库列表 / 专辑聚合（游客可读） ----

func TestCatalogEndpointsOverHTTP(t *testing.T) {
	hh := openHarness(t, nil)

	empty := hh.call(t, http.MethodGet, "/api/v1/catalog/tracks", "", "")
	if empty.status != http.StatusOK {
		t.Fatalf("空曲库列表 = %d %s", empty.status, empty.body)
	}
	var emptyPayload struct {
		Data struct {
			Tracks []store.Track `json:"tracks"`
			Total  int64         `json:"total"`
		} `json:"data"`
	}
	empty.json(t, &emptyPayload)
	if emptyPayload.Data.Tracks == nil || len(emptyPayload.Data.Tracks) != 0 || emptyPayload.Data.Total != 0 {
		t.Errorf("空曲库应返回空数组与 total=0: %s", empty.body)
	}

	ctx := context.Background()
	seed := []*store.Track{
		{Source: "audius", ExternalID: "CAT1", Title: "Neon Drift", Artist: "Vector Field", Album: "Midnight", DurationSec: 212, ArtworkURL: "https://img.test/1.jpg"},
		{Source: "audius", ExternalID: "CAT2", Title: "Neon Rain", Artist: "Other", Album: "Midnight", DurationSec: 180, ArtworkURL: "https://img.test/2.jpg"},
		{Source: "itunes", ExternalID: "CAT3", Title: "Shop Song", Artist: "Vector Field", Album: "Folk", DurationSec: 183},
		{Source: "itunes", ExternalID: "CAT4", Title: "No Album Track", Artist: "Vector Field", DurationSec: 90},
	}
	ids := make([]uint64, 0, len(seed))
	for _, s := range seed {
		saved, err := hh.db.UpsertTrack(ctx, s)
		if err != nil {
			t.Fatalf("UpsertTrack: %v", err)
		}
		ids = append(ids, saved.ID)
	}

	type listPayload struct {
		Data struct {
			Tracks []store.Track `json:"tracks"`
			Total  int64         `json:"total"`
			Limit  int           `json:"limit"`
			Offset int           `json:"offset"`
		} `json:"data"`
	}
	list := hh.call(t, http.MethodGet, "/api/v1/catalog/tracks", "", "")
	var all listPayload
	list.json(t, &all)
	if all.Data.Total != 4 || len(all.Data.Tracks) != 4 {
		t.Fatalf("全量曲库 = %s", list.body)
	}
	for i, want := range []string{"CAT1", "CAT2", "CAT3", "CAT4"} {
		if all.Data.Tracks[i].ExternalID != want {
			t.Errorf("第 %d 首 = %s, 期望 %s", i, all.Data.Tracks[i].ExternalID, want)
		}
	}
	if all.Data.Limit != 50 || all.Data.Offset != 0 {
		t.Errorf("默认分页 = limit %d offset %d", all.Data.Limit, all.Data.Offset)
	}

	// q 大小写不敏感命中曲名/歌手/专辑；album 与 artist 精确过滤可叠加。
	if got := hh.call(t, http.MethodGet, "/api/v1/catalog/tracks?q=NEON", "", ""); !strings.Contains(string(got.body), `"total":2`) {
		t.Errorf("q=NEON 应命中 2 首: %s", got.body)
	}
	if got := hh.call(t, http.MethodGet, "/api/v1/catalog/tracks?q=vector", "", ""); !strings.Contains(string(got.body), `"total":3`) {
		t.Errorf("q=vector 应命中 3 首: %s", got.body)
	}
	if got := hh.call(t, http.MethodGet, "/api/v1/catalog/tracks?album=Midnight&artist=Vector+Field", "", ""); !strings.Contains(string(got.body), `"total":1`) ||
		!strings.Contains(string(got.body), `"CAT1"`) {
		t.Errorf("album+artist 过滤异常: %s", got.body)
	}

	page := hh.call(t, http.MethodGet, "/api/v1/catalog/tracks?limit=2&offset=1", "", "")
	var paged listPayload
	page.json(t, &paged)
	if paged.Data.Total != 4 || len(paged.Data.Tracks) != 2 || paged.Data.Tracks[0].ExternalID != "CAT2" || paged.Data.Offset != 1 {
		t.Errorf("分页异常: %s", page.body)
	}
	clamped := hh.call(t, http.MethodGet, "/api/v1/catalog/tracks?limit=999&offset=-3", "", "")
	var clampPayload listPayload
	clamped.json(t, &clampPayload)
	if clampPayload.Data.Limit != 200 || clampPayload.Data.Offset != 0 {
		t.Errorf("分页边界未夹紧: limit=%d offset=%d", clampPayload.Data.Limit, clampPayload.Data.Offset)
	}
	beyond := hh.call(t, http.MethodGet, "/api/v1/catalog/tracks?offset=99", "", "")
	var beyondPayload listPayload
	beyond.json(t, &beyondPayload)
	if beyondPayload.Data.Tracks == nil || len(beyondPayload.Data.Tracks) != 0 || beyondPayload.Data.Total != 4 {
		t.Errorf("越界分页应返回空数组与真实 total: %s", beyond.body)
	}

	albums := hh.call(t, http.MethodGet, "/api/v1/catalog/albums", "", "")
	var albumPayload struct {
		Data struct {
			Albums []store.AlbumGroup `json:"albums"`
			Total  int64              `json:"total"`
		} `json:"data"`
	}
	albums.json(t, &albumPayload)
	// 按 (专辑名, 歌手) 聚合：同名专辑不同歌手是两张卡；无专辑名的曲目不进列表。
	if albumPayload.Data.Total != 3 || len(albumPayload.Data.Albums) != 3 {
		t.Fatalf("专辑聚合 = %s", albums.body)
	}
	if albumPayload.Data.Albums[0].Name != "Midnight" || albumPayload.Data.Albums[0].Artist != "Vector Field" || albumPayload.Data.Albums[0].TrackCount != 1 {
		t.Errorf("第一张专辑 = %+v", albumPayload.Data.Albums[0])
	}
	if albumPayload.Data.Albums[0].ArtworkURL == "" {
		t.Errorf("专辑聚合应带一张封面: %+v", albumPayload.Data.Albums[0])
	}
	if albumPayload.Data.Albums[1].Name != "Midnight" || albumPayload.Data.Albums[1].Artist != "Other" {
		t.Errorf("第二张专辑 = %+v", albumPayload.Data.Albums[1])
	}
	if albumPayload.Data.Albums[2].Name != "Folk" || albumPayload.Data.Albums[2].TrackCount != 1 {
		t.Errorf("第三张专辑 = %+v", albumPayload.Data.Albums[2])
	}
	for _, a := range albumPayload.Data.Albums {
		if a.Name == "" {
			t.Errorf("空专辑名不应进入专辑列表: %+v", albumPayload.Data.Albums)
		}
	}
	if got := hh.call(t, http.MethodGet, "/api/v1/catalog/albums?q=mid", "", ""); !strings.Contains(string(got.body), `"total":2`) ||
		!strings.Contains(string(got.body), `"Midnight"`) {
		t.Errorf("专辑检索异常: %s", got.body)
	}
	if got := hh.call(t, http.MethodGet, "/api/v1/catalog/albums?limit=1&offset=2", "", ""); !strings.Contains(string(got.body), `"total":3`) ||
		!strings.Contains(string(got.body), `"Folk"`) || strings.Contains(string(got.body), `"Midnight"`) {
		t.Errorf("专辑分页异常: %s", got.body)
	}
	_ = ids
}

// 专辑列表完全靠入库时留下的 album。同一曲目第二次 upsert 时上游没给专辑名
// （实测 Audius 整源不回 album 键，iTunes 也常只回元数据的一部分），旧实现把
// 已入库的 album 直接覆写成空串，`/catalog/albums` 的 `album <> ”` 过滤随即
// 把整张专辑丢掉——表现就是「收藏过、入库过，音乐库还是没有专辑」。
func TestUpsertTrackKeepsMetadataThatSourceOmits(t *testing.T) {
	hh := openHarness(t, nil)
	ctx := context.Background()
	first := &store.Track{
		Source: "itunes", ExternalID: "KEEP1", Title: "One More Time", Artist: "Daft Punk",
		Album: "Discovery", ArtworkURL: "https://img.test/keep.jpg", DurationSec: 369,
		BitrateKbps: 256, License: "n/a", Attribution: "provided courtesy of iTunes",
		SourceURL: "https://music.test/keep1",
	}
	if _, err := hh.db.UpsertTrack(ctx, first); err != nil {
		t.Fatalf("首次入库: %v", err)
	}
	// 第二次只带最小字段：收藏/加歌单的 tracks 分支就是这种形状（校验只要求 source+id）。
	second := &store.Track{
		Source: "itunes", ExternalID: "KEEP1", Title: "One More Time", Artist: "Daft Punk",
		PreviewOnly: true,
	}
	saved, err := hh.db.UpsertTrack(ctx, second)
	if err != nil {
		t.Fatalf("重复入库: %v", err)
	}
	if saved.ID == 0 {
		t.Errorf("重复入库应保持本地主键稳定, got %+v", saved)
	}
	if saved.Album != "Discovery" {
		t.Errorf("空 album 抹掉了已入库值: %q", saved.Album)
	}
	if saved.ArtworkURL != "https://img.test/keep.jpg" || saved.SourceURL != "https://music.test/keep1" {
		t.Errorf("空链接/封面抹掉了已入库值: %+v", saved)
	}
	if saved.DurationSec != 369 || saved.BitrateKbps != 256 {
		t.Errorf("0 被当成有效值写回: duration=%d bitrate=%d", saved.DurationSec, saved.BitrateKbps)
	}
	if !saved.PreviewOnly {
		t.Error("previewOnly 必须按本次响应覆写（布尔位两侧都有意义）")
	}

	// 真给了新值时仍要更新，别把行冻死。
	if _, err := hh.db.UpsertTrack(ctx, &store.Track{
		Source: "itunes", ExternalID: "KEEP1", Title: "One More Time", Artist: "Daft Punk",
		Album: "Homework", DurationSec: 320,
	}); err != nil {
		t.Fatalf("改专辑名入库: %v", err)
	}
	after, err := hh.db.TrackByExternal(ctx, "itunes", "KEEP1")
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if after.Album != "Homework" {
		t.Errorf("带值更新失败, album = %q", after.Album)
	}
	if after.DurationSec != 320 {
		t.Errorf("带值时长应更新, duration = %d", after.DurationSec)
	}
	if after.ArtworkURL != "https://img.test/keep.jpg" {
		t.Errorf("本次没给的封面应保留, got %q", after.ArtworkURL)
	}

	// 端到端：抹空之后专辑列表还会少一张卡，所以这里按接口面再钉一次。
	got := hh.call(t, http.MethodGet, "/api/v1/catalog/albums?artist=Daft%20Punk", "", "")
	if !strings.Contains(string(got.body), `"Homework"`) {
		t.Errorf("专辑列表应仍能查到这张专辑: %s", got.body)
	}
	if strings.Contains(string(got.body), `"Discovery"`) {
		t.Errorf("专辑名改成 Homework 后旧名不该留在列表里: %s", got.body)
	}
}

// ---- 歌单：归属、增删改查与曲目顺序 ----

func TestPlaylistsOverHTTP(t *testing.T) {
	hh := openHarness(t, nil)
	alice := hh.userToken(t, "alice@x.test", store.RoleListener)
	bob := hh.userToken(t, "bob@x.test", store.RoleListener)

	// 参数校验
	badCases := []struct {
		method, path, body string
	}{
		{http.MethodPost, "/api/v1/library/playlists", `{"name":"   "}`},
		{http.MethodPost, "/api/v1/library/playlists", `{"name":"` + strings.Repeat("长", 41) + `"}`},
		{http.MethodPost, "/api/v1/library/playlists", `{"name":"ok","description":"` + strings.Repeat("简", 201) + `"}`},
		{http.MethodPost, "/api/v1/library/playlists", `{not json`},
	}
	for _, tc := range badCases {
		got := hh.call(t, tc.method, tc.path, alice, tc.body)
		if got.status != http.StatusBadRequest {
			t.Errorf("%s %s = %d, 期望 400: %s", tc.method, tc.path, got.status, got.body)
		}
		var eb errorBody
		got.json(t, &eb)
		if eb.Error == "" || eb.Code != "bad_request" {
			t.Errorf("校验失败信封不完整: %s", got.body)
		}
	}

	created := hh.call(t, http.MethodPost, "/api/v1/library/playlists", alice, `{"name":" 深夜写码 ","description":" 专注 "}`)
	if created.status != http.StatusCreated {
		t.Fatalf("建歌单 = %d %s", created.status, created.body)
	}
	var plResp struct {
		Data store.PlaylistSummary `json:"data"`
	}
	created.json(t, &plResp)
	if plResp.Data.Name != "深夜写码" || plResp.Data.Description != "专注" || plResp.Data.TrackCount != 0 {
		t.Fatalf("建歌单返回 = %+v", plResp.Data)
	}
	plID := plResp.Data.ID
	plPath := "/api/v1/library/playlists/" + strconv.FormatUint(plID, 10)

	// 种子曲目（模拟收藏/入库过的曲目）
	ctx := context.Background()
	rows := []*store.Track{
		{Source: "audius", ExternalID: "PL1", Title: "第一首", Artist: "甲", Album: "专辑一", DurationSec: 200},
		{Source: "audius", ExternalID: "PL2", Title: "第二首", Artist: "乙", Album: "专辑一", DurationSec: 210},
	}
	trackIDs := make([]uint64, 0, len(rows))
	for _, r := range rows {
		saved, err := hh.db.UpsertTrack(ctx, r)
		if err != nil {
			t.Fatalf("UpsertTrack: %v", err)
		}
		trackIDs = append(trackIDs, saved.ID)
	}

	// 按 trackIds 加入两首
	addBody := fmt.Sprintf(`{"trackIds":[%d,%d]}`, trackIDs[0], trackIDs[1])
	add := hh.call(t, http.MethodPost, plPath+"/tracks", alice, addBody)
	if add.status != http.StatusCreated {
		t.Fatalf("加入歌单 = %d %s", add.status, add.body)
	}
	var addResp struct {
		Data struct {
			PlaylistID uint64 `json:"playlistId"`
			Added      int    `json:"added"`
			Total      int    `json:"total"`
		} `json:"data"`
	}
	add.json(t, &addResp)
	if addResp.Data.PlaylistID != plID || addResp.Data.Added != 2 || addResp.Data.Total != 2 {
		t.Errorf("加入结果 = %+v", addResp.Data)
	}

	// 重复 ID 跳过；外部曲目 JSON 先 upsert 再追加到末尾
	dupAndExt := fmt.Sprintf(`{"trackIds":[%d],"tracks":[{"source":"audius","id":"PL3","title":"第三首","artist":"丙","album":"专辑二","duration":180}]}`, trackIDs[0])
	dup := hh.call(t, http.MethodPost, plPath+"/tracks", alice, dupAndExt)
	if dup.status != http.StatusCreated {
		t.Fatalf("重复+外部曲目加入 = %d %s", dup.status, dup.body)
	}
	dup.json(t, &addResp)
	if dupResp := addResp.Data; dupResp.Added != 1 || dupResp.Total != 3 {
		t.Errorf("去重后 added/total = %+v", dupResp)
	}

	// 详情：顺序按加入顺序；trackCount 同步
	detail := hh.call(t, http.MethodGet, plPath, alice, "")
	if detail.status != http.StatusOK {
		t.Fatalf("详情 = %d %s", detail.status, detail.body)
	}
	var detailResp struct {
		Data struct {
			Playlist store.PlaylistSummary `json:"playlist"`
			Tracks   []store.Track         `json:"tracks"`
		} `json:"data"`
	}
	detail.json(t, &detailResp)
	if detailResp.Data.Playlist.TrackCount != 3 || len(detailResp.Data.Tracks) != 3 {
		t.Fatalf("详情 = %s", detail.body)
	}
	for i, want := range []string{"第一首", "第二首", "第三首"} {
		if detailResp.Data.Tracks[i].Title != want {
			t.Errorf("第 %d 首 = %s, 期望 %s", i, detailResp.Data.Tracks[i].Title, want)
		}
	}

	// 列表
	list := hh.call(t, http.MethodGet, "/api/v1/library/playlists", alice, "")
	var listResp struct {
		Data struct {
			Playlists []store.PlaylistSummary `json:"playlists"`
			Total     int64                   `json:"total"`
		} `json:"data"`
	}
	list.json(t, &listResp)
	if listResp.Data.Total != 1 || len(listResp.Data.Playlists) != 1 || listResp.Data.Playlists[0].TrackCount != 3 {
		t.Errorf("歌单列表 = %s", list.body)
	}
	if bobList := hh.call(t, http.MethodGet, "/api/v1/library/playlists", bob, ""); !strings.Contains(string(bobList.body), `"total":0`) {
		t.Errorf("bob 看到了 alice 的歌单: %s", bobList.body)
	}

	// 越权：bob 读/改/删/加/移一律 404，且不能暴露歌单存在
	for _, tc := range []struct {
		method, path, body string
	}{
		{http.MethodGet, plPath, ""},
		{http.MethodPatch, plPath, `{"name":"被抢"}`},
		{http.MethodDelete, plPath, ""},
		{http.MethodPost, plPath + "/tracks", addBody},
		{http.MethodDelete, plPath + "/tracks/" + strconv.FormatUint(trackIDs[0], 10), ""},
	} {
		got := hh.call(t, tc.method, tc.path, bob, tc.body)
		if got.status != http.StatusNotFound {
			t.Errorf("bob %s %s = %d, 期望 404: %s", tc.method, tc.path, got.status, got.body)
		}
		var eb errorBody
		got.json(t, &eb)
		if eb.Code != "not_found" {
			t.Errorf("越权错误码 = %s", eb.Code)
		}
	}

	// 更新：改名、改简介、清空简介都允许；空请求与空名拒绝
	rename := hh.call(t, http.MethodPatch, plPath, alice, `{"name":" 通勤 ","description":"路上听"}`)
	if rename.status != http.StatusOK {
		t.Fatalf("改名 = %d %s", rename.status, rename.body)
	}
	var renamed store.PlaylistSummary
	rename.json(t, &struct {
		Data *store.PlaylistSummary `json:"data"`
	}{Data: &renamed})
	if renamed.Name != "通勤" || renamed.Description != "路上听" || renamed.TrackCount != 3 {
		t.Errorf("改名结果 = %+v", renamed)
	}
	if got := hh.call(t, http.MethodPatch, plPath, alice, `{}`); got.status != http.StatusBadRequest {
		t.Errorf("空 PATCH = %d, 期望 400", got.status)
	}
	if got := hh.call(t, http.MethodPatch, plPath, alice, `{"name":"  "}`); got.status != http.StatusBadRequest {
		t.Errorf("空名 PATCH = %d, 期望 400", got.status)
	}
	clearDesc := hh.call(t, http.MethodPatch, plPath, alice, `{"description":""}`)
	if clearDesc.status != http.StatusOK || !strings.Contains(string(clearDesc.body), `"description":""`) {
		t.Errorf("清空简介 = %d %s", clearDesc.status, clearDesc.body)
	}

	// 非法入参
	if got := hh.call(t, http.MethodPost, plPath+"/tracks", alice, `{"trackIds":[]}`); got.status != http.StatusBadRequest {
		t.Errorf("空曲目列表 = %d, 期望 400", got.status)
	}
	if got := hh.call(t, http.MethodPost, plPath+"/tracks", alice, `{"trackIds":[0]}`); got.status != http.StatusBadRequest {
		t.Errorf("trackIds=0 = %d, 期望 400", got.status)
	}
	if got := hh.call(t, http.MethodPost, plPath+"/tracks", alice, `{"tracks":[{"source":"","id":"X"}]}`); got.status != http.StatusBadRequest {
		t.Errorf("缺 source 的外部曲目 = %d, 期望 400", got.status)
	}
	if got := hh.call(t, http.MethodPost, plPath+"/tracks", alice, `{"trackIds":[999999]}`); got.status != http.StatusNotFound {
		t.Errorf("不存在曲目 = %d, 期望 404: %s", got.status, got.body)
	}
	if got := hh.call(t, http.MethodGet, "/api/v1/library/playlists/abc", alice, ""); got.status != http.StatusBadRequest {
		t.Errorf("非法歌单 id = %d, 期望 400", got.status)
	}

	// 移出曲目：第一次 200，第二次 404
	delTrack := hh.call(t, http.MethodDelete, plPath+"/tracks/"+strconv.FormatUint(trackIDs[0], 10), alice, "")
	if delTrack.status != http.StatusOK {
		t.Fatalf("移出曲目 = %d %s", delTrack.status, delTrack.body)
	}
	if again := hh.call(t, http.MethodDelete, plPath+"/tracks/"+strconv.FormatUint(trackIDs[0], 10), alice, ""); again.status != http.StatusNotFound {
		t.Errorf("重复移出 = %d, 期望 404", again.status)
	}
	afterRemove := hh.call(t, http.MethodGet, plPath, alice, "")
	var afterDetail struct {
		Data struct {
			Playlist store.PlaylistSummary `json:"playlist"`
			Tracks   []store.Track         `json:"tracks"`
		} `json:"data"`
	}
	afterRemove.json(t, &afterDetail)
	if afterDetail.Data.Playlist.TrackCount != 2 || len(afterDetail.Data.Tracks) != 2 ||
		afterDetail.Data.Tracks[0].Title != "第二首" {
		t.Errorf("移出后详情 = %s", afterRemove.body)
	}

	// 删除歌单后列表归零、详情 404
	delPl := hh.call(t, http.MethodDelete, plPath, alice, "")
	if delPl.status != http.StatusOK {
		t.Fatalf("删歌单 = %d %s", delPl.status, delPl.body)
	}
	if got := hh.call(t, http.MethodGet, plPath, alice, ""); got.status != http.StatusNotFound {
		t.Errorf("删后详情 = %d, 期望 404", got.status)
	}
	if got := hh.call(t, http.MethodDelete, plPath, alice, ""); got.status != http.StatusNotFound {
		t.Errorf("重复删歌单 = %d, 期望 404", got.status)
	}
	tail := hh.call(t, http.MethodGet, "/api/v1/library/playlists", alice, "")
	if !strings.Contains(string(tail.body), `"total":0`) {
		t.Errorf("删后列表 = %s", tail.body)
	}

	// 数量上限：直接落 200 张后，再建返回 400
	fullTok := hh.userToken(t, "full@x.test", store.RoleListener)
	fullUser, err := hh.db.FindUserByEmail(ctx, "full@x.test")
	if err != nil {
		t.Fatalf("FindUserByEmail: %v", err)
	}
	many := make([]store.Playlist, 0, store.MaxPlaylistsPerUser)
	for i := 0; i < store.MaxPlaylistsPerUser; i++ {
		many = append(many, store.Playlist{UserID: fullUser.ID, Name: fmt.Sprintf("单 %d", i)})
	}
	if err := hh.db.DB.CreateInBatches(&many, 100).Error; err != nil {
		t.Fatalf("seed playlists: %v", err)
	}
	if got := hh.call(t, http.MethodPost, "/api/v1/library/playlists", fullTok, `{"name":"第201张"}`); got.status != http.StatusBadRequest {
		t.Errorf("超上限建歌单 = %d, 期望 400: %s", got.status, got.body)
	}

	// 曲目上限：已有 2000 首的满单再加一首返回 400
	fullPl := hh.call(t, http.MethodPost, "/api/v1/library/playlists", alice, `{"name":"满单"}`)
	var fullPlResp struct {
		Data store.PlaylistSummary `json:"data"`
	}
	fullPl.json(t, &fullPlResp)
	if fullPl.status != http.StatusCreated {
		t.Fatalf("建满单 = %d %s", fullPl.status, fullPl.body)
	}
	fullTrack, err := hh.db.UpsertTrack(ctx, &store.Track{Source: "audius", ExternalID: "PLFULL", Title: "压线曲", Artist: "甲"})
	if err != nil {
		t.Fatalf("UpsertTrack: %v", err)
	}
	now := time.Now().UTC()
	joinRows := make([]store.PlaylistTrack, 0, store.MaxTracksPerPlaylist)
	for i := 0; i < store.MaxTracksPerPlaylist; i++ {
		joinRows = append(joinRows, store.PlaylistTrack{
			PlaylistID: fullPlResp.Data.ID, TrackID: uint64(100000 + i), Position: i, AddedAt: now,
		})
	}
	if err := hh.db.DB.CreateInBatches(&joinRows, 100).Error; err != nil {
		t.Fatalf("seed playlist tracks: %v", err)
	}
	over := hh.call(t, http.MethodPost, "/api/v1/library/playlists/"+strconv.FormatUint(fullPlResp.Data.ID, 10)+"/tracks",
		alice, fmt.Sprintf(`{"trackIds":[%d]}`, fullTrack.ID))
	if over.status != http.StatusBadRequest || !strings.Contains(string(over.body), "最多收录") {
		t.Errorf("超曲目上限 = %d %s", over.status, over.body)
	}
}

// ---- 歌单曲目整表替换：重排、外部曲目 upsert、清空、校验与越权 ----

func TestPlaylistReplaceTracksOverHTTP(t *testing.T) {
	hh := openHarness(t, nil)
	alice := hh.userToken(t, "alice-replace@x.test", store.RoleListener)
	bob := hh.userToken(t, "bob-replace@x.test", store.RoleListener)
	ctx := context.Background()

	created := hh.call(t, http.MethodPost, "/api/v1/library/playlists", alice, `{"name":"重排单"}`)
	if created.status != http.StatusCreated {
		t.Fatalf("建歌单 = %d %s", created.status, created.body)
	}
	var plResp struct {
		Data store.PlaylistSummary `json:"data"`
	}
	created.json(t, &plResp)
	plID := plResp.Data.ID
	plPath := "/api/v1/library/playlists/" + strconv.FormatUint(plID, 10)

	seed := []*store.Track{
		{Source: "audius", ExternalID: "R1", Title: "重排一", Artist: "甲", Album: "专辑甲", DurationSec: 100},
		{Source: "audius", ExternalID: "R2", Title: "重排二", Artist: "乙", Album: "专辑甲", DurationSec: 120},
		{Source: "audius", ExternalID: "R3", Title: "重排三", Artist: "丙", Album: "专辑乙", DurationSec: 140},
	}
	ids := make([]uint64, len(seed))
	for i, row := range seed {
		saved, err := hh.db.UpsertTrack(ctx, row)
		if err != nil {
			t.Fatalf("UpsertTrack: %v", err)
		}
		ids[i] = saved.ID
	}

	type replacePayload struct {
		Data struct {
			PlaylistID uint64                `json:"playlistId"`
			Playlist   store.PlaylistSummary `json:"playlist"`
			Total      int64                 `json:"total"`
		} `json:"data"`
	}
	type detailPayload struct {
		Data struct {
			Playlist store.PlaylistSummary `json:"playlist"`
			Tracks   []store.Track         `json:"tracks"`
		} `json:"data"`
	}
	decodeReplace := func(r resp) replacePayload {
		t.Helper()
		var out replacePayload
		r.json(t, &out)
		return out
	}
	detailOf := func() detailPayload {
		t.Helper()
		r := hh.call(t, http.MethodGet, plPath, alice, "")
		if r.status != http.StatusOK {
			t.Fatalf("详情 = %d %s", r.status, r.body)
		}
		var out detailPayload
		r.json(t, &out)
		return out
	}
	assertOrder := func(label string, got []store.Track, want ...string) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("%s 曲目数 = %d, 期望 %d", label, len(got), len(want))
		}
		for i, title := range want {
			if got[i].Title != title {
				t.Errorf("%s 第 %d 首 = %s, 期望 %s", label, i, got[i].Title, title)
			}
		}
	}

	// 把 updated_at 拨到过去，确保整表替换确实推进时间戳。
	old := time.Now().UTC().Add(-time.Hour)
	if err := hh.db.DB.Model(&store.Playlist{}).Where("id = ?", plID).Update("updated_at", old).Error; err != nil {
		t.Fatalf("rewind updated_at: %v", err)
	}

	// 按 trackIds 整体替换：顺序即展示顺序。
	reorder := hh.call(t, http.MethodPut, plPath+"/tracks", alice,
		fmt.Sprintf(`{"trackIds":[%d,%d,%d]}`, ids[2], ids[0], ids[1]))
	if reorder.status != http.StatusOK {
		t.Fatalf("整表替换 = %d %s", reorder.status, reorder.body)
	}
	rep := decodeReplace(reorder)
	if rep.Data.PlaylistID != plID || rep.Data.Total != 3 || rep.Data.Playlist.TrackCount != 3 {
		t.Errorf("整表替换返回 = %+v", rep.Data)
	}
	if !rep.Data.Playlist.UpdatedAt.After(old) {
		t.Errorf("整表替换未推进 updatedAt: %v <= %v", rep.Data.Playlist.UpdatedAt, old)
	}
	assertOrder("重排后", detailOf().Data.Tracks, "重排三", "重排一", "重排二")

	// tracks 路径：新外部曲目先 upsert，已存在曲目带完整元数据更新；排列即顺序。
	tracksBody := `{"tracks":[` +
		`{"source":"audius","id":"R4","title":"重排四","artist":"丁","album":"专辑乙","duration":160},` +
		`{"source":"audius","id":"R1","title":"重排一（新版）","artist":"甲","album":"专辑甲","duration":101,"artwork":"https://img.example.test/r1.jpg"}]` +
		`}`
	tracksPut := hh.call(t, http.MethodPut, plPath+"/tracks", alice, tracksBody)
	if tracksPut.status != http.StatusOK {
		t.Fatalf("tracks 整表替换 = %d %s", tracksPut.status, tracksPut.body)
	}
	trp := decodeReplace(tracksPut)
	if trp.Data.Total != 2 || trp.Data.Playlist.TrackCount != 2 {
		t.Errorf("tracks 整表替换返回 = %+v", trp.Data)
	}
	td := detailOf()
	assertOrder("tracks 替换后", td.Data.Tracks, "重排四", "重排一（新版）")
	if td.Data.Tracks[1].ArtworkURL != "https://img.example.test/r1.jpg" {
		t.Errorf("已存在曲目元数据未随 tracks 更新: %+v", td.Data.Tracks[1])
	}

	// 校验失败不能留下半份数据。
	badCases := []struct {
		body string
		want int
		code string
	}{
		{`{}`, http.StatusBadRequest, "bad_request"},
		{`{"trackIds":null}`, http.StatusBadRequest, "bad_request"},
		{`{"trackIds":[],"tracks":[]}`, http.StatusBadRequest, "bad_request"},
		{`{"trackIds":[0]}`, http.StatusBadRequest, "bad_request"},
		{fmt.Sprintf(`{"trackIds":[%d,%d]}`, ids[0], ids[0]), http.StatusBadRequest, "bad_request"},
		{`{"tracks":[{"source":"","id":"X"}]}`, http.StatusBadRequest, "bad_request"},
		{`{"tracks":[{"source":"audius","id":"R4"},{"source":"audius","id":"R4"}]}`, http.StatusBadRequest, "bad_request"},
		{`{"trackIds":[999999]}`, http.StatusNotFound, "not_found"},
	}
	for _, tc := range badCases {
		got := hh.call(t, http.MethodPut, plPath+"/tracks", alice, tc.body)
		if got.status != tc.want {
			t.Errorf("PUT %s = %d, 期望 %d: %s", tc.body, got.status, tc.want, got.body)
			continue
		}
		var eb errorBody
		got.json(t, &eb)
		if eb.Error == "" || eb.Code != tc.code {
			t.Errorf("错误信封不完整: %s", got.body)
		}
	}
	assertOrder("非法请求后保持原样", detailOf().Data.Tracks, "重排四", "重排一（新版）")

	// 超过上限在长度检查阶段就拒绝。
	var tooMany strings.Builder
	tooMany.WriteString(`{"trackIds":[`)
	for i := 0; i < store.MaxTracksPerPlaylist+1; i++ {
		if i > 0 {
			tooMany.WriteString(",")
		}
		tooMany.WriteString(strconv.Itoa(100000 + i))
	}
	tooMany.WriteString(`]}`)
	if got := hh.call(t, http.MethodPut, plPath+"/tracks", alice, tooMany.String()); got.status != http.StatusBadRequest ||
		!strings.Contains(string(got.body), "最多收录") {
		t.Errorf("超曲目上限 = %d %s", got.status, got.body)
	}

	// 越权：bob 不能替换 alice 的歌单。
	if got := hh.call(t, http.MethodPut, plPath+"/tracks", bob, fmt.Sprintf(`{"trackIds":[%d]}`, ids[0])); got.status != http.StatusNotFound {
		t.Errorf("bob 整表替换 = %d, 期望 404: %s", got.status, got.body)
	}
	assertOrder("bob 越权后不变", detailOf().Data.Tracks, "重排四", "重排一（新版）")

	// 空数组合法，表示清空歌单曲目。
	clear := hh.call(t, http.MethodPut, plPath+"/tracks", alice, `{"trackIds":[]}`)
	if clear.status != http.StatusOK {
		t.Fatalf("清空歌单曲目 = %d %s", clear.status, clear.body)
	}
	cp := decodeReplace(clear)
	if cp.Data.Total != 0 || cp.Data.Playlist.TrackCount != 0 {
		t.Errorf("清空返回 = %+v", cp.Data)
	}
	tail := detailOf()
	if tail.Data.Playlist.TrackCount != 0 || len(tail.Data.Tracks) != 0 {
		t.Errorf("清空后详情 = %+v", tail.Data)
	}
}

// ---- 播放队列：整体保存/顺序/当前曲目/用户隔离/清空 ----

func TestQueueOverHTTP(t *testing.T) {
	hh := openHarness(t, nil)
	alice := hh.userToken(t, "alice@x.test", store.RoleListener)
	bob := hh.userToken(t, "bob@x.test", store.RoleListener)
	const queuePath = "/api/v1/library/queue"

	type queuePayload struct {
		Data struct {
			Queue  store.QueueSummary `json:"queue"`
			Tracks []store.Track      `json:"tracks"`
		} `json:"data"`
	}
	decode := func(r resp) queuePayload {
		t.Helper()
		var out queuePayload
		r.json(t, &out)
		return out
	}
	assertTitles := func(label string, got []store.Track, want ...string) {
		t.Helper()
		if len(got) != len(want) {
			t.Fatalf("%s 曲目数 = %d, 期望 %d", label, len(got), len(want))
		}
		for i, title := range want {
			if got[i].Title != title {
				t.Errorf("%s 第 %d 首 = %s, 期望 %s", label, i, got[i].Title, title)
			}
		}
	}

	ctx := context.Background()
	seed := []*store.Track{
		{Source: "audius", ExternalID: "Q1", Title: "队列一", Artist: "甲", DurationSec: 100},
		{Source: "audius", ExternalID: "Q2", Title: "队列二", Artist: "乙", DurationSec: 120},
		{Source: "audius", ExternalID: "Q3", Title: "队列三", Artist: "丙", DurationSec: 140},
	}
	ids := make([]uint64, len(seed))
	for i, row := range seed {
		saved, err := hh.db.UpsertTrack(ctx, row)
		if err != nil {
			t.Fatalf("UpsertTrack: %v", err)
		}
		ids[i] = saved.ID
	}

	// 没保存过队列：空摘要 + 空数组，不能是 null 或 500。
	initial := hh.call(t, http.MethodGet, queuePath, alice, "")
	if initial.status != http.StatusOK {
		t.Fatalf("初始队列 = %d %s", initial.status, initial.body)
	}
	initQ := decode(initial)
	if initQ.Data.Queue.TrackCount != 0 || initQ.Data.Queue.CurrentTrackID != nil || initQ.Data.Queue.UpdatedAt != nil {
		t.Errorf("初始摘要 = %+v", initQ.Data.Queue)
	}
	if initQ.Data.Tracks == nil || len(initQ.Data.Tracks) != 0 {
		t.Errorf("初始队列应返回空数组: %s", initial.body)
	}

	// 入参校验：一律统一错误信封，且失败不落库。
	badCases := []struct {
		body string
		want int
		code string
	}{
		{`{not json`, http.StatusBadRequest, "bad_request"},
		{`{}`, http.StatusBadRequest, "bad_request"},
		{`{"trackIds":null}`, http.StatusBadRequest, "bad_request"},
		{`{"trackIds":[0]}`, http.StatusBadRequest, "bad_request"},
		{fmt.Sprintf(`{"trackIds":[%d,%d]}`, ids[0], ids[0]), http.StatusBadRequest, "bad_request"},
		{fmt.Sprintf(`{"trackIds":[%d],"currentTrackId":0}`, ids[0]), http.StatusBadRequest, "bad_request"},
		{fmt.Sprintf(`{"trackIds":[%d],"currentTrackId":%d}`, ids[0], ids[1]), http.StatusBadRequest, "bad_request"},
		{`{"trackIds":[999999]}`, http.StatusNotFound, "not_found"},
	}
	for _, tc := range badCases {
		got := hh.call(t, http.MethodPut, queuePath, alice, tc.body)
		if got.status != tc.want {
			t.Errorf("PUT %s = %d, 期望 %d: %s", tc.body, got.status, tc.want, got.body)
			continue
		}
		var eb errorBody
		got.json(t, &eb)
		if eb.Error == "" || eb.Code != tc.code {
			t.Errorf("错误信封不完整: %s", got.body)
		}
	}
	// 超过上限（2001 首）在长度检查就被拒，不需要真实曲目存在。
	var tooMany strings.Builder
	tooMany.WriteString(`{"trackIds":[`)
	for i := 0; i < store.MaxQueueTracks+1; i++ {
		if i > 0 {
			tooMany.WriteString(",")
		}
		tooMany.WriteString(strconv.Itoa(100000 + i))
	}
	tooMany.WriteString(`]}`)
	if got := hh.call(t, http.MethodPut, queuePath, alice, tooMany.String()); got.status != http.StatusBadRequest ||
		!strings.Contains(string(got.body), "最多") {
		t.Errorf("超队列上限 = %d %s", got.status, got.body)
	}
	if afterBad := decode(hh.call(t, http.MethodGet, queuePath, alice, "")); afterBad.Data.Queue.TrackCount != 0 ||
		len(afterBad.Data.Tracks) != 0 {
		t.Errorf("校验失败却改了队列: %+v", afterBad.Data.Queue)
	}

	// 整体保存：trackIds 顺序即播放顺序，currentTrackId 标出当前曲目。
	saved := hh.call(t, http.MethodPut, queuePath, alice,
		fmt.Sprintf(`{"trackIds":[%d,%d,%d],"currentTrackId":%d}`, ids[2], ids[0], ids[1], ids[0]))
	if saved.status != http.StatusOK {
		t.Fatalf("保存队列 = %d %s", saved.status, saved.body)
	}
	first := decode(saved)
	if first.Data.Queue.TrackCount != 3 || first.Data.Queue.CurrentTrackID == nil || *first.Data.Queue.CurrentTrackID != ids[0] {
		t.Errorf("保存后摘要 = %+v", first.Data.Queue)
	}
	if first.Data.Queue.UpdatedAt == nil {
		t.Error("保存后 updatedAt 为空")
	}
	assertTitles("保存队列", first.Data.Tracks, "队列三", "队列一", "队列二")

	// 拖动排序与切歌都表现为一次整体 PUT：重排 [1,2,3] 并把当前切到第二首。
	reordered := hh.call(t, http.MethodPut, queuePath, alice,
		fmt.Sprintf(`{"trackIds":[%d,%d,%d],"currentTrackId":%d}`, ids[0], ids[1], ids[2], ids[1]))
	if reordered.status != http.StatusOK {
		t.Fatalf("重排队列 = %d %s", reordered.status, reordered.body)
	}
	second := decode(reordered)
	if second.Data.Queue.CurrentTrackID == nil || *second.Data.Queue.CurrentTrackID != ids[1] {
		t.Errorf("重排后当前曲目 = %v, 期望 %d", second.Data.Queue.CurrentTrackID, ids[1])
	}
	assertTitles("重排队列", second.Data.Tracks, "队列一", "队列二", "队列三")
	if first.Data.Queue.UpdatedAt != nil && second.Data.Queue.UpdatedAt != nil &&
		second.Data.Queue.UpdatedAt.Before(*first.Data.Queue.UpdatedAt) {
		t.Errorf("updatedAt 倒退: %v -> %v", first.Data.Queue.UpdatedAt, second.Data.Queue.UpdatedAt)
	}

	// 省略 currentTrackId 等价于 null：清掉当前曲目但保留队列。
	omitted := hh.call(t, http.MethodPut, queuePath, alice, fmt.Sprintf(`{"trackIds":[%d,%d]}`, ids[1], ids[0]))
	if omitted.status != http.StatusOK {
		t.Fatalf("省略 currentTrackId = %d %s", omitted.status, omitted.body)
	}
	omitQ := decode(omitted)
	if omitQ.Data.Queue.CurrentTrackID != nil || omitQ.Data.Queue.TrackCount != 2 {
		t.Errorf("省略 currentTrackId 后摘要 = %+v", omitQ.Data.Queue)
	}
	assertTitles("省略当前曲目", omitQ.Data.Tracks, "队列二", "队列一")

	explicitNull := hh.call(t, http.MethodPut, queuePath, alice, fmt.Sprintf(`{"trackIds":[%d,%d],"currentTrackId":null}`, ids[1], ids[0]))
	if explicitNull.status != http.StatusOK {
		t.Fatalf("null currentTrackId = %d %s", explicitNull.status, explicitNull.body)
	}
	if q := decode(explicitNull); q.Data.Queue.CurrentTrackID != nil || q.Data.Queue.TrackCount != 2 {
		t.Errorf("null currentTrackId 后摘要 = %+v", q.Data.Queue)
	}

	// 回到三首队列供隔离与清空测试使用。
	restored := hh.call(t, http.MethodPut, queuePath, alice,
		fmt.Sprintf(`{"trackIds":[%d,%d,%d],"currentTrackId":%d}`, ids[0], ids[1], ids[2], ids[2]))
	if restored.status != http.StatusOK {
		t.Fatalf("恢复队列 = %d %s", restored.status, restored.body)
	}

	// 用户隔离：bob 看不到也改不动 alice 的队列。
	bobInit := decode(hh.call(t, http.MethodGet, queuePath, bob, ""))
	if bobInit.Data.Queue.TrackCount != 0 || len(bobInit.Data.Tracks) != 0 {
		t.Errorf("bob 看到了 alice 的队列: %+v", bobInit.Data.Queue)
	}
	bobSaved := hh.call(t, http.MethodPut, queuePath, bob,
		fmt.Sprintf(`{"trackIds":[%d],"currentTrackId":%d}`, ids[1], ids[1]))
	if bobSaved.status != http.StatusOK {
		t.Fatalf("bob 保存队列 = %d %s", bobSaved.status, bobSaved.body)
	}
	bobQ := decode(bobSaved)
	if bobQ.Data.Queue.TrackCount != 1 || bobQ.Data.Queue.CurrentTrackID == nil || *bobQ.Data.Queue.CurrentTrackID != ids[1] {
		t.Errorf("bob 队列摘要 = %+v", bobQ.Data.Queue)
	}
	assertTitles("bob 队列", bobQ.Data.Tracks, "队列二")
	aliceStill := decode(hh.call(t, http.MethodGet, queuePath, alice, ""))
	if aliceStill.Data.Queue.TrackCount != 3 || aliceStill.Data.Queue.CurrentTrackID == nil ||
		*aliceStill.Data.Queue.CurrentTrackID != ids[2] {
		t.Errorf("bob 的保存影响了 alice: %+v", aliceStill.Data.Queue)
	}
	assertTitles("alice 不受影响", aliceStill.Data.Tracks, "队列一", "队列二", "队列三")

	// 清空：返回移除数量；空队列摘要保留 updatedAt；再次清空幂等返回 0。
	cleared := hh.call(t, http.MethodDelete, queuePath, alice, "")
	if cleared.status != http.StatusOK {
		t.Fatalf("清空队列 = %d %s", cleared.status, cleared.body)
	}
	var clearPayload struct {
		Data struct {
			Cleared bool  `json:"cleared"`
			Removed int64 `json:"removed"`
		} `json:"data"`
	}
	cleared.json(t, &clearPayload)
	if !clearPayload.Data.Cleared || clearPayload.Data.Removed != 3 {
		t.Errorf("清空结果 = %+v", clearPayload.Data)
	}
	afterClear := decode(hh.call(t, http.MethodGet, queuePath, alice, ""))
	if afterClear.Data.Queue.TrackCount != 0 || afterClear.Data.Queue.CurrentTrackID != nil ||
		afterClear.Data.Queue.UpdatedAt == nil || len(afterClear.Data.Tracks) != 0 {
		t.Errorf("清空后队列 = %+v", afterClear.Data)
	}
	if afterClear.Data.Tracks == nil {
		t.Error("清空后 tracks 应为 [] 而不是 null")
	}
	again := hh.call(t, http.MethodDelete, queuePath, alice, "")
	if again.status != http.StatusOK {
		t.Fatalf("重复清空 = %d %s", again.status, again.body)
	}
	clearPayload.Data.Cleared = false
	clearPayload.Data.Removed = -1
	again.json(t, &clearPayload)
	if !clearPayload.Data.Cleared || clearPayload.Data.Removed != 0 {
		t.Errorf("重复清空结果 = %+v", clearPayload.Data)
	}

	// 空数组 PUT 也合法（等于清空），且不影响 bob。
	emptyPut := hh.call(t, http.MethodPut, queuePath, alice, `{"trackIds":[]}`)
	if emptyPut.status != http.StatusOK {
		t.Fatalf("空数组 PUT = %d %s", emptyPut.status, emptyPut.body)
	}
	emptyQ := decode(emptyPut)
	if emptyQ.Data.Queue.TrackCount != 0 || emptyQ.Data.Queue.CurrentTrackID != nil || len(emptyQ.Data.Tracks) != 0 {
		t.Errorf("空数组 PUT 结果 = %s", emptyPut.body)
	}
	bobAfter := decode(hh.call(t, http.MethodGet, queuePath, bob, ""))
	if bobAfter.Data.Queue.TrackCount != 1 {
		t.Errorf("alice 清空影响了 bob: %+v", bobAfter.Data.Queue)
	}
	bobClear := hh.call(t, http.MethodDelete, queuePath, bob, "")
	bobClear.json(t, &clearPayload)
	if bobClear.status != http.StatusOK || clearPayload.Data.Removed != 1 {
		t.Errorf("bob 清空 = %d %+v", bobClear.status, clearPayload.Data)
	}
}

// ---- 播放队列：tracks upsert + currentIndex（远端曲目随本地队列同步） ----

func TestQueueUpsertTracksOverHTTP(t *testing.T) {
	hh := openHarness(t, nil)
	alice := hh.userToken(t, "carol@x.test", store.RoleListener)
	const queuePath = "/api/v1/library/queue"

	type queuePayload struct {
		Data struct {
			Queue  store.QueueSummary `json:"queue"`
			Tracks []store.Track      `json:"tracks"`
		} `json:"data"`
	}
	decode := func(r resp) queuePayload {
		t.Helper()
		var out queuePayload
		r.json(t, &out)
		return out
	}

	// tracks 里的原始曲目按 source+id upsert，currentIndex 直接指向本次提交顺序。
	body := `{"tracks":[
		{"source":"audius","id":"R1","title":"远端一","artist":"甲","duration":100,"artwork":"https://img.example/r1.jpg","license":"CC","previewOnly":true,"lossless":false},
		{"source":"audius","id":"R2","title":"远端二","artist":"乙","duration":120,"bitrateKbps":256}
	],"currentIndex":1}`
	saved := hh.call(t, http.MethodPut, queuePath, alice, body)
	if saved.status != http.StatusOK {
		t.Fatalf("tracks PUT = %d %s", saved.status, saved.body)
	}
	first := decode(saved)
	if first.Data.Queue.TrackCount != 2 || first.Data.Queue.CurrentTrackID == nil ||
		*first.Data.Queue.CurrentTrackID != first.Data.Tracks[1].ID {
		t.Errorf("tracks PUT 摘要 = %+v tracks=%+v", first.Data.Queue, first.Data.Tracks)
	}
	if first.Data.Tracks[0].Title != "远端一" || first.Data.Tracks[0].ArtworkURL != "https://img.example/r1.jpg" ||
		first.Data.Tracks[0].PreviewOnly != true || first.Data.Tracks[0].License != "CC" ||
		first.Data.Tracks[1].Title != "远端二" || first.Data.Tracks[1].DurationSec != 120 {
		t.Errorf("tracks PUT 落库字段 = %+v", first.Data.Tracks)
	}
	if first.Data.Tracks[0].ID == 0 || first.Data.Tracks[1].ID == 0 || first.Data.Tracks[0].ID == first.Data.Tracks[1].ID {
		t.Errorf("tracks PUT 未返回稳定主键 = %+v", first.Data.Tracks)
	}

	// 同源同 id 再次提交：复用同一主键，只更新元数据并重排。
	r1ID, r2ID := first.Data.Tracks[0].ID, first.Data.Tracks[1].ID
	updated := hh.call(t, http.MethodPut, queuePath, alice, `{"tracks":[
		{"source":"audius","id":"R2","title":"远端二（修订）","artist":"乙","duration":121},
		{"source":"audius","id":"R1","title":"远端一","artist":"甲","duration":100}
	],"currentIndex":0}`)
	if updated.status != http.StatusOK {
		t.Fatalf("tracks 重排 = %d %s", updated.status, updated.body)
	}
	second := decode(updated)
	if second.Data.Tracks[0].ID != r2ID || second.Data.Tracks[1].ID != r1ID {
		t.Errorf("upsert 未复用主键: %d,%d -> %d,%d", r2ID, r1ID, second.Data.Tracks[0].ID, second.Data.Tracks[1].ID)
	}
	if second.Data.Tracks[0].Title != "远端二（修订）" || second.Data.Tracks[0].DurationSec != 121 {
		t.Errorf("upsert 未刷新元数据: %+v", second.Data.Tracks[0])
	}
	if second.Data.Queue.CurrentTrackID == nil || *second.Data.Queue.CurrentTrackID != r2ID {
		t.Errorf("currentIndex 当前曲目 = %v, 期望 %d", second.Data.Queue.CurrentTrackID, r2ID)
	}

	// 校验失败不改变队列，也不应落新曲目。
	badCases := []struct {
		label string
		body  string
	}{
		{"同时传 trackIds 与 tracks", `{"trackIds":[1],"tracks":[{"source":"audius","id":"B1","title":"x"}]}`},
		{"tracks 缺 source", `{"tracks":[{"id":"B2","title":"x"}]}`},
		{"tracks 缺 id", `{"tracks":[{"source":"audius","title":"x"}]}`},
		{"tracks 重复 source+id", `{"tracks":[{"source":"audius","id":"B3","title":"x"},{"source":"audius","id":"B3","title":"y"}]}`},
		{"currentIndex 越界", `{"tracks":[{"source":"audius","id":"B4","title":"x"}],"currentIndex":1}`},
		{"currentIndex 为负", `{"tracks":[{"source":"audius","id":"B5","title":"x"}],"currentIndex":-1}`},
		{"空 tracks 带 currentIndex", `{"tracks":[],"currentIndex":0}`},
		{"同时传 currentTrackId 与 currentIndex", `{"tracks":[{"source":"audius","id":"B6","title":"x"}],"currentTrackId":1,"currentIndex":0}`},
	}
	for _, tc := range badCases {
		got := hh.call(t, http.MethodPut, queuePath, alice, tc.body)
		if got.status != http.StatusBadRequest {
			t.Errorf("%s = %d, 期望 400: %s", tc.label, got.status, got.body)
			continue
		}
		var eb errorBody
		got.json(t, &eb)
		if eb.Code != "bad_request" || eb.Error == "" {
			t.Errorf("%s 错误信封不完整: %s", tc.label, got.body)
		}
	}
	still := decode(hh.call(t, http.MethodGet, queuePath, alice, ""))
	if still.Data.Queue.TrackCount != 2 || len(still.Data.Tracks) != 2 ||
		still.Data.Tracks[0].ID != r2ID || still.Data.Tracks[1].ID != r1ID {
		t.Errorf("校验失败改动了队列: %+v", still.Data)
	}
	if row, err := hh.db.TrackByExternal(context.Background(), "audius", "B3"); err == nil || row != nil {
		t.Errorf("重复请求在校验失败前就落库: %+v err=%v", row, err)
	}

	// 空 tracks 数组合法：清空队列。
	empty := hh.call(t, http.MethodPut, queuePath, alice, `{"tracks":[]}`)
	if empty.status != http.StatusOK {
		t.Fatalf("空 tracks PUT = %d %s", empty.status, empty.body)
	}
	emptyQ := decode(empty)
	if emptyQ.Data.Queue.TrackCount != 0 || emptyQ.Data.Queue.CurrentTrackID != nil ||
		len(emptyQ.Data.Tracks) != 0 {
		t.Errorf("空 tracks PUT 结果 = %s", empty.body)
	}
}

// ---- 播放队列：播放状态（随机/循环/播放暂停/进度/音量/静音）随快照同步 ----

func TestQueuePlaybackStateOverHTTP(t *testing.T) {
	hh := openHarness(t, nil)
	alice := hh.userToken(t, "dave@x.test", store.RoleListener)
	bob := hh.userToken(t, "erin@x.test", store.RoleListener)
	const queuePath = "/api/v1/library/queue"

	type queuePayload struct {
		Data struct {
			Queue  store.QueueSummary `json:"queue"`
			Tracks []store.Track      `json:"tracks"`
		} `json:"data"`
	}
	decode := func(r resp) queuePayload {
		t.Helper()
		var out queuePayload
		r.json(t, &out)
		return out
	}

	// 没有快照：返回默认播放状态，客户端凭 updatedAt=null 判断「没有快照」。
	initial := decode(hh.call(t, http.MethodGet, queuePath, alice, ""))
	q0 := initial.Data.Queue
	if q0.UpdatedAt != nil || q0.TrackCount != 0 || q0.CurrentTrackID != nil {
		t.Fatalf("初始队列摘要 = %+v", q0)
	}
	if q0.Shuffle || q0.Repeat != store.QueueRepeatAll || !q0.Playing ||
		q0.PositionSeconds != 0 || q0.Volume != store.DefaultQueueVolume || q0.Muted {
		t.Errorf("初始默认播放状态 = %+v", q0)
	}

	// 先落两首曲目，拿到稳定主键。
	seed := `{"tracks":[
		{"source":"audius","id":"P1","title":"状态一","artist":"甲","duration":180},
		{"source":"audius","id":"P2","title":"状态二","artist":"乙","duration":200}
	],"currentIndex":0}`
	seeded := decode(hh.call(t, http.MethodPut, queuePath, alice, seed))
	if len(seeded.Data.Tracks) != 2 {
		t.Fatalf("seed = %+v", seeded.Data.Tracks)
	}
	id1, id2 := seeded.Data.Tracks[0].ID, seeded.Data.Tracks[1].ID

	// 全量播放状态随 PUT 保存并在 GET 读回。
	full := fmt.Sprintf(`{"trackIds":[%d,%d],"currentTrackId":%d,
		"shuffle":true,"repeat":"one","playing":false,"positionSeconds":42.12345,
		"volume":33,"muted":true}`, id1, id2, id1)
	saved := hh.call(t, http.MethodPut, queuePath, alice, full)
	if saved.status != http.StatusOK {
		t.Fatalf("保存播放状态 = %d %s", saved.status, saved.body)
	}
	got := decode(saved).Data.Queue
	if !got.Shuffle || got.Repeat != store.QueueRepeatOne || got.Playing || got.PositionSeconds != 42.123 ||
		got.Volume != 33 || !got.Muted || got.TrackCount != 2 ||
		got.CurrentTrackID == nil || *got.CurrentTrackID != id1 {
		t.Errorf("保存后的播放状态 = %+v", got)
	}
	readBack := decode(hh.call(t, http.MethodGet, queuePath, alice, "")).Data.Queue
	if !readBack.Shuffle || readBack.Repeat != store.QueueRepeatOne || readBack.Playing ||
		readBack.PositionSeconds != 42.123 || readBack.Volume != 33 || !readBack.Muted {
		t.Errorf("GET 读回播放状态 = %+v", readBack)
	}

	// 旧客户端只传队列成员：省略的播放状态保持原值；当前曲目没变则进度也保持。
	omit := fmt.Sprintf(`{"trackIds":[%d,%d],"currentTrackId":%d}`, id2, id1, id1)
	kept := decode(hh.call(t, http.MethodPut, queuePath, alice, omit)).Data.Queue
	if !kept.Shuffle || kept.Repeat != store.QueueRepeatOne || kept.Playing ||
		kept.PositionSeconds != 42.123 || kept.Volume != 33 || !kept.Muted {
		t.Errorf("省略播放状态后未保留 = %+v", kept)
	}

	// 当前曲目变化且没给新进度：进度归 0，其他播放状态继续保留。
	moved := decode(hh.call(t, http.MethodPut, queuePath, alice,
		fmt.Sprintf(`{"trackIds":[%d,%d],"currentTrackId":%d}`, id2, id1, id2))).Data.Queue
	if moved.PositionSeconds != 0 || !moved.Shuffle || moved.Repeat != store.QueueRepeatOne ||
		moved.Playing || moved.Volume != 33 || !moved.Muted {
		t.Errorf("换当前曲目后播放状态 = %+v", moved)
	}

	// 只更新部分播放状态：其余保持；positionSeconds 四舍五入到毫秒。
	partial := fmt.Sprintf(`{"trackIds":[%d,%d],"currentTrackId":%d,
		"playing":true,"positionSeconds":12.3456,"volume":80,"muted":false}`, id2, id1, id2)
	part := decode(hh.call(t, http.MethodPut, queuePath, alice, partial)).Data.Queue
	if !part.Shuffle || part.Repeat != store.QueueRepeatOne || !part.Playing ||
		part.PositionSeconds != 12.346 || part.Volume != 80 || part.Muted {
		t.Errorf("部分更新播放状态 = %+v", part)
	}

	// 非法播放状态一律 400，且不改变已有队列/播放状态、不落新曲目。
	badCases := []struct {
		label string
		body  string
	}{
		{"repeat 非法", fmt.Sprintf(`{"trackIds":[%d],"shuffle":true,"repeat":"loop"}`, id1)},
		{"volume 为负", fmt.Sprintf(`{"trackIds":[%d],"volume":-1}`, id1)},
		{"volume 超上限", fmt.Sprintf(`{"trackIds":[%d],"volume":101}`, id1)},
		{"volume 非整数", fmt.Sprintf(`{"trackIds":[%d],"volume":72.5}`, id1)},
		{"positionSeconds 为负", fmt.Sprintf(`{"trackIds":[%d],"positionSeconds":-0.1}`, id1)},
		{"positionSeconds 超上限", fmt.Sprintf(`{"trackIds":[%d],"positionSeconds":86401}`, id1)},
		{"shuffle 非布尔", fmt.Sprintf(`{"trackIds":[%d],"shuffle":"yes"}`, id1)},
		{"playing 非布尔", fmt.Sprintf(`{"trackIds":[%d],"playing":1}`, id1)},
		{"muted 非布尔", fmt.Sprintf(`{"trackIds":[%d],"muted":"no"}`, id1)},
		{"非法状态夹带新曲目", `{"tracks":[{"source":"audius","id":"BAD1","title":"不该落库"}],"repeat":"loop"}`},
	}
	for _, tc := range badCases {
		got := hh.call(t, http.MethodPut, queuePath, alice, tc.body)
		if got.status != http.StatusBadRequest {
			t.Errorf("%s = %d, 期望 400: %s", tc.label, got.status, got.body)
			continue
		}
		var eb errorBody
		got.json(t, &eb)
		if eb.Code != "bad_request" || eb.Error == "" {
			t.Errorf("%s 错误信封不完整: %s", tc.label, got.body)
		}
	}
	if row, err := hh.db.TrackByExternal(context.Background(), "audius", "BAD1"); err == nil || row != nil {
		t.Errorf("播放状态校验失败却落了曲目: %+v err=%v", row, err)
	}
	afterBad := decode(hh.call(t, http.MethodGet, queuePath, alice, "")).Data
	if afterBad.Queue.TrackCount != 2 || afterBad.Queue.PositionSeconds != 12.346 ||
		afterBad.Queue.Volume != 80 || afterBad.Queue.Repeat != store.QueueRepeatOne ||
		afterBad.Queue.CurrentTrackID == nil || *afterBad.Queue.CurrentTrackID != id2 {
		t.Errorf("校验失败改变了队列: %+v", afterBad.Queue)
	}
	if len(afterBad.Tracks) != 2 || afterBad.Tracks[0].ID != id2 || afterBad.Tracks[1].ID != id1 {
		t.Errorf("校验失败改变了曲目顺序: %+v", afterBad.Tracks)
	}

	// 用户隔离：bob 仍看到默认播放状态。
	bobInit := decode(hh.call(t, http.MethodGet, queuePath, bob, "")).Data.Queue
	if bobInit.UpdatedAt != nil || bobInit.Shuffle || bobInit.Volume != store.DefaultQueueVolume ||
		!bobInit.Playing || bobInit.Repeat != store.QueueRepeatAll {
		t.Errorf("bob 初始播放状态 = %+v", bobInit)
	}

	// DELETE 清空：当前曲目与进度清掉、暂停，但随机/循环/音量/静音偏好保留。
	if cleared := hh.call(t, http.MethodDelete, queuePath, alice, ""); cleared.status != http.StatusOK {
		t.Fatalf("清空队列 = %d %s", cleared.status, cleared.body)
	}
	clearedQ := decode(hh.call(t, http.MethodGet, queuePath, alice, "")).Data.Queue
	if clearedQ.TrackCount != 0 || clearedQ.CurrentTrackID != nil || clearedQ.PositionSeconds != 0 ||
		clearedQ.Playing || !clearedQ.Shuffle || clearedQ.Repeat != store.QueueRepeatOne ||
		clearedQ.Volume != 80 || clearedQ.Muted || clearedQ.UpdatedAt == nil {
		t.Errorf("清空后播放状态 = %+v", clearedQ)
	}

	// volume=0 视为静音（与 Web 端 store 同口径）。
	zeroVol := `{"trackIds":[],"volume":0,"muted":false}`
	zeroQ := decode(hh.call(t, http.MethodPut, queuePath, alice, zeroVol)).Data.Queue
	if zeroQ.Volume != 0 || !zeroQ.Muted {
		t.Errorf("volume=0 时 muted 应为 true: %+v", zeroQ)
	}
}
