package server

import (
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"github.com/soforge/soforge-music/internal/music"
	"github.com/soforge/soforge-music/internal/store"
)

// queryPage 统一目录与歌单列表的分页口径：默认 50，上限 200，负偏移夹到 0。
func queryPage(c *gin.Context) (int, int) {
	limit := queryInt(c, "limit", 50)
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}
	offset := queryInt(c, "offset", 0)
	if offset < 0 {
		offset = 0
	}
	return limit, offset
}

// listCatalogTracks 是游客可读的曲库列表：支持 q / album / artist 过滤与 limit / offset 分页。
func (s *Server) listCatalogTracks(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，曲库不可用")
		return
	}
	limit, offset := queryPage(c)
	filter := store.CatalogFilter{
		Query:  strings.TrimSpace(c.Query("q")),
		Album:  strings.TrimSpace(c.Query("album")),
		Artist: strings.TrimSpace(c.Query("artist")),
		Limit:  limit,
		Offset: offset,
	}
	tracks, total, err := s.db.ListCatalogTracks(c.Request.Context(), filter)
	if err != nil {
		s.log.Error("读取曲库失败", "err", err)
		fail(c, http.StatusInternalServerError, "读取曲库失败")
		return
	}
	writeData(c, gin.H{"tracks": tracks, "total": total, "limit": limit, "offset": offset})
}

// listCatalogAlbums 是曲库的专辑聚合视图，按 (专辑名, 歌手) 分组，不含空专辑名曲目。
func (s *Server) listCatalogAlbums(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，曲库不可用")
		return
	}
	limit, offset := queryPage(c)
	filter := store.CatalogFilter{
		Query:  strings.TrimSpace(c.Query("q")),
		Album:  strings.TrimSpace(c.Query("album")),
		Artist: strings.TrimSpace(c.Query("artist")),
		Limit:  limit,
		Offset: offset,
	}
	albums, total, err := s.db.ListCatalogAlbums(c.Request.Context(), filter)
	if err != nil {
		s.log.Error("读取专辑列表失败", "err", err)
		fail(c, http.StatusInternalServerError, "读取专辑列表失败")
		return
	}
	writeData(c, gin.H{"albums": albums, "total": total, "limit": limit, "offset": offset})
}

// validatePlaylistText 统一歌单名/简介的清洗与长度校验（按 rune 计，中文按字算）。
func validatePlaylistText(raw, label string, maxRunes int) (string, string) {
	text := strings.TrimSpace(raw)
	if utf8.RuneCountInString(text) > maxRunes {
		return "", label + "最长 " + strconv.Itoa(maxRunes) + " 字"
	}
	return text, ""
}

func (s *Server) createPlaylist(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，歌单不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	var req struct {
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "请求体不是合法的歌单 JSON")
		return
	}
	name, msg := validatePlaylistText(req.Name, "歌单名", store.PlaylistNameMaxRunes)
	if msg != "" {
		fail(c, http.StatusBadRequest, msg)
		return
	}
	if name == "" {
		fail(c, http.StatusBadRequest, "歌单名不能为空")
		return
	}
	desc, msg := validatePlaylistText(req.Description, "歌单简介", store.PlaylistDescMaxRunes)
	if msg != "" {
		fail(c, http.StatusBadRequest, msg)
		return
	}
	out, err := s.db.CreatePlaylist(c.Request.Context(), userID, name, desc)
	if err != nil {
		if errors.Is(err, store.ErrPlaylistLimit) {
			fail(c, http.StatusBadRequest, "歌单数量已达上限")
			return
		}
		s.log.Error("创建歌单失败", "err", err)
		fail(c, http.StatusInternalServerError, "创建歌单失败")
		return
	}
	c.JSON(http.StatusCreated, gin.H{"data": out})
}

func (s *Server) listPlaylists(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，歌单不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	limit, _ := queryPage(c)
	rows, err := s.db.ListPlaylists(c.Request.Context(), userID, limit)
	if err != nil {
		s.log.Error("读取歌单失败", "err", err)
		fail(c, http.StatusInternalServerError, "读取歌单失败")
		return
	}
	total, err := s.db.CountPlaylists(c.Request.Context(), userID)
	if err != nil {
		s.log.Error("统计歌单失败", "err", err)
		fail(c, http.StatusInternalServerError, "读取歌单失败")
		return
	}
	writeData(c, gin.H{"playlists": rows, "total": total, "limit": limit})
}

