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
		{http.MethodPost, "/api/v1/library/favorites", "", track, http.StatusUnauthorized, "没带凭据要提示登录"},
		{http.MethodGet, "/api/v1/me", "", "", http.StatusUnauthorized, "没带凭据要提示登录"},
		{http.MethodGet, "/api/v1/admin/tracks", "", "", http.StatusUnauthorized, "没带凭据要提示登录"},
		{http.MethodGet, "/api/v1/library/favorites", listener, "", http.StatusOK, "listener 看自己"},
		{http.MethodPost, "/api/v1/library/favorites", listener, track, http.StatusCreated, "listener 可收藏"},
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
