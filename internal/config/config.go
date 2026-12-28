package config

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
)

// 与 apps/web/vite.config.ts 保持同一优先级：config.local.yaml 覆盖 config.yaml。
// 顺序即「后者覆盖前者」，所以 local 必须排在最后。
var files = []string{"config.yaml", "config.local.yaml"}

type Config struct {
	App      App      `yaml:"app"`
	SMTP     SMTP     `yaml:"smtp"`
	Security Security `yaml:"security"`
	Database Database `yaml:"database"`
	Redis    Redis    `yaml:"redis"`
	Logging  Logging  `yaml:"logging"`
	Storage  Storage  `yaml:"storage"`
	Music    Music    `yaml:"music"`
	Auth     Auth     `yaml:"auth"`

	// envFile 是实际生效的 .env 路径，空表示没找到。只用于把启动日志说清楚，
	// 不参与 merge，所以它不影响「overlay 覆盖了哪些字段」这套语义。
	envFile string
}

// EnvFile 返回本次 Load 用到的 .env 路径（没有则为空串）。
func (c *Config) EnvFile() string { return c.envFile }

type App struct {
	Name      string `yaml:"name"`
	Website   string `yaml:"website"`
	APIPort   int    `yaml:"apiport"`
	WebPort   int    `yaml:"webport"`
	AdminPort int    `yaml:"adminport"`
}

type SMTP struct {
	Host      string `yaml:"host"`
	Port      int    `yaml:"port"`
	Username  string `yaml:"username"`
	Password  string `yaml:"password"`
	FromEmail string `yaml:"from_email"`
	// Security: starttls | ssl | none。留空时按端口推断（465=ssl，587=starttls）。
	Security string `yaml:"security"`
}

type Security struct {
	JWTSecret       string `yaml:"jwt_secret"`
	TokenExpiration int    `yaml:"token_expiration"`
	// AllowOrigins 为空表示放行所有来源，只该出现在本地开发；部署务必写死白名单。
	AllowOrigins []string  `yaml:"allow_origins"`
	RateLimit    RateLimit `yaml:"rate_limit"`
}

// RateLimit 按调用方 IP 计，Redis 不可用时服务端会跳过而不是拒绝请求。
type RateLimit struct {
	SearchPerMinute int `yaml:"search_per_minute"`
	StreamPerMinute int `yaml:"stream_per_minute"`
	LoginPerHour    int `yaml:"login_per_hour"`
}

type Database struct {
	Host     string `yaml:"host"`
	Port     int    `yaml:"port"`
	Username string `yaml:"username"`
	Password string `yaml:"password"`
	Name     string `yaml:"name"`
	SSLMode  string `yaml:"sslmode"`
}

func (d Database) DSN() string {
	ssl := d.SSLMode
	if ssl == "" {
		ssl = "disable"
	}
	return fmt.Sprintf("host=%s port=%d user=%s password=%s dbname=%s sslmode=%s TimeZone=UTC",
		d.Host, d.Port, d.Username, d.Password, d.Name, ssl)
}

type Redis struct {
	Host     string `yaml:"host"`
	Port     int    `yaml:"port"`
	Password string `yaml:"password"`
	DB       int    `yaml:"db"`
}

func (r Redis) Addr() string { return fmt.Sprintf("%s:%d", r.Host, r.Port) }

type Logging struct {
	Level string `yaml:"level"`
	File  string `yaml:"file"`
}

type Storage struct {
	// RustFS 走 S3 协议，endpoint 不要带 scheme。
	Endpoint      string `yaml:"endpoint"`
	AccessKey     string `yaml:"access_key"`
	SecretKey     string `yaml:"secret_key"`
	Bucket        string `yaml:"bucket"`
	Region        string `yaml:"region"`
	UseSSL        bool   `yaml:"use_ssl"`
	PathStyle     bool   `yaml:"path_style"`
	PresignTTL    int    `yaml:"presign_ttl_seconds"`
	PublicBaseURL string `yaml:"public_base_url"`
}

