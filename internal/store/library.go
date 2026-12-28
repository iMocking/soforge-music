package store

import (
	"context"
	"errors"
	"strings"
	"time"

	"gorm.io/gorm"
)

// 歌单约束与前端 store/playlistStore.ts 的口径保持一致：
// 超出上限时明确报错，而不是悄悄截断用户数据。
const (
	MaxPlaylistsPerUser  = 200
	MaxTracksPerPlaylist = 2000
	PlaylistNameMaxRunes = 40
	PlaylistDescMaxRunes = 200
)

var (
	ErrPlaylistLimit          = errors.New("playlist limit reached")
	ErrPlaylistFull           = errors.New("playlist track limit reached")
	ErrPlaylistDuplicateTrack = errors.New("playlist contains duplicate track")
	ErrTrackNotFound          = errors.New("track not found")
	ErrNothingToApply         = errors.New("nothing to update")
)

const (
	defaultPageLimit = 50
	maxPageLimit     = 200
)

// pageOf 统一分页口径：非正 limit 回落默认值，超过上限夹紧；负 offset 按 0。
func pageOf(limit, offset int) (int, int) {
	if limit <= 0 {
		limit = defaultPageLimit
	}
	if limit > maxPageLimit {
		limit = maxPageLimit
	}
	if offset < 0 {
		offset = 0
	}
	return limit, offset
}

// CatalogFilter 是曲库列表的筛选条件。Query 按曲名/歌手/专辑做大小写不敏感包含匹配；
// Album / Artist 是精确过滤，供专辑页与歌手页复用。
type CatalogFilter struct {
	Query  string
	Album  string
	Artist string
	Limit  int
	Offset int
}

// AlbumGroup 是曲库里的专辑聚合。曲目表没有独立专辑表，专辑名与歌手直接取自曲目行。
type AlbumGroup struct {
	Name       string `json:"name" gorm:"column:name"`
	Artist     string `json:"artist" gorm:"column:artist"`
	TrackCount int64  `json:"trackCount" gorm:"column:track_count"`
	ArtworkURL string `json:"artworkUrl,omitempty" gorm:"column:artwork_url"`
}

