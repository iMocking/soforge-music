package music

import (
	"context"
	"crypto/md5"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/soforge/soforge-music/internal/config"
)

type stubbed struct {
	*httpJSON
	srv *httptest.Server
}

func (s *stubbed) base() string { return s.srv.URL }

func stub(t *testing.T, handler http.HandlerFunc) *stubbed {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	h, err := newHTTP(config.Egress{Mode: "direct"}, "test-ua")
	if err != nil {
		t.Fatalf("newHTTP: %v", err)
	}
	t.Cleanup(func() { h.client.CloseIdleConnections() })
	return &stubbed{httpJSON: h, srv: srv}
}

// bptr 复刻 config 内部的 *bool 写法：enabled/ingestible 是指针，测试要能显式给出 true。
func bptr(v bool) *bool { return &v }

type recorder struct {
	path  string
	query url.Values
	ua    string
}

func capture(t *testing.T, got *recorder, body string, status int) http.HandlerFunc {
	t.Helper()
	return func(w http.ResponseWriter, r *http.Request) {
		got.path = r.URL.Path
		got.query = r.URL.Query()
		got.ua = r.Header.Get("User-Agent")
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}
}

const audiusFixture = `{"data":[{
  "id":"C1T4CK","title":"Neon Drift","duration":212,
  "artwork":{"480x480":"https://cf.audius.co/x/480.jpg","150x150":"https://cf.audius.co/x/150.jpg"},
  "license":"AA","permalink":"https://audius.co/artist/neon-drift",
  "user":{"name":"Vector Field"},"play_count":1024,"genre":"Electronic"}]}`

func TestAudiusSearchMapping(t *testing.T) {
	var got recorder
	h := stub(t, capture(t, &got, audiusFixture, 200))
	a := NewAudius(config.Provider{BaseURL: h.base(), Ingestible: bptr(true)}, h.httpJSON)
	trs, err := a.Search(context.Background(), "neon", 5)
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if got.path != "/v1/tracks/search" {
		t.Errorf("path = %s", got.path)
	}
	if got.query.Get("keywords") != "neon" || got.query.Get("limit") != "5" {
		t.Errorf("query = %v", got.query)
	}
	// 未注册时靠 app_name 标识调用方，这是实测能通的最简形制。
	if got.query.Get("app_name") != "soforge" {
		t.Errorf("缺 app_name: %v", got.query)
	}
	if got.ua != "test-ua" {
		t.Errorf("ua = %q, 期望带自定义 User-Agent", got.ua)
	}
	if len(trs) != 1 {
		t.Fatalf("hits = %d", len(trs))
	}
	tr := trs[0]
	if tr.Artist != "Vector Field" {
		t.Errorf("artist = %q, 期望取自 user.name", tr.Artist)
	}
	if tr.Artwork != "https://cf.audius.co/x/480.jpg" {
		t.Errorf("artwork = %q, 期望优先 480x480", tr.Artwork)
	}
	if tr.Duration != 212 || tr.Source != "audius" || tr.ID != "C1T4CK" {
		t.Errorf("基础字段错位: %+v", tr)
	}
	// AA 是 Audius 的许可代码，必须原样保留而不是被默认值盖掉。
	if tr.License != "AA" {
		t.Errorf("license = %q", tr.License)
	}
	if !a.Ingestible() {
		t.Error("配置声明 ingestible 时应为 true")
	}
}

func TestAudiusResolveProxyOnlyWhenKeyLeaked(t *testing.T) {
	h := stub(t, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("{}")) })
	anon := NewAudius(config.Provider{BaseURL: h.base()}, h.httpJSON)
	target, err := anon.Resolve(context.Background(), "C1T4CK")
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if target.Proxy {
		t.Error("匿名流地址不含凭据，应允许 302 给客户端")
	}
	if target.URL != h.base()+"/v1/tracks/C1T4CK/stream" {
		t.Errorf("url = %s", target.URL)
	}

	keyed := NewAudius(config.Provider{BaseURL: h.base(), APIKey: "sekret"}, h.httpJSON)
	target, err = keyed.Resolve(context.Background(), "C1T4CK")
	if err != nil {
		t.Fatalf("Resolve with key: %v", err)
	}
	// 带 api_key 的地址下发给客户端等于送人烧配额，必须走服务端代理。
	if !target.Proxy {
		t.Errorf("配了 api_key 却仍 302: %+v", target)
	}
	if !strings.Contains(target.URL, "api_key=sekret") {
		t.Errorf("代理地址应含 key: %s", target.URL)
	}
}

