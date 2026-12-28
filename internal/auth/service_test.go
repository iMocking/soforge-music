package auth

import (
	"context"
	"encoding/base64"
	"errors"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/alicebob/miniredis/v2"
	"github.com/soforge/soforge-music/internal/cache"
	"github.com/soforge/soforge-music/internal/config"
	"github.com/soforge/soforge-music/internal/store"
)

type fakeMailer struct {
	sent     []string
	htmls    []string
	failWith error
}

func (f *fakeMailer) Send(ctx context.Context, to, subject, html string) error {
	f.sent = append(f.sent, to+"|"+subject)
	f.htmls = append(f.htmls, html)
	return f.failWith
}

type brokenMailer struct{}

func (brokenMailer) Send(ctx context.Context, to, subject, html string) error {
	return errors.New("smtp 550 relay denied")
}

// 这里刻意不用 cgo 版 sqlite：本机没有 C 工具链，纯 Go 驱动才能让 go test 开箱可跑。
func newStores(t *testing.T) (*store.Store, *cache.Client, *miniredis.Miniredis) {
	t.Helper()
	gdb, err := gorm.Open(sqlite.Open("file::memory:?cache=shared"), &gorm.Config{
		Logger:  logger.Default.LogMode(logger.Silent),
		NowFunc: func() time.Time { return time.Now().UTC() },
	})
	if err != nil {
		t.Fatalf("sqlite: %v", err)
	}
	st := &store.Store{DB: gdb}
	if err := st.Migrate(); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	mr := miniredis.RunT(t)
	port, err := strconv.Atoi(mr.Port())
	if err != nil {
		t.Fatalf("miniredis port: %v", err)
	}
	rdb, err := cache.Open(context.Background(), config.Redis{Host: mr.Host(), Port: port})
	if err != nil {
		t.Fatalf("redis: %v", err)
	}
	t.Cleanup(func() { _ = rdb.Close() })
	return st, rdb, mr
}

func testConfig() *config.Config {
	return &config.Config{
		App:      config.App{Name: "Soforge Music", Website: "https://soforge.test"},
		Security: config.Security{JWTSecret: "unit-test-secret", TokenExpiration: 3600},
		Auth:     config.Auth{CodeLength: 6, CodeTTLSeconds: 300, ResendLockSeconds: 60, MaxVerifyAttempt: 5, DailySendLimit: 3},
	}
}

func newSvc(t *testing.T) (*Service, *fakeMailer, *store.Store, *miniredis.Miniredis) {
	t.Helper()
	st, rdb, mr := newStores(t)
	mailer := &fakeMailer{}
	cfg := testConfig()
	tokens := NewTokens(cfg.Security, cfg.App.Website)
	return NewService(st, rdb, mailer, tokens, cfg, slog.New(slog.DiscardHandler)), mailer, st, mr
}

var codeInHTML = regexp.MustCompile(`font-weight:700">(\d{4,8})<`)

func lastCode(t *testing.T, m *fakeMailer) string {
	t.Helper()
	if len(m.htmls) == 0 {
		t.Fatal("mailer 没收到任何邮件")
	}
	matches := codeInHTML.FindStringSubmatch(m.htmls[len(m.htmls)-1])
	if matches == nil {
		t.Fatalf("正文找不到验证码标记:\n%s", m.htmls[len(m.htmls)-1])
	}
	return matches[1]
}

func TestNormalizeEmail(t *testing.T) {
	cases := []struct{ in, want string }{
		{"  User@Example.COM ", "user@example.com"},
		{"a.b+c@x.io", "a.b+c@x.io"},
	}
	for _, tc := range cases {
		got, err := NormalizeEmail(tc.in)
		if err != nil {
			t.Errorf("NormalizeEmail(%q): %v", tc.in, err)
			continue
		}
		if got != tc.want {
			t.Errorf("NormalizeEmail(%q) = %q, 期望 %q", tc.in, got, tc.want)
		}
	}
	for _, bad := range []string{"", "   ", "no-at-sign", "@x.com", "a@@b.com", "a b@x.com"} {
		if _, err := NormalizeEmail(bad); !errors.Is(err, ErrInvalidEmail) {
			t.Errorf("NormalizeEmail(%q) 应判非法，got %v", bad, err)
		}
	}
}

