package auth

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/mail"
	"strings"
	"time"

	"github.com/soforge/soforge-music/internal/cache"
	"github.com/soforge/soforge-music/internal/config"
	"github.com/soforge/soforge-music/internal/store"
)

type Service struct {
	users  *store.Store
	codes  *cache.Client
	mailer Mailer
	tokens *TokenService
	cfg    config.Auth
	app    string
	log    *slog.Logger
}

func NewService(users *store.Store, codes *cache.Client, mailer Mailer, tokens *TokenService, cfg *config.Config, log *slog.Logger) *Service {
	return &Service{
		users: users, codes: codes, mailer: mailer, tokens: tokens,
		cfg: cfg.Auth, app: cfg.App.Name, log: log,
	}
}

var (
	ErrInvalidEmail = errors.New("邮箱格式不正确")
	ErrResendLocked = errors.New("验证码发送过于频繁，请稍后再试")
	ErrDailyLimit   = errors.New("今日发送次数已用尽")
	ErrBadCode      = errors.New("验证码不正确或已过期")
	ErrNoUserStore  = errors.New("未连接数据库，无法完成登录")
)

func NormalizeEmail(raw string) (string, error) {
	e := strings.ToLower(strings.TrimSpace(raw))
	if e == "" {
		return "", ErrInvalidEmail
	}
	if _, err := mail.ParseAddress(e); err != nil {
		return "", ErrInvalidEmail
	}
	return e, nil
}

func (a *Service) ttl() (code, lock time.Duration) {
	code = time.Duration(a.cfg.CodeTTLSeconds) * time.Second
	if code <= 0 {
		code = 5 * time.Minute
	}
	lock = time.Duration(a.cfg.ResendLockSeconds) * time.Second
	if lock <= 0 {
		lock = time.Minute
	}
	return code, lock
}

func randomCode(length int) (string, error) {
	if length <= 0 {
		length = 6
	}
	out := make([]byte, length)
	for i := range out {
		n, err := rand.Int(rand.Reader, big.NewInt(10))
		if err != nil {
			return "", fmt.Errorf("rand: %w", err)
		}
		out[i] = byte('0' + n.Int64())
	}
	return string(out), nil
}

// SendEmailCode 只负责「发」，登录时才校验。返回值一律是秒数，直接对接倒计时：
// 成功时是验证码有效期，ErrResendLocked 时是还要等多久能重发，ErrDailyLimit 时是日配额窗口剩余。
func (a *Service) SendEmailCode(ctx context.Context, raw string) (int, error) {
	email, err := NormalizeEmail(raw)
	if err != nil {
		return 0, err
	}
	ttl, lock := a.ttl()
	locked, err := a.codes.SendLocked(ctx, email)
	if err != nil {
		return 0, fmt.Errorf("读取重发锁: %w", err)
	}
	if locked {
		return int(lock.Seconds()), ErrResendLocked
	}
	allowed, err := a.codes.AllowSend(ctx, email, a.cfg.DailySendLimit)
	if err != nil {
		return 0, fmt.Errorf("读取当日配额: %w", err)
	}
	if !allowed {
		return a.codes.DailyRemaining(ctx, email), ErrDailyLimit
	}
	code, err := randomCode(a.cfg.CodeLength)
	if err != nil {
		return 0, err
	}
	if err := a.codes.PutCode(ctx, email, code, ttl, lock); err != nil {
		return 0, fmt.Errorf("写入验证码: %w", err)
	}
	html, err := RenderCodeEmail(a.app, code, int(ttl.Minutes()))
	if err != nil {
		return 0, err
	}
	if err := a.mailer.Send(ctx, email, fmt.Sprintf("%s 登录验证码 %s", a.app, code), html); err != nil {
		// 投递失败就把码撤掉，否则锁已立起而用户永远收不到。
		a.codes.ForgetCode(ctx, email)
		return 0, fmt.Errorf("发送邮件: %w", err)
	}
	a.log.Info("验证码已发送", "email", email, "ttl", ttl.String())
	return int(ttl.Seconds()), nil
}

func (a *Service) Login(ctx context.Context, raw, code string) (*store.User, string, time.Time, error) {
	email, err := NormalizeEmail(raw)
	if err != nil {
		return nil, "", time.Time{}, err
	}
	if a.users == nil {
		return nil, "", time.Time{}, ErrNoUserStore
	}
	code = strings.TrimSpace(code)
	if code == "" {
		return nil, "", time.Time{}, ErrBadCode
	}
	ok, err := a.codes.ConsumeCode(ctx, email, code, a.cfg.MaxVerifyAttempt)
	if err != nil {
		return nil, "", time.Time{}, fmt.Errorf("校验验证码: %w", err)
	}
	if !ok {
		return nil, "", time.Time{}, ErrBadCode
	}
	u, err := a.users.TouchUser(ctx, email)
	if err != nil {
		return nil, "", time.Time{}, fmt.Errorf("写入用户: %w", err)
	}
	// 引导管理员在签 token 之前落库，否则这张票还是 listener 角色，进不了后台。
	if a.cfg.IsAdminEmail(email) && u.Role != store.RoleAdmin {
		if err := a.users.SetUserRole(ctx, u.ID, store.RoleAdmin); err != nil {
			// 提权失败不推翻登录：用户至少能用到 listener 的能力，运维按日志来补。
			a.log.Warn("引导名单提权失败", "email", email, "userID", u.ID, "err", err)
		} else {
			u.Role = store.RoleAdmin
			a.log.Info("按 auth.admin_emails 授予管理员", "email", email, "userID", u.ID)
		}
	}
	token, exp, err := a.tokens.Issue(u)
	if err != nil {
		return nil, "", time.Time{}, err
	}
	a.log.Info("登录成功", "email", email, "role", u.Role)
	return u, token, exp, nil
}