type Music struct {
	Egress    Egress              `yaml:"egress"`
	Search    Search              `yaml:"search"`
	Providers map[string]Provider `yaml:"providers"`
}

type Egress struct {
	// direct = 国内直连；proxy = 经 HTTP 代理抓海外源。留空即 direct。
	Mode           string `yaml:"mode"`
	Proxy          string `yaml:"proxy"`
	TimeoutSeconds int    `yaml:"timeout_seconds"`
}

type Search struct {
	CacheTTLSeconds           int `yaml:"cache_ttl_seconds"`
	PerProviderTimeoutSeconds int `yaml:"per_provider_timeout_seconds"`
	LimitPerSource            int `yaml:"limit_per_source"`
}

type Provider struct {
	Enabled  *bool  `yaml:"enabled"`
	BaseURL  string `yaml:"base_url"`
	APIKey   string `yaml:"api_key"`
	Username string `yaml:"username"`
	Password string `yaml:"password"`
	// Platform 只对 meting 这类多平台旁路有意义：netease / tencent / kugou / bilibili。
	Platform string `yaml:"platform"`
	// Ingestible 表示该源的许可允许把完整音频转存进我们自己的对象存储。
	// 用 *bool 是因为 yaml 的 false 与「没写」在值上无法区分，而 local 文件只写 base_url
	// 却顺手把 enabled 盖成 false，等于静默下线一个源。
	Ingestible  *bool  `yaml:"ingestible"`
	Attribution string `yaml:"attribution"`
}

func yes(p *bool) bool { return p != nil && *p }

func bp(b bool) *bool { return &b }

// Active / AllowsIngest 给下游包用：字段是指针，直接判空会把「没写」当成 false。
func (p Provider) Active() bool { return yes(p.Enabled) }

func (p Provider) AllowsIngest() bool { return yes(p.Ingestible) }

func (m Music) Provider(name string) (Provider, bool) {
	p, ok := m.Providers[name]
	return p, ok && yes(p.Enabled)
}

type Auth struct {
	CodeLength        int `yaml:"code_length"`
	CodeTTLSeconds    int `yaml:"code_ttl_seconds"`
	ResendLockSeconds int `yaml:"resend_lock_seconds"`
	MaxVerifyAttempt  int `yaml:"max_verify_attempts"`
	DailySendLimit    int `yaml:"daily_send_limit"`
	// AdminEmails 是引导名单：新用户落库一律是 listener，而改角色本身要 admin，
	// 没有这份名单第一个管理员就永远进不去后台。
	AdminEmails []string `yaml:"admin_emails"`
}

// IsAdminEmail 按归一化后的小写比对引导名单。
func (a Auth) IsAdminEmail(email string) bool {
	want := strings.ToLower(strings.TrimSpace(email))
	if want == "" {
		return false
	}
	for _, v := range a.AdminEmails {
		if strings.ToLower(strings.TrimSpace(v)) == want {
			return true
		}
	}
	return false
}

func Load(dir string) (*Config, error) {
	cfg := defaults()
	found := false
	for _, name := range files {
		path := strings.TrimSuffix(dir, "/") + "/" + name
		raw, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", path, err)
		}
		// 后读的覆盖先读的同名字段，且只覆盖显式给出的值。
		var overlay Config
		if err := yaml.Unmarshal(raw, &overlay); err != nil {
			return nil, fmt.Errorf("parse %s: %w", path, err)
		}
		merge(cfg, &overlay)
		found = true
	}
	if !found {
		return nil, fmt.Errorf("no config file under %s (looked for %s)", dir, strings.Join(files, ", "))
	}
	env, envPath := loadEnvFile(dir)
	cfg.envFile = envPath
	cfg.applyEnvOverrides(env)
	return cfg, nil
}