func TestSendEmailCodeStoresAndLocks(t *testing.T) {
	svc, mailer, _, mr := newSvc(t)
	ctx := context.Background()
	secs, err := svc.SendEmailCode(ctx, "Fan@Example.com")
	if err != nil {
		t.Fatalf("SendEmailCode: %v", err)
	}
	// 返回的是秒数（给前端倒计时用），必须与 CodeTTLSeconds=300 对齐。
	if secs != 300 {
		t.Errorf("seconds = %d, 期望 300", secs)
	}
	if len(mailer.sent) != 1 {
		t.Fatalf("mailer 调用次数 = %d", len(mailer.sent))
	}
	if !strings.HasPrefix(mailer.sent[0], "fan@example.com|") {
		t.Errorf("收件人 = %q, 期望归一化后的地址", mailer.sent[0])
	}
	if !strings.Contains(mailer.htmls[0], "Soforge Music") {
		t.Error("邮件正文应带应用名")
	}
	// 重发锁必须立刻立起，否则一个按钮就能刷爆对方邮箱。
	locked, err := svc.codes.SendLocked(ctx, "fan@example.com")
	if err != nil {
		t.Fatalf("SendLocked: %v", err)
	}
	if !locked {
		t.Error("发码后应处于重发锁内")
	}
	// 被锁住时也要告诉调用方等多久（ResendLockSeconds=60），否则前端只能盲重试。
	if secs, err := svc.SendEmailCode(ctx, "FAN@example.com "); !errors.Is(err, ErrResendLocked) || secs != 60 {
		t.Errorf("锁内重发 = %d/%v, 期望 ErrResendLocked 与 60 秒", secs, err)
	}
	if !mr.Exists("emailcode:fan@example.com") {
		t.Error("Redis 里没有验证码键")
	}
	// 锁要有 TTL，不能永久卡死用户。
	if ttl := mr.TTL("emailcode:lock:fan@example.com"); ttl <= 0 {
		t.Errorf("重发锁没有过期时间 (ttl=%s)", ttl)
	}
	if code := lastCode(t, mailer); len(code) != 6 {
		t.Errorf("验证码长度 = %d", len(code))
	}
}

func TestSendEmailCodeFailureRollsBack(t *testing.T) {
	st, rdb, mr := newStores(t)
	svc := NewService(st, rdb, brokenMailer{}, NewTokens(testConfig().Security, "x"), testConfig(), slog.New(slog.DiscardHandler))
	ctx := context.Background()
	if _, err := svc.SendEmailCode(ctx, "a@b.co"); err == nil {
		t.Fatal("投递失败要报错")
	} else if !strings.Contains(err.Error(), "relay denied") {
		t.Errorf("错误应保留上游原因: %v", err)
	}
	// 投递失败后不能留下一把「已发送」的锁，否则用户要白等 60 秒才能重试。
	if locked, _ := svc.codes.SendLocked(ctx, "a@b.co"); locked {
		t.Error("SMTP 投递失败后不应保留重发锁")
	}
	if mr.Exists("emailcode:a@b.co") {
		t.Error("投递失败后不应留下验证码")
	}
}

