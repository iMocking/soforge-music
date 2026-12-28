package config

import (
	"os"
	"path/filepath"
	"testing"
)

func write(t *testing.T, dir, name, body string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
		t.Fatalf("write %s: %v", name, err)
	}
}

func TestLoadOverlayPrecedence(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "config.yaml", `
app:
  name: Base
  apiport: 9000
  webport: 9001
music:
  egress:
    mode: direct
`)
	write(t, dir, "config.local.yaml", `
app:
  apiport: 9111
music:
  egress:
    proxy: http://127.0.0.1:7890
`)
	cfg, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.App.APIPort != 9111 {
		t.Errorf("apiport = %d, 期望 local 覆盖成 9111", cfg.App.APIPort)
	}
	// local 没写 webport，必须保留 base 的值而不是掉到 0。
	if cfg.App.WebPort != 9001 {
		t.Errorf("webport = %d, 期望保留 base 的 9001", cfg.App.WebPort)
	}
	if cfg.App.Name != "Base" {
		t.Errorf("name = %q, 期望保留 base 的值", cfg.App.Name)
	}
	if cfg.Music.Egress.Mode != "direct" {
		t.Errorf("egress.mode = %q, 期望保留 direct", cfg.Music.Egress.Mode)
	}
	if cfg.Music.Egress.Proxy != "http://127.0.0.1:7890" {
		t.Errorf("egress.proxy = %q, 期望被 local 写入", cfg.Music.Egress.Proxy)
	}
	// 完全没出现的块要落到内置默认，否则音源会静默为空。
	if !cfg.Music.Providers["audius"].Active() {
		t.Error("audius 默认应启用")
	}
	if cfg.Auth.CodeLength != 6 {
		t.Errorf("auth.code_length = %d, 期望默认 6", cfg.Auth.CodeLength)
	}
}

// 只覆盖 base_url 时不得顺手把 enabled 关掉——这是布尔用 *bool 的唯一理由。
func TestProviderPartialOverrideKeepsEnabled(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "config.yaml", `
music:
  providers:
    audius:
      enabled: true
      base_url: https://api.audius.co
      ingestible: true
`)
	write(t, dir, "config.local.yaml", `
music:
  providers:
    audius:
      base_url: https://gw.example.org
`)
	cfg, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	p := cfg.Music.Providers["audius"]
	if !p.Active() {
		t.Error("audius 被 local 的部分覆盖静默关掉了")
	}
	if !p.AllowsIngest() {
		t.Error("ingestible 应保留 true")
	}
	if p.BaseURL != "https://gw.example.org" {
		t.Errorf("base_url = %q", p.BaseURL)
	}
}

func TestProviderExplicitDisable(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "config.yaml", `
music:
  providers:
    itunes:
      enabled: false
`)
	cfg, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Music.Providers["itunes"].Active() {
		t.Error("enabled: false 应能关掉一个源")
	}
	if _, ok := cfg.Music.Provider("itunes"); ok {
		t.Error("Music.Provider 不该返回被禁用的源")
	}
}

func TestDSNAndAddr(t *testing.T) {
	cfg := defaults()
	cfg.Database.Host = "db.internal"
	cfg.Database.Port = 5432
	cfg.Database.Username = "so"
	cfg.Database.Password = "pw"
	cfg.Database.Name = "music"
	want := "host=db.internal port=5432 user=so password=pw dbname=music sslmode=disable TimeZone=UTC"
	if got := cfg.Database.DSN(); got != want {
		t.Errorf("DSN() =\n %q\nwant\n %q", got, want)
	}
	cfg.Redis.Host = "cache.internal"
	cfg.Redis.Port = 6380
	if got := cfg.Redis.Addr(); got != "cache.internal:6380" {
		t.Errorf("Addr() = %q", got)
	}
}