// loadEnvFile 只认配置目录旁边两个位置：目录内（部署时挂进来的）与上一级（仓库根的 .env）。
// 故意不看进程工作目录——那会让「在哪个目录起服务」悄悄改变生效的凭据。
// 都没命中时返回空映射，调用方继续按「只看真实环境变量」处理。
func loadEnvFile(dir string) (map[string]string, string) {
	for _, cand := range []string{
		filepath.Join(filepath.Clean(dir), ".env"),
		filepath.Join(filepath.Clean(dir), "..", ".env"),
	} {
		abs, err := filepath.Abs(cand)
		if err != nil {
			continue
		}
		raw, err := os.ReadFile(abs)
		if err != nil {
			continue
		}
		return parseEnvFile(raw), abs
	}
	return nil, ""
}

// parseEnvFile 只认「KEY=VALUE」与整行注释；值两侧的引号成对才剥掉。
// 不支持行尾注释——那会让带 # 的口令被静默截断，模板里已要求注释独占一行。
func parseEnvFile(raw []byte) map[string]string {
	out := make(map[string]string)
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimSpace(strings.TrimPrefix(line, "export "))
		key, val, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key, val = strings.TrimSpace(key), strings.TrimSpace(val)
		if len(val) >= 2 {
			if q := val[0]; q == '"' || q == '\'' {
				if val[len(val)-1] == q {
					val = val[1 : len(val)-1]
				}
			}
		}
		if key == "" || val == "" {
			continue
		}
		out[key] = val
	}
	return out
}

func defaults() *Config {
	return &Config{
		App:      App{Name: "Soforge Music", APIPort: 9000},
		Database: Database{Host: "localhost", Port: 5432, Name: "soforge_music_db", SSLMode: "disable"},
		Redis:    Redis{Host: "localhost", Port: 6379},
		Security: Security{TokenExpiration: 3600, RateLimit: RateLimit{SearchPerMinute: 60, StreamPerMinute: 300, LoginPerHour: 20}},
		Logging:  Logging{Level: "INFO"},
		// 9010 而不是 9000：9000 归 API 监听，RustFS 的 S3 在 docker-compose 里映射到 9010。
		Storage: Storage{Endpoint: "127.0.0.1:9010", Bucket: "soforge-music", Region: "us-east-1", PresignTTL: 600, PathStyle: true},
		Music: Music{
			Egress: Egress{Mode: "direct", TimeoutSeconds: 15},
			Search: Search{CacheTTLSeconds: 600, PerProviderTimeoutSeconds: 8, LimitPerSource: 10},
			Providers: map[string]Provider{
				"audius":   {Enabled: bp(true), BaseURL: "https://api.audius.co", Ingestible: bp(true), Attribution: "via Audius (Open Music License)"},
				"itunes":   {Enabled: bp(true), BaseURL: "https://itunes.apple.com", Ingestible: bp(false), Attribution: "provided courtesy of iTunes"},
				"lrclib":   {Enabled: bp(true), BaseURL: "https://lrclib.net", Ingestible: bp(false)},
				"subsonic": {Enabled: bp(false), BaseURL: "https://demo.navidrome.org/rest", Ingestible: bp(true)},
				"meting":   {Enabled: bp(false), BaseURL: "http://127.0.0.1:8081/api", Ingestible: bp(false), Platform: "netease"},
			},
		},
		Auth: Auth{CodeLength: 6, CodeTTLSeconds: 300, ResendLockSeconds: 60, MaxVerifyAttempt: 5, DailySendLimit: 10},
	}
}

// setStr / setInt 实现「overlay 没写就保留 base」：yaml 的零值无法与未设置区分，
// 所以只有非零值才被视为一次显式覆盖。布尔类字段用 *bool 表达同一件事。
func setStr(dst *string, v string) {
	if v != "" {
		*dst = v
	}
}

func setInt(dst *int, v int) {
	if v != 0 {
		*dst = v
	}
}