// 没有引导名单，第一个用户永远是 listener，而改角色要 admin —— 后台谁也进不去。
func TestBootstrapAdminEmailsPromoteAtLogin(t *testing.T) {
	st, rdb, _ := newStores(t)
	mailer := &fakeMailer{}
	cfg := testConfig()
	cfg.Auth.AdminEmails = []string{"Ops@Example.COM", " root@x.test "}
	svc := NewService(st, rdb, mailer, NewTokens(cfg.Security, cfg.App.Website), cfg, slog.New(slog.DiscardHandler))
	ctx := context.Background()

	if _, err := svc.SendEmailCode(ctx, "ops@example.com"); err != nil {
		t.Fatalf("SendEmailCode: %v", err)
	}
	user, token, _, err := svc.Login(ctx, "OPS@example.com ", lastCode(t, mailer))
	if err != nil {
		t.Fatalf("Login: %v", err)
	}
	if user.Role != store.RoleAdmin {
		t.Errorf("role = %q, 期望引导名单授予 admin", user.Role)
	}
	// 提权必须发生在签票之前，否则这张票仍是 listener，前端拿着它也进不了后台。
	claims, err := svc.tokens.Parse(token)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if claims.Role != store.RoleAdmin {
		t.Errorf("claims.role = %q, 期望 admin", claims.Role)
	}
	// 库里也要落，否则重启后按库内角色签票又退回 listener。
	stored, err := st.FindUserByEmail(ctx, "ops@example.com")
	if err != nil {
		t.Fatalf("FindUserByEmail: %v", err)
	}
	if stored.Role != store.RoleAdmin {
		t.Errorf("库内 role = %q, 期望 admin", stored.Role)
	}
	// 名单外的人不受影响。
	if _, err := svc.SendEmailCode(ctx, "plain@x.test"); err != nil {
		t.Fatalf("SendEmailCode: %v", err)
	}
	plain, _, _, err := svc.Login(ctx, "plain@x.test", lastCode(t, mailer))
	if err != nil {
		t.Fatalf("Login: %v", err)
	}
	if plain.Role != store.RoleListener {
		t.Errorf("非引导邮箱 role = %q", plain.Role)
	}
	if !cfg.Auth.IsAdminEmail("ROOT@x.test") {
		t.Error("名单比对没做大小写/空白归一")
	}
	if cfg.Auth.IsAdminEmail("") {
		t.Error("空邮箱不该命中名单")
	}
}

func TestLoginIssuesTokenAndCreatesUser(t *testing.T) {
	svc, mailer, st, _ := newSvc(t)
	ctx := context.Background()
	if _, err := svc.SendEmailCode(ctx, "new@user.test"); err != nil {
		t.Fatalf("SendEmailCode: %v", err)
	}
	code := lastCode(t, mailer)
	user, token, exp, err := svc.Login(ctx, "NEW@user.test", code)
	if err != nil {
		t.Fatalf("Login: %v", err)
	}
	if user.Email != "new@user.test" {
		t.Errorf("email = %q", user.Email)
	}
	// 首次登录自动注册，角色必须是最低权限那一档。
	if user.Role != store.RoleListener {
		t.Errorf("role = %q, 期望默认 listener", user.Role)
	}
	if !user.EmailVerified {
		t.Error("邮箱验证码通过即视为已验证")
	}
	if !exp.After(time.Now()) {
		t.Error("过期时间应在未来")
	}
	claims, err := svc.tokens.Parse(token)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if claims.UserID != user.ID || claims.Email != user.Email || claims.Role != user.Role {
		t.Errorf("claims 与用户不一致: %+v", claims)
	}
	again, err := st.FindUserByEmail(ctx, "new@user.test")
	if err != nil {
		t.Fatalf("FindUserByEmail: %v", err)
	}
	if again.ID != user.ID {
		t.Errorf("重复登录应复用同一行, got %d vs %d", again.ID, user.ID)
	}
}

// 验证码是一次性的：猜中之后再用同一串必须失败。
func TestCodeIsOneShot(t *testing.T) {
	svc, mailer, _, _ := newSvc(t)
	ctx := context.Background()
	if _, err := svc.SendEmailCode(ctx, "once@x.test"); err != nil {
		t.Fatalf("send: %v", err)
	}
	code := lastCode(t, mailer)
	if _, _, _, err := svc.Login(ctx, "once@x.test", code); err != nil {
		t.Fatalf("第一次登录应成功: %v", err)
	}
	if _, _, _, err := svc.Login(ctx, "once@x.test", code); !errors.Is(err, ErrBadCode) {
		t.Errorf("重复使用应报 ErrBadCode, got %v", err)
	}
}

func TestWrongCodeAttemptsAreCountedAndCodeBurned(t *testing.T) {
	svc, mailer, _, mr := newSvc(t)
	ctx := context.Background()
	if _, err := svc.SendEmailCode(ctx, "try@x.test"); err != nil {
		t.Fatalf("send: %v", err)
	}
	code := lastCode(t, mailer)
	bad := strings.Repeat("0", len(code))
	if bad == code {
		bad = strings.Repeat("1", len(code))
	}
	for i := 0; i < testConfig().Auth.MaxVerifyAttempt; i++ {
		if _, _, _, err := svc.Login(ctx, "try@x.test", bad); !errors.Is(err, ErrBadCode) {
			t.Fatalf("第 %d 次错误码应报 ErrBadCode, got %v", i+1, err)
		}
	}
	// 超过尝试上限后连正确码也必须失效，否则就成了无限撞库。
	if mr.Exists("emailcode:try@x.test") {
		t.Error("超过尝试次数后应作废验证码")
	}
	if _, _, _, err := svc.Login(ctx, "try@x.test", code); !errors.Is(err, ErrBadCode) {
		t.Errorf("作废后正确码也该被拒, got %v", err)
	}
}