func TestAudiusNon2xxSurfacesHostAndSnippet(t *testing.T) {
	h := stub(t, func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte("rate limited, slow down"))
	})
	a := NewAudius(config.Provider{BaseURL: h.base()}, h.httpJSON)
	_, err := a.Search(context.Background(), "x", 5)
	if err == nil {
		t.Fatal("429 必须报错")
	}
	if !strings.Contains(err.Error(), "127.0.0.1") || !strings.Contains(err.Error(), "429") {
		t.Errorf("错误信息缺少主机与状态码: %v", err)
	}
	if !strings.Contains(err.Error(), "slow down") {
		t.Errorf("错误信息应带响应片段: %v", err)
	}
}

const itunesFixture = `{"results":[
 {"trackId":111,"trackName":"A","artistName":"X","collectionName":"AL","trackTimeMillis":183000,
  "artworkUrl100":"https://mzstatic/x/100x100bb.jpg","previewUrl":"https://mzstatic/prev111.m4a","trackViewUrl":"https://itunes/111"},
 {"trackId":222,"trackName":"B","artistName":"Y","collectionName":"AL2","trackTimeMillis":200000,
  "artworkUrl100":"https://mzstatic/y/100x100bb.jpg"}]}`

func TestITunesSkipsUnplayableAndUpscalesArtwork(t *testing.T) {
	var got recorder
	h := stub(t, capture(t, &got, itunesFixture, 200))
	it := NewITunes(config.Provider{BaseURL: h.base()}, h.httpJSON)
	trs, err := it.Search(context.Background(), "a", 3)
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	// 第二条没有 previewUrl，播不了就不该出现在结果里。
	if len(trs) != 1 {
		t.Fatalf("hits = %d, 期望过滤掉无试听地址的条目", len(trs))
	}
	tr := trs[0]
	if tr.ID != "111" {
		t.Errorf("id = %q, 期望数字 ID 降级成字符串", tr.ID)
	}
	if tr.Duration != 183 {
		t.Errorf("duration = %d, 期望毫秒换算成秒", tr.Duration)
	}
	if tr.Artwork != "https://mzstatic/x/600x600bb.jpg" {
		t.Errorf("artwork = %q", tr.Artwork)
	}
	if !tr.PreviewOnly {
		t.Error("iTunes 一律是试听")
	}
	if it.Ingestible() {
		t.Error("iTunes 条款禁止转存，Ingestible 必须为 false")
	}
	if got.query.Get("media") != "music" || got.query.Get("entity") != "song" {
		t.Errorf("query = %v", got.query)
	}
}

func TestITunesResolveLooksUpByID(t *testing.T) {
	h := stub(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/lookup" {
			t.Errorf("path = %s, 期望 /lookup", r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"results":[{"trackId":111,"previewUrl":"https://mzstatic/p.m4a"}]}`))
	})
	it := NewITunes(config.Provider{BaseURL: h.base()}, h.httpJSON)
	target, err := it.Resolve(context.Background(), "111")
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if target.URL != "https://mzstatic/p.m4a" || target.Proxy {
		t.Errorf("target = %+v", target)
	}
}

func TestITunesResolveWithoutPreviewFails(t *testing.T) {
	h := stub(t, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{"results":[{"trackId":111}]}`)) })
	it := NewITunes(config.Provider{BaseURL: h.base()}, h.httpJSON)
	if _, err := it.Resolve(context.Background(), "111"); err == nil {
		t.Fatal("没有 previewUrl 时应报错而不是给出空地址")
	}
}