func TestAdminEmailsFromOverlayAndEnv(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "config.yaml", `
auth:
  admin_emails: ["ops@soforge.com"]
`)
	cfg, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	// 切片不走 setStr/setInt，漏了就会静默丢掉 yaml 里配的名单。
	if len(cfg.Auth.AdminEmails) != 1 || cfg.Auth.AdminEmails[0] != "ops@soforge.com" {
		t.Fatalf("admin_emails = %v", cfg.Auth.AdminEmails)
	}
	if !cfg.Auth.IsAdminEmail("OPS@soforge.com") {
		t.Error("IsAdminEmail 应忽略大小写")
	}
	t.Setenv("SOFORGE_ADMIN_EMAILS", " Root@X.Test , ,ops2@x.test ")
	viaEnv, err := Load(dir)
	if err != nil {
		t.Fatalf("Load with env: %v", err)
	}
	if len(viaEnv.Auth.AdminEmails) != 2 || !viaEnv.Auth.IsAdminEmail("root@x.test") {
		t.Errorf("环境变量未接管: %v", viaEnv.Auth.AdminEmails)
	}
	if viaEnv.Auth.IsAdminEmail("ops@soforge.com") {
		t.Errorf("环境变量给的是整份名单，不该再叠加 yaml 里那条: %v", viaEnv.Auth.AdminEmails)
	}
}

func TestEnvOverridesSecrets(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, "config.yaml", `
security:
  jwt_secret: your_jwt_secret_key
`)
	t.Setenv("SOFORGE_JWT_SECRET", "real-secret-from-env")
	t.Setenv("SOFORGE_API_PORT", "9777")
	t.Setenv("SOFORGE_DB_USER", "soforge")
	cfg, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Security.JWTSecret != "real-secret-from-env" {
		t.Errorf("jwt_secret = %q, 期望被环境变量覆盖", cfg.Security.JWTSecret)
	}
	if cfg.App.APIPort != 9777 {
		t.Errorf("apiport = %d, 期望 SOFORGE_API_PORT 生效", cfg.App.APIPort)
	}
	if cfg.Database.Username != "soforge" {
		t.Errorf("database.username = %q, 期望 SOFORGE_DB_USER 顶掉 yaml 里的占位", cfg.Database.Username)
	}
	bad := cfg.PlaceholderSecrets()
	if contains(bad, "security.jwt_secret") {
		t.Errorf("jwt_secret 已被环境变量替换，不该仍被点名，实际清单 %v", bad)
	}
	// 其他没配的机密仍要留在清单里，否则这条警告就失去意义。
	if !contains(bad, "storage.access_key") {
		t.Errorf("storage.access_key 仍是 your_*，应被点名，实际 %v", bad)
	}
}

func contains(vals []string, want string) bool {
	for _, v := range vals {
		if v == want {
			return true
		}
	}
	return false
}

func TestPlaceholderSecretsFlagged(t *testing.T) {
	cfg := defaults()
	if len(cfg.PlaceholderSecrets()) == 0 {
		t.Fatal("默认配置含 your_* 值，应被点名")
	}
}

// 仓库里真实的 config/ 必须能被同一套解析器读通，且音源齐备。
// 这条测试的价值在于：手工追加 yaml 之后没人逐行看，重复键会直接报错。
func TestRepoConfigLoads(t *testing.T) {
	if _, err := os.Stat(filepath.Join("..", "..", "config", "config.yaml")); err != nil {
		t.Skip("没有仓库 config/ 目录")
	}
	cfg, err := Load(filepath.Join("..", "..", "config"))
	if err != nil {
		t.Fatalf("Load(仓库 config): %v", err)
	}
	// 端口口径：仓库配置必须把 API 落在 9000——apps/web 与 apps/console 的 dev proxy 读同一个键，
	// 悄悄挪走就会让代理指向别的进程。.env 里那行 SOFORGE_API_PORT 是刻意注释掉的，
	// 真注入过就不该拿配置文件算账。
	if os.Getenv("SOFORGE_API_PORT") == "" {
		if cfg.App.APIPort != 9000 {
			t.Errorf("apiport = %d, 期望仓库配置给 9000（.env 注入过 SOFORGE_API_PORT 则注释掉再看）", cfg.App.APIPort)
		}
	} else if cfg.App.APIPort <= 0 {
		t.Errorf("apiport = %d", cfg.App.APIPort)
	}
	for _, name := range []string{"audius", "itunes", "lrclib"} {
		p, ok := cfg.Music.Providers[name]
		if !ok {
			t.Fatalf("配置里缺少 %s", name)
		}
		if p.BaseURL == "" {
			t.Errorf("%s 缺 base_url", name)
		}
	}
	if !cfg.Music.Providers["audius"].AllowsIngest() {
		t.Error("audius 应可入库（OML）")
	}
	if cfg.Music.Providers["meting"].Active() {
		t.Error("meting 属灰色旁路，仓库配置默认不该启用")
	}
}