func (s *Server) getPlaylist(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，歌单不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	playlistID, err := parseUint(c.Param("id"))
	if err != nil {
		fail(c, http.StatusBadRequest, "歌单 id 不是合法数字")
		return
	}
	summary, err := s.db.PlaylistOf(c.Request.Context(), userID, playlistID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			fail(c, http.StatusNotFound, "歌单不存在或不属于当前用户")
			return
		}
		s.log.Error("读取歌单失败", "err", err)
		fail(c, http.StatusInternalServerError, "读取歌单失败")
		return
	}
	tracks, err := s.db.ListPlaylistTracks(c.Request.Context(), playlistID)
	if err != nil {
		s.log.Error("读取歌单曲目失败", "err", err)
		fail(c, http.StatusInternalServerError, "读取歌单失败")
		return
	}
	writeData(c, gin.H{"playlist": summary, "tracks": tracks})
}

// updatePlaylist 走 PATCH 语义：只改请求体里出现的字段，name 与 description 至少给一个。
func (s *Server) updatePlaylist(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，歌单不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	playlistID, err := parseUint(c.Param("id"))
	if err != nil {
		fail(c, http.StatusBadRequest, "歌单 id 不是合法数字")
		return
	}
	var req struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "请求体不是合法的歌单 JSON")
		return
	}
	if req.Name == nil && req.Description == nil {
		fail(c, http.StatusBadRequest, "至少需要 name 或 description")
		return
	}
	var name, desc *string
	if req.Name != nil {
		cleaned, msg := validatePlaylistText(*req.Name, "歌单名", store.PlaylistNameMaxRunes)
		if msg != "" {
			fail(c, http.StatusBadRequest, msg)
			return
		}
		if cleaned == "" {
			fail(c, http.StatusBadRequest, "歌单名不能为空")
			return
		}
		name = &cleaned
	}
	if req.Description != nil {
		cleaned, msg := validatePlaylistText(*req.Description, "歌单简介", store.PlaylistDescMaxRunes)
		if msg != "" {
			fail(c, http.StatusBadRequest, msg)
			return
		}
		desc = &cleaned
	}
	updated, err := s.db.UpdatePlaylist(c.Request.Context(), userID, playlistID, name, desc)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			fail(c, http.StatusNotFound, "歌单不存在或不属于当前用户")
		case errors.Is(err, store.ErrNothingToApply):
			fail(c, http.StatusBadRequest, "至少需要 name 或 description")
		default:
			s.log.Error("更新歌单失败", "err", err)
			fail(c, http.StatusInternalServerError, "更新歌单失败")
		}
		return
	}
	writeData(c, updated)
}

func (s *Server) deletePlaylist(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，歌单不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	playlistID, err := parseUint(c.Param("id"))
	if err != nil {
		fail(c, http.StatusBadRequest, "歌单 id 不是合法数字")
		return
	}
	if err := s.db.DeletePlaylist(c.Request.Context(), userID, playlistID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			fail(c, http.StatusNotFound, "歌单不存在或不属于当前用户")
			return
		}
		s.log.Error("删除歌单失败", "err", err)
		fail(c, http.StatusInternalServerError, "删除歌单失败")
		return
	}
	writeData(c, gin.H{"deleted": playlistID})
}

