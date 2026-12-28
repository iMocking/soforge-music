package cache

import (
	"context"
	"errors"
	"strconv"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/soforge/soforge-music/internal/config"
)

func newClient(t *testing.T) (*Client, *miniredis.Miniredis) {
	t.Helper()
	mr := miniredis.RunT(t)
	port, err := strconv.Atoi(mr.Port())
	if err != nil {
		t.Fatalf("miniredis port: %v", err)
	}
	c, err := Open(context.Background(), config.Redis{Host: mr.Host(), Port: port})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c, mr
}

func TestOpenFailsOnUnreachableRedis(t *testing.T) {
	// 端口 1 不可能有人监听：连不上要在装配期报错，不能让上层以为缓存可用。
	if _, err := Open(context.Background(), config.Redis{Host: "127.0.0.1", Port: 1}); err == nil {
		t.Fatal("不可达的 Redis 应报错")
	}
}

func TestPutCodeSeparatesCodeTTLFromResendLock(t *testing.T) {
	c, mr := newClient(t)
	ctx := context.Background()
	if err := c.PutCode(ctx, "fan@x.test", "123456", 5*time.Minute, 60*time.Second); err != nil {
		t.Fatalf("PutCode: %v", err)
	}
	if got := mr.TTL("emailcode:fan@x.test"); got != 5*time.Minute {
		t.Errorf("验证码 TTL = %s", got)
	}
	// 重发锁必须比验证码短，否则用户输错一次就得等码过期才能重发。
	if got := mr.TTL("emailcode:lock:fan@x.test"); got != 60*time.Second {
		t.Errorf("重发锁 TTL = %s", got)
	}
	if got, _ := mr.Get("emailcode:fan@x.test"); got != "123456" {
		t.Errorf("存码 = %q", got)
	}
	// 尝试次数要跟着同一个窗口走，否则上一轮的失败会累到这一轮。
	if got, _ := mr.Get("emailcode:tries:fan@x.test"); got != "0" {
		t.Errorf("tries = %q, 期望重置为 0", got)
	}
	// 键按原样拼：缓存层不做邮箱归一，所以调用方必须先 NormalizeEmail，
	// 否则大小写不同的同一地址会各拿一份配额（auth.Service 已保证这点）。
	locked, err := c.SendLocked(ctx, "fan@x.test")
	if err != nil || !locked {
		t.Errorf("SendLocked = %v/%v", locked, err)
	}
	if got, _ := c.SendLocked(ctx, "FAN@x.test"); got {
		t.Error("大小写不同竟共用了同一把锁")
	}
	if got, _ := c.SendLocked(ctx, "other@x.test"); got {
		t.Error("别的邮箱不该被这把锁挡住")
	}
}

func TestConsumeCodeIsOneShot(t *testing.T) {
	c, mr := newClient(t)
	ctx := context.Background()
	if err := c.PutCode(ctx, "once@x.test", "654321", time.Minute, 30*time.Second); err != nil {
		t.Fatalf("PutCode: %v", err)
	}
	if ok, err := c.ConsumeCode(ctx, "once@x.test", "654321", 5); err != nil || !ok {
		t.Fatalf("正确码应通过, got %v/%v", ok, err)
	}
	// 用后即焚：同一串码不能第二次通过。
	if ok, err := c.ConsumeCode(ctx, "once@x.test", "654321", 5); err != nil || ok {
		t.Errorf("重放应失败, got %v/%v", ok, err)
	}
	if mr.Exists("emailcode:once@x.test") || mr.Exists("emailcode:tries:once@x.test") {
		t.Error("验证通过后应清掉码与尝试计数")
	}
	// 锁不在清除范围内：否则一次登录就能立刻再刷一封邮件。
	if !mr.Exists("emailcode:lock:once@x.test") {
		t.Error("重发锁应保留")
	}
}

func TestConsumeCodeBurnsAfterMaxTries(t *testing.T) {
	c, mr := newClient(t)
	ctx := context.Background()
	const maxTries = 3
	if err := c.PutCode(ctx, "brute@x.test", "999999", 5*time.Minute, time.Second); err != nil {
		t.Fatalf("PutCode: %v", err)
	}
	for i := 1; i < maxTries; i++ {
		if ok, err := c.ConsumeCode(ctx, "brute@x.test", "000000", maxTries); err != nil || ok {
			t.Fatalf("第 %d 次错误码应返回未通过: %v/%v", i, ok, err)
		}
		if !mr.Exists("emailcode:brute@x.test") {
			t.Fatalf("第 %d 次失败后码还在, 期望到上限才作废", i)
		}
	}
	if ok, err := c.ConsumeCode(ctx, "brute@x.test", "000000", maxTries); err != nil || ok {
		t.Fatalf("第 %d 次仍应未通过: %v/%v", maxTries, ok, err)
	}
	// 到上限后连正确码也不再生效，这才堵住无限撞库。
	if mr.Exists("emailcode:brute@x.test") {
		t.Fatal("达到尝试上限后应作废验证码")
	}
	if ok, _ := c.ConsumeCode(ctx, "brute@x.test", "999999", maxTries); ok {
		t.Error("作废后正确码不该再通过")
	}
	// maxTries<=0 表示不限制尝试次数，此时不能误删。
	if err := c.PutCode(ctx, "nofb@x.test", "111111", 5*time.Minute, time.Second); err != nil {
		t.Fatalf("PutCode: %v", err)
	}
	for i := 0; i < 5; i++ {
		_, _ = c.ConsumeCode(ctx, "nofb@x.test", "000000", 0)
	}
	if !mr.Exists("emailcode:nofb@x.test") {
		t.Error("maxTries=0 时不该作废验证码")
	}
}

