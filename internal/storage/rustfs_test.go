package storage

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/soforge/soforge-music/internal/config"
)

// stubS3 只需满足 minio-go 用到的那几个请求形状：PUT/HEAD/GET/DELETE 对象与 HEAD 桶。
// 目的不是复刻 S3 语义，而是锁住「我们发出了什么协议形态的请求」。
type stubS3 struct {
	mu          sync.Mutex
	objs        map[string][]byte
	types       map[string]string
	created     []string // 记录 method + path，便于断言签名与路径
	bucketOp    string
	chunked     bool
	decodedLen  string
	payloadHash string
}

// decodeAwsChunked 按 <hexlen>[;ext]\r\n<data>\r\n 的框架取出净字节，读到 0 长度块为止。
func decodeAwsChunked(raw []byte) []byte {
	var out []byte
	for len(raw) > 0 {
		nl := -1
		for i := 0; i+1 < len(raw); i++ {
			if raw[i] == '\r' && raw[i+1] == '\n' {
				nl = i
				break
			}
		}
		if nl < 0 {
			break
		}
		n, err := strconv.ParseInt(strings.SplitN(string(raw[:nl]), ";", 2)[0], 16, 64)
		raw = raw[nl+2:]
		if err != nil || n <= 0 {
			break
		}
		if int(n) > len(raw) {
			n = int64(len(raw))
		}
		out = append(out, raw[:n]...)
		raw = raw[n:]
		if len(raw) >= 2 && raw[0] == '\r' && raw[1] == '\n' {
			raw = raw[2:]
		}
	}
	return out
}

func (s *stubS3) log() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Join(s.created, " | ")
}

func (s *stubS3) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.created = append(s.created, r.Method+" "+r.URL.Path+"?"+r.URL.RawQuery)

	// 匿名请求也能读写就等于公开桶，这里直接把它判成失败。
	if !strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256") {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`<Error><Code>AccessDenied</Code><message>no auth</message></Error>`))
		return
	}
	key := strings.TrimPrefix(r.URL.Path, "/music")
	key = strings.TrimPrefix(key, "/")
	if key == "" {
		s.bucketOp = r.Method
		w.WriteHeader(http.StatusOK)
		return
	}
	switch r.Method {
	case http.MethodPut:
		body, _ := io.ReadAll(r.Body)
		// minio-go 无法预先算出整包 SHA256 时改用流式签名，正文会变成 aws-chunked 框架；
		// 真实 S3/RustFS 会拆框还原，桩里也得还原，否则比对的是框架字节而不是内容。
		if strings.Contains(r.Header.Get("Content-Encoding"), "aws-chunked") {
			s.chunked = true
			body = decodeAwsChunked(body)
		}
		s.decodedLen = r.Header.Get("x-amz-decoded-content-length")
		s.payloadHash = r.Header.Get("x-amz-content-sha256")
		if s.objs == nil {
			s.objs = map[string][]byte{}
			s.types = map[string]string{}
		}
		s.objs[key] = body
		s.types[key] = r.Header.Get("Content-Type")
		w.Header().Set("ETag", `"stub"`)
		w.WriteHeader(http.StatusOK)
	case http.MethodHead:
		body, ok := s.objs[key]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		w.Header().Set("Content-Type", s.types[key])
		w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		w.WriteHeader(http.StatusOK)
	case http.MethodGet:
		body, ok := s.objs[key]
		if !ok {
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`<Error><Code>NoSuchKey</Code><message>missing</message></Error>`))
			return
		}
		w.Header().Set("Content-Type", s.types[key])
		w.Header().Set("Content-Length", strconv.Itoa(len(body)))
		// minio-go 会强制解析 Last-Modified，缺了直接报错——真实 S3 也一定会给。
		w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		_, _ = w.Write(body)
	case http.MethodDelete:
		delete(s.objs, key)
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

