package music

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/soforge/soforge-music/internal/cache"
	"github.com/soforge/soforge-music/internal/config"
)

// ProviderStatus 一并回给前端：聚合搜索里某个源挂了不应该让整个请求失败，但也不能装作它有声。
type ProviderStatus struct {
	Source string `json:"source"`
	OK     bool   `json:"ok"`
	Hits   int    `json:"hits"`
	TookMS int64  `json:"tookMs"`
	Error  string `json:"error,omitempty"`
}

type SearchResponse struct {
	Query   string           `json:"query"`
	Tracks  []Track          `json:"tracks"`
	Status  []ProviderStatus `json:"providers"`
	Cached  bool             `json:"cached"`
	FetchMS int64            `json:"fetchMs"`
}

type providerHit struct {
	name   string
	tracks []Track
	status ProviderStatus
}

type Service struct {
	order     []string
	searchers map[string]Provider
	lyricists []LyricsProvider
	h         *httpJSON
	rdb       *cache.Client
	cfg       config.Music
	log       *slog.Logger
}

// searchOrder 决定去重时谁的话语权大：许可可转存的源排在演示用聚合源前面，
// 这样同一条曲目命中多源时保留的是许可更干净的那条。
var searchOrder = []string{"audius", "subsonic", "itunes", "meting"}

func NewService(cfg *config.Config, rdb *cache.Client, log *slog.Logger) (*Service, error) {
	h, err := newHTTP(cfg.Music.Egress, "soforge-music/0.1 (+https://soforge.local)")
	if err != nil {
		return nil, err
	}
	s := &Service{searchers: map[string]Provider{}, h: h, rdb: rdb, cfg: cfg.Music, log: log}
	for _, name := range searchOrder {
		p, ok := cfg.Music.Providers[name]
		if !ok || !p.Active() {
			continue
		}
		prov, err := buildProvider(name, p, h)
		if err != nil {
			// 配了但建不起来（比如 subsonic 缺凭据）要吵一点，不能静默少一个源。
			return nil, fmt.Errorf("音源 %s: %w", name, err)
		}
		s.order = append(s.order, name)
		s.searchers[name] = prov
	}
	// lrclib 只做歌词，不进搜索轮。
	if p, ok := cfg.Music.Providers["lrclib"]; ok && p.Active() {
		s.lyricists = append(s.lyricists, NewLRCLib(p, h))
	}
	if len(s.order) == 0 {
		return nil, errors.New("没有启用任何音源，music.providers 至少要开一个")
	}
	return s, nil
}

func buildProvider(name string, cfg config.Provider, h *httpJSON) (Provider, error) {
	switch name {
	case "audius":
		return NewAudius(cfg, h), nil
	case "itunes":
		return NewITunes(cfg, h), nil
	case "subsonic":
		return NewSubsonic(cfg, h)
	case "meting":
		return NewMeting(cfg, h), nil
	default:
		return nil, fmt.Errorf("未知的音源名 %q", name)
	}
}

func (s *Service) Providers() []string { return append([]string(nil), s.order...) }

// LyricsSources 与 Providers 分开：歌词源不参与搜索合并，但前端要据此决定要不要放「歌词」入口。
func (s *Service) LyricsSources() []string {
	out := make([]string, 0, len(s.lyricists))
	for _, lp := range s.lyricists {
		out = append(out, lp.Name())
	}
	return out
}

func (s *Service) Provider(name string) (Provider, bool) {
	p, ok := s.searchers[name]
	return p, ok
}

func (s *Service) HTTP() *httpJSON { return s.h }

func (s *Service) Audius() *Audius {
	if a, ok := s.searchers["audius"].(*Audius); ok {
		return a
	}
	return nil
}

func (s *Service) searchKey(q string, limit int) string {
	return fmt.Sprintf("music:search:%s:%d:%s", strings.Join(s.order, "+"), limit, norm(q))
}