// addPlaylistTracks 同时接受本地曲目 ID（trackIds）与搜索/热门条目的原始曲目 JSON（tracks）：
// 后者先 upsert 成稳定主键再入单，和收藏入口保持同一套身份规则。
func (s *Server) addPlaylistTracks(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，歌单不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	playlistID, err := parseUint(c.Param("id"))
	if err != nil {
		fail(c, http.StatusBadRequest, "歌单 id 不是合法数字")
		return
	}
	var req struct {
		TrackIDs []uint64      `json:"trackIds"`
		Tracks   []music.Track `json:"tracks"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "请求体不是合法的歌单曲目 JSON")
		return
	}
	if len(req.TrackIDs) == 0 && len(req.Tracks) == 0 {
		fail(c, http.StatusBadRequest, "需要 trackIds 或 tracks")
		return
	}
	ids := make([]uint64, 0, len(req.TrackIDs)+len(req.Tracks))
	for _, id := range req.TrackIDs {
		if id == 0 {
			fail(c, http.StatusBadRequest, "trackIds 含非法 ID")
			return
		}
		ids = append(ids, id)
	}
	for i := range req.Tracks {
		t := req.Tracks[i]
		if strings.TrimSpace(t.Source) == "" || strings.TrimSpace(t.ID) == "" {
			fail(c, http.StatusBadRequest, "tracks 里每项都需要 source 与 id")
			return
		}
		saved, err := s.db.UpsertTrack(c.Request.Context(), toRow(&t))
		if err != nil {
			s.log.Error("落库曲目失败", "err", err)
			fail(c, http.StatusInternalServerError, "加入歌单失败")
			return
		}
		ids = append(ids, saved.ID)
	}
	added, total, err := s.db.AddPlaylistTracks(c.Request.Context(), userID, playlistID, ids)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			fail(c, http.StatusNotFound, "歌单不存在或不属于当前用户")
		case errors.Is(err, store.ErrTrackNotFound):
			fail(c, http.StatusNotFound, "trackIds 里有不存在的曲目")
		case errors.Is(err, store.ErrPlaylistFull):
			fail(c, http.StatusBadRequest, "歌单最多收录 "+strconv.Itoa(store.MaxTracksPerPlaylist)+" 首")
		default:
			s.log.Error("加入歌单失败", "err", err)
			fail(c, http.StatusInternalServerError, "加入歌单失败")
		}
		return
	}
	c.JSON(http.StatusCreated, gin.H{"data": gin.H{
		"playlistId": playlistID, "added": added, "total": total,
	}})
}

// replacePlaylistTracks 整体替换歌单曲目（PUT 语义，排列即展示顺序，空数组表示清空）。
// trackIds 与 tracks 必须且只能传一种；tracks 同样先按 source+id upsert 成稳定主键。
// 成功返回歌单摘要（含最新 trackCount 与 updatedAt），客户端据此更新同步基线。
func (s *Server) replacePlaylistTracks(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，歌单不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	playlistID, err := parseUint(c.Param("id"))
	if err != nil {
		fail(c, http.StatusBadRequest, "歌单 id 不是合法数字")
		return
	}
	var req struct {
		TrackIDs *[]uint64      `json:"trackIds"`
		Tracks   *[]music.Track `json:"tracks"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "请求体不是合法的歌单曲目 JSON")
		return
	}
	if req.TrackIDs == nil && req.Tracks == nil {
		fail(c, http.StatusBadRequest, "需要 trackIds 或 tracks")
		return
	}
	if req.TrackIDs != nil && req.Tracks != nil {
		fail(c, http.StatusBadRequest, "trackIds 与 tracks 只能传一种")
		return
	}
	maxMsg := "歌单最多收录 " + strconv.Itoa(store.MaxTracksPerPlaylist) + " 首"
	var ids []uint64
	if req.TrackIDs != nil {
		raw := *req.TrackIDs
		if len(raw) > store.MaxTracksPerPlaylist {
			fail(c, http.StatusBadRequest, maxMsg)
			return
		}
		seen := make(map[uint64]struct{}, len(raw))
		ids = make([]uint64, 0, len(raw))
		for _, id := range raw {
			if id == 0 {
				fail(c, http.StatusBadRequest, "trackIds 含非法 ID")
				return
			}
			if _, dup := seen[id]; dup {
				fail(c, http.StatusBadRequest, "trackIds 不能包含重复曲目")
				return
			}
			seen[id] = struct{}{}
			ids = append(ids, id)
		}
	} else {
		raw := *req.Tracks
		if len(raw) > store.MaxTracksPerPlaylist {
			fail(c, http.StatusBadRequest, maxMsg)
			return
		}
		seen := make(map[string]struct{}, len(raw))
		for i := range raw {
			t := raw[i]
			src := strings.TrimSpace(t.Source)
			tid := strings.TrimSpace(t.ID)
			if src == "" || tid == "" {
				fail(c, http.StatusBadRequest, "tracks 里每项都需要 source 与 id")
				return
			}
			key := src + "\x00" + tid
			if _, dup := seen[key]; dup {
				fail(c, http.StatusBadRequest, "tracks 不能包含重复曲目")
				return
			}
			seen[key] = struct{}{}
		}
		ids = make([]uint64, 0, len(raw))
		for i := range raw {
			saved, err := s.db.UpsertTrack(c.Request.Context(), toRow(&raw[i]))
			if err != nil {
				s.log.Error("落库歌单曲目失败", "err", err)
				fail(c, http.StatusInternalServerError, "保存歌单曲目失败")
				return
			}
			ids = append(ids, saved.ID)
		}
	}
	summary, err := s.db.ReplacePlaylistTracks(c.Request.Context(), userID, playlistID, ids)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			fail(c, http.StatusNotFound, "歌单不存在或不属于当前用户")
		case errors.Is(err, store.ErrTrackNotFound):
			fail(c, http.StatusNotFound, "trackIds 里有不存在的曲目")
		case errors.Is(err, store.ErrPlaylistDuplicateTrack):
			fail(c, http.StatusBadRequest, "曲目不能重复")
		case errors.Is(err, store.ErrPlaylistFull):
			fail(c, http.StatusBadRequest, maxMsg)
		default:
			s.log.Error("保存歌单曲目失败", "err", err)
			fail(c, http.StatusInternalServerError, "保存歌单曲目失败")
		}
		return
	}
	writeData(c, gin.H{"playlistId": playlistID, "playlist": summary, "total": summary.TrackCount})
}

