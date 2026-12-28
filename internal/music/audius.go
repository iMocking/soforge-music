package music

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"github.com/soforge/soforge-music/internal/config"
)

// Audius：Open Music License 授予复制/传输/流播，是唯一「零注册就能拿到完整音频且可转存」的源。
// 代价是曲风偏电子/独立，必须逐曲保留艺人与许可信息，且艺人能逐曲退出许可（见 VetoIngest）。
type Audius struct {
	base   string
	apiKey string
	h      *httpJSON
	ingest bool
	attr   string
}

func NewAudius(cfg config.Provider, h *httpJSON) *Audius {
	return &Audius{base: strings.TrimSuffix(cfg.BaseURL, "/"), apiKey: cfg.APIKey, h: h,
		ingest: cfg.AllowsIngest(), attr: firstNonEmpty(cfg.Attribution, "via Audius (Open Music License)")}
}

func (a *Audius) Name() string        { return "audius" }
func (a *Audius) Ingestible() bool    { return a.ingest }
func (a *Audius) Attribution() string { return a.attr }

type audiusUser struct {
	Name string `json:"name"`
}

type audiusTrack struct {
	ID        string      `json:"id"`
	Title     string      `json:"title"`
	Duration  int         `json:"duration"`
	License   string      `json:"license"`
	Permalink string      `json:"permalink"`
	User      *audiusUser `json:"user"`
	Stream    struct {
		URL string `json:"url"`
	} `json:"stream"`
	PlayCount json.Number `json:"play_count"`
	Genre     string      `json:"genre"`
	// 封面两个键都按 RawMessage 接：artwork 里混了数组（mirrors），art 在部分网关是
	// 裸 URL 字符串、部分是 {480x480:…} 对象，任一处写死类型都会让整页搜索解码失败。
	Artwork json.RawMessage `json:"artwork"`
	Art     json.RawMessage `json:"art"`
}

// artworkPick 依次尝试候选尺寸键；对象里非字符串的键直接跳过而不是报错。
func artworkPick(raw json.RawMessage, sizes ...string) string {
	if len(raw) == 0 {
		return ""
	}
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(raw, &obj); err != nil {
		return ""
	}
	for _, size := range sizes {
		var u string
		if err := json.Unmarshal(obj[size], &u); err == nil && u != "" {
			return u
		}
	}
	return ""
}

// artworkAny 兼容裸字符串与对象两种封面形制，取不到就返回空串。
func artworkAny(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var u string
	if err := json.Unmarshal(raw, &u); err == nil {
		return u
	}
	return artworkPick(raw, "480x480", "1000x1000")
}

// audiusSite 是站内页面域名：官方 API 返回的 permalink 实测是 "/artist/slug" 这种
// 相对路径，原样下发给前端就成了指向我们自己域名的死链。
const audiusSite = "https://audius.co"

func absolutePermalink(v string) string {
	v = strings.TrimSpace(v)
	if strings.HasPrefix(v, "/") {
		return audiusSite + v
	}
	return v
}

func (a *Audius) toTrack(t audiusTrack) Track {
	tr := Track{
		Source:   a.Name(),
		ID:       t.ID,
		Title:    t.Title,
		Duration: t.Duration,
		// 许可原样带出，不给缺省值兜底：站内多数曲目 license 为 null，
		// 把 null 写成「Open Music License」会让下游误以为拿到了明确转存授权。
		License:   strings.TrimSpace(t.License),
		Artwork:   firstNonEmpty(artworkPick(t.Artwork, "480x480", "1000x1000", "400x400"), artworkAny(t.Art)),
		DetailURL: absolutePermalink(t.Permalink),
	}
	if t.User != nil {
		tr.Artist = t.User.Name
	}
	return tr
}

// VetoIngest 是单曲级否决：Audius 整站在 Open Music License 下，但艺人可以逐曲标
// "All rights reserved" 退出许可。源级 ingestible=true 不足以覆盖这种标注。
func (a *Audius) VetoIngest(t Track) error {
	if isAllRightsReserved(t.License) {
		return fmt.Errorf("曲目 %s 被艺人标为 All rights reserved，没有转存许可", t.ID)
	}
	return nil
}

// isAllRightsReserved 容忍大小写与「All Rights Reserved (All rights reserved)」这类
// 带括注的写法，只认字母序列。
func isAllRightsReserved(license string) bool {
	var b strings.Builder
	for _, r := range strings.ToLower(license) {
		if r >= 'a' && r <= 'z' {
			b.WriteRune(r)
		}
	}
	return strings.Contains(b.String(), "allrightsreserved")
}

// decorate Audius 匿名请求带 app_name 即可；注册后的 key 走查询参数，
// 官方 hosted 网关也接受 Authorization: Bearer，但那要改 httpJSON.Get 的签名，暂不需要。
func (a *Audius) decorate(values url.Values) url.Values {
	if a.apiKey != "" {
		values.Set("api_key", a.apiKey)
	}
	return values
}

func (a *Audius) Search(ctx context.Context, q string, limit int) ([]Track, error) {
	if limit <= 0 || limit > 40 {
		limit = 10
	}
	endpoint := fmt.Sprintf("%s/v1/tracks/search", a.base)
	values := a.decorate(url.Values{"keywords": {q}, "limit": {fmt.Sprint(limit)}, "app_name": {"soforge"}})
	var payload struct {
		Data []audiusTrack `json:"data"`
	}
	if err := a.h.Get(ctx, joinQuery(endpoint, values), &payload); err != nil {
		return nil, err
	}
	out := make([]Track, 0, len(payload.Data))
	for _, t := range payload.Data {
		out = append(out, a.toTrack(t))
	}
	return out, nil
}

// Trending 给首页用：搜索需要关键词，trending 不需要。
func (a *Audius) Trending(ctx context.Context, genre string, limit int) ([]Track, error) {
	if limit <= 0 || limit > 40 {
		limit = 20
	}
	endpoint := fmt.Sprintf("%s/v1/tracks/trending", a.base)
	// trending 用的是 count 而不是 search 的 limit；不传的话节点按自己的页大小回，
	// 实测会一次给 100 条，把 ?limit=5 彻底吃掉。
	values := a.decorate(url.Values{"app_name": {"soforge"}, "count": {fmt.Sprint(limit)}})
	if genre != "" {
		values.Set("genre", genre)
	}
	var payload struct {
		Data []audiusTrack `json:"data"`
	}
	if err := a.h.Get(ctx, joinQuery(endpoint, values), &payload); err != nil {
		return nil, err
	}
	// count 只是对节点的请求，不是承诺；上限在本机兜住。
	out := make([]Track, 0, min(len(payload.Data), limit))
	for _, t := range payload.Data {
		if len(out) >= limit {
			break
		}
		out = append(out, a.toTrack(t))
	}
	return out, nil
}

// Resolve：匿名（只有 app_name）时 /stream 里不含凭据，可以直接 302 给客户端；
// 一旦配了 api_key，把它写进下发给客户端的 URL 等于让人白烧配额，必须改为服务端代理。
func (a *Audius) Resolve(ctx context.Context, id string) (*StreamTarget, error) {
	if id == "" {
		return nil, ErrUnsupported
	}
	endpoint := fmt.Sprintf("%s/v1/tracks/%s/stream", a.base, url.PathEscape(id))
	if a.apiKey == "" {
		return &StreamTarget{URL: endpoint}, nil
	}
	return &StreamTarget{URL: joinQuery(endpoint, url.Values{"api_key": {a.apiKey}}), Proxy: true}, nil
}
