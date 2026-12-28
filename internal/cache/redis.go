package cache

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/soforge/soforge-music/internal/config"
)

type Client struct{ RDB *redis.Client }

var ErrMiss = errors.New("cache miss")

func Open(ctx context.Context, cfg config.Redis) (*Client, error) {
	rdb := redis.NewClient(&redis.Options{Addr: cfg.Addr(), Password: cfg.Password, DB: cfg.DB})
	pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if err := rdb.Ping(pingCtx).Err(); err != nil {
		_ = rdb.Close()
		return nil, fmt.Errorf("ping redis: %w", err)
	}
	return &Client{RDB: rdb}, nil
}

func (c *Client) Close() error { return c.RDB.Close() }

func (c *Client) codeKey(email string) string  { return "emailcode:" + email }
func (c *Client) lockKey(email string) string  { return "emailcode:lock:" + email }
func (c *Client) triesKey(email string) string { return "emailcode:tries:" + email }
func (c *Client) dayKey(email string) string   { return "emailcode:day:" + email }

// PutCode 存码并立刻立起重发锁，避免被当成免费邮件通道反复触发。
func (c *Client) PutCode(ctx context.Context, email, code string, ttl, lock time.Duration) error {
	pipe := c.RDB.TxPipeline()
	pipe.Set(ctx, c.codeKey(email), code, ttl)
	pipe.Set(ctx, c.triesKey(email), 0, ttl)
	_, err := pipe.Exec(ctx)
	if err != nil {
		return err
	}
	return c.RDB.Set(ctx, c.lockKey(email), "1", lock).Err()
}

func (c *Client) SendLocked(ctx context.Context, email string) (bool, error) {
	err := c.RDB.Get(ctx, c.lockKey(email)).Err()
	if errors.Is(err, redis.Nil) {
		return false, nil
	}
	return err == nil, err
}

// ConsumeCode 一次性：校验通过即删除，失败则累加尝试次数，超限直接作废。
func (c *Client) ConsumeCode(ctx context.Context, email, code string, maxTries int) (bool, error) {
	stored, err := c.RDB.Get(ctx, c.codeKey(email)).Result()
	if errors.Is(err, redis.Nil) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if stored == code {
		pipe := c.RDB.TxPipeline()
		pipe.Del(ctx, c.codeKey(email), c.triesKey(email))
		_, _ = pipe.Exec(ctx)
		return true, nil
	}
	n, err := c.RDB.Incr(ctx, c.triesKey(email)).Result()
	if err != nil {
		return false, err
	}
	c.RDB.Expire(ctx, c.triesKey(email), 10*time.Minute)
	if maxTries > 0 && int(n) >= maxTries {
		if err := c.RDB.Del(ctx, c.codeKey(email)).Err(); err != nil {
			return false, err
		}
	}
	return false, nil
}

func (c *Client) incrDaily(ctx context.Context, email string) (int64, error) {
	n, err := c.RDB.Incr(ctx, c.dayKey(email)).Result()
	if err != nil {
		return 0, err
	}
	// 首次写入才设 TTL，否则每次发送都会把窗口往后推。
	if n == 1 {
		c.RDB.Expire(ctx, c.dayKey(email), 24*time.Hour)
	}
	return n, nil
}

// DailyRemaining 给出日配额窗口还剩多少秒，429 要靠它写 Retry-After，
// 否则前端只能盲猜「明天再来」是几点。
func (c *Client) DailyRemaining(ctx context.Context, email string) int {
	d, err := c.RDB.TTL(ctx, c.dayKey(email)).Result()
	if err != nil || d < 0 {
		return 24 * 3600
	}
	return int(d.Seconds())
}

func (c *Client) AllowSend(ctx context.Context, email string, dailyLimit int) (bool, error) {
	if dailyLimit <= 0 {
		return true, nil
	}
	n, err := c.incrDaily(ctx, email)
	if err != nil {
		return false, err
	}
	return n <= int64(dailyLimit), nil
}

// ForgetCode 用于投递失败回滚：锁已立起但用户没收到码时，必须允许立刻重试。
func (c *Client) ForgetCode(ctx context.Context, email string) {
	c.RDB.Del(ctx, c.codeKey(email), c.lockKey(email), c.triesKey(email))
}

func (c *Client) RememberJSON(ctx context.Context, key string, val any, ttl time.Duration) error {
	raw, err := json.Marshal(val)
	if err != nil {
		return err
	}
	return c.RDB.Set(ctx, key, raw, ttl).Err()
}

func (c *Client) LookupJSON(ctx context.Context, key string, dst any) error {
	raw, err := c.RDB.Get(ctx, key).Bytes()
	if errors.Is(err, redis.Nil) {
		return ErrMiss
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, dst)
}

// RateLimit 是固定窗口计数，够挡住误用；要做精细限流应换令牌桶。
func (c *Client) RateLimit(ctx context.Context, key string, limit int, window time.Duration) (bool, error) {
	n, err := c.RDB.Incr(ctx, key).Result()
	if err != nil {
		return false, err
	}
	if n == 1 {
		c.RDB.Expire(ctx, key, window)
	}
	return n <= int64(limit), nil
}