func openStub(t *testing.T, extra func(*config.Storage)) (*Store, *stubS3) {
	t.Helper()
	st := &stubS3{}
	srv := httptest.NewServer(st)
	t.Cleanup(srv.Close)
	cfg := config.Storage{
		Endpoint:   strings.TrimPrefix(srv.URL, "http://"),
		Bucket:     "music",
		AccessKey:  "real-access",
		SecretKey:  "real-secret",
		Region:     "us-east-1",
		PresignTTL: 3600,
	}
	if extra != nil {
		extra(&cfg)
	}
	s, err := Open(context.Background(), cfg)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	return s, st
}

func TestObjectKeyKeepsSafeIDsVerbatim(t *testing.T) {
	cases := []struct{ source, extID, ext, want string }{
		{"audius", "C1T4CK", "flac", "tracks/audius/C1T4CK.flac"},
		{"subsonic", "s-1", "mp3", "tracks/subsonic/s-1.mp3"},
		{"audius", "A1", "MP3", "tracks/audius/A1.MP3"},
		// 空扩展名要落到 mp3，否则键名以点结尾，播放器认不出类型。
		{"subsonic", "s-1", "", "tracks/subsonic/s-1.mp3"},
		// 非白名单扩展名一律退回 mp3，避免有人把 .php 之类写进对象键。
		{"audius", "A1", "php", "tracks/audius/A1.mp3"},
	}
	for _, tc := range cases {
		if got := ObjectKey(tc.source, tc.extID, tc.ext); got != tc.want {
			t.Errorf("ObjectKey(%q,%q,%q) = %q, 期望 %q", tc.source, tc.extID, tc.ext, got, tc.want)
		}
	}
	// 同一外部 ID 重复入库必须命中同一个键，这是「覆盖即幂等」的前提。
	if a, b := ObjectKey("audius", "A1", "flac"), ObjectKey("audius", "A1", "flac"); a != b {
		t.Errorf("键名不稳定: %q vs %q", a, b)
	}
	// 不同源的同数字 ID 不能互相顶掉（netease 与 qq 都是纯数字）。
	if ObjectKey("netease", "42", "mp3") == ObjectKey("qq", "42", "mp3") {
		t.Error("不同 source 的键冲突")
	}
}

// 净化会吃掉 ":" "/" "."，所以必须补散列，否则这些输入会互相覆盖或写出非法键。
func TestObjectKeySanitizesHostileIDs(t *testing.T) {
	key := ObjectKey("itunes", "../../etc/passwd", "mp3")
	if !strings.HasPrefix(key, "tracks/itunes/etcpasswd-") {
		t.Errorf("key = %q", key)
	}
	// 段数固定为 tracks/<source>/<file>，任何形态都不能多出来。
	if got := strings.Count(key, "/"); got != 2 {
		t.Errorf("%q 有 %d 个斜杠, 期望 2", key, got)
	}
	if strings.Contains(key, "..") {
		t.Errorf("键里仍有穿越串: %q", key)
	}
	// 净化后同形、原值不同的两个 ID 必须分开落键。
	if ObjectKey("x", "a:b", "mp3") == ObjectKey("x", "ab", "mp3") {
		t.Error("a:b 与 ab 撞在同一个键上")
	}
	// 全非 ASCII 时不能退化成空段（tracks/./ .mp3 那种会互相覆盖）。
	nonASCII := ObjectKey("中文源", "日本\t歌", "wav")
	if !strings.HasPrefix(nonASCII, "tracks/id-") || !strings.HasSuffix(nonASCII, "id-c9489500f4c8601d.wav") {
		t.Errorf("nonASCII = %q", nonASCII)
	}
	if strings.Count(nonASCII, "/") != 2 {
		t.Errorf("非 ASCII 源键形制异常: %q", nonASCII)
	}
	// meting 的平台前缀带冒号，散列后缀保证跨平台唯一。
	if got := ObjectKey("meting", "netease:42", "mp3"); !strings.HasSuffix(got, "netease42-edca0be8e57b.mp3") {
		t.Errorf("got = %q", got)
	}
}

