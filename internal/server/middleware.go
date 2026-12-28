package server

import (
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/soforge/soforge-music/internal/auth"
	"github.com/soforge/soforge-music/internal/cache"
	"github.com/soforge/soforge-music/internal/config"
	"github.com/soforge/soforge-music/internal/rbac"
	"github.com/soforge/soforge-music/internal/storage"
	"github.com/soforge/soforge-music/internal/store"
)

const (
	ctxClaims  = "soforge.claims"
	ctxRole    = "soforge.role"
	ctxUserID  = "soforge.userID"
	ctxRequest = "soforge.requestID"
)

// Options 把所有可选依赖收在一处：PG / Redis / RustFS 任何一个没配好，
// 服务都应起来并只关掉依赖它的那部分能力，而不是启动即退出。
type Options struct {
	Cfg    *config.Config
	Log    *slog.Logger
	Store  *store.Store
	Redis  *cache.Client
	RustFS *storage.Store
	Mailer auth.Mailer
}

// statusWriter 记住最终状态码，日志行才不会一律写成 200。
type statusWriter struct {
	gin.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(b)
}

func requestLog(log *slog.Logger) gin.HandlerFunc {
	return func(c *gin.Context) {
		wrapped := &statusWriter{ResponseWriter: c.Writer}
		c.Writer = wrapped
		at := time.Now()
		id := c.GetHeader("X-Request-Id")
		if id == "" {
			id = newRequestID()
		}
		c.Set(ctxRequest, id)
		c.Header("X-Request-Id", id)
		c.Next()
		log.Info("http",
			"id", id,
			"method", c.Request.Method,
			"path", c.Request.URL.Path,
			"status", wrapped.status,
			"ms", time.Since(at).Milliseconds(),
			"ip", c.ClientIP(),
			"ua", truncate(c.GetHeader("User-Agent"), 120),
		)
	}
}

func cors(allowOrigins []string) gin.HandlerFunc {
	allowAll := len(allowOrigins) == 0 || (len(allowOrigins) == 1 && allowOrigins[0] == "*")
	allow := make(map[string]bool, len(allowOrigins))
	for _, o := range allowOrigins {
		allow[strings.ToLower(strings.TrimSuffix(o, "/"))] = true
	}
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if origin != "" {
			// 带 token 的请求不能用 *，所以命中白名单时原样回显来源。
			if allowAll || allow[strings.ToLower(strings.TrimSuffix(origin, "/"))] {
				c.Header("Access-Control-Allow-Origin", origin)
				c.Header("Access-Control-Allow-Credentials", "true")
				c.Header("Vary", "Origin")
				c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Request-Id, Range")
				c.Header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, X-Request-Id, X-Stream-Mode, X-Source-Attribution")
				c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
			}
		}
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}

// identify 有 token 就解析，没有就当 guest；坏 token 直接 401，
// 因为「静默降级成游客」会让前端以为登录态有效。
func identify(tokens *auth.TokenService) gin.HandlerFunc {
	return func(c *gin.Context) {
		role := "guest"
		raw := bearer(c.GetHeader("Authorization"))
		if raw == "" {
			raw = c.Query("token")
		}
		if raw != "" && tokens != nil {
			claims, err := tokens.Parse(raw)
			if err != nil {
				if errors.Is(err, auth.ErrBadToken) {
					Abort(c, http.StatusUnauthorized, "token 无效或已过期，请重新登录")
				} else {
					Abort(c, http.StatusInternalServerError, "令牌校验失败")
				}
				return
			}
			c.Set(ctxClaims, claims)
			c.Set(ctxUserID, claims.UserID)
			role = claims.Role
			if role == "" {
				role = store.RoleListener
			}
		}
		c.Set(ctxRole, role)
		c.Next()
	}
}

func bearer(h string) string {
	if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return ""
}

// authorize 是 casbin 的挂载点：路径与方法都取原始请求，role 来自已验签的 claims。
func authorize(e *rbac.Enforcer) gin.HandlerFunc {
	return func(c *gin.Context) {
		if e == nil {
			c.Next()
			return
		}
		ok, err := e.Allow(currentRole(c), c.Request.URL.Path, c.Request.Method)
		if err != nil {
			Abort(c, http.StatusInternalServerError, "权限判定失败")
			return
		}
		if !ok {
			// 没带凭据和凭据不够格是两件事：前者要弹登录框（401 + WWW-Authenticate），
			// 后者要报「你的角色不行」（403）。都回 403 会让前端永远不发起登录。
			if _, signed := c.Get(ctxClaims); !signed {
				c.Header("WWW-Authenticate", "Bearer")
				Abort(c, http.StatusUnauthorized, "需要登录后才能访问")
				return
			}
			Abort(c, http.StatusForbidden, "当前角色无权访问该接口")
			return
		}
		c.Next()
	}
}

func currentRole(c *gin.Context) string {
	if v, ok := c.Get(ctxRole); ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return "guest"
}

func currentUserID(c *gin.Context) (uint64, bool) {
	v, ok := c.Get(ctxUserID)
	if !ok {
		return 0, false
	}
	id, ok := v.(uint64)
	return id, ok
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}