// PlaylistSummary 是歌单列表/详情里的歌单元信息（附曲目计数，不含曲目本身）。
type PlaylistSummary struct {
	ID          uint64    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	TrackCount  int64     `json:"trackCount"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

func likePattern(raw string) string {
	return "%" + strings.ToLower(strings.TrimSpace(raw)) + "%"
}

func catalogTrackQuery(ctx context.Context, db *gorm.DB, f CatalogFilter) *gorm.DB {
	q := db.WithContext(ctx).Model(&Track{})
	if s := strings.TrimSpace(f.Query); s != "" {
		like := likePattern(s)
		// SQLite 没有 ILIKE；两边都 LOWER 才能同时在 Postgres 与测试用 SQLite 上成立。
		q = q.Where("(LOWER(title) LIKE ? OR LOWER(artist) LIKE ? OR LOWER(album) LIKE ?)", like, like, like)
	}
	if s := strings.TrimSpace(f.Album); s != "" {
		q = q.Where("album = ?", s)
	}
	if s := strings.TrimSpace(f.Artist); s != "" {
		q = q.Where("artist = ?", s)
	}
	return q
}

func catalogAlbumQuery(ctx context.Context, db *gorm.DB, f CatalogFilter) *gorm.DB {
	q := db.WithContext(ctx).Model(&Track{}).
		Where("album <> ''")
	if s := strings.TrimSpace(f.Query); s != "" {
		like := likePattern(s)
		q = q.Where("(LOWER(album) LIKE ? OR LOWER(artist) LIKE ?)", like, like)
	}
	if s := strings.TrimSpace(f.Album); s != "" {
		q = q.Where("album = ?", s)
	}
	if s := strings.TrimSpace(f.Artist); s != "" {
		q = q.Where("artist = ?", s)
	}
	return q
}

// ListCatalogTracks 列出已落库曲目（guest 可读的曲库页数据源），按本地主键升序保证分页稳定。
func (s *Store) ListCatalogTracks(ctx context.Context, f CatalogFilter) ([]Track, int64, error) {
	limit, offset := pageOf(f.Limit, f.Offset)
	var total int64
	if err := catalogTrackQuery(ctx, s.DB, f).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	out := make([]Track, 0)
	if total == 0 || int64(offset) >= total {
		return out, total, nil
	}
	err := catalogTrackQuery(ctx, s.DB, f).
		Order("id ASC").Limit(limit).Offset(offset).Find(&out).Error
	if err != nil {
		return nil, 0, err
	}
	return out, total, nil
}

// ListCatalogAlbums 按 (专辑名, 歌手) 聚合曲库。没有专辑名的曲目不进专辑列表
// （“未知专辑”聚成一卡会把无关曲目绑成一张假专辑）；顺序按首次入库的曲目 ID 稳定排列。
func (s *Store) ListCatalogAlbums(ctx context.Context, f CatalogFilter) ([]AlbumGroup, int64, error) {
	limit, offset := pageOf(f.Limit, f.Offset)
	all := make([]AlbumGroup, 0)
	err := catalogAlbumQuery(ctx, s.DB, f).
		Select("album AS name, artist AS artist, COUNT(*) AS track_count, MAX(artwork_url) AS artwork_url").
		Group("album, artist").
		Order("MIN(id) ASC").
		Scan(&all).Error
	if err != nil {
		return nil, 0, err
	}
	total := int64(len(all))
	if total == 0 || int64(offset) >= total {
		return []AlbumGroup{}, total, nil
	}
	end := offset + limit
	if end > len(all) {
		end = len(all)
	}
	return all[offset:end], total, nil
}

func (s *Store) CountPlaylists(ctx context.Context, userID uint64) (int64, error) {
	var n int64
	err := s.DB.WithContext(ctx).Model(&Playlist{}).Where("user_id = ?", userID).Count(&n).Error
	return n, err
}

func (s *Store) playlistSummaryQuery(ctx context.Context, db *gorm.DB, userID uint64) *gorm.DB {
	return db.WithContext(ctx).Table("playlists p").
		Select("p.id, p.name, p.description, p.created_at, p.updated_at, "+
			"(SELECT COUNT(*) FROM playlist_tracks pt WHERE pt.playlist_id = p.id) AS track_count").
		Where("p.user_id = ?", userID)
}

func (s *Store) CreatePlaylist(ctx context.Context, userID uint64, name, description string) (*PlaylistSummary, error) {
	var out *PlaylistSummary
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var n int64
		if err := tx.Model(&Playlist{}).Where("user_id = ?", userID).Count(&n).Error; err != nil {
			return err
		}
		if n >= MaxPlaylistsPerUser {
			return ErrPlaylistLimit
		}
		p := Playlist{UserID: userID, Name: name, Description: description}
		if err := tx.Create(&p).Error; err != nil {
			return err
		}
		out = &PlaylistSummary{
			ID: p.ID, Name: p.Name, Description: p.Description, TrackCount: 0,
			CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Store) ListPlaylists(ctx context.Context, userID uint64, limit int) ([]PlaylistSummary, error) {
	limit, _ = pageOf(limit, 0)
	out := make([]PlaylistSummary, 0)
	err := s.playlistSummaryQuery(ctx, s.DB, userID).
		Order("p.created_at DESC, p.id DESC").Limit(limit).Scan(&out).Error
	if err != nil {
		return nil, err
	}
	return out, nil
}

// PlaylistOf 只返回属于该用户的歌单；别人的歌单与不存在同样处理，避免探测 ID。
func (s *Store) PlaylistOf(ctx context.Context, userID, playlistID uint64) (*PlaylistSummary, error) {
	return playlistOf(ctx, s.DB, userID, playlistID)
}

func playlistOf(ctx context.Context, db *gorm.DB, userID, playlistID uint64) (*PlaylistSummary, error) {
	var rows []PlaylistSummary
	err := (&Store{DB: db}).playlistSummaryQuery(ctx, db, userID).
		Where("p.id = ?", playlistID).Limit(1).Scan(&rows).Error
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, ErrNotFound
	}
	return &rows[0], nil
}

func (s *Store) UpdatePlaylist(ctx context.Context, userID, playlistID uint64, name, description *string) (*PlaylistSummary, error) {
	updates := map[string]any{}
	if name != nil {
		updates["name"] = *name
	}
	if description != nil {
		updates["description"] = *description
	}
	if len(updates) == 0 {
		return nil, ErrNothingToApply
	}
	if _, err := s.PlaylistOf(ctx, userID, playlistID); err != nil {
		return nil, err
	}
	res := s.DB.WithContext(ctx).Model(&Playlist{}).
		Where("id = ? AND user_id = ?", playlistID, userID).Updates(updates)
	if res.Error != nil {
		return nil, res.Error
	}
	if res.RowsAffected == 0 {
		return nil, ErrNotFound
	}
	return s.PlaylistOf(ctx, userID, playlistID)
}

func (s *Store) DeletePlaylist(ctx context.Context, userID, playlistID uint64) error {
	return s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var p Playlist
		err := tx.Where("id = ? AND user_id = ?", playlistID, userID).First(&p).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if err := tx.Where("playlist_id = ?", p.ID).Delete(&PlaylistTrack{}).Error; err != nil {
			return err
		}
		return tx.Delete(&Playlist{}, p.ID).Error
	})
}

// ListPlaylistTracks 按加入顺序返回歌单曲目（同 Position 时按关联行自增 ID 兜底）。
func (s *Store) ListPlaylistTracks(ctx context.Context, playlistID uint64) ([]Track, error) {
	out := make([]Track, 0)
	err := s.DB.WithContext(ctx).Model(&Track{}).
		Joins("JOIN playlist_tracks pt ON pt.track_id = tracks.id").
		Where("pt.playlist_id = ?", playlistID).
		Order("pt.position ASC, pt.id ASC").Find(&out).Error
	if err != nil {
		return nil, err
	}
	return out, nil
}

// AddPlaylistTracks 追加曲目到歌单末尾：跳过已在歌单里的 ID，重复调用不会复制行；
// 超过 MaxTracksPerPlaylist 时整批回滚（ErrPlaylistFull），不会留下一半。
func (s *Store) AddPlaylistTracks(ctx context.Context, userID, playlistID uint64, trackIDs []uint64) (added int, total int, err error) {
	err = s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var p Playlist
		if err := tx.Where("id = ? AND user_id = ?", playlistID, userID).First(&p).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}

		var existingIDs []uint64
		if err := tx.Model(&PlaylistTrack{}).Where("playlist_id = ?", playlistID).
			Pluck("track_id", &existingIDs).Error; err != nil {
			return err
		}
		existing := make(map[uint64]bool, len(existingIDs))
		for _, id := range existingIDs {
			existing[id] = true
		}
		total = len(existingIDs)

		seen := make(map[uint64]bool, len(trackIDs))
		fresh := make([]uint64, 0, len(trackIDs))
		for _, id := range trackIDs {
			if id == 0 || existing[id] || seen[id] {
				continue
			}
			seen[id] = true
			fresh = append(fresh, id)
		}
		if len(fresh) == 0 {
			return nil
		}

		var found int64
		if err := tx.Model(&Track{}).Where("id IN ?", fresh).Count(&found).Error; err != nil {
			return err
		}
		if int(found) != len(fresh) {
			return ErrTrackNotFound
		}
		if total+len(fresh) > MaxTracksPerPlaylist {
			return ErrPlaylistFull
		}

		maxPos := -1
		row := tx.Model(&PlaylistTrack{}).Where("playlist_id = ?", playlistID).
			Select("COALESCE(MAX(position), -1)").Row()
		if scanErr := row.Scan(&maxPos); scanErr != nil {
			return scanErr
		}
		now := time.Now().UTC()
		items := make([]PlaylistTrack, 0, len(fresh))
		for _, id := range fresh {
			maxPos++
			items = append(items, PlaylistTrack{
				PlaylistID: playlistID, TrackID: id, Position: maxPos, AddedAt: now,
			})
		}
		if err := tx.Create(&items).Error; err != nil {
			return err
		}
		if err := tx.Model(&Playlist{}).Where("id = ? AND user_id = ?", playlistID, userID).
			Update("updated_at", now).Error; err != nil {
			return err
		}
		added = len(items)
		total += added
		return nil
	})
	if err != nil {
		return 0, 0, err
	}
	return added, total, nil
}

// ReplacePlaylistTracks 整体替换歌单曲目：trackIDs 的顺序即展示顺序，空切片表示清空。
// 重复曲目、超过 MaxTracksPerPlaylist、不存在的曲目都会整批回滚；歌单不属于该用户返回 ErrNotFound。
func (s *Store) ReplacePlaylistTracks(ctx context.Context, userID, playlistID uint64, trackIDs []uint64) (*PlaylistSummary, error) {
	if len(trackIDs) > MaxTracksPerPlaylist {
		return nil, ErrPlaylistFull
	}
	seen := make(map[uint64]bool, len(trackIDs))
	for _, id := range trackIDs {
		if id == 0 {
			return nil, ErrTrackNotFound
		}
		if seen[id] {
			return nil, ErrPlaylistDuplicateTrack
		}
		seen[id] = true
	}

	var out *PlaylistSummary
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if _, err := playlistOf(ctx, tx, userID, playlistID); err != nil {
			return err
		}
		if len(trackIDs) > 0 {
			var found int64
			if err := tx.Model(&Track{}).Where("id IN ?", trackIDs).Count(&found).Error; err != nil {
				return err
			}
			if int(found) != len(trackIDs) {
				return ErrTrackNotFound
			}
		}
		if err := tx.Where("playlist_id = ?", playlistID).Delete(&PlaylistTrack{}).Error; err != nil {
			return err
		}
		now := time.Now().UTC()
		if len(trackIDs) > 0 {
			items := make([]PlaylistTrack, 0, len(trackIDs))
			for i, id := range trackIDs {
				items = append(items, PlaylistTrack{
					PlaylistID: playlistID, TrackID: id, Position: i, AddedAt: now,
				})
			}
			if err := tx.Create(&items).Error; err != nil {
				return err
			}
		}
		if err := tx.Model(&Playlist{}).Where("id = ? AND user_id = ?", playlistID, userID).
			Update("updated_at", now).Error; err != nil {
			return err
		}
		summary, err := playlistOf(ctx, tx, userID, playlistID)
		if err != nil {
			return err
		}
		out = summary
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// RemovePlaylistTrack 移出单首并推进 updated_at；曲目不在歌单里（或歌单不属于该用户）返回 ErrNotFound。
func (s *Store) RemovePlaylistTrack(ctx context.Context, userID, playlistID, trackID uint64) error {
	return s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var p Playlist
		err := tx.Where("id = ? AND user_id = ?", playlistID, userID).First(&p).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		res := tx.Where("playlist_id = ? AND track_id = ?", playlistID, trackID).
			Delete(&PlaylistTrack{})
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return ErrNotFound
		}
		return tx.Model(&Playlist{}).Where("id = ? AND user_id = ?", playlistID, userID).
			Update("updated_at", time.Now().UTC()).Error
	})
}
