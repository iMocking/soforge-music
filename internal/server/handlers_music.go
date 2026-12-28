package server

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/soforge/soforge-music/internal/music"
	"github.com/soforge/soforge-music/internal/storage"
	"github.com/soforge/soforge-music/internal/store"
)

func (s *Server) search(c *gin.Context) {
	if s.music == nil {
		fail(c, http.StatusServiceUnavailable, "音源未启用")
		return
	}
	q := firstOf(c.Query("q"), c.Query("keywords"))
	if q == "" {
		fail(c, http.StatusBadRequest, "缺少搜索词 q")
		return
	}
	if !s.allow(c, "search", s.cfg.Security.RateLimit.SearchPerMinute, time.Minute) {
		return
	}
	limit := queryInt(c, "limit", 0)
	// 指定单源时直接问那一个，别把其他源的请求也打出去。
	if src := strings.TrimSpace(c.Query("source")); src != "" {
		provider, has := s.music.Provider(src)
		if !has {
			fail(c, http.StatusBadRequest, fmt.Sprintf("未知的音源 %q", src))
			return
		}
		trs, err := provider.Search(c.Request.Context(), q, limit)
		if err != nil {
			s.log.Warn("单源搜索失败", "source", src, "err", err)
			fail(c, http.StatusBadGateway, err.Error())
			return
		}
		writeData(c, gin.H{"query": q, "tracks": trs, "source": src})
		return
	}
	resp, err := s.music.Search(c.Request.Context(), q, limit)
	if err != nil {
		fail(c, http.StatusInternalServerError, err.Error())
		return
	}
	writeData(c, resp)
}

func (s *Server) trending(c *gin.Context) {
	if s.music == nil {
		fail(c, http.StatusServiceUnavailable, "音源未启用")
		return
	}
	audius := s.music.Audius()
	if audius == nil {
		fail(c, http.StatusNotFound, "未启用 audius，没有热门榜单")
		return
	}
	if !s.allow(c, "search", s.cfg.Security.RateLimit.SearchPerMinute, time.Minute) {
		return
	}
	trs, err := audius.Trending(c.Request.Context(), c.Query("genre"), queryInt(c, "limit", 20))
	if err != nil {
		s.log.Warn("热门榜单失败", "err", err)
		fail(c, http.StatusBadGateway, err.Error())
		return
	}
	writeData(c, gin.H{"tracks": trs, "genre": c.Query("genre")})
}

// lyrics 收查询参数而不是本地主键：搜索结果里的曲目未必已经落库。
func (s *Server) lyrics(c *gin.Context) {
	if s.music == nil {
		fail(c, http.StatusServiceUnavailable, "音源未启用")
		return
	}
	q := music.LyricsQuery{
		TrackName:  firstOf(c.Query("title"), c.Query("track")),
		ArtistName: c.Query("artist"),
		AlbumName:  c.Query("album"),
		Duration:   queryInt(c, "duration", 0),
	}
	if q.TrackName == "" {
		fail(c, http.StatusBadRequest, "歌词检索需要 title")
		return
	}
	ly, err := s.music.Lyrics(c.Request.Context(), q)
	switch {
	case errors.Is(err, music.ErrUnsupported):
		fail(c, http.StatusNotFound, "未启用歌词源")
	case err != nil:
		// 上游未命中与真故障都给 404：前端只需要「这首没歌词」一种处理。
		s.log.Info("歌词未命中", "title", q.TrackName, "artist", q.ArtistName, "err", err)
		fail(c, http.StatusNotFound, "没有匹配的歌词")
	default:
		writeData(c, ly)
	}
}

// stream 有三种出口：自家桶里的对象 302 到预签名地址、可直连的上游 302 原链、
// 带凭据或校验 Referer 的由服务端转发。
func (s *Server) stream(c *gin.Context) {
	if s.music == nil {
		fail(c, http.StatusServiceUnavailable, "音源未启用")
		return
	}
	if !s.allow(c, "stream", s.cfg.Security.RateLimit.StreamPerMinute, time.Minute) {
		return
	}
	source := firstOf(c.Query("source"), c.Query("from"))
	external := c.Param("id")
	if source == "" {
		fail(c, http.StatusBadRequest, "缺少 source")
		return
	}
	// 未知音源是调用方写错了参数，得先于取流判成 400；否则会被下面的 502 冒充成上游故障。
	if _, has := s.music.Provider(source); !has {
		fail(c, http.StatusBadRequest, fmt.Sprintf("未知的音源 %q", source))
		return
	}
	// 一次查库同时拿到「是否已入库」和播放计数的目标 ID。
	row := s.localTrack(c.Request.Context(), source, external)

	// 已入库的优先自家出：这就是长线运营那一档的意义，播放不再依赖上游可用性。
	if row != nil && row.ObjectKey != "" && s.s3 != nil {
		if s.serveObject(c, row.ObjectKey) {
			s.countPlay(c, row.ID)
			return
		}
		s.log.Warn("登记的对象取不到，回落上游", "source", source, "external", external)
	}

	target, provider, err := s.music.Resolve(c.Request.Context(), source, external)
	if err != nil {
		if errors.Is(err, music.ErrUnsupported) {
			fail(c, http.StatusNotFound, "该音源不提供取流地址")
			return
		}
		s.log.Warn("取流失败", "source", source, "id", external, "err", err)
		fail(c, http.StatusBadGateway, "取流失败："+err.Error())
		return
	}
	var trackID uint64
	if row != nil {
		trackID = row.ID
	}
	if !target.Proxy {
		c.Header("X-Stream-Mode", "redirect")
		s.countPlay(c, trackID)
		c.Redirect(http.StatusFound, target.URL)
		return
	}
	s.proxyStream(c, target, provider, trackID)
}