func TestOpenRejectsUnconfiguredWithoutTouchingNetwork(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name string
		cfg  config.Storage
	}{
		{"无 endpoint", config.Storage{Bucket: "music", AccessKey: "a", SecretKey: "b"}},
		{"无 bucket", config.Storage{Endpoint: "127.0.0.1:9010", AccessKey: "a", SecretKey: "b"}},
		{"access_key 占位", config.Storage{Endpoint: "127.0.0.1:9010", Bucket: "m", AccessKey: "your_access_key", SecretKey: "b"}},
		{"secret_key 占位", config.Storage{Endpoint: "127.0.0.1:9010", Bucket: "m", AccessKey: "a", SecretKey: "CHANGEME "}},
	}
	for _, tc := range cases {
		_, err := Open(ctx, tc.cfg)
		if !errors.Is(err, ErrNotConfigured) {
			t.Errorf("%s: got %v, 期望 ErrNotConfigured", tc.name, err)
		}
	}
}

func TestOpenFailsLoudlyWhenEndpointUnreachable(t *testing.T) {
	// 端口 1 基本不可能有人监听：配了却连不上要报错，不能悄悄退化成「不能入库」。
	_, err := Open(context.Background(), config.Storage{
		Endpoint: "127.0.0.1:1", Bucket: "music", AccessKey: "a", SecretKey: "b",
	})
	if err == nil {
		t.Fatal("不可达的 endpoint 应报错")
	}
	if errors.Is(err, ErrNotConfigured) {
		t.Errorf("连不上属于「配了但坏了」, 不该混进未配置: %v", err)
	}
	if !strings.Contains(err.Error(), "127.0.0.1:1") {
		t.Errorf("错误应带上端点，方便运维定位: %v", err)
	}
}

func TestPresignExpiresFollowsConfigAndCap(t *testing.T) {
	s, _ := openStub(t, nil)
	u, ttl, err := s.PresignedGet(context.Background(), "tracks/audius/A1.flac")
	if err != nil {
		t.Fatalf("PresignedGet: %v", err)
	}
	if ttl != time.Hour {
		t.Errorf("ttl = %s, 期望按配置 3600s", ttl)
	}
	parsed, err := url.Parse(u)
	if err != nil {
		t.Fatalf("presign url: %v", err)
	}
	if got := parsed.Query().Get("X-Amz-Expires"); got != "3600" {
		t.Errorf("X-Amz-Expires = %q", got)
	}
	// 签名参数必须在 URL 上，否则客户端拿到的是 403。
	for _, p := range []string{"X-Amz-Credential", "X-Amz-Signature"} {
		if parsed.Query().Get(p) == "" {
			t.Errorf("预签名地址缺少 %s: %s", p, u)
		}
	}
	if !strings.Contains(parsed.Path, "tracks/audius/A1.flac") {
		t.Errorf("path = %s, 期望含对象键", parsed.Path)
	}

	// 超过 7 天的配置要钳住：SigV4 本身不接受，写进来只会在客户端炸。
	long, _ := openStub(t, func(c *config.Storage) { c.PresignTTL = 30 * 24 * 3600 })
	lu, ttl, err := long.PresignedGet(context.Background(), "k")
	if err != nil {
		t.Fatalf("PresignedGet(long): %v", err)
	}
	if ttl != 7*24*time.Hour {
		t.Errorf("ttl = %s, 期望钳到 7 天", ttl)
	}
	lp, err := url.Parse(lu)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if got := lp.Query().Get("X-Amz-Expires"); got != "604800" {
		t.Errorf("URL 里的 X-Amz-Expires = %q, 期望 604800", got)
	}

	// 非正数要落回 24 小时：0 会让链接刚发出去就失效。
	zero, _ := openStub(t, func(c *config.Storage) { c.PresignTTL = 0 })
	if _, ttl, err := zero.PresignedGet(context.Background(), "k"); err != nil || ttl != 24*time.Hour {
		t.Errorf("ttl = %s err = %v, 期望默认 24h", ttl, err)
	}
}