// Search 并发打各源，单源超时/报错只影响它自己，最后按 (艺人, 曲名) 去重。
func (s *Service) Search(ctx context.Context, q string, limit int) (*SearchResponse, error) {
	q = strings.TrimSpace(q)
	if q == "" {
		return nil, fmt.Errorf("搜索词不能为空")
	}
	if limit <= 0 {
		limit = s.cfg.Search.LimitPerSource
	}
	if limit <= 0 {
		limit = 10
	}
	ttl := time.Duration(s.cfg.Search.CacheTTLSeconds) * time.Second
	if s.rdb != nil && ttl > 0 {
		var hit SearchResponse
		err := s.rdb.LookupJSON(ctx, s.searchKey(q, limit), &hit)
		if err == nil {
			hit.Cached = true
			return &hit, nil
		}
		// Redis 本身出问题不该让搜索不可用，只有「没缓存」以外的错误才写日志。
		if !errors.Is(err, cache.ErrMiss) {
			s.log.Warn("搜索缓存读取失败", "err", err)
		}
	}

	per := time.Duration(s.cfg.Search.PerProviderTimeoutSeconds) * time.Second
	if per <= 0 {
		per = 6 * time.Second
	}
	started := time.Now()
	hits := make([]providerHit, len(s.order))
	var wg sync.WaitGroup
	for i, name := range s.order {
		wg.Add(1)
		go func(i int, name string) {
			defer wg.Done()
			// 每源套一层独立超时，避免一个慢源把整体拖到 egress 超时。
			cctx, cancel := context.WithTimeout(ctx, per)
			defer cancel()
			at := time.Now()
			trs, err := s.searchers[name].Search(cctx, q, limit)
			st := ProviderStatus{Source: name, OK: err == nil, TookMS: time.Since(at).Milliseconds()}
			if err != nil {
				st.Error = err.Error()
				s.log.Warn("音源搜索失败", "source", name, "q", q, "err", err)
			} else {
				st.Hits = len(trs)
			}
			hits[i] = providerHit{name: name, tracks: trs, status: st}
		}(i, name)
	}
	wg.Wait()

	resp := &SearchResponse{Query: q, FetchMS: time.Since(started).Milliseconds()}
	// 汇总顺序固定，缓存命中与实时结果的 JSON 才能对齐。
	sort.SliceStable(hits, func(i, j int) bool { return indexOf(s.order, hits[i].name) < indexOf(s.order, hits[j].name) })
	var merged []Track
	for _, h := range hits {
		resp.Status = append(resp.Status, h.status)
		// 归属信息在源这一层，逐条补齐省得前端再去查一次映射。
		for _, t := range h.tracks {
			if t.Attribution == "" {
				t.Attribution = s.searchers[h.name].Attribution()
			}
			merged = append(merged, t)
		}
	}
	// 合并后的总量上限必须是「每源上限 × 启用源数」，不能拿每源上限当总上限：
	// 那样排在 searchOrder 前面的源会把名额吃满，dedupe 装满即 break，后面的源一条都
	// 进不来（实测 ?limit=3 两源各报 hits=3，返回的 3 条全是 audius，唯一带专辑名的
	// itunes 被整体丢弃，聚合退化成单源）。拼接序保持源序不动，跨源同名仍由 dedupe
	// 按「许可更干净的源在前」裁决。
	resp.Tracks = dedupe(merged, limit*max(len(hits), 1))
	if s.rdb != nil && ttl > 0 {
		if err := s.rdb.RememberJSON(ctx, s.searchKey(q, limit), resp, ttl); err != nil {
			s.log.Warn("搜索缓存写入失败", "err", err)
		}
	}
	return resp, nil
}

func indexOf(hay []string, needle string) int {
	for i, v := range hay {
		if v == needle {
			return i
		}
	}
	return len(hay)
}

