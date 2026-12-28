package music

import (
	"context"
	"fmt"
	"net/url"
	"strings"

	"github.com/soforge/soforge-music/internal/config"
)

// LRCLIB：歌词库，无需 key，但官方要求带可识别的 User-Agent，且有限速（须处理 429/Retry-After）。
// 实测 /api/get 需要更多约束参数才不返 400，而 /api/search 的响应体已直接带 syncedLyrics，所以只用 search。
type LRCLib struct {
	base string
	h    *httpJSON
}

func NewLRCLib(cfg config.Provider, h *httpJSON) *LRCLib {
	return &LRCLib{base: strings.TrimSuffix(cfg.BaseURL, "/"), h: h}
}

func (l *LRCLib) Name() string        { return "lrclib" }
func (l *LRCLib) Ingestible() bool    { return false }
func (l *LRCLib) Attribution() string { return "lyrics via LRCLIB" }

type lrclibEntry struct {
	ID           int     `json:"id"`
	TrackName    string  `json:"trackName"`
	ArtistName   string  `json:"artistName"`
	AlbumName    string  `json:"albumName"`
	Duration     float64 `json:"duration"`
	SyncedLyrics string  `json:"syncedLyrics"`
	PlainLyrics  string  `json:"plainLyrics"`
}

func (l *LRCLib) Search(ctx context.Context, q string, limit int) ([]Track, error) {
	return nil, ErrUnsupported
}

func (l *LRCLib) Resolve(ctx context.Context, id string) (*StreamTarget, error) {
	return nil, ErrUnsupported
}

func (l *LRCLib) Lyrics(ctx context.Context, q LyricsQuery) (*Lyrics, error) {
	keyword := strings.TrimSpace(q.ArtistName + " " + q.TrackName)
	if keyword == "" {
		return nil, fmt.Errorf("歌词检索需要至少艺人名或曲名")
	}
	values := url.Values{"q": {keyword}}
	var hits []lrclibEntry
	if err := l.h.Get(ctx, joinQuery(l.base+"/api/search", values), &hits); err != nil {
		return nil, err
	}
	best := pickLyrics(hits, q)
	if best == nil {
		return nil, fmt.Errorf("LRCLIB 没有「%s」的歌词", keyword)
	}
	return &Lyrics{
		Source:   l.Name(),
		Track:    best.TrackName,
		Artist:   best.ArtistName,
		Album:    best.AlbumName,
		Synced:   best.SyncedLyrics,
		Plain:    best.PlainLyrics,
		Duration: int(best.Duration),
	}, nil
}

// pickLyrics 优先同艺人同曲名，其次带逐字时间轴的命中。
func pickLyrics(hits []lrclibEntry, q LyricsQuery) *lrclibEntry {
	wantTrack := strings.ToLower(strings.TrimSpace(q.TrackName))
	wantArtist := strings.ToLower(strings.TrimSpace(q.ArtistName))
	var fallback *lrclibEntry
	for i := range hits {
		h := hits[i]
		same := (wantTrack == "" || strings.EqualFold(strings.TrimSpace(h.TrackName), wantTrack)) &&
			(wantArtist == "" || strings.Contains(strings.ToLower(h.ArtistName), wantArtist))
		if same {
			if h.SyncedLyrics != "" {
				return &hits[i]
			}
			if fallback == nil {
				fallback = &hits[i]
			}
			continue
		}
		if fallback == nil && h.SyncedLyrics != "" {
			fallback = &hits[i]
		}
	}
	return fallback
}
