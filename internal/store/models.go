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
