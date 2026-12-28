package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/soforge/soforge-music/internal/config"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type Store struct{ DB *gorm.DB }

var ErrNotFound = errors.New("not found")

func Open(ctx context.Context, cfg config.Database, level string) (*Store, error) {
	logLevel := logger.Warn
	if level == "DEBUG" {
		logLevel = logger.Info
	}
	db, err := gorm.Open(postgres.Open(cfg.DSN()), &gorm.Config{
		Logger:  logger.Default.LogMode(logLevel),
		NowFunc: func() time.Time { return time.Now().UTC() },
	})
	if err != nil {
		return nil, fmt.Errorf("open postgres: %w", err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		return nil, fmt.Errorf("db handle: %w", err)
	}
	sqlDB.SetMaxOpenConns(20)
	sqlDB.SetMaxIdleConns(5)
	sqlDB.SetConnMaxLifetime(time.Hour)
	if err := sqlDB.PingContext(ctx); err != nil {
		return nil, fmt.Errorf("ping postgres: %w", err)
	}
	return &Store{DB: db}, nil
}

func (s *Store) Migrate() error {
	if err := s.DB.AutoMigrate(&User{}, &Track{}, &Favorite{}, &Playlist{}, &PlaylistTrack{}, &Queue{}, &QueueItem{}); err != nil {
		return fmt.Errorf("automigrate: %w", err)
	}
	return nil
}

func (s *Store) FindUserByEmail(ctx context.Context, email string) (*User, error) {
	var u User
	err := s.DB.WithContext(ctx).Where("email = ?", email).First(&u).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrNotFound
	}
	return &u, err
}

func (s *Store) FindUserByID(ctx context.Context, id uint64) (*User, error) {
	var u User
	err := s.DB.WithContext(ctx).First(&u, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrNotFound
	}
	return &u, err
}

// TouchUser 登录时建号或刷新最后登录时间，返回落库后的行。
func (s *Store) TouchUser(ctx context.Context, email string) (*User, error) {
	now := time.Now().UTC()
	u, err := s.FindUserByEmail(ctx, email)
	if errors.Is(err, ErrNotFound) {
		u = &User{Email: email, Nickname: (&User{Email: email}).DisplayName(), Role: RoleListener,
			EmailVerified: true, LastLoginAt: &now}
		if cerr := s.DB.WithContext(ctx).Create(u).Error; cerr != nil {
			return nil, cerr
		}
		return u, nil
	}
	if err != nil {
		return nil, err
	}
	if err := s.DB.WithContext(ctx).Model(u).Updates(map[string]any{"last_login_at": now, "email_verified": true}).Error; err != nil {
		return nil, err
	}
	u.LastLoginAt = &now
	u.EmailVerified = true
	return u, nil
}

func (s *Store) SetUserRole(ctx context.Context, userID uint64, role string) error {
	res := s.DB.WithContext(ctx).Model(&User{}).Where("id = ?", userID).Update("role", role)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

// UpsertTrack 让同一外部曲目反复入库时保持本地 ID 稳定（收藏/播放计数才不会漂）。
func (s *Store) UpsertTrack(ctx context.Context, t *Track) (*Track, error) {
	var cur Track
	err := s.DB.WithContext(ctx).Where("source = ? AND external_id = ?", t.Source, t.ExternalID).First(&cur).Error
	switch {
	case errors.Is(err, gorm.ErrRecordNotFound):
		if cerr := s.DB.WithContext(ctx).Create(t).Error; cerr != nil {
			return nil, cerr
		}
		return t, nil
	case err != nil:
		return nil, err
	}
	// 空值不覆盖已入库的元数据：多数音源只给部分字段（Audius 实测根本不给 album，
	// lrclib 的 album 常为空串），拿这样的响应整行覆写会把之前入库的专辑名/封面抹掉，
	// 于是 `/catalog/albums` 的 `album <> ''` 过滤把这些曲目全数丢掉。
	// 布尔位反过来：preview_only / lossless 两侧都有意义，源的现值才是现值。
	cur.Title = keepUnlessBlank(t.Title, cur.Title)
	cur.Artist = keepUnlessBlank(t.Artist, cur.Artist)
	cur.Album = keepUnlessBlank(t.Album, cur.Album)
	cur.ArtworkURL = keepUnlessBlank(t.ArtworkURL, cur.ArtworkURL)
	cur.License = keepUnlessBlank(t.License, cur.License)
	cur.Attribution = keepUnlessBlank(t.Attribution, cur.Attribution)
	cur.SourceURL = keepUnlessBlank(t.SourceURL, cur.SourceURL)
	cur.DurationSec = keepUnlessZero(t.DurationSec, cur.DurationSec)
	cur.BitrateKbps = keepUnlessZero(t.BitrateKbps, cur.BitrateKbps)
	cur.PreviewOnly, cur.Lossless = t.PreviewOnly, t.Lossless
	if t.ObjectKey != "" {
		cur.ObjectKey, cur.IngestedAt = t.ObjectKey, t.IngestedAt
	}
	if err := s.DB.WithContext(ctx).Save(&cur).Error; err != nil {
		return nil, err
	}
	return &cur, nil
}

// keepUnlessBlank 只在 incoming 有内容时采用它，空白一律保留已入库的 old。
// 上游给的是「这一趟没查到」而不是「这个字段是空」，两者必须区分开。
func keepUnlessBlank(incoming, old string) string {
	if strings.TrimSpace(incoming) == "" {
		return old
	}
	return incoming
}

// keepUnlessZero 是数值版的同一件事：0 在这些列里是「未测得」，不是有效值。
func keepUnlessZero(incoming, old int) int {
	if incoming == 0 {
		return old
	}
	return incoming
}

func (s *Store) TrackByID(ctx context.Context, id uint64) (*Track, error) {
	var t Track
	err := s.DB.WithContext(ctx).First(&t, id).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrNotFound
	}
	return &t, err
}

