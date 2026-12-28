package store

import (
	"context"
	"errors"
	"time"

	"gorm.io/gorm"
)

// 播放队列上限与歌单曲目上限同口径：超出时明确报错，不悄悄截断用户队列。
const MaxQueueTracks = 2000

// 播放状态默认值与 Web 端 createInitialData() 保持同一口径；positionSeconds 上限 24 小时
// 只为挡住明显越界的脏值（真实进度会按当前曲目时长夹紧，远小于它）。
const (
	MaxQueuePositionSeconds = 24 * 60 * 60
	DefaultQueueVolume      = 72
	QueueRepeatAll          = "all"
	QueueRepeatOne          = "one"
	QueueRepeatOff          = "off"
)

var (
	ErrQueueFull              = errors.New("queue track limit reached")
	ErrQueueDuplicateTrack    = errors.New("queue contains duplicate track")
	ErrQueueCurrentNotInQueue = errors.New("current track not in queue")
)

// QueueSummary 是播放队列快照的元信息（不含曲目本身），含同一快照的播放状态。
// 没有保存过队列时 UpdatedAt 为 nil，播放状态字段返回默认值（shuffle=false、repeat=all、
// playing=true、positionSeconds=0、volume=72、muted=false），客户端可凭 updatedAt 区分
// 「没有快照」与「保存过的快照」。
type QueueSummary struct {
	TrackCount      int64      `json:"trackCount"`
	CurrentTrackID  *uint64    `json:"currentTrackId"`
	UpdatedAt       *time.Time `json:"updatedAt"`
	Shuffle         bool       `json:"shuffle"`
	Repeat          string     `json:"repeat"`
	Playing         bool       `json:"playing"`
	PositionSeconds float64    `json:"positionSeconds"`
	Volume          int        `json:"volume"`
	Muted           bool       `json:"muted"`
}

// QueuePlaybackPatch 是 PUT /library/queue 里可选的播放状态字段；nil 表示调用方没传，
// 保留既有快照值（旧客户端只传队列成员时不会被默认值覆盖）。
type QueuePlaybackPatch struct {
	Shuffle         *bool
	Repeat          *string
	Playing         *bool
	PositionSeconds *float64
	Volume          *int
	Muted           *bool
}

func defaultQueueSummary() *QueueSummary {
	return &QueueSummary{
		Repeat:  QueueRepeatAll,
		Playing: true,
		Volume:  DefaultQueueVolume,
	}
}

func normalizeQueueRepeat(mode string) string {
	switch mode {
	case QueueRepeatAll, QueueRepeatOne, QueueRepeatOff:
		return mode
	default:
		return QueueRepeatAll
	}
}

func normalizeQueueVolume(volume int) int {
	if volume < 0 || volume > 100 {
		return DefaultQueueVolume
	}
	return volume
}

// GetQueue 按 Position 升序返回队列曲目与摘要；没有快照时返回空队列（TrackCount 0）与默认播放状态。
func (s *Store) GetQueue(ctx context.Context, userID uint64) (*QueueSummary, []Track, error) {
	out := defaultQueueSummary()
	tracks := make([]Track, 0)

	var q Queue
	err := s.DB.WithContext(ctx).Where("user_id = ?", userID).Take(&q).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return out, tracks, nil
	}
	if err != nil {
		return nil, nil, err
	}
	out.CurrentTrackID = q.CurrentTrackID
	updatedAt := q.UpdatedAt
	out.UpdatedAt = &updatedAt
	out.Shuffle = q.Shuffle
	out.Repeat = normalizeQueueRepeat(q.RepeatMode)
	out.Playing = q.Playing
	out.PositionSeconds = q.PositionSeconds
	if out.PositionSeconds < 0 || out.PositionSeconds > MaxQueuePositionSeconds {
		out.PositionSeconds = 0
	}
	out.Volume = normalizeQueueVolume(q.Volume)
	out.Muted = q.Muted || out.Volume == 0

	var ids []uint64
	if err := s.DB.WithContext(ctx).Model(&QueueItem{}).
		Where("queue_id = ?", q.ID).
		Order("position ASC, id ASC").
		Pluck("track_id", &ids).Error; err != nil {
		return nil, nil, err
	}
	if len(ids) == 0 {
		return out, tracks, nil
	}

	var rows []Track
	if err := s.DB.WithContext(ctx).Where("id IN ?", ids).Find(&rows).Error; err != nil {
		return nil, nil, err
	}
	byID := make(map[uint64]Track, len(rows))
	for _, t := range rows {
		byID[t.ID] = t
	}
	for _, id := range ids {
		if t, ok := byID[id]; ok {
			tracks = append(tracks, t)
		}
	}
	out.TrackCount = int64(len(tracks))
	return out, tracks, nil
}

