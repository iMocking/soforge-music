package music

import (
	"context"
	"crypto/md5"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/soforge/soforge-music/internal/config"
)

// Subsonic / OpenSubsonic 上游（自建 Navidrome 或别人授权给你的实例）。
// 这是最干净的架构：曲目归属与许可由实例owner负责，我们只走协议。
type Subsonic struct {
	base     string
	username string
	password string
	h        *httpJSON
	ingest   bool
	attr     string
}

func NewSubsonic(cfg config.Provider, h *httpJSON) (*Subsonic, error) {
	if cfg.Username == "" || cfg.Password == "" {
		return nil, fmt.Errorf("subsonic 需要 username 与 password")
	}
	return &Subsonic{base: strings.TrimSuffix(cfg.BaseURL, "/"), username: cfg.Username, password: cfg.Password,
		h: h, ingest: cfg.AllowsIngest(), attr: firstNonEmpty(cfg.Attribution, "via Subsonic upstream")}, nil
}

func (s *Subsonic) Name() string        { return "subsonic" }
func (s *Subsonic) Ingestible() bool    { return s.ingest }
func (s *Subsonic) Attribution() string { return s.attr }

// auth 用 Subsonic 的 token 方案，避免把明文密码写进每一次请求日志。
func (s *Subsonic) auth() (url.Values, error) {
	salt := make([]byte, 8)
	if _, err := rand.Read(salt); err != nil {
		return nil, fmt.Errorf("salt: %w", err)
	}
	sum := md5.Sum([]byte(s.password + hex.EncodeToString(salt)))
	v := url.Values{
		"u": {s.username},
		"t": {hex.EncodeToString(sum[:])},
		"s": {hex.EncodeToString(salt)},
		"f": {"json"},
		"v": {"1.16.1"},
	}
	return v, nil
}

type subsonicSong struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Artist      string `json:"artist"`
	Album       string `json:"album"`
	AlbumID     string `json:"albumId"`
	Duration    int    `json:"duration"`
	BitRate     int    `json:"bitRate"`
	ContentType string `json:"contentType"`
	Suffix      string `json:"suffix"`
	CoverArt    string `json:"coverArt"`
	IsDir       bool   `json:"isDir"`
	Path        string `json:"path"`
}

func (s *Subsonic) Search(ctx context.Context, q string, limit int) ([]Track, error) {
	if limit <= 0 || limit > 50 {
		limit = 10
	}
	values, err := s.auth()
	if err != nil {
		return nil, err
	}
	values.Set("q", q)
	values.Set("count", fmt.Sprint(limit))
	var payload struct {
		SubsonicResponse struct {
			Status string `json:"status"`
			Error  *struct {
				Code    int    `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
			SearchResult3 struct {
				Song []subsonicSong `json:"song"`
			} `json:"searchResult3"`
		} `json:"subsonic-response"`
	}
	if err := s.h.Get(ctx, joinQuery(s.base+"/search3.view", values), &payload); err != nil {
		return nil, err
	}
	resp := payload.SubsonicResponse
	if resp.Status != "ok" {
		if resp.Error != nil {
			return nil, fmt.Errorf("subsonic 上游返回 %d: %s", resp.Error.Code, resp.Error.Message)
		}
		return nil, fmt.Errorf("subsonic 上游返回 status=%s", resp.Status)
	}
	out := make([]Track, 0, len(resp.SearchResult3.Song))
	for _, song := range resp.SearchResult3.Song {
		if song.IsDir || song.ID == "" {
			continue
		}
		suffix := strings.ToLower(song.Suffix)
		out = append(out, Track{
			Source:   s.Name(),
			ID:       song.ID,
			Title:    song.Title,
			Artist:   song.Artist,
			Album:    song.Album,
			Duration: song.Duration,
			// 无损判定按容器后缀，Subsonic 的 bitRate 是整数值，够用来标注码率。
			Lossless:    containsLossless(suffix),
			BitrateKbps: song.BitRate,
			License:     "instance-owned",
		})
	}
	return out, nil
}

func containsLossless(suffix string) bool {
	switch suffix {
	case "flac", "alac", "wav", "ape", "dsf", "dff", "aiff":
		return true
	}
	return false
}

// Resolve 必须走代理：stream.view 的 URL 里带着 u/t/s，直接 302 给客户端等于把凭据发出去。
func (s *Subsonic) Resolve(ctx context.Context, id string) (*StreamTarget, error) {
	if id == "" {
		return nil, ErrUnsupported
	}
	values, err := s.auth()
	if err != nil {
		return nil, err
	}
	values.Set("id", id)
	values.Set("format", "raw")
	return &StreamTarget{URL: joinQuery(s.base+"/stream.view", values), Proxy: true}, nil
}

// Ping 用于 readiness：能连通且凭据有效才算上游健康。
func (s *Subsonic) Ping(ctx context.Context) error {
	values, err := s.auth()
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, joinQuery(s.base+"/ping.view", values), nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", s.h.ua)
	res, err := s.h.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("subsonic ping HTTP %d", res.StatusCode)
	}
	return nil
}
