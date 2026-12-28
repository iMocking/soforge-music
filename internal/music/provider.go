package music

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/soforge/soforge-music/internal/config"
)

type Track struct {
	Source      string `json:"source"`
	ID          string `json:"id"`
	Title       string `json:"title"`
	Artist      string `json:"artist"`
	Album       string `json:"album,omitempty"`
	Duration    int    `json:"duration"`
	Artwork     string `json:"artwork,omitempty"`
	License     string `json:"license,omitempty"`
	Attribution string `json:"attribution,omitempty"`
	PreviewOnly bool   `json:"previewOnly"`
	BitrateKbps int    `json:"bitrateKbps,omitempty"`
	Lossless    bool   `json:"lossless"`
	DetailURL   string `json:"detailUrl,omitempty"`
}

// StreamTarget：Proxy=false 时可以让客户端直连（302），true 时必须由我们出站转发，
// 因为 URL 里带了上游凭据或需要特定 Referer 才不返 403。
type StreamTarget struct {
	URL     string
	Proxy   bool
	Headers map[string]string
}

type LyricsQuery struct {
	TrackName  string
	ArtistName string
	AlbumName  string
	Duration   int
}

type Lyrics struct {
	Source   string `json:"source"`
	Track    string `json:"track"`
	Artist   string `json:"artist"`
	Album    string `json:"album,omitempty"`
	Synced   string `json:"syncedLyrics,omitempty"`
	Plain    string `json:"plainLyrics,omitempty"`
	Duration int    `json:"duration"`
}

type Provider interface {
	Name() string
	Search(ctx context.Context, q string, limit int) ([]Track, error)
	Resolve(ctx context.Context, id string) (*StreamTarget, error)
	// Ingestible 表示该源的许可允许把完整音频转存进我们自己的对象存储。
	Ingestible() bool
	Attribution() string
}

type LyricsProvider interface {
	Name() string
	Lyrics(ctx context.Context, q LyricsQuery) (*Lyrics, error)
}

// IngestVeto 让源对「单曲级许可」追加一票否决：Ingestible() 只描述整站条款，
// 而 Audius 这类平台的授权是按曲目可撤回的。
type IngestVeto interface {
	VetoIngest(t Track) error
}

var ErrUnsupported = errors.New("该音源不支持此操作")

type httpJSON struct {
	client *http.Client
	stream *http.Client
	ua     string
}

func newHTTP(egress config.Egress, ua string) (*httpJSON, error) {
	timeout := time.Duration(egress.TimeoutSeconds) * time.Second
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	tr := &http.Transport{
		MaxIdleConnsPerHost: 8,
		// 流式客户端没有整请求超时兜底，靠这两项保证「连不上」和「连上但不回响应头」
		// 仍然快速失败，而不是把连接挂在死上游上。
		DialContext:           (&net.Dialer{Timeout: 10 * time.Second}).DialContext,
		ResponseHeaderTimeout: timeout,
	}
	// mode=proxy 时给所有海外源挂同一个出口代理；direct 则完全绕过环境里的代理变量。
	switch strings.ToLower(egress.Mode) {
	case "proxy":
		if egress.Proxy == "" {
			return nil, errors.New("music.egress.mode=proxy 但没配 music.egress.proxy")
		}
		u, err := url.Parse(egress.Proxy)
		if err != nil {
			return nil, fmt.Errorf("music.egress.proxy: %w", err)
		}
		tr.Proxy = http.ProxyURL(u)
	case "", "direct":
		tr.Proxy = nil
	default:
		return nil, fmt.Errorf("未知的 music.egress.mode: %s", egress.Mode)
	}
	return &httpJSON{
		client: &http.Client{Timeout: timeout, Transport: tr},
		// 一整首歌的下载/中转要按分钟计，而 http.Client.Timeout 是连「读 body」一起掐的，
		// 套在流上会让长曲播到一半断掉。流式走独立客户端，寿命只由调用方的 context 决定。
		stream: &http.Client{Transport: tr},
		ua:     ua,
	}, nil
}

func (h *httpJSON) Get(ctx context.Context, endpoint string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", h.ua)
	req.Header.Set("Accept", "application/json")
	res, err := h.client.Do(req)
	if err != nil {
		return err
	}
	defer func() { _, _ = io.Copy(io.Discard, res.Body); res.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("%s -> HTTP %d: %s", res.Request.URL.Host, res.StatusCode, snippet(raw))
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("decode %s: %w", res.Request.URL.Host, err)
	}
	return nil
}

// Client 给元数据 JSON 用，带 music.egress.timeout_seconds 的整请求超时。
func (h *httpJSON) Client() *http.Client { return h.client }

// StreamClient 给「要把整段音频 body 读完」的调用方用（proxy 中转、入库下载）。
// 它没有整请求超时：上限由调用方 context 给，避免长曲播到一半被客户端自己掐断。
func (h *httpJSON) StreamClient() *http.Client { return h.stream }

// snippet 把响应体压成一行日志片段：\r 也要折叠，否则 CRLF 的上游能把伪造行写进日志。
func snippet(b []byte) string {
	s := string(b)
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(strings.TrimSpace(s), "\n", " ")
	if utf8.RuneCountInString(s) > 160 {
		// 按字节切会把中文截成非法 UTF-8，日志里就变成乱码方块。
		return string([]rune(s)[:160]) + "…"
	}
	return s
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func joinQuery(base string, params url.Values) string {
	if len(params) == 0 {
		return base
	}
	sep := "?"
	if strings.Contains(base, "?") {
		sep = "&"
	}
	return base + sep + params.Encode()
}
