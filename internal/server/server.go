package server

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/soforge/soforge-music/internal/auth"
	"github.com/soforge/soforge-music/internal/cache"
	"github.com/soforge/soforge-music/internal/config"
	"github.com/soforge/soforge-music/internal/music"
	"github.com/soforge/soforge-music/internal/rbac"
	"github.com/soforge/soforge-music/internal/storage"
	"github.com/soforge/soforge-music/internal/store"
)

type Server struct {
	cfg     *config.Config
	log     *slog.Logger
	db      *store.Store
	rdb     *cache.Client
	s3      *storage.Store
	enf     *rbac.Enforcer
	tokens  *auth.TokenService
	authSvc *auth.Service
	music   *music.Service
	http    *http.Server
}

// New 允许依赖缺席：db/redis/rustfs 任一为 nil 时对应路由自己返回 503，
// 这样开发机上只配好 Audius 也能跑通搜索与试听。
func New(opts Options) (*Server, error) {
	if opts.Cfg == nil {
		return nil, errors.New("缺少配置")
	}
	svc, err := music.NewService(opts.Cfg, opts.Redis, opts.Log)
	if err != nil {
		return nil, err
	}
	tokens := auth.NewTokens(opts.Cfg.Security, opts.Cfg.App.Website)
	var authSvc *auth.Service
	if opts.Store != nil && opts.Redis != nil && opts.Mailer != nil {
		authSvc = auth.NewService(opts.Store, opts.Redis, opts.Mailer, tokens, opts.Cfg, opts.Log)
	}
	s := &Server{
		cfg: opts.Cfg, log: opts.Log, db: opts.Store, rdb: opts.Redis, s3: opts.RustFS,
		tokens: tokens, authSvc: authSvc, music: svc,
	}
	if authSvc == nil {
		// 签发 token 需要能落库的用户，三者不齐就退化为纯游客模式。
		s.log.Warn("未启用邮箱登录：需要 database + redis + smtp 三者齐备")
	}
	enf, err := rbac.New()
	if err != nil {
		return nil, fmt.Errorf("casbin: %w", err)
	}
	s.enf = enf

	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(requestLog(opts.Log), gin.Recovery(), cors(opts.Cfg.Security.AllowOrigins))
	r.HandleMethodNotAllowed = true
	// 未注册路径与不支持的方法也要走统一信封：gin 默认回纯文本 "404 page not found"，
	// 前端的 code 分支会在那里断掉。
	r.NoRoute(func(c *gin.Context) { fail(c, http.StatusNotFound, "没有这个接口 "+c.Request.URL.Path) })
	r.NoMethod(func(c *gin.Context) {
		fail(c, http.StatusMethodNotAllowed, c.Request.URL.Path+" 不支持 "+c.Request.Method)
	})

	r.GET("/healthz", s.health)
	r.GET("/readyz", s.ready)

	api := r.Group("/api/v1")
	if authSvc != nil {
		api.POST("/auth/email-code", s.sendCode)
		api.POST("/auth/login", s.login)
	} else {
		// 注册成 503 而不是 404，前端才能区分「功能没开」和「路径写错了」。
		api.Any("/auth/*path", func(c *gin.Context) {
			fail(c, http.StatusServiceUnavailable, "邮箱登录未启用")
		})
	}
	api.GET("/sources", s.sources)

	gated := api.Group("")
	gated.Use(identify(s.tokens), authorize(s.enf))
	gated.GET("/search", s.search)
	gated.GET("/trending", s.trending)
	gated.GET("/tracks/:id/lyrics", s.lyrics)
	gated.GET("/tracks/:id/stream", s.stream)
	gated.GET("/catalog/tracks", s.listCatalogTracks)
	gated.GET("/catalog/albums", s.listCatalogAlbums)
	gated.GET("/me", s.me)
	gated.GET("/stats", s.stats)
	gated.GET("/library/favorites", s.listFavorites)
	gated.POST("/library/favorites", s.addFavorite)
	gated.DELETE("/library/favorites/:trackId", s.removeFavorite)
	gated.GET("/library/queue", s.getQueue)
	gated.PUT("/library/queue", s.replaceQueue)
	gated.DELETE("/library/queue", s.clearQueue)
	gated.GET("/library/playlists", s.listPlaylists)
	gated.POST("/library/playlists", s.createPlaylist)
	gated.GET("/library/playlists/:id", s.getPlaylist)
	gated.PATCH("/library/playlists/:id", s.updatePlaylist)
	gated.DELETE("/library/playlists/:id", s.deletePlaylist)
	gated.POST("/library/playlists/:id/tracks", s.addPlaylistTracks)
	gated.PUT("/library/playlists/:id/tracks", s.replacePlaylistTracks)
	gated.DELETE("/library/playlists/:id/tracks/:trackId", s.removePlaylistTrack)

	admin := gated.Group("/admin")
	admin.POST("/ingest", s.ingest)
	admin.GET("/tracks", s.listTracks)
	admin.POST("/users/:userId/role", s.setUserRole)

	s.http = &http.Server{
		Addr:              fmt.Sprintf(":%d", opts.Cfg.App.APIPort),
		Handler:           r,
		ReadHeaderTimeout: 10 * time.Second,
		// 音源代理是大文件流，写超时太短会把长曲中途掐断。
		WriteTimeout: 0,
		IdleTimeout:  90 * time.Second,
	}
	return s, nil
}

func (s *Server) Addr() string { return s.http.Addr }

func (s *Server) Run() error {
	s.log.Info("API 监听", "addr", s.http.Addr,
		"providers", s.music.Providers(), "egress", s.cfg.Music.Egress.Mode,
		"db", s.db != nil, "redis", s.rdb != nil, "rustfs", s.s3 != nil, "login", s.authSvc != nil)
	if err := s.http.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func (s *Server) Shutdown(ctx context.Context) error { return s.http.Shutdown(ctx) }

// Handler 暴露给集成测试用 httptest 直接打路由。
func (s *Server) Handler() http.Handler { return s.http.Handler }

func (s *Server) health(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"status": "up",
		"deps": gin.H{
			"postgres": s.db != nil, "redis": s.rdb != nil,
			"rustfs": s.s3 != nil, "login": s.authSvc != nil,
		},
		"providers": s.music.Providers(),
		"time":      time.Now().UTC().Format(time.RFC3339),
	})
}

func (s *Server) ready(c *gin.Context) {
	// readiness 只检查「声明开启的依赖是否真的通」，PG 挂了应该摘掉流量而不是让进程假死。
	ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
	defer cancel()
	problems := []string{}
	if s.db != nil {
		if sqlDB, err := s.db.DB.DB(); err != nil || sqlDB.PingContext(ctx) != nil {
			problems = append(problems, "postgres")
		}
	}
	if s.rdb != nil {
		if err := s.rdb.RDB.Ping(ctx).Err(); err != nil {
			problems = append(problems, "redis")
		}
	}
	if len(problems) > 0 {
		c.JSON(http.StatusServiceUnavailable, gin.H{"status": "degraded", "unavailable": problems})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "ready"})
}
