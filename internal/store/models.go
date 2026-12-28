package store

import "time"

const (
	RoleListener = "listener"
	RoleAdmin    = "admin"
)

type User struct {
	ID            uint64     `gorm:"primaryKey" json:"id"`
	Email         string     `gorm:"size:254;uniqueIndex" json:"email"`
	Nickname      string     `gorm:"size:64" json:"nickname"`
	Role          string     `gorm:"size:32;index;default:listener" json:"role"`
	EmailVerified bool       `json:"emailVerified"`
	CreatedAt     time.Time  `json:"createdAt"`
	LastLoginAt   *time.Time `json:"lastLoginAt,omitempty"`
}

// Track 是一条外部曲库记录的本地镜像。Source+ExternalID 唯一，
// ObjectKey 非空表示音频已按源许可转存进 RustFS，播放走自家对象而不是 302 回上游。
type Track struct {
	ID          uint64     `gorm:"primaryKey" json:"id"`
	Source      string     `gorm:"size:32;uniqueIndex:idx_track_source_ext" json:"source"`
	ExternalID  string     `gorm:"size:160;uniqueIndex:idx_track_source_ext" json:"externalId"`
	Title       string     `gorm:"size:255;index" json:"title"`
	Artist      string     `gorm:"size:255;index" json:"artist"`
	Album       string     `gorm:"size:255" json:"album"`
	DurationSec int        `json:"duration"`
	ArtworkURL  string     `gorm:"size:640" json:"artworkUrl"`
	License     string     `gorm:"size:64" json:"license"`
	Attribution string     `gorm:"size:255" json:"attribution"`
	SourceURL   string     `gorm:"size:640" json:"sourceUrl"`
	ObjectKey   string     `gorm:"size:320" json:"objectKey,omitempty"`
	IngestedAt  *time.Time `json:"ingestedAt,omitempty"`
	PreviewOnly bool       `json:"previewOnly"`
	BitrateKbps int        `json:"bitrateKbps"`
	Lossless    bool       `json:"lossless"`
	PlayCount   uint64     `json:"playCount"`
	CreatedAt   time.Time  `json:"createdAt"`
	UpdatedAt   time.Time  `json:"updatedAt"`
}

type Favorite struct {
	ID        uint64    `gorm:"primaryKey" json:"id"`
	UserID    uint64    `gorm:"uniqueIndex:idx_favorite_user_track" json:"-"`
	TrackID   uint64    `gorm:"uniqueIndex:idx_favorite_user_track;index" json:"trackId"`
	CreatedAt time.Time `json:"createdAt"`
}

// Playlist 是用户自建歌单。曲目顺序与收录关系落在 PlaylistTrack 上，
// TrackCount 不落库（查询时按关联表计数）。
type Playlist struct {
	ID          uint64    `gorm:"primaryKey" json:"id"`
	UserID      uint64    `gorm:"index;not null" json:"-"`
	Name        string    `gorm:"size:80" json:"name"`
	Description string    `gorm:"size:200" json:"description"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// PlaylistTrack 是歌单与曲目的多对多关联：同一首歌在一张歌单里最多出现一次，
// Position 保持用户添加顺序（同值按自增 ID 兜底）。
type PlaylistTrack struct {
	ID         uint64    `gorm:"primaryKey" json:"-"`
	PlaylistID uint64    `gorm:"uniqueIndex:idx_playlist_track;index" json:"playlistId"`
	TrackID    uint64    `gorm:"uniqueIndex:idx_playlist_track;index" json:"trackId"`
	Position   int       `json:"position"`
	AddedAt    time.Time `json:"addedAt"`
}

// Queue 是用户最近一次保存的播放队列快照：每位用户最多一行（唯一索引），
// CurrentTrackID 指队列里的当前曲目（可为 NULL）。曲目与顺序落在 QueueItem 上。
// 其余列保存播放状态（随机/循环/播放暂停/进度/音量/静音），随同一次 PUT 快照整体同步。
type Queue struct {
	ID              uint64    `gorm:"primaryKey" json:"-"`
	UserID          uint64    `gorm:"uniqueIndex;not null" json:"-"`
	CurrentTrackID  *uint64   `json:"currentTrackId"`
	Shuffle         bool      `gorm:"not null;default:false" json:"shuffle"`
	RepeatMode      string    `gorm:"column:repeat_mode;size:8;not null;default:all" json:"repeat"`
	Playing         bool      `gorm:"not null;default:true" json:"playing"`
	PositionSeconds float64   `gorm:"not null;default:0" json:"positionSeconds"`
	Volume          int       `gorm:"not null;default:72" json:"volume"`
	Muted           bool      `gorm:"not null;default:false" json:"muted"`
	CreatedAt       time.Time `json:"createdAt"`
	UpdatedAt       time.Time `json:"updatedAt"`
}

// QueueItem 是播放队列里的曲目项：同一首歌在一个队列里最多出现一次，
// Position 从 0 开始表示播放顺序（同值按自增 ID 兜底）。
type QueueItem struct {
	ID       uint64    `gorm:"primaryKey" json:"-"`
	QueueID  uint64    `gorm:"uniqueIndex:idx_queue_track;index" json:"-"`
	TrackID  uint64    `gorm:"uniqueIndex:idx_queue_track;index" json:"trackId"`
	Position int       `json:"position"`
	AddedAt  time.Time `json:"addedAt"`
}

func (u *User) DisplayName() string {
	if u.Nickname != "" {
		return u.Nickname
	}
	at := 0
	for i, r := range u.Email {
		if r == '@' {
			at = i
			break
		}
	}
	if at > 0 {
		return u.Email[:at]
	}
	return u.Email
}