func (s *Server) removePlaylistTrack(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，歌单不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	playlistID, err := parseUint(c.Param("id"))
	if err != nil {
		fail(c, http.StatusBadRequest, "歌单 id 不是合法数字")
		return
	}
	trackID, err := parseUint(c.Param("trackId"))
	if err != nil {
		fail(c, http.StatusBadRequest, "trackId 不是合法数字")
		return
	}
	if err := s.db.RemovePlaylistTrack(c.Request.Context(), userID, playlistID, trackID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			fail(c, http.StatusNotFound, "歌单不存在或曲目不在歌单里")
			return
		}
		s.log.Error("移出歌单失败", "err", err)
		fail(c, http.StatusInternalServerError, "移出歌单失败")
		return
	}
	writeData(c, gin.H{"removed": trackID, "playlistId": playlistID})
}

// ---- 播放队列：每位用户一份快照，PUT 整体替换，DELETE 清空 ----

func (s *Server) getQueue(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，播放队列不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	summary, tracks, err := s.db.GetQueue(c.Request.Context(), userID)
	if err != nil {
		s.log.Error("读取播放队列失败", "err", err)
		fail(c, http.StatusInternalServerError, "读取播放队列失败")
		return
	}
	writeData(c, gin.H{"queue": summary, "tracks": tracks})
}

