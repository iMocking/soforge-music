package rbac

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/casbin/casbin/v2"
	"github.com/casbin/casbin/v2/model"
	"github.com/soforge/soforge-music/internal/store"
)

// keyMatch2 让 /api/v1/tracks/:id/stream 这类带路径参数的规则可用；
// g(r.sub, p.sub) 是角色继承，所以 admin 不必把 listener 的每一条重抄一遍。
const modelText = `
[request_definition]
r = sub, obj, act

[policy_definition]
p = sub, obj, act

[role_definition]
g = _, _

[policy_effect]
e = some(where (p.eft == allow))

[matchers]
m = keyMatch2(r.obj, p.obj) && (p.act == "*" || r.act == p.act) && (r.sub == p.sub || g(r.sub, p.sub))
`

// 角色在 users.role 上，策略是静态的：启动时装配，改策略走重新部署而不是后台编辑。
// 需要在线改策略时再挂 gorm-adapter，别现在就吃那份依赖。
var policies = [][]string{
	// 游客可浏览曲库，收藏与后台必须登录：casbin 是这条边界的唯一判定点。
	{"guest", "/api/v1/search", "GET"},
	{"guest", "/api/v1/trending", "GET"},
	{"guest", "/api/v1/tracks/:id/lyrics", "GET"},
	{"guest", "/api/v1/tracks/:id/stream", "GET"},
	{"guest", "/api/v1/catalog/tracks", "GET"},
	{"guest", "/api/v1/catalog/albums", "GET"},

	{store.RoleListener, "/api/v1/me", "GET"},
	{store.RoleListener, "/api/v1/stats", "GET"},
	// 收藏用 POST + 请求体：前端手里只有「源 + 上游 ID」，落库要先 upsert 才有本地 ID。
	{store.RoleListener, "/api/v1/library/favorites", "GET"},
	{store.RoleListener, "/api/v1/library/favorites", "POST"},
	{store.RoleListener, "/api/v1/library/favorites/:trackId", "DELETE"},
	// 播放队列与歌单一样归属到登录用户：游客不能读写自己的队列快照。
	{store.RoleListener, "/api/v1/library/queue", "GET"},
	{store.RoleListener, "/api/v1/library/queue", "PUT"},
	{store.RoleListener, "/api/v1/library/queue", "DELETE"},
	// 歌单归属到登录用户：读也要登录（不像曲库列表对游客开放）。
	{store.RoleListener, "/api/v1/library/playlists", "GET"},
	{store.RoleListener, "/api/v1/library/playlists", "POST"},
	{store.RoleListener, "/api/v1/library/playlists/:id", "GET"},
	{store.RoleListener, "/api/v1/library/playlists/:id", "PATCH"},
	{store.RoleListener, "/api/v1/library/playlists/:id", "DELETE"},
	{store.RoleListener, "/api/v1/library/playlists/:id/tracks", "POST"},
	{store.RoleListener, "/api/v1/library/playlists/:id/tracks", "PUT"},
	{store.RoleListener, "/api/v1/library/playlists/:id/tracks/:trackId", "DELETE"},

	{store.RoleAdmin, "/api/v1/admin/*", "*"},
}

// 继承链：admin ⊇ listener ⊇ guest。写成数据而不是代码循环，交给 casbin 求传递闭包。
var roleInheritance = [][]string{
	{store.RoleAdmin, store.RoleListener},
	{store.RoleListener, "guest"},
}

type Enforcer struct{ *casbin.Enforcer }

func New() (*Enforcer, error) {
	m, err := model.NewModelFromString(modelText)
	if err != nil {
		return nil, fmt.Errorf("casbin model: %w", err)
	}
	e, err := casbin.NewEnforcer(m)
	if err != nil {
		return nil, fmt.Errorf("casbin enforcer: %w", err)
	}
	if _, err := e.AddPolicies(policies); err != nil {
		return nil, fmt.Errorf("seed policies: %w", err)
	}
	if _, err := e.AddGroupingPolicies(roleInheritance); err != nil {
		return nil, fmt.Errorf("seed role inheritance: %w", err)
	}
	// 建完立刻自查：继承链没生效的话 admin 会只剩 /admin/* 一条权限，静默且难查。
	if ok, err := e.Enforce(store.RoleAdmin, "/api/v1/search", http.MethodGet); err != nil || !ok {
		return nil, fmt.Errorf("策略自检失败：admin 无法搜索（ok=%v err=%v）", ok, err)
	}
	if ok, _ := e.Enforce("guest", "/api/v1/library/favorites", http.MethodPost); ok {
		return nil, fmt.Errorf("策略自检失败：游客竟可写收藏")
	}
	if ok, _ := e.Enforce("guest", "/api/v1/library/playlists", http.MethodGet); ok {
		return nil, fmt.Errorf("策略自检失败：游客竟可读歌单")
	}
	if ok, _ := e.Enforce("guest", "/api/v1/library/playlists/1/tracks", http.MethodPut); ok {
		return nil, fmt.Errorf("策略自检失败：游客竟可重排歌单曲目")
	}
	if ok, _ := e.Enforce("guest", "/api/v1/library/queue", http.MethodGet); ok {
		return nil, fmt.Errorf("策略自检失败：游客竟可读播放队列")
	}
	if ok, _ := e.Enforce("guest", "/api/v1/catalog/tracks", http.MethodGet); !ok {
		return nil, fmt.Errorf("策略自检失败：游客无法浏览曲库")
	}
	return &Enforcer{e}, nil
}

// Allow 把「谁」规整成角色名；匿名访客单独一档，只有公开端点能过。
func (e *Enforcer) Allow(role, path, method string) (bool, error) {
	if role == "" {
		role = "guest"
	}
	return e.Enforce(strings.TrimSpace(role), path, strings.ToUpper(method))
}

func (e *Enforcer) Roles() []string {
	seen := map[string]bool{}
	var out []string
	for _, p := range policies {
		if !seen[p[0]] {
			seen[p[0]] = true
			out = append(out, p[0])
		}
	}
	return out
}