func (s *Server) localTrack(ctx context.Context, source, external string) *store.Track {
	if s.db == nil {
		return nil
	}
	row, err := s.db.TrackByExternal(ctx, source, external)
	if err != nil {
		if !errors.Is(err, store.ErrNotFound) {
			s.log.Warn("查询本地曲目失败", "source", source, "err", err)
		}
		return nil
	}
	return row
}

func (s *Server) proxyStream(c *gin.Context, target *music.StreamTarget, provider music.Provider, trackID uint64) {
	req, err := http.NewRequestWithContext(c.Request.Context(), http.MethodGet, target.URL, nil)
	if err != nil {
		fail(c, http.StatusInternalServerError, "构造上游请求失败")
		return
	}
	for k, v := range target.Headers {
		req.Header.Set(k, v)
	}
	// 播放器靠 Range 做进度拖动，不透传就只能整曲重下。
	if r := c.GetHeader("Range"); r != "" {
		req.Header.Set("Range", r)
	}
	res, err := s.music.HTTP().StreamClient().Do(req)
	if err != nil {
		s.log.Warn("代理取流失败", "host", hostOf(target.URL), "err", err)
		fail(c, http.StatusBadGateway, "上游不可达")
		return
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 {
		body, _ := io.ReadAll(io.LimitReader(res.Body, 512))
		s.log.Warn("上游返回错误", "host", hostOf(target.URL), "status", res.StatusCode, "body", string(body))
		fail(c, http.StatusBadGateway, "上游拒绝该请求")
		return
	}
	for _, h := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Cache-Control"} {
		if v := res.Header.Get(h); v != "" {
			c.Header(h, v)
		}
	}
	c.Header("X-Stream-Mode", "proxy")
	if a := provider.Attribution(); a != "" {
		c.Header("X-Source-Attribution", a)
	}
	s.countPlay(c, trackID)
	c.Status(res.StatusCode)
	if _, err := io.Copy(c.Writer, res.Body); err != nil && c.Request.Context().Err() == nil {
		// 客户端切歌导致的断开是正常现象，只有非取消的中断才值得记一笔。
		s.log.Warn("代理中断", "host", hostOf(target.URL), "err", err)
	}
}

// addFavorite 收的是搜索结果的原始条目：先 upsert 出稳定本地 ID，再建关联。
func (s *Server) addFavorite(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，收藏不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	var t music.Track
	if err := c.ShouldBindJSON(&t); err != nil {
		fail(c, http.StatusBadRequest, "请求体不是合法的曲目 JSON")
		return
	}
	if t.Source == "" || t.ID == "" {
		fail(c, http.StatusBadRequest, "source 与 id 不能为空")
		return
	}
	saved, err := s.db.UpsertTrack(c.Request.Context(), toRow(&t))
	if err != nil {
		s.log.Error("落库曲目失败", "err", err)
		fail(c, http.StatusInternalServerError, "收藏失败")
		return
	}
	if err := s.db.AddFavorite(c.Request.Context(), userID, saved.ID); err != nil {
		s.log.Error("写收藏失败", "err", err)
		fail(c, http.StatusInternalServerError, "收藏失败")
		return
	}
	c.JSON(http.StatusCreated, gin.H{"data": saved})
}

func (s *Server) listFavorites(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	limit := queryInt(c, "limit", 50)
	if limit > 200 {
		limit = 200
	}
	rows, err := s.db.ListFavorites(c.Request.Context(), userID, limit)
	if err != nil {
		s.log.Error("读取收藏失败", "err", err)
		fail(c, http.StatusInternalServerError, "读取收藏失败")
		return
	}
	if rows == nil {
		rows = []store.Track{}
	}
	writeData(c, gin.H{"tracks": rows, "total": len(rows), "limit": limit})
}

func (s *Server) removeFavorite(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	trackID, err := parseUint(c.Param("trackId"))
	if err != nil {
		fail(c, http.StatusBadRequest, "trackId 不是合法数字")
		return
	}
	if err := s.db.RemoveFavorite(c.Request.Context(), userID, trackID); err != nil {
		s.log.Error("取消收藏失败", "err", err)
		fail(c, http.StatusInternalServerError, "取消收藏失败")
		return
	}
	writeData(c, gin.H{"removed": trackID})
}

