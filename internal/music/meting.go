package music

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"github.com/soforge/soforge-music/internal/config"
)

// Meting / Meting-API：把国内几家平台（netease、tencent、kugou、bilibili…）的接口包成一层 HTTP。
// 这是灰色旁路：依赖的是各平台的私有接口，随时可能失效，且转存音频违反平台条款。
// 所以默认 disabled、Ingestible 恒为 false，且取流地址一定走服务端代理（下面 Resolve 里说明原因）。
type Meting struct {
	base     string
	h        *httpJSON
	platform string
	attr     string
}

func NewMeting(cfg config.Provider, h *httpJSON) *Meting {
	return &Meting{
		base:     strings.TrimSuffix(cfg.BaseURL, "/"),
		h:        h,
		platform: firstNonEmpty(cfg.Platform, "netease"),
		attr:     firstNonEmpty(cfg.Attribution, "via meting sidecar"),
	}
}

func (m *Meting) Name() string        { return "meting" }
func (m *Meting) Ingestible() bool    { return false }
func (m *Meting) Attribution() string { return m.attr }

type metingItem struct {
	ID       json.RawMessage `json:"id"`
	Name     string          `json:"name"`
	Title    string          `json:"title"`
	Artist   json.RawMessage `json:"artist"`
	Album    json.RawMessage `json:"album"`
	Pic      string          `json:"pic"`
	PicURL   string          `json:"pic_url"`
	Url      string          `json:"url"`
	Duration json.Number     `json:"duration"`
}

// meting 的 artist/album 既可能是字符串也可能是 {"name": "..."}，id 既可能是数字也可能是字符串，
// 所以字段先用 RawMessage 接住再逐个降级解析。
func looseString(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	if s == "" || s == "null" {
		return ""
	}
	if strings.HasPrefix(s, `"`) {
		var v string
		if err := json.Unmarshal(raw, &v); err == nil {
			return v
		}
		return ""
	}
	var obj struct {
		Name  string `json:"name"`
		Title string `json:"title"`
	}
	if err := json.Unmarshal(raw, &obj); err == nil {
		return firstNonEmpty(obj.Name, obj.Title)
	}
	// 数组形制（部分平台的 artist 是列表）取第一个。
	var arr []json.RawMessage
	if err := json.Unmarshal(raw, &arr); err == nil && len(arr) > 0 {
		return looseString(arr[0])
	}
	return ""
}

func (m *Meting) Search(ctx context.Context, q string, limit int) ([]Track, error) {
	if limit <= 0 || limit > 30 {
		limit = 10
	}
	values := url.Values{"type": {"search"}, "id": {q}, "platform": {m.platform}, "per_page": {fmt.Sprint(limit)}}
	var payload struct {
		List []metingItem `json:"list"`
	}
	if err := m.h.Get(ctx, joinQuery(m.base, values), &payload); err != nil {
		return nil, err
	}
	out := make([]Track, 0, len(payload.List))
	for _, item := range payload.List {
		id := strings.TrimSpace(string(item.ID))
		id = strings.Trim(id, `"`)
		if id == "" || id == "null" {
			continue
		}
		secs, _ := item.Duration.Float64()
		out = append(out, Track{
			Source:   m.Name(),
			ID:       m.platform + ":" + id,
			Title:    firstNonEmpty(item.Name, item.Title),
			Artist:   looseString(item.Artist),
			Album:    looseString(item.Album),
			Duration: int(secs),
			Artwork:  firstNonEmpty(item.PicURL, item.Pic),
			License:  "unofficial-upstream",
			// 灰色源的元数据只用于展示，绝不能被误当作可入库的授权内容。
			PreviewOnly: false,
		})
	}
	return out, nil
}

// Resolve 一定要代理：meting 返回的是国内平台的直链，普遍校验 Referer/UA 且带短期签名，
// 客户端拿到手经常 403；出站由我们补齐头部，也避免把上游签名链接扩散出去。
func (m *Meting) Resolve(ctx context.Context, id string) (*StreamTarget, error) {
	platform, trackID := splitMetingID(id, m.platform)
	values := url.Values{"type": {"song"}, "id": {trackID}, "platform": {platform}}
	var payload struct {
		URL string `json:"url"`
	}
	if err := m.h.Get(ctx, joinQuery(m.base, values), &payload); err != nil {
		return nil, err
	}
	if payload.URL == "" {
		return nil, fmt.Errorf("meting 没有为 %s 取到可播地址（可能是会员专享或上游接口已变）", id)
	}
	return &StreamTarget{
		URL:   payload.URL,
		Proxy: true,
		Headers: map[string]string{
			"Referer": metingReferer(platform),
			// 部分平台对空 UA 直接拒绝，这里给一个明确的客户端标识而不是伪装浏览器。
			"User-Agent": m.h.ua,
		},
		// BitrateKbps 不在 Track 上（这是取流时才拿到的实时值），交给 handler 拼进响应头。
	}, nil
}

func splitMetingID(id, fallback string) (string, string) {
	if i := strings.Index(id, ":"); i > 0 {
		return id[:i], id[i+1:]
	}
	return fallback, id
}

func metingReferer(platform string) string {
	switch platform {
	case "tencent", "qq":
		return "https://y.qq.com/"
	case "kugou":
		return "https://www.kugou.com/"
	case "bilibili", "bili":
		return "https://www.bilibili.com/"
	case "mguo":
		return "https://music.apple.com/"
	default:
		return "https://music.163.com/"
	}
}