func TestDailySendLimit(t *testing.T) {
	svc, _, _, _ := newSvc(t)
	ctx := context.Background()
	limit := testConfig().Auth.DailySendLimit
	for i := 0; i < limit; i++ {
		// 每次清掉重发锁，只压日配额这一条路径。
		svc.codes.ForgetCode(ctx, "quota@x.test")
		if _, err := svc.SendEmailCode(ctx, "quota@x.test"); err != nil {
			t.Fatalf("第 %d 次发送应成功: %v", i+1, err)
		}
	}
	svc.codes.ForgetCode(ctx, "quota@x.test")
	secs, err := svc.SendEmailCode(ctx, "quota@x.test")
	if !errors.Is(err, ErrDailyLimit) {
		t.Errorf("超出日配额应报 ErrDailyLimit, got %v", err)
	}
	// 拒绝时给的是日配额窗口剩余，前端才能显示「明天 X 点后再试」。
	if secs <= 0 || secs > 86400 {
		t.Errorf("daily remaining = %d, 期望落在 (0, 86400]", secs)
	}
}

func TestLoginRejectsBadEmailAndEmptyCode(t *testing.T) {
	svc, _, _, _ := newSvc(t)
	ctx := context.Background()
	if _, _, _, err := svc.Login(ctx, "not-an-email", "123456"); !errors.Is(err, ErrInvalidEmail) {
		t.Errorf("got %v, 期望 ErrInvalidEmail", err)
	}
	if _, _, _, err := svc.Login(ctx, "a@b.co", "  "); !errors.Is(err, ErrBadCode) {
		t.Errorf("空码应报 ErrBadCode, got %v", err)
	}
}

// 没有数据库时绝不能签发「只有 token 没有身份」的登录结果。
func TestLoginWithoutUserStore(t *testing.T) {
	_, rdb, _ := newStores(t)
	mailer := &fakeMailer{}
	svc := NewService(nil, rdb, mailer, NewTokens(testConfig().Security, "x"), testConfig(), slog.New(slog.DiscardHandler))
	ctx := context.Background()
	// 发码本身不需要库，但登录必须明确拒绝。
	if _, err := svc.SendEmailCode(ctx, "a@b.co"); err != nil {
		t.Fatalf("发码不该依赖数据库: %v", err)
	}
	if _, _, _, err := svc.Login(ctx, "a@b.co", lastCode(t, mailer)); !errors.Is(err, ErrNoUserStore) {
		t.Errorf("无库时登录应报 ErrNoUserStore, got %v", err)
	}
}

func TestTokenTamperAndWrongSecret(t *testing.T) {
	svc, mailer, _, _ := newSvc(t)
	ctx := context.Background()
	if _, err := svc.SendEmailCode(ctx, "sig@x.test"); err != nil {
		t.Fatalf("send: %v", err)
	}
	_, token, _, err := svc.Login(ctx, "sig@x.test", lastCode(t, mailer))
	if err != nil {
		t.Fatalf("login: %v", err)
	}
	// 换一套密钥必须拒掉旧 token。
	other := NewTokens(config.Security{JWTSecret: "different-secret", TokenExpiration: 60}, "x")
	if _, err := other.Parse(token); !errors.Is(err, ErrBadToken) {
		t.Errorf("不同密钥应拒签, got %v", err)
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("token 形制异常: %q", token)
	}
	if _, err := svc.tokens.Parse(parts[0] + "." + parts[1] + "x." + parts[2]); !errors.Is(err, ErrBadToken) {
		t.Errorf("篡改 payload 应被拒, got %v", err)
	}
	// 把 alg 换成 none 的经典绕法要拒（依赖 WithValidMethods）。
	noneHeader := strings.Replace(parts[0], parts[0], noneAlg(t, parts[0]), 1)
	if _, err := svc.tokens.Parse(noneHeader + "." + parts[1] + "."); !errors.Is(err, ErrBadToken) {
		t.Errorf("alg=none 应被拒, got %v", err)
	}
	if _, err := svc.tokens.Parse("garbage"); !errors.Is(err, ErrBadToken) {
		t.Errorf("畸形 token 应被拒, got %v", err)
	}
}