func TestLRCLibPicksSyncedSameSong(t *testing.T) {
	payload := `[
	 {"id":1,"trackName":"Other","artistName":"Someone","duration":200,"plainLyrics":"plain only"},
	 {"id":2,"trackName":"Neon Drift","artistName":"Vector Field","duration":212,"plainLyrics":"aa","syncedLyrics":"[00:01.00] hi"},
	 {"id":3,"trackName":"Neon Drift","artistName":"Vector Field","duration":212,"plainLyrics":"bb","syncedLyrics":"[00:02.00] yo"}
	]`
	var got recorder
	h := stub(t, capture(t, &got, payload, 200))
	l := NewLRCLib(config.Provider{BaseURL: h.base()}, h.httpJSON)
	ly, err := l.Lyrics(context.Background(), LyricsQuery{TrackName: "Neon Drift", ArtistName: "Vector Field"})
	if err != nil {
		t.Fatalf("Lyrics: %v", err)
	}
	// 同艺人同曲名里要挑带时间轴的第一条，而不是列表首项。
	if ly.Synced != "[00:01.00] hi" {
		t.Errorf("synced = %q, 期望命中同曲同人的逐字轴版本", ly.Synced)
	}
	if got.path != "/api/search" {
		t.Errorf("path = %s", got.path)
	}
	// 关键词是「艺人 曲名」拼接，实测 /api/get 需要更多约束参数才不返 400。
	if got.query.Get("q") != "Vector Field Neon Drift" {
		t.Errorf("q = %q", got.query.Get("q"))
	}
}

func TestLRCLibNoLyricsIsError(t *testing.T) {
	h := stub(t, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`[]`)) })
	l := NewLRCLib(config.Provider{BaseURL: h.base()}, h.httpJSON)
	if _, err := l.Lyrics(context.Background(), LyricsQuery{TrackName: "Zzz", ArtistName: "Nobody"}); err == nil {
		t.Fatal("空结果要报错，handler 才能翻成 404")
	}
}

func TestSubsonicTokenAuthAndProxy(t *testing.T) {
	var got recorder
	h := stub(t, capture(t, &got, `{"subsonic-response":{"status":"ok","searchResult3":{"song":[
		{"id":"s1","title":"T","artist":"A","album":"AL","duration":240,"bitRate":1411,"suffix":"FLAC","isDir":false}]}}}`, 200))
	s, err := NewSubsonic(config.Provider{BaseURL: h.base(), Username: "u1", Password: "p@ss", Ingestible: bptr(true)}, h.httpJSON)
	if err != nil {
		t.Fatalf("NewSubsonic: %v", err)
	}
	trs, err := s.Search(context.Background(), "t", 5)
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if got.path != "/search3.view" {
		t.Errorf("path = %s", got.path)
	}
	salt := got.query.Get("s")
	if salt == "" || got.query.Get("u") != "u1" {
		t.Fatalf("认证参数缺失: %v", got.query)
	}
	// 服务端 token = md5(password + salt)，这里独立复算一次以证明拼法正确。
	sum := md5.Sum([]byte("p@ss" + salt))
	if got.query.Get("t") != hex.EncodeToString(sum[:]) {
		t.Errorf("token = %s, 期望 %s", got.query.Get("t"), hex.EncodeToString(sum[:]))
	}
	if len(trs) != 1 || !trs[0].Lossless {
		t.Fatalf("FLAC 应被识别为无损: %+v", trs)
	}
	if trs[0].BitrateKbps != 1411 {
		t.Errorf("bitrate = %d", trs[0].BitrateKbps)
	}

	target, err := s.Resolve(context.Background(), "s1")
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	// 取流地址里带着 u/t/s，直接 302 等于把凭据发给客户端。
	if !target.Proxy {
		t.Error("subsonic 取流必须服务端代理")
	}
	// 明文密码以任何编码出现在 URL 里都是缺陷：token 方案的意义就在这。
	if strings.Contains(target.URL, "p%40ss") || strings.Contains(target.URL, "p@ss") {
		t.Errorf("URL 泄漏了明文密码: %s", target.URL)
	}
	if !strings.Contains(target.URL, "stream.view") || !strings.Contains(target.URL, "format=raw") {
		t.Errorf("url = %s", target.URL)
	}
}