func TestPublicBaseURLWinsOverPresign(t *testing.T) {
	s, stub := openStub(t, func(c *config.Storage) {
		c.PublicBaseURL = "https://cdn.example.org/music/" // 尾斜杠要吃掉，否则双斜杠
	})
	u, _, err := s.PresignedGet(context.Background(), "/tracks/audius/A1.mp3")
	if err != nil {
		t.Fatalf("PresignedGet: %v", err)
	}
	if u != "https://cdn.example.org/music/tracks/audius/A1.mp3" {
		t.Errorf("url = %q", u)
	}
	// 走 CDN 就不该再产生签名参数，那等于把密钥算进公开链接。
	if strings.Contains(u, "X-Amz-") {
		t.Errorf("公开域名不该带签名: %q", u)
	}
	// 除了 Open 的探活，取地址本身不该再碰对象路径。
	if strings.Contains(strings.Join(stub.created, " | "), "/music/tracks") {
		t.Errorf("公开域名下仍访问了对象: %v", stub.created)
	}
}

func TestPutStreamRoundTripAndNotFound(t *testing.T) {
	ctx := context.Background()
	s, stub := openStub(t, nil)
	key := ObjectKey("audius", "C1T4CK", "flac")
	body := strings.NewReader("FLACFLACFLAC")
	n, err := s.PutStream(ctx, key, body, int64(body.Len()), "audio/flac")
	if err != nil {
		t.Fatalf("PutStream: %v 实际请求=%v", err, stub.created)
	}
	if n != int64(body.Len()) {
		t.Errorf("写入字节 = %d, 期望 %d", n, body.Len())
	}
	stub.mu.Lock()
	gotBody, stored := stub.objs[key]
	stub.mu.Unlock()
	logged := stub.log()
	if strings.Contains(logged, "uploads=") {
		t.Errorf("给定长度却仍走了 multipart 上传: %s", logged)
	}
	if !strings.Contains(logged, "PUT /music/"+key) {
		t.Fatalf("桶里没出现该对象: %s", logged)
	}
	if !stored {
		t.Fatalf("stub 内存里没有该对象: %s", logged)
	}
	if string(gotBody) != "FLACFLACFLAC" {
		t.Errorf("落盘字节 = %q", gotBody)
	}
	ok, size, err := s.Exists(ctx, key)
	if err != nil {
		t.Fatalf("Exists: %v", err)
	}
	if !ok || size != int64(body.Len()) {
		t.Errorf("Exists = %v/%d", ok, size)
	}
	rc, ctype, err := s.GetStream(ctx, key)
	if err != nil {
		t.Fatalf("GetStream: %v", err)
	}
	got, readErr := io.ReadAll(rc)
	_ = rc.Close()
	if string(got) != "FLACFLACFLAC" {
		t.Errorf("回读 = %q err=%v req=%s", got, readErr, stub.log())
	}
	if ctype != "audio/flac" {
		t.Errorf("content-type = %q, 期望写入时指定", ctype)
	}
	// 缺失对象要翻成 (false, 0, nil)，调用方才能据此决定重新抓取。
	if ok, size, err := s.Exists(ctx, "tracks/audius/missing.mp3"); err != nil || ok || size != 0 {
		t.Errorf("Exists(missing) = %v/%d/%v", ok, size, err)
	}
	if _, _, err := s.GetStream(ctx, "tracks/audius/missing.mp3"); err == nil {
		t.Error("GetStream(missing) 应报错")
	}
	if err := s.Delete(ctx, key); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	if ok, _, _ := s.Exists(ctx, key); ok {
		t.Error("删除后对象仍在")
	}
}

func TestEnsureBucketIssuesHeadThenPut(t *testing.T) {
	// 桶存在时不该发 PUT，否则每次启动都可能撞上已存在报错。
	s, stub := openStub(t, nil)
	if err := s.EnsureBucket(context.Background()); err != nil {
		t.Fatalf("EnsureBucket: %v", err)
	}
	if stub.bucketOp != http.MethodHead {
		t.Errorf("已有桶时不该建桶, bucketOp = %s", stub.bucketOp)
	}
	if s.Bucket() != "music" {
		t.Errorf("Bucket = %q", s.Bucket())
	}
}
