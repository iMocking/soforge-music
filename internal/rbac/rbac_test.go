package rbac

import (
	"net/http"
	"testing"

	"github.com/soforge/soforge-music/internal/store"
)

func TestAllowMatrix(t *testing.T) {
	e, err := New()
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	cases := []struct {
		role   string
		path   string
		method string
		want   bool
		why    string
	}{
		{"guest", "/api/v1/search", http.MethodGet, true, "游客要能浏览曲库"},
		{"guest", "/api/v1/tracks/abc/stream", http.MethodGet, true, "路径参数应被 keyMatch2 吃掉"},
		{"guest", "/api/v1/tracks/abc/lyrics", http.MethodGet, true, "歌词公开"},
		{"guest", "/api/v1/library/favorites", http.MethodPost, false, "游客不得写收藏"},
		{"guest", "/api/v1/library/queue", http.MethodGet, false, "游客不得读播放队列"},
		{"guest", "/api/v1/library/queue", http.MethodPut, false, "游客不得写播放队列"},
		{"guest", "/api/v1/library/queue", http.MethodDelete, false, "游客不得清空播放队列"},
		{"guest", "/api/v1/library/playlists/1/tracks", http.MethodPut, false, "游客不得重排歌单曲目"},
		{"guest", "/api/v1/me", http.MethodGet, false, "游客没有身份"},
		{"guest", "/api/v1/admin/ingest", http.MethodPost, false, "入库是管理动作"},
		{store.RoleListener, "/api/v1/library/favorites", http.MethodPost, true, "继承 guest 之外自己也有写权"},
		{store.RoleListener, "/api/v1/library/queue", http.MethodGet, true, "listener 可读自己的播放队列"},
		{store.RoleListener, "/api/v1/library/queue", http.MethodPut, true, "listener 可整体保存播放队列"},
		{store.RoleListener, "/api/v1/library/queue", http.MethodDelete, true, "listener 可清空播放队列"},
		{store.RoleListener, "/api/v1/library/playlists/1/tracks", http.MethodPut, true, "listener 可整体替换歌单曲目"},
		{store.RoleListener, "/api/v1/me", http.MethodGet, true, "看自己"},
		{store.RoleListener, "/api/v1/library/favorites/42", http.MethodDelete, true, "取消收藏"},
		{store.RoleListener, "/api/v1/admin/ingest", http.MethodPost, false, "listener 不能入库"},
		{store.RoleAdmin, "/api/v1/admin/ingest", http.MethodPost, true, "admin 独占入库"},
		{store.RoleAdmin, "/api/v1/admin/users/7/role", http.MethodPost, true, "admin 可改角色"},
		// 继承链的证据：admin 只写了 /api/v1/admin/*，能过 search 说明 g(admin, listener, guest) 生效。
		{store.RoleAdmin, "/api/v1/search", http.MethodGet, true, "admin 继承 listener/guest"},
		{store.RoleAdmin, "/api/v1/library/favorites/1", http.MethodDelete, true, "admin 继承 listener"},
		{store.RoleAdmin, "/api/v1/library/queue", http.MethodPut, true, "admin 继承 listener 的队列读写"},
		{store.RoleAdmin, "/api/v1/admin/tracks", http.MethodDelete, true, "admin 段内方法不限"},
		{"", "/api/v1/search", http.MethodGet, true, "空角色按 guest 处理"},
		{"ghost", "/api/v1/search", http.MethodGet, false, "未知角色一律拒绝"},
	}
	for _, tc := range cases {
		got, err := e.Allow(tc.role, tc.path, tc.method)
		if err != nil {
			t.Fatalf("Allow(%q,%q,%q): %v", tc.role, tc.path, tc.method, err)
		}
		if got != tc.want {
			t.Errorf("Allow(%q, %s %s) = %v, 期望 %v（%s）", tc.role, tc.method, tc.path, got, tc.want, tc.why)
		}
	}
}

// 方法维度也要锁住：GET 开放不等于 POST 开放。
func TestMethodIsPartOfTheDecision(t *testing.T) {
	e, err := New()
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	if ok, _ := e.Allow("guest", "/api/v1/search", http.MethodDelete); ok {
		t.Error("guest 不该能 DELETE search")
	}
	if ok, _ := e.Allow(store.RoleListener, "/api/v1/library/favorites", http.MethodDelete); ok {
		t.Error("收藏列表路径只开了 GET/POST，不该接受 DELETE")
	}
	if ok, _ := e.Allow(store.RoleListener, "/api/v1/library/queue", http.MethodPatch); ok {
		t.Error("播放队列只开了 GET/PUT/DELETE，不该接受 PATCH")
	}
	if ok, _ := e.Allow(store.RoleListener, "/api/v1/library/playlists/1/tracks", http.MethodPatch); ok {
		t.Error("歌单曲目路径只开了 POST/PUT/DELETE 子路径，不该接受 PATCH")
	}
	// 小写方法名要能匹配，handler 侧偶尔会传原样字符串。
	if ok, _ := e.Allow(store.RoleListener, "/api/v1/me", "get"); !ok {
		t.Error("方法名应统一大写后再判定")
	}
}

func TestRolesAdvertised(t *testing.T) {
	e, err := New()
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	roles := e.Roles()
	want := map[string]bool{"guest": true, store.RoleListener: true, store.RoleAdmin: true}
	if len(roles) != len(want) {
		t.Fatalf("Roles() = %v", roles)
	}
	for _, r := range roles {
		if !want[r] {
			t.Errorf("多出角色 %q", r)
		}
	}
}