func TestSubsonicUpstreamErrorPropagates(t *testing.T) {
	h := stub(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"subsonic-response":{"status":"failed","error":{"code":10,"message":"Required parameter is missing"}}}`))
	})
	s, err := NewSubsonic(config.Provider{BaseURL: h.base(), Username: "u", Password: "p"}, h.httpJSON)
	if err != nil {
		t.Fatalf("NewSubsonic: %v", err)
	}
	_, err = s.Search(context.Background(), "x", 5)
	if err == nil {
		t.Fatal("status=failed 必须报错")
	}
	if !strings.Contains(err.Error(), "10") || !strings.Contains(err.Error(), "Required parameter") {
		t.Errorf("错误应带上游码与消息: %v", err)
	}
}

func TestSubsonicRequiresCredentials(t *testing.T) {
	h := stub(t, func(w http.ResponseWriter, r *http.Request) {})
	if _, err := NewSubsonic(config.Provider{BaseURL: h.base()}, h.httpJSON); err == nil {
		t.Fatal("缺凭据时应在装配期报错，而不是等到第一次搜索")
	}
}

// meting 的字段形制在不同平台间不统一，这里锁住降级路径。
func TestLooseStringShapes(t *testing.T) {
	cases := []struct{ raw, want string }{
		{`"直接字符串"`, "直接字符串"},
		{`{"name":"向量"}`, "向量"},
		{`[{"name":"第一位"},{"name":"第二位"}]`, "第一位"},
		{`null`, ""},
		{``, ""},
		{`{"title":"退到 title"}`, "退到 title"},
	}
	for _, tc := range cases {
		if got := looseString(json.RawMessage(tc.raw)); got != tc.want {
			t.Errorf("looseString(%s) = %q, 期望 %q", tc.raw, got, tc.want)
		}
	}
}

func TestMetingSearchNormalizesID(t *testing.T) {
	var got recorder
	h := stub(t, capture(t, &got, `{"list":[
		{"id":42,"name":"单曲","artist":{"name":"艺人"},"album":{"name":"专辑"},"duration":"215","pic_url":"https://p/1.jpg"},
		{"id":"","name":"没 ID"}]}`, 200))
	m := NewMeting(config.Provider{BaseURL: h.base(), Platform: "tencent"}, h.httpJSON)
	trs, err := m.Search(context.Background(), "单曲", 5)
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if len(trs) != 1 {
		t.Fatalf("hits = %d, 期望丢掉无 ID 的条目", len(trs))
	}
	// ID 带平台前缀，避免 netease 与 tencent 的数字 ID 在库里互相顶掉。
	if trs[0].ID != "tencent:42" {
		t.Errorf("id = %q", trs[0].ID)
	}
	if trs[0].Artist != "艺人" || trs[0].Album != "专辑" || trs[0].Duration != 215 {
		t.Errorf("映射错位: %+v", trs[0])
	}
	if trs[0].Artwork != "https://p/1.jpg" {
		t.Errorf("artwork = %q", trs[0].Artwork)
	}
	if got.query.Get("platform") != "tencent" {
		t.Errorf("query = %v", got.query)
	}
	if m.Ingestible() {
		t.Error("灰色旁路一律不可入库")
	}
}

func TestMetingResolveProxiesWithReferer(t *testing.T) {
	var got recorder
	h := stub(t, capture(t, &got, `{"url":"https://upstream/track.mp3?sign=xyz"}`, 200))
	m := NewMeting(config.Provider{BaseURL: h.base(), Platform: "netease"}, h.httpJSON)
	target, err := m.Resolve(context.Background(), "netease:42")
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if !target.Proxy {
		t.Error("国内平台直链普遍校验 Referer，必须服务端转发")
	}
	if target.Headers["Referer"] != "https://music.163.com/" {
		t.Errorf("referer = %q", target.Headers["Referer"])
	}
	if got.query.Get("id") != "42" {
		t.Errorf("应按平台前缀切出真实 ID: %v", got.query)
	}
}

func TestMetingResolveEmptyURLFails(t *testing.T) {
	h := stub(t, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte(`{}`)) })
	m := NewMeting(config.Provider{BaseURL: h.base()}, h.httpJSON)
	if _, err := m.Resolve(context.Background(), "42"); err == nil {
		t.Fatal("上游没给地址时要报错，不能 302 到空串")
	}
}

func TestSplitMetingID(t *testing.T) {
	if p, id := splitMetingID("tencent:9", "netease"); p != "tencent" || id != "9" {
		t.Errorf("got %s/%s", p, id)
	}
	if p, id := splitMetingID("9", "netease"); p != "netease" || id != "9" {
		t.Errorf("无前缀时应回退默认平台，got %s/%s", p, id)
	}
}

func TestNewHTTPRejectsHalfConfiguredProxy(t *testing.T) {
	if _, err := newHTTP(config.Egress{Mode: "proxy"}, "ua"); err == nil {
		t.Fatal("mode=proxy 但没地址时报错，否则等于静默直连")
	}
	if _, err := newHTTP(config.Egress{Mode: "socks"}, "ua"); err == nil {
		t.Fatal("未知 mode 应报错而不是当成 direct")
	}
	// proxy 模式要真的挂上代理。
	if _, err := newHTTP(config.Egress{Mode: "proxy", Proxy: "http://127.0.0.1:7890"}, "ua"); err != nil {
		t.Errorf("合法 proxy 配置不该报错: %v", err)
	}
}

func TestJoinQuery(t *testing.T) {
	if got := joinQuery("https://x/api", nil); got != "https://x/api" {
		t.Errorf("got %q", got)
	}
	if got := joinQuery("https://x/api?a=1", url.Values{"b": {"2"}}); got != "https://x/api?a=1&b=2" {
		t.Errorf("got %q", got)
	}
	if got := joinQuery("https://x/api", url.Values{"sp ace": {"中文"}}); got != "https://x/api?sp+ace=%E4%B8%AD%E6%96%87" {
		t.Errorf("未转义: %q", got)
	}
}

func TestDedupeKeepsCleanerLicenseAndMergesArtwork(t *testing.T) {
	// audius 在前（searchOrder），同名曲目应保留 audius 那条并补上 iTunes 的封面。
	in := []Track{
		{Source: "audius", ID: "A1", Title: "Neon Drift", Artist: "Vector Field", License: "AA"},
		{Source: "itunes", ID: "111", Title: "Neon  Drift!", Artist: "vector field", Artwork: "https://x/600.jpg", PreviewOnly: true},
		{Source: "itunes", ID: "222", Title: "Other", Artist: "Y", Artwork: "https://x/2.jpg"},
	}
	out := dedupe(in, 0)
	if len(out) != 2 {
		t.Fatalf("len = %d, 期望同名合并成一条: %+v", len(out), out)
	}
	if out[0].Source != "audius" {
		t.Errorf("去重后保留了 %s，源序应让可入库的源优先", out[0].Source)
	}
	if out[0].Artwork != "https://x/600.jpg" {
		t.Errorf("应把另一源的封面补过来，got %q", out[0].Artwork)
	}
	// 标点与大小写差异不该把同一首歌拆成两条。
	if out[1].Source != "itunes" || out[1].ID != "222" {
		t.Errorf("第二条 = %+v", out[1])
	}
}

func TestDedupeKeepsDistinctTitlesAndRespectsLimit(t *testing.T) {
	in := []Track{{Title: "A"}, {Title: "B"}, {Title: "C"}}
	if got := dedupe(in, 2); len(got) != 2 {
		t.Errorf("limit 未生效: %+v", got)
	}
	// 曲名与艺人都为空的脏数据不该被并成一条。
	if got := dedupe([]Track{{Source: "x", ID: "1"}, {Source: "x", ID: "2"}}, 0); len(got) != 2 {
		t.Errorf("空标题被误合并: %+v", got)
	}
}

func TestContainsLossless(t *testing.T) {
	for _, ext := range []string{"flac", "WAV", "aiff"} {
		if !containsLossless(strings.ToLower(ext)) {
			t.Errorf("%s 应算无损", ext)
		}
	}
	for _, ext := range []string{"mp3", "m4a", "ogg", ""} {
		if containsLossless(ext) {
			t.Errorf("%s 不该算无损", ext)
		}
	}
}

func TestSnippetTruncates(t *testing.T) {
	long := strings.Repeat("x", 400)
	if got := snippet([]byte(long)); len([]rune(got)) != 161 {
		t.Errorf("片段长度 = %d 字符, 期望 160 + 省略号", len([]rune(got)))
	}
	if got := snippet([]byte("a\nb\r\nc")); strings.ContainsAny(got, "\n\r") {
		t.Errorf("换行未折叠: %q", got)
	}
	// 中文响应体截断不得切断 rune，否则日志里出现替换字符。
	cjk := snippet([]byte(strings.Repeat("歌词", 200)))
	if strings.ContainsRune(cjk, utf8.RuneError) {
		t.Errorf("截断产生了非法字符: %q", cjk)
	}
}

// audiusLiveFixture 照抄 2026-12-27 对 api.audius.co/v1/tracks/search 的实测形制：
// artwork.mirrors 是数组、license 可以是 null、没有 art 键但有 cover_art: null。
// 这几处都曾按「只会出现字符串」建模，结果整页 Audius 搜索直接解码失败。
const audiusLiveFixture = `{"data":[{
  "id":"Ex0z7","title":"Club Sounds Vol.17 (by Fer Bronckers)","duration":182,
  "artwork":{"150x150":"https://cdn/150.jpg","480x480":"https://cdn/480.jpg",
             "1000x1000":"https://cdn/1000.jpg","mirrors":["https://m1","https://m2"]},
  "license":null,"cover_art":null,"cover_art_sizes":"QmY5ciqAd",
  "permalink":"https://audius.co/ferbronckers/club-sounds",
  "user":{"name":"Fer Bronckers"},"play_count":1234,"genre":"House","is_streamable":true,
  "stream":{"url":"https://node/tracks/cidstream/QmY5?signature=x"}}]}`

func TestAudiusDecodesLiveShapedPayload(t *testing.T) {
	var got recorder
	h := stub(t, capture(t, &got, audiusLiveFixture, 200))
	a := NewAudius(config.Provider{BaseURL: h.base(), Ingestible: bptr(true)}, h.httpJSON)
	trs, err := a.Search(context.Background(), "club", 5)
	if err != nil {
		t.Fatalf("镜像数组不该让搜索失败: %v", err)
	}
	if len(trs) != 1 {
		t.Fatalf("hits = %d", len(trs))
	}
	tr := trs[0]
	if tr.Artwork != "https://cdn/480.jpg" {
		t.Errorf("artwork = %q, 期望取 480x480", tr.Artwork)
	}
	// license 为 null 时留空：补一个「Open Music License」会让下游误读成已获转存授权。
	if tr.License != "" {
		t.Errorf("license = %q, 期望 null 落成空串", tr.License)
	}
	if tr.Artist != "Fer Bronckers" || tr.Duration != 182 {
		t.Errorf("基础字段错位: %+v", tr)
	}
	// 实测 permalink 是相对路径，补成站内绝对地址，否则前端点封面详情会打到我们自己域名。
	if tr.DetailURL != "https://audius.co/ferbronckers/club-sounds" {
		t.Errorf("detailUrl = %q", tr.DetailURL)
	}
}

func TestAudiusArtworkShapeVariants(t *testing.T) {
	cases := []struct {
		name string
		body string
		want string
	}{
		{"artwork 只有 1000x1000", `{"data":[{"id":"1","artwork":{"1000x1000":"https://c/1000.jpg"}}]}`, "https://c/1000.jpg"},
		{"art 是裸 URL", `{"data":[{"id":"1","art":"https://c/art.jpg"}]}`, "https://c/art.jpg"},
		{"art 是对象", `{"data":[{"id":"1","art":{"480x480":"https://c/art480.jpg"}}]}`, "https://c/art480.jpg"},
		{"artwork 整页是数组", `{"data":[{"id":"1","artwork":["https://c/nope.jpg"]}]}`, ""},
		{"两处都缺", `{"data":[{"id":"1"}]}`, ""},
		{"artwork 为 null", `{"data":[{"id":"1","artwork":null,"art":null}]}`, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := stub(t, capture(t, &recorder{}, tc.body, 200))
			a := NewAudius(config.Provider{BaseURL: h.base()}, h.httpJSON)
			trs, err := a.Search(context.Background(), "q", 1)
			if err != nil {
				t.Fatalf("Search: %v", err)
			}
			if len(trs) != 1 || trs[0].Artwork != tc.want {
				t.Errorf("artwork = %q, 期望 %q", trs[0].Artwork, tc.want)
			}
		})
	}
}

func TestIngestVetoFollowsPerTrackLicense(t *testing.T) {
	s := &Service{}
	audius := NewAudius(config.Provider{BaseURL: "https://api.audius.co", Ingestible: bptr(true)}, nil)
	cases := []struct {
		license string
		allow   bool
	}{
		{"", true},   // 站内多数曲目 license 为 null，按整站 OML 处理
		{"AA", true}, // 历史简码同样不作否决
		{"Attribution-NoDerivs CC BY-ND", true},
		{"All rights reserved", false},
		{"All Rights Reserved (ARR)", false}, // 带括注的写法也要认出来
		{"all   rights    reserved", false},
	}
	for _, tc := range cases {
		err := s.CanIngest(audius, Track{Source: "audius", ID: "T1", License: tc.license})
		if tc.allow && err != nil {
			t.Errorf("license=%q 应放行, got %v", tc.license, err)
		}
		if !tc.allow && err == nil {
			t.Errorf("license=%q 应拒绝转存", tc.license)
		}
	}
	// 源级条款仍然优先：iTunes 连 license 都不用看。
	itunes := NewITunes(config.Provider{BaseURL: "https://itunes.apple.com", Ingestible: bptr(false)}, nil)
	if err := s.CanIngest(itunes, Track{Source: "itunes", ID: "I1"}); err == nil {
		t.Error("iTunes 不可转存")
	}
	// 试听片段在可入库的源上同样拦得住。
	if err := s.CanIngest(audius, Track{Source: "audius", ID: "T2", PreviewOnly: true}); err == nil {
		t.Error("previewOnly 应被拒绝")
	}
}

// 实跑抓到的缺陷：整请求超时套在音频流上会把长曲中途掐断（入库 PUT 报
// "context cancellation while reading body"）。这条测试用「慢 body」把两把客户端分开钉住：
// 元数据那把必须超时失败，流式那把必须读完整。
func TestStreamClientSurvivesSlowBody(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 先落响应头，再把 body 拖到超过 egress 的 1 秒整请求超时。
		w.Header().Set("Content-Type", "audio/mpeg")
		w.WriteHeader(http.StatusOK)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		for i := 0; i < 3; i++ {
			time.Sleep(700 * time.Millisecond)
			if _, err := w.Write([]byte("chunk")); err != nil {
				return
			}
		}
	}))
	defer srv.Close()

	h, err := newHTTP(config.Egress{Mode: "direct", TimeoutSeconds: 1}, "test")
	if err != nil {
		t.Fatalf("newHTTP: %v", err)
	}
	for _, c := range []*http.Client{h.Client(), h.StreamClient()} {
		if c == nil {
			t.Fatal("客户端为 nil")
		}
	}
	// 对照臂：带整请求超时的客户端读不完这个 body，否则下面那条通过证明不了任何事。
	req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, srv.URL, nil)
	res, err := h.Client().Do(req)
	if err == nil {
		_, err = io.ReadAll(res.Body)
		res.Body.Close()
	}
	if err == nil {
		t.Error("带超时的元数据客户端应被慢 body 掐断，对照臂失效")
	}

	req2, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, srv.URL, nil)
	res2, err := h.StreamClient().Do(req2)
	if err != nil {
		t.Fatalf("流式客户端连不上: %v", err)
	}
	defer res2.Body.Close()
	body, err := io.ReadAll(res2.Body)
	if err != nil {
		t.Fatalf("流式客户端读 body 被掐断: %v", err)
	}
	if string(body) != "chunkchunkchunk" {
		t.Errorf("body = %q, 期望读满 3 段", string(body))
	}
}

// 死上游不能因为「没有整请求超时」就永久挂住：响应头阶段仍要按时失败。
func TestStreamClientStillBoundsStalledHandshake(t *testing.T) {
	block := make(chan struct{})
	defer close(block)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		<-block // 永不回响应头
	}))
	h, err := newHTTP(config.Egress{Mode: "direct", TimeoutSeconds: 1}, "test")
	if err != nil {
		t.Fatalf("newHTTP: %v", err)
	}
	start := time.Now()
	req, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, srv.URL, nil)
	res, err := h.StreamClient().Do(req)
	if err == nil {
		res.Body.Close()
		t.Fatal("响应头卡死应报错，而不是无限等")
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Errorf("耗时 %s, 期望由响应头超时快速失败", elapsed)
	}
}

// trending 的 limit 曾经只参与校验、从不落地：节点按自己的页大小回，?limit=5 实测拿到 100 条。
// 两道都要锁：请求侧带上 count，响应侧本地截断（count 只是请求，不是承诺）。
func TestAudiusTrendingHonoursLimit(t *testing.T) {
	var many strings.Builder
	many.WriteString(`{"data":[`)
	for i := 0; i < 6; i++ {
		if i > 0 {
			many.WriteByte(',')
		}
		fmt.Fprintf(&many, `{"id":"T%d","title":"Track %d","duration":100,"user":{"name":"A"}}`, i, i)
	}
	many.WriteString(`]}`)

	cases := []struct {
		name       string
		limit      int
		wantCount  string
		wantLength int
	}{
		{"正常上限", 2, "2", 2},
		{"零值回落默认", 0, "20", 6},
		{"越界回落默认", 41, "20", 6},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got recorder
			h := stub(t, capture(t, &got, many.String(), 200))
			a := NewAudius(config.Provider{BaseURL: h.base(), Ingestible: bptr(true)}, h.httpJSON)
			trs, err := a.Trending(context.Background(), "", tc.limit)
			if err != nil {
				t.Fatalf("Trending: %v", err)
			}
			if c := got.query.Get("count"); c != tc.wantCount {
				t.Errorf("上游收到 count=%q, 期望 %q", c, tc.wantCount)
			}
			// 节点无视 count 时（httptest 就是这种节点）本机必须截断；否则原样返回。
			if len(trs) > tc.limit && tc.limit > 0 && tc.limit <= 40 {
				t.Errorf("返回 %d 条, 超过 limit=%d", len(trs), tc.limit)
			}
			if len(trs) != tc.wantLength {
				t.Errorf("返回 %d 条, 期望 %d", len(trs), tc.wantLength)
			}
		})
	}
}

// 聚合搜索必须让每个启用的源都进得来：iTunes 是唯一带回专辑名的一档，旧实现拿
// 「每源上限」当「合并后总上限」，排在 searchOrder 前面的 Audius 把名额吃满，
// iTunes 整源被丢弃（表现是界面永远拿不到 album，专辑列表无从派生）。
func TestSearchMergeRepresentsEveryProvider(t *testing.T) {
	h := stub(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/tracks/search":
			// Audius 实测不回 album 键，这里照形制给。
			_, _ = w.Write([]byte(`{"data":[
				{"id":"A1","title":"Track A1","duration":200,"user":{"name":"Artist One"}},
				{"id":"A2","title":"Track A2","duration":210,"user":{"name":"Artist Two"}},
				{"id":"A3","title":"Track A3","duration":220,"user":{"name":"Artist Three"}}]}`))
		case "/search":
			_, _ = w.Write([]byte(`{"resultCount":3,"results":[
				{"trackId":101,"trackName":"Song B1","artistName":"Artist Four","collectionName":"Discovery","trackTimeMillis":320000,"previewUrl":"https://preview.test/101.m4a"},
				{"trackId":102,"trackName":"Song B2","artistName":"Artist Five","collectionName":"Homework","trackTimeMillis":210000,"previewUrl":"https://preview.test/102.m4a"},
				{"trackId":103,"trackName":"Song B3","artistName":"Artist Six","collectionName":"Random Access Memories","trackTimeMillis":369000,"previewUrl":"https://preview.test/103.m4a"}]}`))
		default:
			t.Errorf("意外的上游请求路径 %s", r.URL.Path)
			_, _ = w.Write([]byte(`{}`))
		}
	})
	cfg := &config.Config{Music: config.Music{
		Egress: config.Egress{Mode: "direct"},
		Search: config.Search{LimitPerSource: 3, PerProviderTimeoutSeconds: 5},
		Providers: map[string]config.Provider{
			"audius": {Enabled: bptr(true), BaseURL: h.base()},
			"itunes": {Enabled: bptr(true), BaseURL: h.base()},
		},
	}}
	svc, err := NewService(cfg, nil, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	res, err := svc.Search(context.Background(), "neon", 3)
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	per := map[string]int{}
	withAlbum := 0
	for _, tr := range res.Tracks {
		per[tr.Source]++
		if tr.Album != "" {
			withAlbum++
		}
	}
	// 每源 3 条、两源 ⇒ 合并后 6 条；旧实现在第 3 条就 break，itunes 一条都进不来。
	if per["audius"] != 3 || per["itunes"] != 3 {
		t.Errorf("合并结果按源分布 = %+v, 期望两源各 3 条", per)
	}
	if withAlbum != 3 {
		t.Errorf("带专辑名的条目 = %d, 期望 3（iTunes 的 collectionName 必须下发）", withAlbum)
	}
	// 源序仍是去重裁决依据：audius 排在 itunes 前面。
	if len(res.Tracks) == 0 || res.Tracks[0].Source != "audius" {
		t.Errorf("合并序应按 searchOrder, got %+v", res.Tracks)
	}
	for _, st := range res.Status {
		if !st.OK || st.Hits != 3 {
			t.Errorf("源状态 = %+v, 期望 ok 且各 3 命中", st)
		}
	}
}
