package music

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"

	"github.com/soforge/soforge-music/internal/config"
)

// iTunes Search API：无需 key，元数据与封面质量最高，但官方条款只允许流式播放 30 秒试听，
// 明确禁止下载/保存/缓存，所以这个源的 Ingestible 恒为 false。
type ITunes struct {
	base string
	h    *httpJSON
	attr string
}

func NewITunes(cfg config.Provider, h *httpJSON) *ITunes {
	return &ITunes{base: strings.TrimSuffix(cfg.BaseURL, "/"), h: h,
		attr: firstNonEmpty(cfg.Attribution, "provided courtesy of iTunes")}
}

func (i *ITunes) Name() string        { return "itunes" }
func (i *ITunes) Ingestible() bool    { return false }
func (i *ITunes) Attribution() string { return i.attr }

type itunesItem struct {
	TrackID         json.Number `json:"trackId"`
	TrackName       string      `json:"trackName"`
	ArtistName      string      `json:"artistName"`
	CollectionName  string      `json:"collectionName"`
	TrackTimeMillis json.Number `json:"trackTimeMillis"`
	ArtworkURL100   string      `json:"artworkUrl100"`
	PreviewURL      string      `json:"previewUrl"`
	TrackViewURL    string      `json:"trackViewUrl"`
}

func (it itunesItem) mapTo() Track {
	ms, _ := it.TrackTimeMillis.Int64()
	return Track{
		Source:      "itunes",
		ID:          it.TrackID.String(),
		Title:       it.TrackName,
		Artist:      it.ArtistName,
		Album:       it.CollectionName,
		Duration:    int(ms / 1000),
		Artwork:     strings.Replace(it.ArtworkURL100, "100x100bb", "600x600bb", 1),
		PreviewOnly: true,
		DetailURL:   it.TrackViewURL,
	}
}

func (i *ITunes) Search(ctx context.Context, q string, limit int) ([]Track, error) {
	if limit <= 0 || limit > 50 {
		limit = 10
	}
	values := url.Values{
		"term":   {q},
		"media":  {"music"},
		"entity": {"song"},
		"limit":  {fmt.Sprint(limit)},
	}
	var payload struct {
		Results []itunesItem `json:"results"`
	}
	// country=cn 目录更全但 previewUrl 常缺失，试听统一走美区。
	if err := i.h.Get(ctx, joinQuery(i.base+"/search", values), &payload); err != nil {
		return nil, err
	}
	out := make([]Track, 0, len(payload.Results))
	for _, r := range payload.Results {
		if r.PreviewURL == "" {
			continue
		}
		t := r.mapTo()
		out = append(out, t)
	}
	return out, nil
}

func (i *ITunes) Resolve(ctx context.Context, id string) (*StreamTarget, error) {
	values := url.Values{"id": {id}, "entity": {"song"}, "limit": {"1"}}
	var payload struct {
		Results []itunesItem `json:"results"`
	}
	if err := i.h.Get(ctx, joinQuery(i.base+"/lookup", values), &payload); err != nil {
		return nil, err
	}
	for _, r := range payload.Results {
		if r.PreviewURL != "" {
			return &StreamTarget{URL: r.PreviewURL}, nil
		}
	}
	return nil, fmt.Errorf("itunes 曲目 %s 没有可播的试听地址", id)
}