// replaceQueue 用请求体整体替换队列顺序、当前曲目与播放状态（PUT 语义）：
// trackIds 或 tracks 的排列即播放顺序，空数组表示清空；二者只能传一种。
// tracks 是搜索/热门条目的原始曲目 JSON，先按 source+id upsert 成稳定主键再入队，
// 让尚未落库的远端曲目也能随本地队列同步。currentIndex 与 currentTrackId 二选一，
// 前者直接指向本次提交的顺序（配合 tracks 使用），省略或 null 表示没有当前曲目。
// shuffle/repeat/playing/positionSeconds/volume/muted 均可选：省略保留既有快照值，
// 首次保存用默认值，便于旧客户端只同步队列成员。
func (s *Server) replaceQueue(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，播放队列不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	var req struct {
		TrackIDs        *[]uint64      `json:"trackIds"`
		Tracks          *[]music.Track `json:"tracks"`
		CurrentTrackID  *uint64        `json:"currentTrackId"`
		CurrentIndex    *int           `json:"currentIndex"`
		Shuffle         *bool          `json:"shuffle"`
		Repeat          *string        `json:"repeat"`
		Playing         *bool          `json:"playing"`
		PositionSeconds *float64       `json:"positionSeconds"`
		Volume          *int           `json:"volume"`
		Muted           *bool          `json:"muted"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "请求体不是合法的队列 JSON")
		return
	}
	if req.TrackIDs == nil && req.Tracks == nil {
		fail(c, http.StatusBadRequest, "需要 trackIds 数组")
		return
	}
	if req.TrackIDs != nil && req.Tracks != nil {
		fail(c, http.StatusBadRequest, "trackIds 与 tracks 只能传一种")
		return
	}
	if req.CurrentTrackID != nil && req.CurrentIndex != nil {
		fail(c, http.StatusBadRequest, "currentTrackId 与 currentIndex 只能传一种")
		return
	}
	if req.CurrentTrackID != nil && *req.CurrentTrackID == 0 {
		fail(c, http.StatusBadRequest, "currentTrackId 不是合法曲目 ID")
		return
	}
	if req.Repeat != nil {
		switch *req.Repeat {
		case store.QueueRepeatAll, store.QueueRepeatOne, store.QueueRepeatOff:
		default:
			fail(c, http.StatusBadRequest, "repeat 必须是 all、one 或 off")
			return
		}
	}
	if req.Volume != nil && (*req.Volume < 0 || *req.Volume > 100) {
		fail(c, http.StatusBadRequest, "volume 必须是 0 到 100 的整数")
		return
	}
	if req.PositionSeconds != nil {
		pos := *req.PositionSeconds
		if math.IsNaN(pos) || math.IsInf(pos, 0) || pos < 0 || pos > store.MaxQueuePositionSeconds {
			fail(c, http.StatusBadRequest, "positionSeconds 必须是 0 到 86400 之间的秒数")
			return
		}
		rounded := math.Round(pos*1000) / 1000
		req.PositionSeconds = &rounded
	}
	if req.Tracks != nil && len(*req.Tracks) > store.MaxQueueTracks {
		fail(c, http.StatusBadRequest, "队列最多 "+strconv.Itoa(store.MaxQueueTracks)+" 首")
		return
	}
	ids := []uint64(nil)
	if req.TrackIDs != nil {
		ids = *req.TrackIDs
		for _, id := range ids {
			if id == 0 {
				fail(c, http.StatusBadRequest, "trackIds 含非法 ID")
				return
			}
		}
	} else {
		raw := *req.Tracks
		seen := make(map[string]struct{}, len(raw))
		for i := range raw {
			t := raw[i]
			if strings.TrimSpace(t.Source) == "" || strings.TrimSpace(t.ID) == "" {
				fail(c, http.StatusBadRequest, "tracks 里每项都需要 source 与 id")
				return
			}
			key := t.Source + "\x00" + t.ID
			if _, dup := seen[key]; dup {
				fail(c, http.StatusBadRequest, "tracks 不能包含重复曲目")
				return
			}
			seen[key] = struct{}{}
		}
	}
	if req.CurrentIndex != nil {
		n := 0
		if req.TrackIDs != nil {
			n = len(*req.TrackIDs)
		} else {
			n = len(*req.Tracks)
		}
		if *req.CurrentIndex < 0 || *req.CurrentIndex >= n {
			fail(c, http.StatusBadRequest, "currentIndex 必须是队列内的位置")
			return
		}
	}
	if req.Tracks != nil {
		raw := *req.Tracks
		ids = make([]uint64, 0, len(raw))
		for i := range raw {
			saved, err := s.db.UpsertTrack(c.Request.Context(), toRow(&raw[i]))
			if err != nil {
				s.log.Error("落库队列曲目失败", "err", err)
				fail(c, http.StatusInternalServerError, "保存播放队列失败")
				return
			}
			ids = append(ids, saved.ID)
		}
	}
	var currentID *uint64
	if req.CurrentIndex != nil {
		id := ids[*req.CurrentIndex]
		currentID = &id
	} else if req.CurrentTrackID != nil {
		id := *req.CurrentTrackID
		currentID = &id
	}
	summary, tracks, err := s.db.ReplaceQueue(c.Request.Context(), userID, ids, currentID, store.QueuePlaybackPatch{
		Shuffle:         req.Shuffle,
		Repeat:          req.Repeat,
		Playing:         req.Playing,
		PositionSeconds: req.PositionSeconds,
		Volume:          req.Volume,
		Muted:           req.Muted,
	})
	if err != nil {
		switch {
		case errors.Is(err, store.ErrQueueFull):
			fail(c, http.StatusBadRequest, "队列最多 "+strconv.Itoa(store.MaxQueueTracks)+" 首")
		case errors.Is(err, store.ErrQueueDuplicateTrack):
			fail(c, http.StatusBadRequest, "trackIds 不能包含重复曲目")
		case errors.Is(err, store.ErrQueueCurrentNotInQueue):
			fail(c, http.StatusBadRequest, "currentTrackId 必须属于队列")
		case errors.Is(err, store.ErrTrackNotFound):
			fail(c, http.StatusNotFound, "trackIds 里有不存在的曲目")
		default:
			s.log.Error("保存播放队列失败", "err", err)
			fail(c, http.StatusInternalServerError, "保存播放队列失败")
		}
		return
	}
	writeData(c, gin.H{"queue": summary, "tracks": tracks})
}

func (s *Server) clearQueue(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库，播放队列不可用")
		return
	}
	userID, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	removed, err := s.db.ClearQueue(c.Request.Context(), userID)
	if err != nil {
		s.log.Error("清空播放队列失败", "err", err)
		fail(c, http.StatusInternalServerError, "清空播放队列失败")
		return
	}
	writeData(c, gin.H{"cleared": true, "removed": removed})
}