// .env 管「本机常驻」，export 管「这一次不一样」：优先级必须是后者更高，
// 否则 shell 里临时试一个口令会被常驻文件压住，改不动。
func TestEnvFileInjection(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "config")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatalf("mkdir config: %v", err)
	}
	write(t, dir, "config.yaml", `
app:
  apiport: 9000
security:
  jwt_secret: your_jwt_secret_key
smtp:
  username: your_username
storage:
  endpoint: 127.0.0.1:9010
  access_key: your_access_key
  secret_key: your_secret_key
`)
	write(t, root, ".env", `# 整行注释
export SOFORGE_JWT_SECRET=from-env-file
SOFORGE_S3_ACCESS_KEY="quoted-ak"
SOFORGE_S3_SECRET_KEY=
SOFORGE_SMTP_USERNAME=mail@example.com
THIS_LINE_HAS_NO_EQUALS
`)

	t.Setenv("SOFORGE_JWT_SECRET", "from-real-env")
	viaEnv, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if viaEnv.Security.JWTSecret != "from-real-env" {
		t.Errorf("jwt_secret = %q, 期望真实环境变量压过 .env", viaEnv.Security.JWTSecret)
	}

	// 空串等于「本次没设置」，此时才轮到文件里的值。
	t.Setenv("SOFORGE_JWT_SECRET", "")
	cfg, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if want := filepath.Clean(filepath.Join(root, ".env")); cfg.EnvFile() != want {
		t.Errorf("EnvFile = %q, 期望命中上一级的 %q", cfg.EnvFile(), want)
	}
	if cfg.Security.JWTSecret != "from-env-file" {
		t.Errorf("jwt_secret = %q, 期望 .env 填上 yaml 里的占位", cfg.Security.JWTSecret)
	}
	if cfg.Storage.AccessKey != "quoted-ak" {
		t.Errorf("access_key = %q, 期望成对引号被剥掉", cfg.Storage.AccessKey)
	}
	// 文件里给了空值 ⇒ 视同没写，yaml 的 your_* 要留着继续被点名，否则警告会假绿。
	if cfg.Storage.SecretKey != "your_secret_key" {
		t.Errorf("secret_key = %q, 期望空值不覆盖", cfg.Storage.SecretKey)
	}
	if cfg.SMTP.Username != "mail@example.com" {
		t.Errorf("smtp.username = %q, 期望 SOFORGE_SMTP_USERNAME 生效", cfg.SMTP.Username)
	}
	// 没设 SOFORGE_API_PORT 时端口归配置文件说了算，.env 不该顺手改动它。
	if cfg.App.APIPort != 9000 {
		t.Errorf("apiport = %d, 期望保持配置文件的 9000", cfg.App.APIPort)
	}
	bad := cfg.PlaceholderSecrets()
	if contains(bad, "security.jwt_secret") || contains(bad, "storage.access_key") {
		t.Errorf("已由 .env 填上的键不该再被点名，实际 %v", bad)
	}
	if !contains(bad, "storage.secret_key") {
		t.Errorf("secret_key 仍是占位，应被点名，实际 %v", bad)
	}

	// 配置目录自带的 .env 优先于仓库根那一份（部署时挂进来的那份说了算）。
	write(t, dir, ".env", "SOFORGE_JWT_SECRET=from-config-dir\n")
	near, err := Load(dir)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if want := filepath.Clean(filepath.Join(dir, ".env")); near.EnvFile() != want {
		t.Errorf("EnvFile = %q, 期望命中目录内的 %q", near.EnvFile(), want)
	}
	if near.Security.JWTSecret != "from-config-dir" {
		t.Errorf("jwt_secret = %q, 期望目录内的 .env 优先", near.Security.JWTSecret)
	}

	// 没有 .env 时不能凭空变出机密：占位保持原样，EnvFile 报空。
	bare := filepath.Join(t.TempDir(), "config")
	if err := os.Mkdir(bare, 0o755); err != nil {
		t.Fatalf("mkdir bare: %v", err)
	}
	write(t, bare, "config.yaml", "security:\n  jwt_secret: your_jwt_secret_key\n")
	none, err := Load(bare)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if none.EnvFile() != "" {
		t.Errorf("EnvFile = %q, 期望无文件时为空", none.EnvFile())
	}
	if none.Security.JWTSecret != "your_jwt_secret_key" {
		t.Errorf("jwt_secret = %q, 期望保留 yaml 占位", none.Security.JWTSecret)
	}
}