// merge 只覆盖 overlay 里显式给出的字段，避免 local 文件漏写一项就把默认值盖掉。
func merge(base, overlay *Config) {
	setStr(&base.App.Name, overlay.App.Name)
	setStr(&base.App.Website, overlay.App.Website)
	setInt(&base.App.APIPort, overlay.App.APIPort)
	setInt(&base.App.WebPort, overlay.App.WebPort)
	setInt(&base.App.AdminPort, overlay.App.AdminPort)

	setStr(&base.SMTP.Host, overlay.SMTP.Host)
	setInt(&base.SMTP.Port, overlay.SMTP.Port)
	setStr(&base.SMTP.Username, overlay.SMTP.Username)
	setStr(&base.SMTP.Password, overlay.SMTP.Password)
	setStr(&base.SMTP.FromEmail, overlay.SMTP.FromEmail)
	setStr(&base.SMTP.Security, overlay.SMTP.Security)

	setStr(&base.Security.JWTSecret, overlay.Security.JWTSecret)
	setInt(&base.Security.TokenExpiration, overlay.Security.TokenExpiration)
	if len(overlay.Security.AllowOrigins) > 0 {
		base.Security.AllowOrigins = append([]string(nil), overlay.Security.AllowOrigins...)
	}
	setInt(&base.Security.RateLimit.SearchPerMinute, overlay.Security.RateLimit.SearchPerMinute)
	setInt(&base.Security.RateLimit.StreamPerMinute, overlay.Security.RateLimit.StreamPerMinute)
	setInt(&base.Security.RateLimit.LoginPerHour, overlay.Security.RateLimit.LoginPerHour)

	setStr(&base.Database.Host, overlay.Database.Host)
	setInt(&base.Database.Port, overlay.Database.Port)
	setStr(&base.Database.Username, overlay.Database.Username)
	setStr(&base.Database.Password, overlay.Database.Password)
	setStr(&base.Database.Name, overlay.Database.Name)
	setStr(&base.Database.SSLMode, overlay.Database.SSLMode)

	setStr(&base.Redis.Host, overlay.Redis.Host)
	setInt(&base.Redis.Port, overlay.Redis.Port)
	setStr(&base.Redis.Password, overlay.Redis.Password)
	setInt(&base.Redis.DB, overlay.Redis.DB)

	setStr(&base.Logging.Level, overlay.Logging.Level)
	setStr(&base.Logging.File, overlay.Logging.File)

	setStr(&base.Storage.Endpoint, overlay.Storage.Endpoint)
	setStr(&base.Storage.AccessKey, overlay.Storage.AccessKey)
	setStr(&base.Storage.SecretKey, overlay.Storage.SecretKey)
	setStr(&base.Storage.Bucket, overlay.Storage.Bucket)
	setStr(&base.Storage.Region, overlay.Storage.Region)
	setInt(&base.Storage.PresignTTL, overlay.Storage.PresignTTL)
	setStr(&base.Storage.PublicBaseURL, overlay.Storage.PublicBaseURL)
	base.Storage.UseSSL = base.Storage.UseSSL || overlay.Storage.UseSSL
	base.Storage.PathStyle = overlay.Storage.PathStyle

	setStr(&base.Music.Egress.Mode, overlay.Music.Egress.Mode)
	setStr(&base.Music.Egress.Proxy, overlay.Music.Egress.Proxy)
	setInt(&base.Music.Egress.TimeoutSeconds, overlay.Music.Egress.TimeoutSeconds)
	setInt(&base.Music.Search.CacheTTLSeconds, overlay.Music.Search.CacheTTLSeconds)
	setInt(&base.Music.Search.PerProviderTimeoutSeconds, overlay.Music.Search.PerProviderTimeoutSeconds)
	setInt(&base.Music.Search.LimitPerSource, overlay.Music.Search.LimitPerSource)
	if base.Music.Providers == nil {
		base.Music.Providers = map[string]Provider{}
	}
	for k, v := range overlay.Music.Providers {
		cur, ok := base.Music.Providers[k]
		if !ok {
			base.Music.Providers[k] = v
			continue
		}
		if v.BaseURL != "" {
			cur.BaseURL = v.BaseURL
		}
		if v.APIKey != "" {
			cur.APIKey = v.APIKey
		}
		if v.Username != "" {
			cur.Username = v.Username
		}
		if v.Password != "" {
			cur.Password = v.Password
		}
		if v.Attribution != "" {
			cur.Attribution = v.Attribution
		}
		if v.Platform != "" {
			cur.Platform = v.Platform
		}
		if v.Enabled != nil {
			cur.Enabled = v.Enabled
		}
		if v.Ingestible != nil {
			cur.Ingestible = v.Ingestible
		}
		base.Music.Providers[k] = cur
	}

	setInt(&base.Auth.CodeLength, overlay.Auth.CodeLength)
	setInt(&base.Auth.CodeTTLSeconds, overlay.Auth.CodeTTLSeconds)
	setInt(&base.Auth.ResendLockSeconds, overlay.Auth.ResendLockSeconds)
	setInt(&base.Auth.MaxVerifyAttempt, overlay.Auth.MaxVerifyAttempt)
	setInt(&base.Auth.DailySendLimit, overlay.Auth.DailySendLimit)
	// 切片不在 setStr/setInt 的覆盖范围内：overlay 里给了就整份替换，没给才保留基线。
	if len(overlay.Auth.AdminEmails) > 0 {
		base.Auth.AdminEmails = overlay.Auth.AdminEmails
	}
}