// noneAlg 把 JWT 头里的 HS256 换成 none，保留其余字段以免被长度校验先挡掉。
func noneAlg(t *testing.T, header string) string {
	t.Helper()
	raw, err := base64.RawURLEncoding.DecodeString(header)
	if err != nil {
		t.Fatalf("decode header: %v", err)
	}
	swapped := strings.Replace(string(raw), `"HS256"`, `"none"`, 1)
	if swapped == string(raw) {
		t.Fatalf("头里找不到 HS256: %s", raw)
	}
	return base64.RawURLEncoding.EncodeToString([]byte(swapped))
}

// NewTokens 把非正的有效期钳到 1 小时（配置手滑不该造出永久票），
// 所以「已过期」这一态只能直接构造 TokenService 才走得进去。
func TestExpiredTokenRejected(t *testing.T) {
	secret := "unit-test-secret"
	u := &store.User{ID: 7, Email: "exp@x.test", Role: store.RoleListener}

	live := NewTokens(config.Security{JWTSecret: secret, TokenExpiration: 60}, "x")
	tok, expAt, err := live.Issue(u)
	if err != nil {
		t.Fatalf("issue: %v", err)
	}
	if !expAt.After(time.Now()) {
		t.Fatalf("对照臂自身已过期，后面的拒绝证明不了任何事")
	}
	if _, err := live.Parse(tok); err != nil {
		t.Fatalf("未过期 token 应被接受: %v", err)
	}

	dead := &TokenService{secret: []byte(secret), ttl: -30 * time.Second, issuer: "x"}
	expired, exp, err := dead.Issue(u)
	if err != nil {
		t.Fatalf("issue expired: %v", err)
	}
	if exp.After(time.Now()) {
		t.Errorf("exp = %s, 期望已过期", exp.Format(time.RFC3339))
	}
	if _, err := dead.Parse(expired); !errors.Is(err, ErrBadToken) {
		t.Errorf("过期 token 应被拒, got %v", err)
	}
	// 换一张还在有效期内的校验器也一样要拒，否则说明只看了签名没看 exp。
	if _, err := live.Parse(expired); !errors.Is(err, ErrBadToken) {
		t.Errorf("活体验证器接受了过期票, got %v", err)
	}
}

func TestTokenExpirationClamped(t *testing.T) {
	for _, in := range []int{0, -30} {
		if got := NewTokens(config.Security{JWTSecret: "s", TokenExpiration: in}, "x").ttl; got != time.Hour {
			t.Errorf("TokenExpiration=%d 应钳到 1h, got %s", in, got)
		}
	}
	if got := NewTokens(config.Security{JWTSecret: "s", TokenExpiration: 120}, "x").ttl; got != 2*time.Minute {
		t.Errorf("ttl = %s, 期望按配置的 120 秒", got)
	}
}

func TestCodeLengthFollowsConfig(t *testing.T) {
	st, rdb, _ := newStores(t)
	mailer := &fakeMailer{}
	cfg := testConfig()
	cfg.Auth.CodeLength = 8
	svc := NewService(st, rdb, mailer, NewTokens(cfg.Security, "x"), cfg, slog.New(slog.DiscardHandler))
	if _, err := svc.SendEmailCode(context.Background(), "len@x.test"); err != nil {
		t.Fatalf("send: %v", err)
	}
	code := lastCode(t, mailer)
	if len(code) != 8 {
		t.Errorf("code = %q, 期望按配置出 8 位", code)
	}
	// 纯数字：撞库空间只有 10^8，至少要保证不是字母混排导致前端输入框拒收。
	if _, err := strconv.Atoi(code); err != nil {
		t.Errorf("验证码应是纯数字: %q", code)
	}
}
