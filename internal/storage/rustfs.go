package storage

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"

	"github.com/soforge/soforge-music/internal/config"
)

// RustFS 实现的是 S3 协议，所以直接复用 minio-go 客户端，不引额外 SDK。
type Store struct {
	client  *minio.Client
	bucket  string
	presign time.Duration
	public  string
}

// ErrNotConfigured 让上层可以「对象存储没配」与「配了但连不上」区分开：
// 前者只是不能入库/转存，后者才需要报警。
var ErrNotConfigured = errors.New("对象存储未配置")

func Open(ctx context.Context, cfg config.Storage) (*Store, error) {
	if strings.TrimSpace(cfg.Endpoint) == "" || cfg.Bucket == "" {
		return nil, ErrNotConfigured
	}
	if placeholder(cfg.AccessKey) || placeholder(cfg.SecretKey) {
		return nil, fmt.Errorf("%w: access_key/secret_key 还是占位值", ErrNotConfigured)
	}
	client, err := minio.New(strings.TrimPrefix(strings.TrimPrefix(cfg.Endpoint, "https://"), "http://"), &minio.Options{
		Creds:  credentials.NewStaticV4(cfg.AccessKey, cfg.SecretKey, ""),
		Secure: cfg.UseSSL,
		Region: cfg.Region,
	})
	if err != nil {
		return nil, fmt.Errorf("rustfs client: %w", err)
	}
	ttl := time.Duration(cfg.PresignTTL) * time.Second
	if ttl <= 0 {
		// 预签名太短会让播放器在长曲中途拿到 403，太长等于把资源公开化，7 天是 minio 的上限。
		ttl = 24 * time.Hour
	}
	if ttl > 7*24*time.Hour {
		ttl = 7 * 24 * time.Hour
	}
	s := &Store{client: client, bucket: cfg.Bucket, presign: ttl, public: strings.TrimSuffix(cfg.PublicBaseURL, "/")}
	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if _, err := client.BucketExists(pingCtx, cfg.Bucket); err != nil {
		return nil, fmt.Errorf("rustfs 不可达 (%s): %w", cfg.Endpoint, err)
	}
	return s, nil
}

func placeholder(v string) bool {
	v = strings.ToLower(strings.TrimSpace(v))
	return strings.HasPrefix(v, "your_") || v == "changeme"
}

// EnsureBucket 只在部署/管理动作里调用，不在请求路径上建桶。
func (s *Store) EnsureBucket(ctx context.Context) error {
	ok, err := s.client.BucketExists(ctx, s.bucket)
	if err != nil {
		return err
	}
	if ok {
		return nil
	}
	return s.client.MakeBucket(ctx, s.bucket, minio.MakeBucketOptions{})
}

func (s *Store) Bucket() string { return s.bucket }

// PutStream 边下边传，不落本地盘：完整音频动辄几十 MB，写临时文件会把实例磁盘变成瓶颈。
// size 已知时必须传进来：未知（-1）会让 minio-go 退化成 multipart（POST ?uploads= 起头），
// 对 RustFS 这类第三方 S3 实现多一套兼容性风险，也少了一次「长度对不上」的即时失败。
func (s *Store) PutStream(ctx context.Context, key string, r io.Reader, size int64, contentType string) (int64, error) {
	info, err := s.client.PutObject(ctx, s.bucket, key, r, size, minio.PutObjectOptions{
		ContentType: contentType,
		// minio-go 默认附加 CRC32C 尾部校验，RustFS 对此的支持未验证；显式关掉换确定性。
		AutoChecksum: minio.ChecksumNone,
	})
	if err != nil {
		return 0, fmt.Errorf("put %s: %w", key, err)
	}
	return info.Size, nil
}

func (s *Store) Exists(ctx context.Context, key string) (bool, int64, error) {
	info, err := s.client.StatObject(ctx, s.bucket, key, minio.StatObjectOptions{})
	if err != nil {
		if s.isNotFound(err) {
			return false, 0, nil
		}
		return false, 0, err
	}
	return true, info.Size, nil
}

func (s *Store) isNotFound(err error) bool {
	var e minio.ErrorResponse
	if errors.As(err, &e) {
		return e.StatusCode == 404 || e.Code == "NoSuchKey"
	}
	return false
}

// Open 用于服务端代理转发的场景（少见，一般用 PresignedGet）。
func (s *Store) GetStream(ctx context.Context, key string) (io.ReadCloser, string, error) {
	obj, err := s.client.GetObject(ctx, s.bucket, key, minio.GetObjectOptions{})
	if err != nil {
		return nil, "", err
	}
	info, err := obj.Stat()
	if err != nil {
		obj.Close()
		if s.isNotFound(err) {
			return nil, "", fmt.Errorf("%w: %s", ErrNotConfigured, key)
		}
		return nil, "", err
	}
	return obj, info.ContentType, nil
}

// PresignedGet：优先公网域名（走 CDN），否则给带签名的临时地址。
func (s *Store) PresignedGet(ctx context.Context, key string) (string, time.Duration, error) {
	if s.public != "" {
		return s.public + "/" + strings.TrimPrefix(key, "/"), s.presign, nil
	}
	u, err := s.client.PresignedGetObject(ctx, s.bucket, key, s.presign, nil)
	if err != nil {
		return "", 0, err
	}
	return u.String(), s.presign, nil
}

func (s *Store) Delete(ctx context.Context, key string) error {
	return s.client.RemoveObject(ctx, s.bucket, key, minio.RemoveObjectOptions{})
}

// ObjectKey 把源与上游 ID 拼成稳定键，重复入库天然覆盖同一个对象，不需要先去重查询。
// 扩展名只取白名单，避免把上游 URL 里的片段带进键名。
func ObjectKey(source, externalID, ext string) string {
	if ext == "" {
		ext = "mp3"
	}
	switch strings.ToLower(ext) {
	case "mp3", "flac", "m4a", "ogg", "opus", "wav", "aac":
	default:
		ext = "mp3"
	}
	return fmt.Sprintf("tracks/%s/%s.%s", safeSegment(source), safeSegment(externalID), ext)
}

// safeSegment 只放行 [A-Za-z0-9_-]，其余字符一律剔除，键里因此不可能出现 ".." 或 "/"。
// 一旦剔除了字符就补一段原值散列：否则 "a:b" 与 "ab" 会落进同一个对象互相覆盖，
// 全非 ASCII 的 ID 更会一起退化成空段。常见形制（Audius 的 C1T4CK）保持原样便于排查。
func safeSegment(v string) string {
	var b strings.Builder
	for _, r := range v {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	clean := b.String()
	if clean == v {
		return clean
	}
	sum := sha256.Sum256([]byte(v))
	if clean == "" {
		return "id-" + hex.EncodeToString(sum[:])[:16]
	}
	return clean + "-" + hex.EncodeToString(sum[:])[:12]
}