// dedupe 以「归一化艺人 + 归一化曲名」为键，保留源序更靠前的那条，并从后来的条目补齐封面与无损标记。
func dedupe(tracks []Track, limit int) []Track {
	seen := map[string]int{}
	out := make([]Track, 0, len(tracks))
	for _, t := range tracks {
		key := norm(t.Artist) + "|" + norm(t.Title)
		if key == "|" {
			out = append(out, t)
			continue
		}
		if at, ok := seen[key]; ok {
			if out[at].Artwork == "" && t.Artwork != "" {
				out[at].Artwork = t.Artwork
			}
			if !out[at].Lossless && t.Lossless {
				out[at].Lossless = true
				out[at].BitrateKbps = t.BitrateKbps
			}
			continue
		}
		seen[key] = len(out)
		out = append(out, t)
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out
}

// norm 只留字母数字（含非 ASCII 文字），丢掉标点与大小写差异，用来跨源对齐曲名。
func norm(v string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(v)) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r > 0x7f:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// Lyrics 依次问每个歌词源，全空则返回错误（handler 转 404）。
func (s *Service) Lyrics(ctx context.Context, q LyricsQuery) (*Lyrics, error) {
	if len(s.lyricists) == 0 {
		return nil, ErrUnsupported
	}
	ttl := time.Duration(s.cfg.Search.CacheTTLSeconds) * time.Second
	key := "music:lyrics:" + norm(q.ArtistName) + "|" + norm(q.TrackName)
	var lastErr error
	for _, lp := range s.lyricists {
		if s.rdb != nil && ttl > 0 {
			var cached Lyrics
			if err := s.rdb.LookupJSON(ctx, key, &cached); err == nil {
				return &cached, nil
			}
		}
		ly, err := lp.Lyrics(ctx, q)
		if err != nil {
			lastErr = err
			if !errors.Is(err, ErrUnsupported) {
				s.log.Warn("歌词源失败", "source", lp.Name(), "err", err)
			}
			continue
		}
		if ly.Synced == "" && ly.Plain == "" {
			lastErr = fmt.Errorf("%s 返回了空歌词", lp.Name())
			continue
		}
		if ly.Source == "" {
			ly.Source = lp.Name()
		}
		if s.rdb != nil && ttl > 0 {
			if err := s.rdb.RememberJSON(ctx, key, ly, ttl); err != nil {
				s.log.Warn("歌词缓存写入失败", "err", err)
			}
		}
		return ly, nil
	}
	if lastErr == nil {
		lastErr = fmt.Errorf("没有歌词源命中")
	}
	return nil, lastErr
}

// Resolve 找到源并给出播放目标。可入库的源这里仍然只 302 或代理：入库是显式管理动作，
// 在搜索热路径里同步下载会毁掉首帧时间。
func (s *Service) Resolve(ctx context.Context, source, id string) (*StreamTarget, Provider, error) {
	p, ok := s.searchers[source]
	if !ok {
		return nil, nil, fmt.Errorf("音源 %q 未启用%s", source, enabledNote(s.order))
	}
	t, err := p.Resolve(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	return t, p, nil
}

func enabledNote(names []string) string {
	if len(names) == 0 {
		return ""
	}
	return "（当前启用：" + strings.Join(names, ", ") + "）"
}

// CanIngest 是入库闸门：源的整站条款、艺人逐曲撤回的许可、以及「只有试听片段」
// 三条都过了，才准把完整音频写进对象存储。
func (s *Service) CanIngest(p Provider, t Track) error {
	if !p.Ingestible() {
		return fmt.Errorf("音源 %s 的许可不允许转存音频", p.Name())
	}
	if v, ok := p.(IngestVeto); ok {
		if err := v.VetoIngest(t); err != nil {
			return err
		}
	}
	if t.PreviewOnly {
		return fmt.Errorf("曲目 %s 只有试听片段，入库没有意义", t.ID)
	}
	return nil
}