func (s *Store) TrackByExternal(ctx context.Context, source, externalID string) (*Track, error) {
	var t Track
	err := s.DB.WithContext(ctx).Where("source = ? AND external_id = ?", source, externalID).First(&t).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

// ListIngested 只返回已经拿到对象键的曲目，也就是「自家曲库」。
func (s *Store) ListIngested(ctx context.Context, limit int) ([]Track, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	var out []Track
	err := s.DB.WithContext(ctx).Where("object_key <> ?", "").
		Order("ingested_at DESC").Limit(limit).Find(&out).Error
	return out, err
}

func (s *Store) MarkIngested(ctx context.Context, trackID uint64, objectKey string) error {
	now := time.Now().UTC()
	res := s.DB.WithContext(ctx).Model(&Track{}).Where("id = ?", trackID).
		Updates(map[string]any{"object_key": objectKey, "ingested_at": &now})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) IncPlayCount(ctx context.Context, trackID uint64) error {
	return s.DB.WithContext(ctx).Model(&Track{}).Where("id = ?", trackID).
		UpdateColumn("play_count", gorm.Expr("play_count + 1")).Error
}

func (s *Store) AddFavorite(ctx context.Context, userID, trackID uint64) error {
	return s.DB.WithContext(ctx).Where("user_id = ? AND track_id = ?", userID, trackID).
		FirstOrCreate(&Favorite{UserID: userID, TrackID: trackID}).Error
}

func (s *Store) RemoveFavorite(ctx context.Context, userID, trackID uint64) error {
	return s.DB.WithContext(ctx).Where("user_id = ? AND track_id = ?", userID, trackID).Delete(&Favorite{}).Error
}

func (s *Store) ListFavorites(ctx context.Context, userID uint64, limit int) ([]Track, error) {
	var out []Track
	err := s.DB.WithContext(ctx).
		Joins("JOIN favorites f ON f.track_id = tracks.id").
		Where("f.user_id = ?", userID).
		Order("f.id DESC").Limit(limit).Find(&out).Error
	return out, err
}

func (s *Store) CountFavorites(ctx context.Context, userID uint64) (int64, error) {
	var n int64
	err := s.DB.WithContext(ctx).Model(&Favorite{}).Where("user_id = ?", userID).Count(&n).Error
	return n, err
}

func (s *Store) Stats(ctx context.Context) (map[string]int64, error) {
	out := map[string]int64{}
	type row struct {
		Source string
		N      int64
	}
	var rows []row
	if err := s.DB.WithContext(ctx).Model(&Track{}).Select("source, count(*) as n").Group("source").Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, r := range rows {
		out["tracks:"+r.Source] = r.N
	}
	var users, tracks, favorites int64
	for _, q := range []struct {
		model any
		dest  *int64
	}{
		{&User{}, &users}, {&Track{}, &tracks}, {&Favorite{}, &favorites},
	} {
		if err := s.DB.WithContext(ctx).Model(q.model).Count(q.dest).Error; err != nil {
			return nil, err
		}
	}
	out["users"] = users
	out["tracksTotal"] = tracks
	out["favorites"] = favorites
	var ingested int64
	if err := s.DB.WithContext(ctx).Model(&Track{}).Where("object_key <> ''").Count(&ingested).Error; err != nil {
		return nil, err
	}
	out["ingested"] = ingested
	return out, nil
}