// envValue 决定注入取值的优先级：真实环境变量 > .env 文件里的同名键。
// 让 export 压过文件，是为了临时改一次口令而不必动本机常驻配置。
type envValue struct{ file map[string]string }

func (e envValue) str(name string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return e.file[name]
}

// 机密优先取环境变量，避免把真实密钥写进入库的 yaml。
func (c *Config) applyEnvOverrides(file map[string]string) {
	env := envValue{file: file}
	setStr(&c.Database.Password, env.str("SOFORGE_DB_PASSWORD"))
	// 账号名同样可能带环境差异（CI 与本机库名不同），留一条不落 yaml 的注入口。
	setStr(&c.Database.Username, env.str("SOFORGE_DB_USER"))
	setStr(&c.Redis.Password, env.str("SOFORGE_REDIS_PASSWORD"))
	setStr(&c.Security.JWTSecret, env.str("SOFORGE_JWT_SECRET"))
	// 邮箱口令与账号名是一对，只给一条注入口的话另一条仍会停在 your_username 上。
	setStr(&c.SMTP.Username, env.str("SOFORGE_SMTP_USERNAME"))
	setStr(&c.SMTP.Password, env.str("SOFORGE_SMTP_PASSWORD"))
	setStr(&c.Storage.AccessKey, env.str("SOFORGE_S3_ACCESS_KEY"))
	setStr(&c.Storage.SecretKey, env.str("SOFORGE_S3_SECRET_KEY"))
	if v := env.str("SOFORGE_API_PORT"); v != "" {
		if p, err := strconv.Atoi(v); err == nil && p > 0 && p < 65536 {
			c.App.APIPort = p
		}
	}
	if v := env.str("SOFORGE_EGRESS_PROXY"); v != "" {
		c.Music.Egress.Proxy = v
		c.Music.Egress.Mode = "proxy"
	}
	// 引导管理员常随部署环境变化，给一条不落盘 yaml 的注入口（逗号分隔）。
	if v := strings.TrimSpace(env.str("SOFORGE_ADMIN_EMAILS")); v != "" {
		var out []string
		for _, part := range strings.Split(v, ",") {
			if e := strings.ToLower(strings.TrimSpace(part)); e != "" {
				out = append(out, e)
			}
		}
		c.Auth.AdminEmails = out
	}
}

func (c *Config) PlaceholderSecrets() []string {
	var out []string
	for _, pair := range []struct{ key, val string }{
		{"security.jwt_secret", c.Security.JWTSecret},
		{"smtp.password", c.SMTP.Password},
		{"smtp.username", c.SMTP.Username},
		{"storage.access_key", c.Storage.AccessKey},
		{"storage.secret_key", c.Storage.SecretKey},
	} {
		if pair.val == "" || strings.HasPrefix(pair.val, "your_") {
			out = append(out, pair.key)
		}
	}
	return out
}
