package server

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/soforge/soforge-music/internal/auth"
	"github.com/soforge/soforge-music/internal/store"
)

type emailRequest struct {
	Email string `json:"email" form:"email"`
}

type loginRequest struct {
	Email string `json:"email" form:"email"`
	Code  string `json:"code" form:"code"`
}

// sendCode 刻意不区分「已发送」与「该邮箱不需要验证码」：返回差异会让接口变成
// 一个邮箱存在性探测器。限流与日配额都在 auth.Service 里，这里只翻译错误。
func (s *Server) sendCode(c *gin.Context) {
	if s.authSvc == nil {
		fail(c, http.StatusServiceUnavailable, "邮件登录未启用（SMTP 或 Redis 不可用）")
		return
	}
	var req emailRequest
	if err := c.ShouldBind(&req); err != nil {
		fail(c, http.StatusBadRequest, "需要 JSON 或表单里的 email 字段")
		return
	}
	if !s.allow(c, "auth", s.cfg.Security.RateLimit.LoginPerHour, time.Hour) {
		return
	}
	ttl, err := s.authSvc.SendEmailCode(c.Request.Context(), req.Email)
	switch {
	case errors.Is(err, auth.ErrInvalidEmail):
		fail(c, http.StatusBadRequest, err.Error())
	case errors.Is(err, auth.ErrResendLocked), errors.Is(err, auth.ErrDailyLimit):
		// 429 必须给出可执行的等待时间：否则前端只会盲重试，把锁越刷越长。
		c.Header("Retry-After", strconv.Itoa(ttl))
		c.JSON(http.StatusTooManyRequests, errorBody{
			Error:   err.Error(),
			Code:    codeFor(http.StatusTooManyRequests),
			Details: gin.H{"retryAfterSeconds": ttl},
		})
	case err != nil:
		s.log.Error("发送验证码失败", "err", err)
		fail(c, http.StatusBadGateway, "验证码发送失败，请稍后重试或改用其他登录方式")
	default:
		ok(c, gin.H{"sent": true, "expiresInSeconds": ttl})
	}
}

func (s *Server) login(c *gin.Context) {
	if s.authSvc == nil {
		fail(c, http.StatusServiceUnavailable, "邮件登录未启用（SMTP 或 Redis 不可用）")
		return
	}
	var req loginRequest
	if err := c.ShouldBind(&req); err != nil {
		fail(c, http.StatusBadRequest, "需要 email 与 code")
		return
	}
	if !s.allow(c, "auth", s.cfg.Security.RateLimit.LoginPerHour, time.Hour) {
		return
	}
	user, token, exp, err := s.authSvc.Login(c.Request.Context(), req.Email, req.Code)
	switch {
	case errors.Is(err, auth.ErrInvalidEmail):
		fail(c, http.StatusBadRequest, err.Error())
	case errors.Is(err, auth.ErrBadCode):
		fail(c, http.StatusUnauthorized, err.Error())
	case errors.Is(err, auth.ErrNoUserStore):
		fail(c, http.StatusServiceUnavailable, err.Error())
	case err != nil:
		s.log.Error("登录失败", "err", err)
		fail(c, http.StatusInternalServerError, "登录处理失败")
	default:
		c.JSON(http.StatusOK, gin.H{"data": gin.H{
			"token":     token,
			"expiresAt": exp.UTC().Format(time.RFC3339),
			"user":      publicUser(user),
		}})
	}
}

func publicUser(u *store.User) gin.H {
	if u == nil {
		return gin.H{}
	}
	return gin.H{
		"id":            u.ID,
		"email":         u.Email,
		"nickname":      u.DisplayName(),
		"role":          u.Role,
		"emailVerified": u.EmailVerified,
		"createdAt":     u.CreatedAt.UTC().Format(time.RFC3339),
	}
}

func (s *Server) me(c *gin.Context) {
	id, has := currentUserID(c)
	if !has {
		fail(c, http.StatusUnauthorized, "需要登录")
		return
	}
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库")
		return
	}
	u, err := s.db.FindUserByID(c.Request.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			fail(c, http.StatusNotFound, "用户不存在")
			return
		}
		s.log.Error("读取用户失败", "err", err)
		fail(c, http.StatusInternalServerError, "读取用户失败")
		return
	}
	favs, err := s.db.CountFavorites(c.Request.Context(), id)
	if err != nil {
		s.log.Warn("统计收藏失败", "err", err)
	}
	ok(c, gin.H{"user": publicUser(u), "favorites": favs})
}

// setUserRole 只给管理员用；提升自己是唯一的权限写入口，所以必须留审计日志。
func (s *Server) setUserRole(c *gin.Context) {
	if s.db == nil {
		fail(c, http.StatusServiceUnavailable, "未连接数据库")
		return
	}
	id, err := parseUint(c.Param("userId"))
	if err != nil {
		fail(c, http.StatusBadRequest, "userId 不是合法数字")
		return
	}
	var req struct {
		Role string `json:"role"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "需要 JSON 里的 role 字段")
		return
	}
	role := strings.ToLower(strings.TrimSpace(req.Role))
	switch role {
	case store.RoleListener, store.RoleAdmin:
	default:
		fail(c, http.StatusBadRequest, "role 只能是 listener 或 admin")
		return
	}
	if err := s.db.SetUserRole(c.Request.Context(), id, role); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			fail(c, http.StatusNotFound, "用户不存在")
			return
		}
		s.log.Error("改角色失败", "err", err, "userId", id, "by", mustCurrentUserID(c))
		fail(c, http.StatusInternalServerError, "角色更新失败")
		return
	}
	s.log.Info("角色已变更", "userId", id, "role", role, "by", mustCurrentUserID(c))
	ok(c, gin.H{"userId": id, "role": role})
}

func mustCurrentUserID(c *gin.Context) uint64 {
	id, _ := currentUserID(c)
	return id
}