// ReplaceQueue 整体替换用户的播放队列：trackIDs 的顺序即播放顺序，空切片表示清空。
// currentTrackID 非空时必须属于新队列。playback 里给了的字段写入快照，省略的保留原值；
// 当前曲目发生变化而调用方没给新进度时，进度归 0（旧进度不属于新曲目）。
// 校验与写入在同一事务里，失败不会留下一半队列。
func (s *Store) ReplaceQueue(
	ctx context.Context,
	userID uint64,
	trackIDs []uint64,
	currentTrackID *uint64,
	playback QueuePlaybackPatch,
) (*QueueSummary, []Track, error) {
	if len(trackIDs) > MaxQueueTracks {
		return nil, nil, ErrQueueFull
	}
	seen := make(map[uint64]bool, len(trackIDs))
	for _, id := range trackIDs {
		if id == 0 {
			return nil, nil, ErrTrackNotFound
		}
		if seen[id] {
			return nil, nil, ErrQueueDuplicateTrack
		}
		seen[id] = true
	}
	if currentTrackID != nil {
		if *currentTrackID == 0 {
			return nil, nil, ErrTrackNotFound
		}
		if !seen[*currentTrackID] {
			return nil, nil, ErrQueueCurrentNotInQueue
		}
	}

	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if len(trackIDs) > 0 {
			var found int64
			if err := tx.Model(&Track{}).Where("id IN ?", trackIDs).Count(&found).Error; err != nil {
				return err
			}
			if int(found) != len(trackIDs) {
				return ErrTrackNotFound
			}
		}

		var q Queue
		err := tx.Where("user_id = ?", userID).Take(&q).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			q = Queue{
				UserID:     userID,
				RepeatMode: QueueRepeatAll,
				Playing:    true,
				Volume:     DefaultQueueVolume,
			}
			if err := tx.Create(&q).Error; err != nil {
				return err
			}
		} else if err != nil {
			return err
		}

		sameCurrent := queueCurrentEqual(q.CurrentTrackID, currentTrackID)
		if playback.Shuffle != nil {
			q.Shuffle = *playback.Shuffle
		}
		if playback.Repeat != nil {
			q.RepeatMode = normalizeQueueRepeat(*playback.Repeat)
		}
		if playback.Playing != nil {
			q.Playing = *playback.Playing
		}
		if playback.PositionSeconds != nil {
			q.PositionSeconds = *playback.PositionSeconds
		} else if !sameCurrent {
			q.PositionSeconds = 0
		}
		if playback.Volume != nil {
			q.Volume = normalizeQueueVolume(*playback.Volume)
		}
		if playback.Muted != nil {
			q.Muted = *playback.Muted
		}
		if q.Volume == 0 {
			q.Muted = true
		}

		if err := tx.Where("queue_id = ?", q.ID).Delete(&QueueItem{}).Error; err != nil {
			return err
		}
		now := time.Now().UTC()
		if len(trackIDs) > 0 {
			items := make([]QueueItem, 0, len(trackIDs))
			for i, id := range trackIDs {
				items = append(items, QueueItem{
					QueueID: q.ID, TrackID: id, Position: i, AddedAt: now,
				})
			}
			if err := tx.Create(&items).Error; err != nil {
				return err
			}
		}

		updates := map[string]any{
			"updated_at":       now,
			"shuffle":          q.Shuffle,
			"repeat_mode":      normalizeQueueRepeat(q.RepeatMode),
			"playing":          q.Playing,
			"position_seconds": q.PositionSeconds,
			"volume":           q.Volume,
			"muted":            q.Muted,
		}
		if currentTrackID == nil {
			updates["current_track_id"] = nil
		} else {
			updates["current_track_id"] = *currentTrackID
		}
		return tx.Model(&Queue{}).Where("id = ?", q.ID).Updates(updates).Error
	})
	if err != nil {
		return nil, nil, err
	}
	return s.GetQueue(ctx, userID)
}

func queueCurrentEqual(a, b *uint64) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

// ClearQueue 清空用户的播放队列（保留快照行并推进 updated_at），返回移除的曲目数；
// 没有快照时视为已清空，返回 0。清空后不再有当前曲目，进度归 0、播放暂停；
// 随机/循环/音量/静音属于用户偏好，保留原值。
func (s *Store) ClearQueue(ctx context.Context, userID uint64) (int64, error) {
	var removed int64
	err := s.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var q Queue
		err := tx.Where("user_id = ?", userID).Take(&q).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		res := tx.Where("queue_id = ?", q.ID).Delete(&QueueItem{})
		if res.Error != nil {
			return res.Error
		}
		removed = res.RowsAffected
		return tx.Model(&Queue{}).Where("id = ?", q.ID).Updates(map[string]any{
			"current_track_id": nil,
			"position_seconds": 0,
			"playing":          false,
			"updated_at":       time.Now().UTC(),
		}).Error
	})
	if err != nil {
		return 0, err
	}
	return removed, nil
}
