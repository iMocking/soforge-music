package server

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/soforge/soforge-music/internal/music"
	"github.com/soforge/soforge-music/internal/storage"
	"github.com/soforge/soforge-music/internal/store"
)

func writeData(c *gin.Context, data interface{}) {
	c.JSON(http.StatusOK, gin.H{"data": data})
}

func queryInt(c *gin.Context, name string, def int) int {
	raw := strings.TrimSpace(c.Query(name))
	if raw == "" {
		return def
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return def
	}
	return n
}

func parseUint(raw string) (uint64, error) {
	n, err := strconv.ParseUint(strings.TrimSpace(raw), 10, 64)
	if err != nil || n == 0 {
		return 0, fmt.Errorf("不是合法的 ID")
	}
	return n, nil
}

func firstOf(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

func hostOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "?"
	}
	return u.Host
}

// allow 依赖 Redis；Redis 不在时选择放行而不是拒绝，限流是锦上添花，可用性优先。
func (s *Server) allow(c *gin.Context, bucket string, limit int, window time.Duration) bool {
	if s.rdb == nil || limit <= 0 {
		return true
	}
	key := fmt.Sprintf("rl:%s:%s", bucket, c.ClientIP())
	permitted, err := s.rdb.RateLimit(c.Request.Context(), key, limit, window)
	if err != nil {
		s.log.Warn("限流计数失败", "bucket", bucket, "err", err)
		return true
	}
	if permitted {
		return true
	}
	c.Header("Retry-After", strconv.Itoa(int(window.Seconds())))
	fail(c, http.StatusTooManyRequests, fmt.Sprintf("%s 请求过于频繁，请 %d 秒后再试", bucket, int(window.Seconds())))
	return false
}

func toRow(t *music.Track) *store.Track {
	return &store.Track{
		Source:      t.Source,
		ExternalID:  t.ID,
		Title:       t.Title,
		Artist:      t.Artist,
		Album:       t.Album,
		DurationSec: t.Duration,
		ArtworkURL:  t.Artwork,
		License:     t.License,
		Attribution: firstOf(t.Attribution, t.Source),
		SourceURL:   t.DetailURL,
		PreviewOnly: t.PreviewOnly,
		BitrateKbps: t.BitrateKbps,
		Lossless:    t.Lossless,
	}
}

// serveObject 自家桶里的对象直接 302 到预签名地址，带宽走 CDN/RustFS 而不是应用进程。
func (s *Server) serveObject(c *gin.Context, key string) bool {
	if s.s3 == nil {
		return false
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
	defer cancel()
	link, ttl, err := s.s3.PresignedGet(ctx, key)
	if err != nil {
		s.log.Warn("预签名失败", "key", key, "err", err)
		return false
	}
	c.Header("X-Stream-Mode", "vault")
	c.Header("X-Link-TTL-Seconds", strconv.Itoa(int(ttl.Seconds())))
	c.Redirect(http.StatusFound, link)
	return true
}

// countPlay 只在整曲起点计数：拖动产生的 Range 请求不能重复累加播放量。
func (s *Server) countPlay(c *gin.Context, id uint64) {
	if s.db == nil || id == 0 || c.GetHeader("Range") != "" {
		return
	}
	// 计数是附属信息，不该被客户端断开牵连，所以脱离请求上下文。
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := s.db.IncPlayCount(ctx, id); err != nil {
		s.log.Warn("播放计数失败", "trackID", id, "err", err)
	}
}

func extForContentType(ctype, disposition string) string {
	switch {
	case strings.Contains(ctype, "flac"):
		return "flac"
	case strings.Contains(ctype, "mp4"), strings.Contains(ctype, "m4a"), strings.Contains(ctype, "aac"):
		return "m4a"
	case strings.Contains(ctype, "ogg"), strings.Contains(ctype, "opus"):
		return "ogg"
	case strings.Contains(ctype, "wav"):
		return "wav"
	case strings.Contains(ctype, "mpeg"), strings.Contains(ctype, "mp3"):
		return "mp3"
	}
	// Content-Type 常是 application/octet-stream，这时退到文件名后缀。
	if i := strings.LastIndex(disposition, "."); i >= 0 {
		var b strings.Builder
		for _, r := range strings.ToLower(disposition[i+1:]) {
			if r >= 'a' && r <= 'z' {
				b.WriteRune(r)
			}
		}
		return b.String()
	}
	return "mp3"
}

// download 用脱离客户端的 ctx：管理员点「入库」后即使前端断开，也应让对象完整落地，
// 否则桶里留下的半成品只能靠人工清理。
func (s *Server) download(ctx context.Context, target *music.StreamTarget) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.URL, nil)
	if err != nil {
		return nil, err
	}
	for k, v := range target.Headers {
		req.Header.Set(k, v)
	}
	res, err := s.music.HTTP().StreamClient().Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode >= 400 {
		body, _ := io.ReadAll(io.LimitReader(res.Body, 256))
		res.Body.Close()
		return nil, fmt.Errorf("上游 HTTP %d: %s", res.StatusCode, strings.TrimSpace(string(body)))
	}
	return res, nil
}

func storageMessage(err error) string {
	if errors.Is(err, storage.ErrNotConfigured) {
		return "对象存储未配置"
	}
	return err.Error()
}