func (s *Server) stats(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库")
		return
	}
	counts, err := s.db.Stats(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, "统计失败")
		return
	}
	writeData(c, gin.H{"counts": counts, "providers": s.music.Providers(), "egress": s.cfg.Music.Egress.Mode})
}

// ingest 是唯一把外部音频写进自家桶的入口，因此挂在 admin 之下并强制作许可校验。
// 请求体带完整曲目 JSON：许可判定要看 previewOnly/ingestible，光有 ID 判不了。
func (s *Server) ingest(c *gin.Context) {
	if s.s3 == nil {
		fail(c, http.StatusServiceUnavailable, storageMessage(storage.ErrNotConfigured))
		return
	}
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，无法登记入库结果")
		return
	}
	var t music.Track
	if err := c.ShouldBindJSON(&t); err != nil {
		fail(c, http.StatusBadRequest, "需要曲目 JSON（至少 source 与 id）")
		return
	}
	provider, has := s.music.Provider(t.Source)
	if !has {
		fail(c, http.StatusBadRequest, fmt.Sprintf("音源 %q 未启用", t.Source))
		return
	}
	if err := s.music.CanIngest(provider, t); err != nil {
		fail(c, http.StatusForbidden, err.Error())
		return
	}
	saved, err := s.db.UpsertTrack(c.Request.Context(), toRow(&t))
	if err != nil {
		fail(c, http.StatusInternalServerError, "登记曲目失败")
		return
	}
	if saved.ObjectKey != "" {
		writeData(c, gin.H{"objectKey": saved.ObjectKey, "skipped": "已入库"})
		return
	}
	target, _, err := s.music.Resolve(c.Request.Context(), t.Source, t.ID)
	if err != nil {
		fail(c, http.StatusBadGateway, "取流失败："+err.Error())
		return
	}
	// 入库必须服务端拉取：302 给自己没有意义，而且 OML 要求我们留存归属信息。
	ctx, cancel := context.WithTimeout(context.Background(), s.ingestTimeout())
	defer cancel()
	res, err := s.download(ctx, target)
	if err != nil {
		fail(c, http.StatusBadGateway, err.Error())
		return
	}
	defer res.Body.Close()
	ctype := firstOf(res.Header.Get("Content-Type"), "audio/mpeg")
	key := storage.ObjectKey(t.Source, t.ID, extForContentType(ctype, res.Header.Get("Content-Disposition")))
	size, err := s.s3.PutStream(ctx, key, res.Body, res.ContentLength, ctype)
	if err != nil {
		s.log.Error("写入对象存储失败", "key", key, "err", err)
		fail(c, http.StatusBadGateway, "写入对象存储失败："+err.Error())
		return
	}
	if err := s.db.MarkIngested(c.Request.Context(), saved.ID, key); err != nil {
		// 对象已经写成功，只有登记失败才需要人工对齐，日志要留下键名。
		s.log.Error("对象已写入但数据库登记失败", "key", key, "trackID", saved.ID, "err", err)
		fail(c, http.StatusInternalServerError, "音频已入库但登记失败，请联系运维对齐 "+key)
		return
	}
	s.log.Info("入库完成", "key", key, "bytes", size, "source", t.Source, "id", t.ID)
	c.JSON(http.StatusCreated, gin.H{"data": gin.H{"trackId": saved.ID, "objectKey": key, "bytes": size, "contentType": ctype}})
}

func (s *Server) ingestTimeout() time.Duration {
	// 完整音频几十 MB，得明显长于普通 API 超时。
	base := time.Duration(s.cfg.Music.Egress.TimeoutSeconds) * time.Second
	if base <= 0 {
		base = 15 * time.Second
	}
	if base < 10*time.Minute {
		base = 10 * time.Minute
	}
	return base
}

// listTracks 给「已入库曲库」用：长线运营那一档跑起来后，这里才是主列表。
func (s *Server) listTracks(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库")
		return
	}
	rows, err := s.db.ListIngested(c.Request.Context(), queryInt(c, "limit", 50))
	if err != nil {
		fail(c, http.StatusInternalServerError, "读取曲库失败")
		return
	}
	if rows == nil {
		rows = []store.Track{}
	}
	writeData(c, gin.H{"tracks": rows, "total": len(rows)})
}

func (s *Server) sources(c *gin.Context) {
	if s.music == nil {
		fail(c, http.StatusServiceUnavailable, "音源未启用")
		return
	}
	type info struct {
		Name        string `json:"name"`
		Ingest      bool   `json:"ingestible"`
		Attribution string `json:"attribution"`
	}
	var out []info
	for _, name := range s.music.Providers() {
		p, _ := s.music.Provider(name)
		out = append(out, info{Name: name, Ingest: p.Ingestible(), Attribution: p.Attribution()})
	}
	writeData(c, gin.H{"providers": out, "lyrics": s.music.LyricsSources(), "egress": s.cfg.Music.Egress.Mode})
}