func TestForgetCodeRollsBackLockToo(t *testing.T) {
	c, mr := newClient(t)
	ctx := context.Background()
	if err := c.PutCode(ctx, "rb@x.test", "1", time.Minute, 2*time.Minute); err != nil {
		t.Fatalf("PutCode: %v", err)
	}
	// SMTP 投递失败后必须能立刻重试，所以锁也要一起撤。
	c.ForgetCode(ctx, "rb@x.test")
	for _, k := range []string{"emailcode:rb@x.test", "emailcode:lock:rb@x.test"} {
		if mr.Exists(k) {
			t.Errorf("ForgetCode 后 %s 仍在", k)
		}
	}
	if locked, _ := c.SendLocked(ctx, "rb@x.test"); locked {
		t.Error("回滚后仍处锁内")
	}
}

func TestDailyWindow(t *testing.T) {
	c, mr := newClient(t)
	ctx := context.Background()
	for i := int64(1); i <= 3; i++ {
		allowed, err := c.AllowSend(ctx, "day@x.test", 3)
		if err != nil || !allowed {
			t.Fatalf("第 %d 次应放行: %v/%v", i, allowed, err)
		}
		// 首次写入设 24h，后续不得把窗口往后推。
		if got := mr.TTL("emailcode:day:day@x.test"); got > 24*time.Hour || got < 23*time.Hour {
			t.Fatalf("日窗口被推后了: %s", got)
		}
	}
	if allowed, _ := c.AllowSend(ctx, "day@x.test", 3); allowed {
		t.Error("超出日配额仍放行")
	}
	if left := c.DailyRemaining(ctx, "day@x.test"); left <= 0 || left > 86400 {
		t.Errorf("DailyRemaining = %d", left)
	}
	// 窗口翻篇后配额要回来。
	mr.FastForward(24*time.Hour + time.Second)
	if allowed, _ := c.AllowSend(ctx, "day@x.test", 3); !allowed {
		t.Error("日窗口结束后应重新放行")
	}
	// 未设配额（<=0）时一律放行，且不该留下计数键。
	if allowed, _ := c.AllowSend(ctx, "off@x.test", 0); !allowed {
		t.Error("dailyLimit<=0 应直接放行")
	}
	if mr.Exists("emailcode:day:off@x.test") {
		t.Error("关掉日配额后仍在计数")
	}
	// 没发过码的邮箱问剩余时长，应给出保守值而不是 0（0 会让前端显示「现在就能重试」）。
	if left := c.DailyRemaining(ctx, "never@x.test"); left != 24*3600 {
		t.Errorf("未命中时的 DailyRemaining = %d, 期望 86400", left)
	}
}

func TestRateLimitFixedWindow(t *testing.T) {
	c, mr := newClient(t)
	ctx := context.Background()
	const limit = 2
	for i := 0; i < limit; i++ {
		if ok, err := c.RateLimit(ctx, "rl:search:1.2.3.4", limit, time.Minute); err != nil || !ok {
			t.Fatalf("第 %d 次应放行: %v/%v", i+1, ok, err)
		}
	}
	if ok, err := c.RateLimit(ctx, "rl:search:1.2.3.4", limit, time.Minute); err != nil || ok {
		t.Errorf("超出窗口应拒绝: %v/%v", ok, err)
	}
	// 不同键互不影响，否则一个接口被刷会拖垮全站。
	if ok, _ := c.RateLimit(ctx, "rl:stream:1.2.3.4", limit, time.Minute); !ok {
		t.Error("别的限流桶被误伤")
	}
	mr.FastForward(time.Minute + time.Second)
	if ok, _ := c.RateLimit(ctx, "rl:search:1.2.3.4", limit, time.Minute); !ok {
		t.Error("窗口结束后应恢复")
	}
}

func TestRememberLookupJSON(t *testing.T) {
	c, mr := newClient(t)
	ctx := context.Background()
	type payload struct {
		Query  string `json:"query"`
		Tracks []int  `json:"tracks"`
	}
	if err := c.RememberJSON(ctx, "music:search:neon:10", payload{Query: "neon", Tracks: []int{1, 2}}, time.Minute); err != nil {
		t.Fatalf("RememberJSON: %v", err)
	}
	var got payload
	if err := c.LookupJSON(ctx, "music:search:neon:10", &got); err != nil {
		t.Fatalf("LookupJSON: %v", err)
	}
	if got.Query != "neon" || len(got.Tracks) != 2 {
		t.Errorf("回读 = %+v", got)
	}
	if got := mr.TTL("music:search:neon:10"); got <= 0 || got > time.Minute {
		t.Errorf("缓存 TTL = %s, 期望落在 (0, 60s]", got)
	}
	var miss payload
	if err := c.LookupJSON(ctx, "music:search:nope:1", &miss); !errors.Is(err, ErrMiss) {
		t.Errorf("未命中应报 ErrMiss, got %v", err)
	}
	// 脏值不能 panic，要能报错让调用方回源。
	mr.Set("music:search:dirty", "{not json")
	if err := c.LookupJSON(ctx, "music:search:dirty", &miss); err == nil {
		t.Error("畸形 JSON 应报错")
	}
}
