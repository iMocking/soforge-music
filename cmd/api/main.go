package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/soforge/soforge-music/internal/auth"
	"github.com/soforge/soforge-music/internal/cache"
	"github.com/soforge/soforge-music/internal/config"
	"github.com/soforge/soforge-music/internal/server"
	"github.com/soforge/soforge-music/internal/storage"
	"github.com/soforge/soforge-music/internal/store"
)

func main() {
	dir := flag.String("config", defaultConfigDir(), "配置目录，读取 config.yaml 与 config.local.yaml")
	migrate := flag.Bool("migrate", false, "启动时执行 AutoMigrate（首次建表或改模型后加一次）")
	flag.Parse()

	log := newLogger()
	cfg, err := config.Load(*dir)
	if err != nil {
		log.Error("加载配置失败", "dir", *dir, "err", err)
		os.Exit(1)
	}
	if bad := cfg.PlaceholderSecrets(); len(bad) > 0 {
		// 占位密钥带着上线，等于把签名密钥公开；这里只警告不退出，方便本机试跑。
		for _, key := range bad {
			log.Warn("配置里还有占位值，上线前必须替换", "key", key)
		}
		if cfg.EnvFile() == "" {
			// 只在没找到文件时提示：有 .env 却仍然占位，说明是没填而不是没读到。
			log.Warn("本机凭据可写进仓库根的 .env（模板 .env.example），不必每次手动 export")
		}
	}
	log.Info("配置就绪", "dir", *dir, "apiPort", cfg.App.APIPort, "egress", cfg.Music.Egress.Mode)
	if f := cfg.EnvFile(); f != "" {
		log.Info("已加载环境变量文件", "file", f)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	opts := server.Options{Cfg: cfg, Log: log}
	if db, err := openDB(ctx, cfg, log, *migrate); err != nil {
		log.Error("PostgreSQL 不可用，登录/收藏/入库将关闭", "err", err)
	} else if db != nil {
		opts.Store = db
	}
	if rdb, err := cache.Open(ctx, cfg.Redis); err != nil {
		log.Error("Redis 不可用，验证码与搜索缓存将关闭", "err", err)
	} else if rdb != nil {
		opts.Redis = rdb
	}
	if s3, err := storage.Open(ctx, cfg.Storage); err != nil {
		if errors.Is(err, storage.ErrNotConfigured) {
			log.Info("对象存储未配置，跳过入库能力", "detail", err)
		} else {
			log.Error("RustFS 不可用，入库与自家播放将关闭", "err", err)
		}
	} else if s3 != nil {
		opts.RustFS = s3
		// 桶不存在时首次入库会 502「bucket does not exist」，而建桶本身是一次部署动作，
		// 所以跟着 -migrate 走（和 AutoMigrate 同一语义），而不是塞进请求路径里顺手建。
		if *migrate {
			if err := s3.EnsureBucket(ctx); err != nil {
				log.Error("对象存储桶准备失败，入库会持续报错", "bucket", s3.Bucket(), "err", err)
			} else {
				log.Info("对象存储桶已就绪", "bucket", s3.Bucket())
			}
		}
	}
	opts.Mailer = newMailer(cfg, log)

	srv, err := server.New(opts)
	if err != nil {
		log.Error("服务装配失败", "err", err)
		os.Exit(1)
	}
	go func() {
		if err := srv.Run(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("监听失败", "err", err)
			stop()
		}
	}()

	<-ctx.Done()
	log.Info("收到退出信号，开始优雅关闭")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Error("关闭超时", "err", err)
	}
	if opts.Redis != nil {
		_ = opts.Redis.Close()
	}
	log.Info("已退出")
}

func newLogger() *slog.Logger {
	level := slog.LevelInfo
	if v := strings.ToUpper(os.Getenv("LOG_LEVEL")); v == "DEBUG" {
		level = slog.LevelDebug
	}
	return slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: level}))
}

// defaultConfigDir：优先仓库根的 config/，其次可执行文件旁的 config/。
func defaultConfigDir() string {
	for _, cand := range []string{"config", "../config", "../../config"} {
		if st, err := os.Stat(filepath.Join(cand, "config.yaml")); err == nil && !st.IsDir() {
			abs, aerr := filepath.Abs(cand)
			if aerr == nil {
				return abs
			}
			return cand
		}
	}
	if exe, err := os.Executable(); err == nil {
		return filepath.Join(filepath.Dir(exe), "config")
	}
	return "config"
}

func openDB(ctx context.Context, cfg *config.Config, log *slog.Logger, migrate bool) (*store.Store, error) {
	if strings.TrimSpace(cfg.Database.Host) == "" || cfg.Database.Port == 0 {
		return nil, nil
	}
	db, err := store.Open(ctx, cfg.Database, cfg.Logging.Level)
	if err != nil {
		return nil, err
	}
	if migrate {
		if err := db.Migrate(); err != nil {
			if sqlDB, derr := db.DB.DB(); derr == nil {
				sqlDB.Close()
			}
			return nil, fmt.Errorf("automigrate: %w", err)
		}
		log.Info("数据库结构已同步")
	} else {
		// 默认不改库：让「重启一次服务」顺带跑 DDL，等于把每次启动都变成一次部署动作。
		log.Info("跳过 AutoMigrate，首次建表请加 -migrate")
	}
	return db, nil
}

// newMailer：SMTP 占位时退回 LogMailer，把验证码打进日志。
// 这是本机联图的唯一通路，但绝不能在带真实 SMTP 的部署里出现。
func newMailer(cfg *config.Config, log *slog.Logger) auth.Mailer {
	if cfg.SMTP.Host == "" || cfg.SMTP.FromEmail == "" {
		log.Warn("SMTP 未配置，验证码只会写进日志")
		return auth.LogMailer{Log: log}
	}
	for _, bad := range cfg.PlaceholderSecrets() {
		if strings.Contains(bad, "smtp.") {
			log.Warn("SMTP 仍是占位配置，验证码改走日志", "key", bad)
			return auth.LogMailer{Log: log}
		}
	}
	return auth.NewSMTP(cfg.SMTP)
}
